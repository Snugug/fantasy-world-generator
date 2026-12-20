import type { Waterfall } from '../ontology.js';
import type { WorldState } from '../world-state.js';
import type { GroundField } from './compute-cell-elevation-gradients.js';
import {
  computeGroundField,
  getGroundCandidatesTable,
  type GroundCandidates,
  groundCandidatesOf,
  smoothGroundElevationWithCandidates,
} from './ground-candidates-of.js';

/** Default downstream gorge reach length (meters); pairs with max latHalfW = 220 m (hypot <= 1418 m). */
const DEFAULT_LONG_ENV_M = 1_400;
const MIN_LAT_HALF_W_M = 55;
const MAX_LAT_HALF_W_M = 220;
export const ESCARPMENT_PROFILE_INTERVALS = 32;
const END_SLOPE_POWER = 12;

export interface WaterfallEscarpmentRecord {
  id: number;
  lon: number;
  lat: number;
  mPerDegLon: number;
  mPerDegLat: number;
  fx: number;
  fy: number;
  px: number;
  py: number;
  dropMeters: number;
  cliffHalfLenM: number;
  longEnvM: number;
  /** Total incised longitudinal span `longEnvM + cliffHalfLenM` (meters). */
  spanM: number;
  /** Normalized cliff face width `(2 * cliffHalfLenM) / spanM`. */
  uCliff: number;
  /** Concave horseshoe lip setback toward gorge walls (meters, >= 0). */
  lipCurveM: number;
  latHalfW: number;
  minLon: number;
  maxLon: number;
  minLat: number;
  maxLat: number;
  /** True when the downstream reach has positive downhill relief to incise. */
  active: boolean;
  /** Upstream crest lip and downstream gorge exit reference heights (meters). */
  hLip: number;
  hFoot: number;
  /** Monotonic pure-incision basis weights (all >= 0, summing to hLip - hFoot). */
  aTail: number;
  aUp: number;
  aDown: number;
  aMid: number;
  aCliff: number;
  /** Sampled centerline smooth ground elevations across s in [-cliffHalfLenM, +longEnvM]. */
  baseProfile: Float32Array;
}

const fallbackGroundFieldCache = new WeakMap<WorldState, GroundField>();

function findNearestCell(state: WorldState, lon: number, lat: number, seedCell: number): number {
  const { mesh } = state;
  const n = mesh.cellCount;
  if (seedCell >= 0 && seedCell < n) {
    let cur = seedCell;
    let bestD2 = (mesh.cellLon[cur]! - lon) ** 2 + (mesh.cellLat[cur]! - lat) ** 2;
    let improved = true;
    while (improved) {
      improved = false;
      const start = mesh.cellNeighborOffsets[cur]!;
      const end = mesh.cellNeighborOffsets[cur + 1]!;
      for (let i = start; i < end; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        const dx = mesh.cellLon[nb]! - lon;
        const dy = mesh.cellLat[nb]! - lat;
        const d2 = dx * dx + dy * dy;
        if (d2 < bestD2) {
          bestD2 = d2;
          cur = nb;
          improved = true;
        }
      }
    }
    return cur;
  }
  let best = 0;
  let bestD2 = Infinity;
  for (let c = 0; c < n; c++) {
    const dx = mesh.cellLon[c]! - lon;
    const dy = mesh.cellLat[c]! - lat;
    const d2 = dx * dx + dy * dy;
    if (d2 < bestD2) {
      bestD2 = d2;
      best = c;
    }
  }
  return best;
}

