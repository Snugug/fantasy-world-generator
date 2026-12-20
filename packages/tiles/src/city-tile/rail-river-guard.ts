import type { Pt2 } from './clip-polygon-to-rect.js';
import {
  type CityLocalRiverGuard,
  classifyPointInRiver,
  getCityLocalRiverGuard,
} from './city-local-river-index.js';
import {
  type CityLocalWaterIndex,
  classifyPointInOceanOrLake,
  classifyPointInPoly,
  classifyPointInPolyList,
  type LocalWaterPoly,
  segmentHitsOceanOrLake,
  segmentHitsPolyList,
} from './city-local-water-index.js';
import { findChordHitRiverIds, isSameBankAsHub, segmentHitsBlockedRivers } from './river-chord-queries.js';
import {
  mapOntoStationAxis,
  type StationThroat,
  THROAT_LEAD_M,
  THROAT_SWITCH_HEEL_M,
  throatEndRadius,
} from './split-at-throat.js';

export { type CityLocalRiverGuard, classifyPointInRiver, getCityLocalRiverGuard };

const BANK_PAD_M = 8.0;
const SHORE_PAD_M = 8.0;
const QUAY_PAD_M = 4.0;
const PLAZA_PAD_M = 6.0;
const HUB_PLAZA_EXCLUSION_M = 12.0;

export interface RailDeflectionBell {
  /** Cosine-bell center in tile units. */
  cx: number;
  cy: number;
  /** Cosine-bell shift in tile units. */
  sx: number;
  sy: number;
  /** Cosine-bell radius in tile units (>= 2.5 * hypot(sx, sy), guaranteeing a global diffeomorphism). */
  bellR: number;
  /** Station hub in tile units. */
  hx: number;
  hy: number;
}

/**
 * Inverts the cosine-bell diffeomorphism `pBent = pOrig + 0.5*(1 + cos(pi*r/R))*S` via Banach
 * fixed-point iteration (Lipschitz constant <= pi / 5 < 0.63 globally on R^2).
 */
function invertDeflectBell(pBent: Pt2, bell: RailDeflectionBell): Pt2 {
  const { cx, cy, sx, sy, bellR } = bell;
  if (bellR <= 1e-6 || (sx === 0 && sy === 0)) return pBent;
  if (Math.hypot(pBent[0] - cx, pBent[1] - cy) >= bellR) return pBent;
  const invBellR = Math.PI / bellR;
  let ox = pBent[0];
  let oy = pBent[1];
  for (let iter = 0; iter < 14; iter++) {
    const r = Math.hypot(ox - cx, oy - cy);
    const w = r < bellR ? 0.5 * (1 + Math.cos(r * invBellR)) : 0;
    const nx = pBent[0] - w * sx;
    const ny = pBent[1] - w * sy;
    if (Math.abs(nx - ox) + Math.abs(ny - oy) < 1e-3) {
      return [nx, ny];
    }
    ox = nx;
    oy = ny;
  }
  return [ox, oy];
}

function bisectSafeFraction(hiStart: number, violates: (t: number) => boolean): number {
  let lo = 0;
  let hi = hiStart;
  for (let iter = 0; iter < 12; iter++) {
    const mid = (lo + hi) * 0.5;
    if (violates(mid)) {
      hi = mid;
    } else {
      lo = mid;
    }
  }
  return lo;
}

/**
 * Returns true if point `(tx, ty)` in tile space is clear of all local water, harbor quays, and
 * non-central civic plazas (used to keep dry station throat exit tangents locked onto the axis).
 */
