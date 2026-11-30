import { distPointToSegmentSq, type Pt } from '../geom-helpers.js';
import { onStationFootprint } from '../station-layout.js';
import type { BuildCitySiteContextArgs } from './build-city-site-context-args.js';
import type { CitySiteContextIsInRiver } from './is-in-river.js';
import type { CitySiteContextPushGateEntry } from './push-gate-entry.js';
import type { CitySiteContextScanShoreRings } from './scan-shore-rings.js';
import type { CitySiteContextWaterBearingRad } from './water-bearing-rad.js';

/**
 * Part of `buildCitySiteContext`: `deflectedRailCorridors`, `deflectLocalRailPolyline`, `throatEnds`, `stationThroat`, `throatSide`, `ontoAxis` and what goes with them.
 */
export function citySiteContextDeflectLocalRailPolyline(
  args: BuildCitySiteContextArgs, isInRiverPart: CitySiteContextIsInRiver, scanShoreRingsPart: CitySiteContextScanShoreRings,
  waterBearingRadPart: CitySiteContextWaterBearingRad, pushGateEntryPart: CitySiteContextPushGateEntry,
) {
  const { settlement } = args;
  const { baseRadiusM, isDry, uphillAngleRad } = isInRiverPart;
  const { airshipBearings, railCorridors } = scanShoreRingsPart;
  const { center } = waterBearingRadPart;
  const {
    avgAngle, isInsideDry, railDeflectRadiusM, railHubMeters, railNode, roadGateEntries, stationLayout, usedHubPositions,
  } = pushGateEntryPart;
  // Compute deflected rail track centerlines in local city meters matching `city-tile.ts` bit-for-bit
  // so eminent-domain building/landmark clearance, wall viaduct openings, and trackside vegetation
  // align directly with the rendered railway curves.
  const deflectedRailCorridors: Pt[][] = [];
  const deflectLocalRailPolyline = (rawPts: ReadonlyArray<Pt>): Pt[] => {
    if (rawPts.length < 2) return rawPts.map((p): Pt => [p[0], p[1]]);
    let minD2 = Infinity;
    for (let i = 0; i < rawPts.length - 1; i++) {
      const a = rawPts[i]!;
      const b = rawPts[i + 1]!;
      const d2 = distPointToSegmentSq(0, 0, a[0], a[1], b[0], b[1]);
      if (d2 < minD2) minD2 = d2;
    }
    const visitThresh =
      railHubMeters.now && railDeflectRadiusM.now > 0
        ? Math.min(260, railDeflectRadiusM.now * 0.28)
        : 0;
    const shouldDeflect =
      railHubMeters.now !== null &&
      railDeflectRadiusM.now > 0 &&
      minD2 <= visitThresh * visitThresh;

    const maxStep = shouldDeflect
      ? Math.max(24, Math.min(38, railDeflectRadiusM.now / 24))
      : 42;
    const cityKeepBound = baseRadiusM.now * 1.25;
    const sub: Pt[] = [[rawPts[0]![0], rawPts[0]![1]]];
    for (let i = 0; i < rawPts.length - 1; i++) {
      const a = rawPts[i]!;
      const b = rawPts[i + 1]!;
      const sMinX = a[0] < b[0] ? a[0] : b[0];
      const sMaxX = a[0] > b[0] ? a[0] : b[0];
      const sMinY = a[1] < b[1] ? a[1] : b[1];
      const sMaxY = a[1] > b[1] ? a[1] : b[1];
      if (
        sMaxX < -cityKeepBound ||
        sMinX > cityKeepBound ||
        sMaxY < -cityKeepBound ||
        sMinY > cityKeepBound
      ) {
        sub.push([b[0], b[1]]);
        continue;
      }
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const steps = Math.max(1, Math.min(36, Math.ceil(len / maxStep)));
      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        sub.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      }
    }
    if (shouldDeflect && railHubMeters.now) {
      const hx = railHubMeters.now[0];
      const hy = railHubMeters.now[1];
      const deflectR = railDeflectRadiusM.now;
      for (let i = 0; i < sub.length; i++) {
        const p = sub[i]!;
        const r = Math.hypot(p[0], p[1]);
        if (r < deflectR) {
          const w = 0.5 * (1 + Math.cos((Math.PI * r) / deflectR));
          p[0] += w * hx;
          p[1] += w * hy;
        }
      }
    }
    return sub;
  };
  // Where the station has a throat the drawn line (tiles/src/city-tile.ts) is bent about the rail node
  // onto the hub, then swung onto the station axis out to each throat end (and a 60 m lead), curving
  // back to its own heading over max(320 m, 1.5 × the longer throat end), and left out between the
  // throat ends where the station's own tracks are drawn. Mirrored here so clearances follow it.
  const throatEnds = stationLayout.now?.throatEndsM ?? { a: 0, b: 0 };
  const stationThroat =
    stationLayout.now && railNode.now && railHubMeters.now && railDeflectRadiusM.now > 0 && (throatEnds.a > 0 || throatEnds.b > 0)
      ? (() => {
          const sx = railHubMeters.now[0] - railNode.now[0];
          const sy = railHubMeters.now[1] - railNode.now[1];
          const axisToA = stationLayout.now.axisRad + Math.PI;
          const lead = 60;
          const bend = Math.max(320, 1.5 * Math.max(throatEnds.a, throatEnds.b));
          return {
            cx: railNode.now[0],
            cy: railNode.now[1],
            sx,
            sy,
            bellR: Math.max(railDeflectRadiusM.now, 2.5 * Math.hypot(sx, sy)),
            hx: railHubMeters.now[0],
            hy: railHubMeters.now[1],
            ux: Math.cos(axisToA),
            uy: Math.sin(axisToA),
            la: throatEnds.a,
            lb: throatEnds.b,
            lead,
            bend,
            reach: Math.max(throatEnds.a, throatEnds.b) + lead + bend,
          };
        })()
      : null;
  const throatSide = (dx: number, dy: number): 1 | -1 => {
    const st = stationThroat!;
    if (st.la > 0 && st.lb > 0) return dx * st.ux + dy * st.uy >= 0 ? 1 : -1;
    return st.la > 0 ? 1 : -1;
  };
  const ontoAxis = (x: number, y: number): Pt => {
    const st = stationThroat!;
    const dx = x - st.hx;
    const dy = y - st.hy;
    const r = Math.hypot(dx, dy);
    if (r >= st.reach || r === 0) return [x, y];
    const side = throatSide(dx, dy);
    const ex = st.ux * side;
    const ey = st.uy * side;
    const inner = (side > 0 ? st.la : st.lb) + st.lead;
    if (r <= inner) return [st.hx + ex * r, st.hy + ey * r];
    if (r >= inner + st.bend) return [x, y];
    const g = 0.5 * (1 + Math.cos((Math.PI * (r - inner)) / st.bend));
    const phi = Math.atan2(ex * dy - ey * dx, ex * dx + ey * dy) * (1 - g);
    const c = Math.cos(phi);
    const sn = Math.sin(phi);
    return [st.hx + r * (c * ex - sn * ey), st.hy + r * (c * ey + sn * ex)];
  };
  const insideThroat = (p: Pt): boolean => {
    const st = stationThroat!;
    const dx = p[0] - st.hx;
    const dy = p[1] - st.hy;
    const len = throatSide(dx, dy) > 0 ? st.la : st.lb;
    return dx * dx + dy * dy < len * len;
  };
  const deflectThroughThroat = (rawPts: ReadonlyArray<Pt>): Pt[][] => {
    const st = stationThroat!;
    // Finely only where the city is (as the old bend did); far segments keep their ends.
    const step = 24;
    const keep = baseRadiusM.now * 1.25;
    const sub: Pt[] = [[rawPts[0]![0], rawPts[0]![1]]];
    for (let i = 0; i < rawPts.length - 1; i++) {
      const a = rawPts[i]!;
      const b = rawPts[i + 1]!;
      if (
        Math.max(a[0], b[0]) < -keep ||
        Math.min(a[0], b[0]) > keep ||
        Math.max(a[1], b[1]) < -keep ||
        Math.min(a[1], b[1]) > keep
      ) {
        sub.push([b[0], b[1]]);
        continue;
      }
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const n = Math.max(1, Math.min(48, Math.ceil(len / step)));
      for (let k = 1; k <= n; k++) sub.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
    }
    const out: Pt[][] = [];
    let cur: Pt[] = [];
    for (const p of sub) {
      const r = Math.hypot(p[0] - st.cx, p[1] - st.cy);
      let x = p[0];
      let y = p[1];
      if (r < st.bellR) {
        const w = 0.5 * (1 + Math.cos((Math.PI * r) / st.bellR));
        x += w * st.sx;
        y += w * st.sy;
      }
      const q = ontoAxis(x, y);
      if (insideThroat(q)) {
        if (cur.length >= 2) out.push(cur);
        cur = [];
      } else cur.push(q);
    }
    if (cur.length >= 2) out.push(cur);
    return out;
  };
  for (const corr of railCorridors) {
    if (corr.pts.length < 2) continue;
    if (stationThroat) deflectedRailCorridors.push(...deflectThroughThroat(corr.pts));
    else deflectedRailCorridors.push(deflectLocalRailPolyline(corr.pts));
  }
  const isClearOfMajorCorridors = (px: number, py: number, roadClearM: number): boolean => {
    const roadClearSq = roadClearM * roadClearM;
    for (let i = 0; i < roadGateEntries.length; i++) {
      const g = roadGateEntries[i]!;
      const ux = Math.cos(g.angleRad);
      const uy = Math.sin(g.angleRad);
      const innerR = Math.max(60, Math.min(baseRadiusM.now * 0.23, 260));
      const ax = center.now[0] + ux * innerR;
      const ay = center.now[1] + uy * innerR;
      if (distPointToSegmentSq(px, py, ax, ay, g.pos[0], g.pos[1]) < roadClearSq) {
        return false;
      }
    }
    const railClearSq = (roadClearM + 10) * (roadClearM + 10);
    for (let ri = 0; ri < deflectedRailCorridors.length; ri++) {
      const pts = deflectedRailCorridors[ri]!;
      for (let pi = 0; pi < pts.length - 1; pi++) {
        const a = pts[pi]!;
        const b = pts[pi + 1]!;
        if (distPointToSegmentSq(px, py, a[0], a[1], b[0], b[1]) < railClearSq) {
          return false;
        }
      }
    }
    return true;
  };
  const pickDistinctDryHub = (
    preferredAngle: number,
    radiiFrac: readonly number[],
    maxRadiusM: number,
    minClearanceM: number,
    marginM: number,
  ): Pt => {
    const angleOffsets = [
      0, 0.28, -0.28, 0.56, -0.56, 0.88, -0.88, 1.25, -1.25, 1.65, -1.65, 2.1, -2.1, 2.6, -2.6, Math.PI,
    ];
    // Primary pass: strictly off-road (outside the 68m arcane sigil + road width), clear of rail corridors,
    // clear of concentric ring radii, clear of rivers, and well-separated from other hubs
    for (const frac of radiiFrac) {
      const dist = Math.max(95, Math.min(baseRadiusM.now * frac, maxRadiusM));
      for (const off of angleOffsets) {
        const a = preferredAngle + off;
        const px = center.now[0] + Math.cos(a) * dist;
        const py = center.now[1] + Math.sin(a) * dist;
        if (!isDry(px, py, marginM) || !isInsideDry(px, py)) continue;
        if (usedHubPositions.some((u) => Math.hypot(u[0] - px, u[1] - py) < minClearanceM)) continue;
        if (!isClearOfMajorCorridors(px, py, 88)) continue;
        if (onStationFootprint(stationLayout.now, px, py, 60)) continue;
        return [px, py];
      }
    }
    // Secondary pass: relax road-corridor clearance slightly while keeping dry land & hub separation
    for (const frac of radiiFrac) {
      const dist = Math.max(95, Math.min(baseRadiusM.now * frac, maxRadiusM));
      for (const off of angleOffsets) {
        const a = preferredAngle + off;
        const px = center.now[0] + Math.cos(a) * dist;
        const py = center.now[1] + Math.sin(a) * dist;
        if (!isDry(px, py, Math.max(14, marginM * 0.65)) || !isInsideDry(px, py)) continue;
        if (usedHubPositions.some((u) => Math.hypot(u[0] - px, u[1] - py) < minClearanceM * 0.8)) continue;
        return [px, py];
      }
    }
    // Relaxed separation pass
    for (const frac of radiiFrac) {
      const dist = Math.max(80, Math.min(baseRadiusM.now * frac, maxRadiusM));
      for (const off of angleOffsets) {
        const a = preferredAngle + off;
        const px = center.now[0] + Math.cos(a) * dist;
        const py = center.now[1] + Math.sin(a) * dist;
        if (!isDry(px, py, 10) || !isInsideDry(px, py)) continue;
        return [px, py];
      }
    }
    const fallbackR = Math.min(baseRadiusM.now * 0.35, maxRadiusM);
    return [center.now[0] + Math.cos(preferredAngle) * fallbackR, center.now[1] + Math.sin(preferredAngle) * fallbackR];
  };
  const skyportHubMeters: { now: Pt | null } = { now: null };
  const skyportDeflectRadiusM = { now: 0 };
  const hasAirshipHub =
    airshipBearings.length > 0 || settlement.institutions.some((inst) => inst.kind === 'skyport');
  if (hasAirshipHub) {
    const pref = avgAngle(airshipBearings, uphillAngleRad);
    skyportHubMeters.now = pickDistinctDryHub(
      pref,
      [0.50, 0.34, 0.65, 0.48],
      1_080,
      Math.max(160, Math.min(520, baseRadiusM.now * 0.26)),
      34,
    );
    skyportDeflectRadiusM.now = Math.min(
      9_200,
      Math.max(baseRadiusM.now * 1.25, Math.hypot(skyportHubMeters.now[0], skyportHubMeters.now[1]) * 2.45),
    );
    usedHubPositions.push(skyportHubMeters.now);
  }
  return { deflectedRailCorridors, pickDistinctDryHub, skyportDeflectRadiusM, skyportHubMeters };
}

export type CitySiteContextDeflectLocalRailPolyline = ReturnType<typeof citySiteContextDeflectLocalRailPolyline>;