function sampleEscarpmentBaseProfile(
  state: WorldState,
  wf: Waterfall,
  fx: number,
  fy: number,
  mPerDegLon: number,
  mPerDegLat: number,
  cliffHalfLenM: number,
  longEnvM: number,
  spanM: number,
  dropMeters: number,
  field: GroundField | null,
  candTable: Array<GroundCandidates | undefined> | null,
): Float32Array {
  const baseProfile = new Float32Array(ESCARPMENT_PROFILE_INTERVALS + 1);
  if (field && candTable && state.mesh && state.mesh.cellCount > 0) {
    const { mesh, cells } = state;
    let near = findNearestCell(state, wf.lon, wf.lat, -1);
    for (let k = 0; k <= ESCARPMENT_PROFILE_INTERVALS; k++) {
      const s = -cliffHalfLenM + (spanM * k) / ESCARPMENT_PROFILE_INTERVALS;
      const sLon = wf.lon + (s * fx) / mPerDegLon;
      const sLat = wf.lat + (s * fy) / mPerDegLat;
      near = findNearestCell(state, sLon, sLat, near);
      const cands = groundCandidatesOf(state, field, near, candTable);
      baseProfile[k] = smoothGroundElevationWithCandidates(
        cands,
        mesh.cellLon[near]!,
        mesh.cellLat[near]!,
        cells.elevationMeters[near]!,
        sLon,
        sLat,
      );
    }
    return baseProfile;
  }
  // Synthetic linear fallback for unit fixtures without a cell mesh.
  for (let k = 0; k <= ESCARPMENT_PROFILE_INTERVALS; k++) {
    const s = -cliffHalfLenM + (spanM * k) / ESCARPMENT_PROFILE_INTERVALS;
    baseProfile[k] = (-dropMeters * s) / (2 * longEnvM);
  }
  return baseProfile;
}

interface EscarpmentBasisWeights {
  active: boolean;
  hLip: number;
  hFoot: number;
  aTail: number;
  aUp: number;
  aDown: number;
  aMid: number;
  aCliff: number;
}

function solveEscarpmentBasisWeights(
  baseProfile: Float32Array,
  dropMeters: number,
): EscarpmentBasisWeights {
  const hLip = baseProfile[0]!;
  const hFoot = baseProfile[ESCARPMENT_PROFILE_INTERVALS]!;
  const reachDrop = hLip - hFoot;
  if (reachDrop <= 0.25) {
    return { active: false, hLip, hFoot, aTail: 0, aUp: 0, aDown: 0, aMid: 0, aCliff: 0 };
  }
  const du = 1 / ESCARPMENT_PROFILE_INTERVALS;
  const gUp = Math.max(0, (baseProfile[0]! - baseProfile[1]!) / du);
  const gDown = Math.max(
    0,
    (baseProfile[ESCARPMENT_PROFILE_INTERVALS - 1]! - baseProfile[ESCARPMENT_PROFILE_INTERVALS]!) / du,
  );
  const gUpCapped = Math.min(gUp, 1.44 * reachDrop);
  const gDownCapped = Math.min(gDown, 1.44 * reachDrop);
  const aUpMax = gUpCapped / END_SLOPE_POWER;
  const aDownMax = gDownCapped / END_SLOPE_POWER;
  const maxCliff = Math.max(0, reachDrop - aUpMax - aDownMax);
  const aCliff = Math.min(dropMeters, maxCliff);
  const rem = reachDrop - aCliff;
  const aTailIdeal = (END_SLOPE_POWER * rem - gUpCapped - gDownCapped) / (END_SLOPE_POWER - 2);
  const aTail = Math.max(0, Math.min(rem, gUpCapped, gDownCapped, aTailIdeal));
  const aUp = Math.max(0, (gUpCapped - aTail) / END_SLOPE_POWER);
  const aDown = Math.max(0, (gDownCapped - aTail) / END_SLOPE_POWER);
  const aMid = Math.max(0, rem - aTail - aUp - aDown);
  return { active: true, hLip, hFoot, aTail, aUp, aDown, aMid, aCliff };
}