export function isWarpedRailPointClear(
  pWarped: Pt2,
  hx: number,
  hy: number,
  originX: number,
  originY: number,
  scale: number,
  guard: CityLocalRiverGuard,
): boolean {
  if (guard.isEmpty || scale <= 1e-9) return true;
  const invScale = 1 / scale;
  const wxM = (pWarped[0] - originX) * invScale;
  const wyM = (originY - pWarped[1]) * invScale;
  if (guard.hasRivers && classifyPointInRiver(guard, wxM, wyM, 0).inWater) return false;
  const water = guard.water;
  if ((water.hasLocalOcean || water.lakePolys.length > 0) && classifyPointInOceanOrLake(water, wxM, wyM, 0)) return false;
  if (water.quayPolys.length > 0 && classifyPointInPolyList(water.quayPolys, wxM, wyM, 0)) return false;
  if (water.plazaPolys.length > 0) {
    const hxM = (hx - originX) * invScale;
    const hyM = (originY - hy) * invScale;
    for (let i = 0; i < water.plazaPolys.length; i++) {
      const plaza = water.plazaPolys[i]!;
      if (classifyPointInPoly(plaza, hxM, hyM, HUB_PLAZA_EXCLUSION_M)) continue;
      if (classifyPointInPoly(plaza, wxM, wyM, 0)) return false;
    }
  }
  return true;
}

// The four dampers below each take a displacement from (`oxM`, `oyM`) by (`dxM`, `dyM`) (metres
// from the city's origin) and the fraction `tMax` of it still allowed, and return the fraction
// that keeps it clear of their obstacle.

/** 1. Unconditional ocean & lake dry-land chord guard (+8 m shore buffer). */
function shoreSafeFraction(water: CityLocalWaterIndex, oxM: number, oyM: number, dxM: number, dyM: number, tMax: number): number {
  if (
    segmentHitsOceanOrLake(water, oxM, oyM, oxM + dxM * tMax, oyM + dyM * tMax, SHORE_PAD_M) &&
    !classifyPointInOceanOrLake(water, oxM, oyM, 0)
  ) {
    const padM = classifyPointInOceanOrLake(water, oxM, oyM, SHORE_PAD_M) ? 0 : SHORE_PAD_M;
    if (padM === SHORE_PAD_M || segmentHitsOceanOrLake(water, oxM, oyM, oxM + dxM * tMax, oyM + dyM * tMax, 0)) {
      tMax = bisectSafeFraction(tMax, (t) =>
        segmentHitsOceanOrLake(water, oxM, oyM, oxM + dxM * t, oyM + dyM * t, padM),
      );
    }
  }
  return tMax;
}

/** 2. Harbor pier / quay guard when the displaced point enters a quay from outside. */
function quaySafeFraction(water: CityLocalWaterIndex, oxM: number, oyM: number, dxM: number, dyM: number, tMax: number): number {
  if (!classifyPointInPolyList(water.quayPolys, oxM, oyM, 0)) {
    const padM = classifyPointInPolyList(water.quayPolys, oxM, oyM, QUAY_PAD_M) ? 0 : QUAY_PAD_M;
    if (segmentHitsPolyList(water.quayPolys, oxM, oyM, oxM + dxM * tMax, oyM + dyM * tMax, padM)) {
      tMax = bisectSafeFraction(tMax, (t) =>
        segmentHitsPolyList(water.quayPolys, oxM, oyM, oxM + dxM * t, oyM + dyM * t, padM),
      );
    }
  }
  return tMax;
}

/** 3. Civic plaza keep-clear guard (only when the displaced point enters a plaza that both its start and the hub sit outside). */
function plazaSafeFraction(
  water: CityLocalWaterIndex, oxM: number, oyM: number, dxM: number, dyM: number, hxM: number, hyM: number, tMax: number,
): number {
  let activePlazas: LocalWaterPoly[] | null = null;
  for (let i = 0; i < water.plazaPolys.length; i++) {
    const plaza = water.plazaPolys[i]!;
    if (classifyPointInPoly(plaza, hxM, hyM, HUB_PLAZA_EXCLUSION_M)) continue;
    if (classifyPointInPoly(plaza, oxM, oyM, 0)) continue;
    if (!classifyPointInPoly(plaza, oxM + dxM * tMax, oyM + dyM * tMax, PLAZA_PAD_M)) continue;
    if (!activePlazas) activePlazas = [];
    activePlazas.push(plaza);
  }
  if (activePlazas && activePlazas.length > 0) {
    const plazas = activePlazas;
    const padM = classifyPointInPolyList(plazas, oxM, oyM, PLAZA_PAD_M) ? 0 : PLAZA_PAD_M;
    if (segmentHitsPolyList(plazas, oxM, oyM, oxM + dxM * tMax, oyM + dyM * tMax, padM)) {
      tMax = bisectSafeFraction(tMax, (t) =>
        segmentHitsPolyList(plazas, oxM, oyM, oxM + dxM * t, oyM + dyM * t, padM),
      );
    }
  }
  return tMax;
}

/** 4. Same-bank river bow & opposite-bank chord-jump guard (+8 m bank buffer). */
function sameBankSafeFraction(
  guard: CityLocalRiverGuard, oxM: number, oyM: number, dxM: number, dyM: number, hxM: number, hyM: number, tMax: number,
): number {
  const curX = oxM + dxM * tMax;
  const curY = oyM + dyM * tMax;
  const hitIds = findChordHitRiverIds(guard, oxM, oyM, curX, curY, BANK_PAD_M);
  if (hitIds.length > 0 && !classifyPointInRiver(guard, oxM, oyM, 0).inWater) {
    const padM = classifyPointInRiver(guard, oxM, oyM, BANK_PAD_M).inWater ? 0 : BANK_PAD_M;
    const activeHits = padM === BANK_PAD_M ? hitIds : findChordHitRiverIds(guard, oxM, oyM, curX, curY, 0);
    const blockedIds: number[] = [];
    for (let i = 0; i < activeHits.length; i++) {
      const rid = activeHits[i]!;
      if (isSameBankAsHub(guard, oxM, oyM, curX, curY, hxM, hyM, rid)) blockedIds.push(rid);
    }
    if (blockedIds.length > 0) {
      tMax = bisectSafeFraction(tMax, (t) =>
        segmentHitsBlockedRivers(guard, oxM, oyM, oxM + dxM * t, oyM + dyM * t, padM, blockedIds),
      );
    }
  }
  return tMax;
}

/**
 * Pure pointwise ocean-, lake-, quay-, plaza-, and same-bank-river-preserving rail guard:
 * given a pre-axis point `pBent` and its final warped position `pWarped` (in tile units),
 * damps any displacement `pOrig -> pWarped` that:
 *   1. enters or crosses ocean or lake water (+8 m shore buffer) when `pOrig` is on dry land;
 *   2. lands inside a harbor pier/quay (+4 m buffer) when `pOrig` is outside it;
 *   3. lands inside a civic plaza (+6 m buffer) when `pOrig` and the station hub are outside it;
 *   4. enters or jumps across a river onto the opposite bank (+8 m bank buffer) when `pOrig` and
 *      the station hub lie on the same bank (preserving genuine opposite-bank crossings).
 *
 * Because this is a pure function of position alone (strictly identity outside the city's warp
 * support), `rails`, `rail-services`, shared stretches, and adjacent tiles produce bit-for-bit
 * identical geometry with zero tile-edge seams or detached junctions.
 */