function buildEscarpmentRecord(
  state: WorldState,
  wf: Waterfall,
  mPerDegLat: number,
  maxLongEnvM: number,
  field: GroundField | null,
  candTable: Array<GroundCandidates | undefined> | null,
): WaterfallEscarpmentRecord {
  const cosLat = Math.max(0.15, Math.cos((wf.lat * Math.PI) / 180));
  const mPerDegLon = mPerDegLat * cosLat;
  const fx = Math.cos(wf.bearingRad);
  const fy = Math.sin(wf.bearingRad);
  const px = -fy;
  const py = fx;
  const dropMeters = Math.max(10, Math.min(180, wf.dropMeters));
  const cliffHalfLenM = Math.max(48, Math.min(115, 45 + wf.widthMeters * 0.42));
  const longEnvM = Math.max(cliffHalfLenM * 2.2, Math.min(DEFAULT_LONG_ENV_M, maxLongEnvM));
  const spanM = longEnvM + cliffHalfLenM;
  const uCliff = (2 * cliffHalfLenM) / spanM;
  const lipCurveM = Math.min(16, cliffHalfLenM * 0.22);
  const latHalfW = Math.max(MIN_LAT_HALF_W_M, Math.min(MAX_LAT_HALF_W_M, wf.widthMeters * 1.65));
  const padM = Math.hypot(longEnvM, latHalfW);
  const padLat = padM / mPerDegLat;
  const padLon = padM / mPerDegLon;

  const baseProfile = sampleEscarpmentBaseProfile(
    state, wf, fx, fy, mPerDegLon, mPerDegLat, cliffHalfLenM, longEnvM, spanM, dropMeters, field, candTable,
  );
  const weights = solveEscarpmentBasisWeights(baseProfile, dropMeters);

  return {
    id: wf.id,
    lon: wf.lon,
    lat: wf.lat,
    mPerDegLon,
    mPerDegLat,
    fx,
    fy,
    px,
    py,
    dropMeters,
    cliffHalfLenM,
    longEnvM,
    spanM,
    uCliff,
    lipCurveM,
    latHalfW,
    minLon: wf.lon - padLon,
    maxLon: wf.lon + padLon,
    minLat: wf.lat - padLat,
    maxLat: wf.lat + padLat,
    ...weights,
    baseProfile,
  };
}

export function buildWorldEscarpmentList(state: WorldState, ground?: GroundField): WaterfallEscarpmentRecord[] {
  const wfs = state.waterfalls ?? [];
  if (wfs.length === 0) return [];
  const mPerDegLat = (state.meta.planetRadiusMeters * Math.PI) / 180;
  const hasMesh = Boolean(state.mesh && state.mesh.cellCount > 0 && state.cells?.elevationMeters);
  let field: GroundField | null = ground ?? null;
  if (!field && hasMesh) {
    field = fallbackGroundFieldCache.get(state) ?? null;
    if (!field) {
      field = computeGroundField(state);
      fallbackGroundFieldCache.set(state, field);
    }
  }
  const candTable = field && hasMesh ? getGroundCandidatesTable(state, field) : null;

  // Shrink longitudinal reach when two waterfalls on the same river are closer than 2 * DEFAULT_LONG_ENV_M
  // so adjacent escarpment windows stay strictly disjoint and never double-incise the same reach.
  return wfs.map((wf, idx) => {
    let maxLong = DEFAULT_LONG_ENV_M;
    const cosLat = Math.max(0.15, Math.cos((wf.lat * Math.PI) / 180));
    const mPerDegLon = mPerDegLat * cosLat;
    for (let j = 0; j < wfs.length; j++) {
      if (j === idx) continue;
      const other = wfs[j]!;
      if (other.riverId !== wf.riverId) continue;
      const distM = Math.hypot((other.lon - wf.lon) * mPerDegLon, (other.lat - wf.lat) * mPerDegLat);
      if (distM * 0.48 < maxLong) maxLong = distM * 0.48;
    }
    return buildEscarpmentRecord(state, wf, mPerDegLat, maxLong, field, candTable);
  });
}