export function guardSameBankRailPoint(
  pBent: Pt2,
  pWarped: Pt2,
  bell: RailDeflectionBell,
  originX: number,
  originY: number,
  scale: number,
  guard: CityLocalRiverGuard,
): Pt2 {
  if (guard.isEmpty || scale <= 1e-9) return pWarped;
  const sameAsBent = pBent[0] === pWarped[0] && pBent[1] === pWarped[1];
  if (sameAsBent && Math.hypot(pBent[0] - bell.cx, pBent[1] - bell.cy) >= bell.bellR) {
    return pWarped;
  }

  const invScale = 1 / scale;
  const wxM = (pWarped[0] - originX) * invScale;
  const wyM = (originY - pWarped[1]) * invScale;
  const hxM = (bell.hx - originX) * invScale;
  const hyM = (originY - bell.hy) * invScale;

  // Never pull a point off the realized station hub or station footprint itself.
  if ((wxM - hxM) ** 2 + (wyM - hyM) ** 2 <= 4.0) return pWarped;
  const water = guard.water;
  if (water.stationOutline && classifyPointInPoly(water.stationOutline, wxM, wyM, 2.0)) return pWarped;

  // Fast pre-check before inverting the cosine bell: skip inversion when no obstacle can possibly trigger.
  const maxDispM =
    (Math.hypot(bell.sx, bell.sy) + (sameAsBent ? 0 : Math.hypot(pWarped[0] - pBent[0], pWarped[1] - pBent[1]))) * invScale +
    BANK_PAD_M;
  const nearOceanOrLake =
    (water.hasLocalOcean || water.lakePolys.length > 0) &&
    (water.shoreEdges.length === 0 ||
      (wxM >= water.shoreMinX - maxDispM &&
        wxM <= water.shoreMaxX + maxDispM &&
        wyM >= water.shoreMinY - maxDispM &&
        wyM <= water.shoreMaxY + maxDispM));
  const nearRivers =
    guard.hasRivers &&
    wxM >= guard.riverMinX - maxDispM &&
    wxM <= guard.riverMaxX + maxDispM &&
    wyM >= guard.riverMinY - maxDispM &&
    wyM <= guard.riverMaxY + maxDispM;
  const hitQuay = water.quayPolys.length > 0 && classifyPointInPolyList(water.quayPolys, wxM, wyM, QUAY_PAD_M);
  const hitPlaza = water.plazaPolys.length > 0 && classifyPointInPolyList(water.plazaPolys, wxM, wyM, PLAZA_PAD_M);
  if (!nearOceanOrLake && !nearRivers && !hitQuay && !hitPlaza) return pWarped;

  const pOrig = invertDeflectBell(pBent, bell);
  if (Math.abs(pOrig[0] - pWarped[0]) + Math.abs(pOrig[1] - pWarped[1]) < 1e-4) {
    return pWarped;
  }

  const oxM = (pOrig[0] - originX) * invScale;
  const oyM = (originY - pOrig[1]) * invScale;
  const dxM = wxM - oxM;
  const dyM = wyM - oyM;
  let tMax = 1.0;

  if (nearOceanOrLake) tMax = shoreSafeFraction(water, oxM, oyM, dxM, dyM, tMax);
  if (tMax > 0 && hitQuay) tMax = quaySafeFraction(water, oxM, oyM, dxM, dyM, tMax);
  if (tMax > 0 && hitPlaza) tMax = plazaSafeFraction(water, oxM, oyM, dxM, dyM, hxM, hyM, tMax);
  if (tMax > 0 && nearRivers) tMax = sameBankSafeFraction(guard, oxM, oyM, dxM, dyM, hxM, hyM, tMax);

  if (tMax >= 1.0) return pWarped;
  return [pOrig[0] + (pWarped[0] - pOrig[0]) * tMax, pOrig[1] + (pWarped[1] - pOrig[1]) * tMax];
}

/**
 * Maps a deflected point onto the station axis and applies the water/plaza/river guard outside the
 * station throat (keeping dry points on the straight throat lead `r <= len + throat.lead` locked to
 * the station axis so track headings and service bands align seamlessly at every zoom).
 */
export function mapAndGuardThroatPoint(
  p: Pt2,
  throat: StationThroat,
  forcedSide: 1 | -1 | 0,
  bell: RailDeflectionBell,
  originX: number,
  originY: number,
  scale: number,
  guard: CityLocalRiverGuard | null,
): Pt2 {
  const mapped = mapOntoStationAxis(throat, p[0], p[1], forcedSide);
  if (!guard) return mapped;
  const dx = p[0] - throat.hx;
  const dy = p[1] - throat.hy;
  const len = throatEndRadius(throat, dx, dy, forcedSide);
  const r2 = dx * dx + dy * dy;
  if (r2 <= len * len + 1e-6) return mapped;
  const heelR = len + Math.min(throat.lead * 0.25, (throat.lead / THROAT_LEAD_M) * THROAT_SWITCH_HEEL_M);
  if (r2 <= heelR * heelR + 1e-6) return mapped;
  const leadR = len + throat.lead;
  if (r2 <= leadR * leadR + 1e-6 && isWarpedRailPointClear(mapped, throat.hx, throat.hy, originX, originY, scale, guard)) {
    return mapped;
  }
  return guardSameBankRailPoint(p, mapped, bell, originX, originY, scale, guard);
}
