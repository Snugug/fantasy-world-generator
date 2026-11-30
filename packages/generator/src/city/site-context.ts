import {
  ARCHITECTURAL_STYLES,
  BIOMES,
  degToRad,
  localMetersToLonLat,
  lonLatToLocalMeters,
  radToDeg,
  resolveSettlementScaleBand,
  type ArchitecturalStyle,
  type Biome,
  type CityTransitHubs,
  type Settlement,
  type SettlementScaleBand,
  type WorldState,
} from '@fantasy-maps/core';
import { getArchitecturalStyleSpec, type ArchitecturalStyleSpec } from '../architectural-styles.js';
import { resolveCityPalimpsest, type CityPalimpsest } from './palimpsest.js';
import { groundElevationAt } from '../terrain-ground.js';
import {
  clipRingToSquareBox,
  distPointToSegmentSq,
  ensureClosedUniqueRing,
  pointInPoly,
  polygonCentroid,
  ringBbox,
  type Pt,
} from './geom-helpers.js';
import {
  footprintOutlineSamples,
  STATION_BANK_CLEARANCE_M,
  layoutStation,
  onStationFootprint,
  onStationStreetBlock,
  segmentNearStation,
  type StationApproach,
  type StationLayout,
} from './station-layout.js';
import { railMainLineServiceIds, railStretchCapacities } from '../rail-capacity.js';

interface MeterRingWithBbox {
  bbox: [number, number, number, number];
  ring: Pt[];
}

interface LonLatRingEntry {
  minLon: number;
  minLat: number;
  maxLon: number;
  maxLat: number;
  ring: ReadonlyArray<readonly [number, number]>;
}

interface CachedWorldWaterIndex {
  stamp: string;
  landmass: LonLatRingEntry[];
  lakes: LonLatRingEntry[];
  rivers: Array<{
    minLon: number;
    minLat: number;
    maxLon: number;
    maxLat: number;
    coords: Float32Array;
    discharge: Float32Array;
  }>;
}

const worldWaterCache = new WeakMap<WorldState, CachedWorldWaterIndex>();

function indexLonLatRing(ring: ReadonlyArray<readonly [number, number]>): LonLatRingEntry {
  let minLon = Infinity;
  let minLat = Infinity;
  let maxLon = -Infinity;
  let maxLat = -Infinity;
  for (let i = 0; i < ring.length; i++) {
    const x = ring[i]![0];
    const y = ring[i]![1];
    if (x < minLon) minLon = x;
    if (y < minLat) minLat = y;
    if (x > maxLon) maxLon = x;
    if (y > maxLat) maxLat = y;
  }
  return { minLon, minLat, maxLon, maxLat, ring };
}

function getWorldWaterIndex(state: WorldState): CachedWorldWaterIndex {
  const b = state.meta.bounds;
  const stamp = `${b.minLon}:${b.minLat}:${b.maxLon}:${b.maxLat}:${state.landmassPolygons.length}:${state.waterbodies.length}:${state.rivers.length}:${state.routes.length}:${state.ruralRoutes?.length ?? 0}`;
  const cached = worldWaterCache.get(state);
  if (cached && cached.stamp === stamp) return cached;

  const landmass = state.landmassPolygons.map(indexLonLatRing);
  const lakes: LonLatRingEntry[] = [];
  for (const wb of state.waterbodies) {
    if (wb.kind === 'ocean') continue;
    for (const ring of wb.polygonRings) {
      lakes.push(indexLonLatRing(ring));
    }
  }
  const rivers: CachedWorldWaterIndex['rivers'] = [];
  for (const r of state.rivers) {
    const coords = r.coordinates;
    if (coords.length < 4) continue;
    let minLon = Infinity;
    let minLat = Infinity;
    let maxLon = -Infinity;
    let maxLat = -Infinity;
    for (let i = 0; i + 1 < coords.length; i += 2) {
      const x = coords[i]!;
      const y = coords[i + 1]!;
      if (x < minLon) minLon = x;
      if (y < minLat) minLat = y;
      if (x > maxLon) maxLon = x;
      if (y > maxLat) maxLat = y;
    }
    rivers.push({ minLon, minLat, maxLon, maxLat, coords, discharge: r.dischargeAtVertex });
  }
  const entry = { stamp, landmass, lakes, rivers };
  worldWaterCache.set(state, entry);
  return entry;
}

export interface LocalRiverRun {
  riverId: number;
  name: string;
  pts: Pt[];
  halfWidthM: number;
  discharge: number;
  bbox: [number, number, number, number];
}

export interface LocalRoadCorridor {
  routeId: number;
  pts: Pt[];
  surface: 'paved-road' | 'unpaved-road' | 'trail';
  widthM: number;
  entryAngleRad: number;
}

export interface LocalRailCorridor {
  routeId: number;
  pts: Pt[];
  tangentAngleRad: number;
  entryAngles: number[];
}

export interface HarborWaterfront {
  isOcean: boolean;
  shoreArc: Pt[];
  anchorPoint: Pt;
  /** Unit normal pointing from dry land directly into the harbor water. */
  waterNormal: Pt;
  /** Orientation angle so local +Y aligns with +waterNormal and local X follows the shore tangent. */
  tangentAngleRad: number;
}

export interface RoadGateEntry {
  routeId: number;
  pos: Pt;
  angleRad: number;
  widthM: number;
  surface: 'paved-road' | 'unpaved-road' | 'trail';
}

export type RailStationMode = 'none' | 'terminus' | 'through' | 'central';

export interface CitySiteContext {
  state: WorldState;
  settlement: Settlement;
  style: ArchitecturalStyle;
  styleIndex: number;
  styleSpec: ArchitecturalStyleSpec;
  palimpsest: CityPalimpsest;
  scaleBand: SettlementScaleBand;
  biome: Biome;
  baseRadiusM: number;
  maxExtentM: number;
  envelope: Pt[];
  dryEnvelope: Pt[];
  center: Pt;
  landmassRings: MeterRingWithBbox[];
  lakeRings: MeterRingWithBbox[];
  localRivers: Pt[][];
  localRiverRuns: LocalRiverRun[];
  incomingRoads: LocalRoadCorridor[];
  roadGateEntries: RoadGateEntry[];
  railCorridors: LocalRailCorridor[];
  /** Deflected rail track centerlines in local city meters matching `city-tile.ts` cosine-bell deflection bit-for-bit. */
  deflectedRailCorridors: Pt[][];
  railStationMode: RailStationMode;
  railBranchCount: number;
  railServiceCount: number;
  railHubAngleRad: number;
  railSideNormal: Pt;
  /** The station laid out from the trains that use it (station-layout.ts), or null without rail. */
  station: StationLayout | null;
  harborWaterfront: HarborWaterfront | null;
  transitHubs: CityTransitHubs;
  landBearings: number[];
  railBearings: number[];
  waterBearings: number[];
  primaryAxisRad: number;
  waterBearingRad: number | null;
  shorelinePoints: Pt[];
  uphillAngleRad: number;
  contourAngleRad: number;
  allDry: boolean;
  hasOceanOrLakeWater: boolean;
  isInOceanOrLake(x: number, y: number): boolean;
  isInRiver(x: number, y: number, extraMarginM?: number): boolean;
  isInWater(x: number, y: number, extraMarginM?: number): boolean;
  isDry(x: number, y: number, extraMarginM?: number): boolean;
  isInsideEnvelope(x: number, y: number): boolean;
  sampleElevation(x: number, y: number): number;
}

function projectPolyRingToMetersFast(
  ring: ReadonlyArray<readonly [number, number]>,
  originLon: number,
  originLat: number,
  mPerDegLon: number,
  mPerDegLat: number,
): Pt[] {
  const n = ring.length;
  const out: Pt[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const pt = ring[i]!;
    out[i] = [(pt[0] - originLon) * mPerDegLon, (pt[1] - originLat) * mPerDegLat];
  }
  return out;
}

function bboxOverlapsRange(
  bbox: readonly [number, number, number, number],
  extent: number,
): boolean {
  return bbox[2] >= -extent && bbox[0] <= extent && bbox[3] >= -extent && bbox[1] <= extent;
}

/**
 * A coastline ring with every run of consecutive vertices in one and the same region outside the box
 * (beyond one side, or beyond a corner) shortened to the run's first and last vertex. Such a region
 * is convex, so the chord stays in it, and clipping to the box drops the run's inner vertices either
 * way: the clipped ring is vertex for vertex the same, and a whole continent's coast shrinks to the
 * few vertices near the town before it is projected and clipped.
 */
function collapseRunsOutsideBox(
  ring: ReadonlyArray<readonly [number, number]>,
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
): ReadonlyArray<readonly [number, number]> {
  const n = ring.length;
  if (n < 4) return ring;
  // A margin keeps vertices at the box's edge (where rounding could tell in from out) out of runs.
  const ex = (maxX - minX) * 1e-4;
  const ey = (maxY - minY) * 1e-4;
  const code = (p: readonly [number, number]): number =>
    (p[0] < minX - ex ? 1 : p[0] > maxX + ex ? 2 : p[0] >= minX + ex && p[0] <= maxX - ex ? 0 : 16) |
    (p[1] < minY - ey ? 4 : p[1] > maxY + ey ? 8 : p[1] >= minY + ey && p[1] <= maxY - ey ? 0 : 16);
  const out: Array<readonly [number, number]> = [ring[0]!];
  let prev = code(ring[0]!);
  let c = code(ring[1]!);
  for (let i = 1; i < n - 1; i++) {
    const next = code(ring[i + 1]!);
    if (!(c !== 0 && (c & 16) === 0 && prev === c && next === c)) out.push(ring[i]!);
    prev = c;
    c = next;
  }
  out.push(ring[n - 1]!);
  return out;
}

function clipWorldRingToLocalBox(
  entry: LonLatRingEntry,
  originLon: number,
  originLat: number,
  qMinLon: number,
  qMaxLon: number,
  qMinLat: number,
  qMaxLat: number,
  mPerDegLon: number,
  mPerDegLat: number,
  clipBoundM: number,
): Pt[] | null {
  if (
    entry.maxLon < qMinLon ||
    entry.minLon > qMaxLon ||
    entry.maxLat < qMinLat ||
    entry.minLat > qMaxLat
  ) {
    return null;
  }

  const ring = entry.ring;
  const n = ring.length;
  if (n < 3) return null;

  let touchesBox = false;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const pi = ring[i]!;
    const pj = ring[j]!;
    const xi = pi[0];
    const yi = pi[1];
    const xj = pj[0];
    const yj = pj[1];

    const segMinX = xi < xj ? xi : xj;
    const segMaxX = xi > xj ? xi : xj;
    const segMinY = yi < yj ? yi : yj;
    const segMaxY = yi > yj ? yi : yj;
    if (segMaxX >= qMinLon && segMinX <= qMaxLon && segMaxY >= qMinLat && segMinY <= qMaxLat) {
      touchesBox = true;
      break;
    }

    const intersect = yi > originLat !== yj > originLat && originLon < ((xj - xi) * (originLat - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }

  if (!touchesBox) {
    if (!inside) return null;
    return [
      [-clipBoundM, -clipBoundM],
      [clipBoundM, -clipBoundM],
      [clipBoundM, clipBoundM],
      [-clipBoundM, clipBoundM],
    ];
  }

  const proj = projectPolyRingToMetersFast(
    collapseRunsOutsideBox(ring, qMinLon, qMaxLon, qMinLat, qMaxLat),
    originLon,
    originLat,
    mPerDegLon,
    mPerDegLat,
  );
  const clipped = clipRingToSquareBox(proj, clipBoundM);
  return clipped.length >= 3 ? clipped : null;
}

function pointInRingWithBbox(x: number, y: number, item: MeterRingWithBbox): boolean {
  const [minX, minY, maxX, maxY] = item.bbox;
  if (x < minX || x > maxX || y < minY || y > maxY) return false;
  return pointInPoly(x, y, item.ring);
}

/** A ring's edges filed under the horizontal bands they pass through (edge `i` runs from vertex `i - 1` to vertex `i`). */
interface RingBands {
  minY: number;
  bandsPerMeter: number;
  lastBand: number;
  /** Band `b` holds `edges[start[b] .. start[b + 1])`. */
  start: Int32Array;
  edges: Int32Array;
}

/** Bands for a long ring, or null for one short enough to test edge by edge (or with no usable height). */
function buildRingBands(item: MeterRingWithBbox): RingBands | null {
  const ring = item.ring;
  const n = ring.length;
  if (n < 24) return null;
  const minY = item.bbox[1];
  const span = item.bbox[3] - minY;
  if (!(span > 0) || !Number.isFinite(span)) return null;
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(ring[i]![0]) || !Number.isFinite(ring[i]![1])) return null;
  }
  const bandCount = Math.min(256, n >> 1);
  const lastBand = bandCount - 1;
  const bandsPerMeter = bandCount / span;
  const bandOf = (y: number): number => Math.max(0, Math.min(lastBand, Math.floor((y - minY) * bandsPerMeter)));
  const start = new Int32Array(bandCount + 1);
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const yi = ring[i]![1];
    const yj = ring[j]![1];
    const lo = bandOf(yi < yj ? yi : yj);
    const hi = bandOf(yi < yj ? yj : yi);
    for (let b = lo; b <= hi; b++) start[b + 1]!++;
  }
  for (let b = 0; b < bandCount; b++) start[b + 1]! += start[b]!;
  const edges = new Int32Array(start[bandCount]!);
  const fill = start.slice(0, bandCount);
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const yi = ring[i]![1];
    const yj = ring[j]![1];
    const lo = bandOf(yi < yj ? yi : yj);
    const hi = bandOf(yi < yj ? yj : yi);
    for (let b = lo; b <= hi; b++) edges[fill[b]!++] = i;
  }
  return { minY, bandsPerMeter, lastBand, start, edges };
}

/**
 * `pointInRingWithBbox` for a ring with bands: the same crossing test edge for edge, run only on the
 * edges filed under the point's band. An edge counts only when the point's height lies within the
 * edge's own, and every such edge is in that band, so the crossings counted are the same ones.
 */
function pointInBandedRing(x: number, y: number, item: MeterRingWithBbox, bands: RingBands): boolean {
  const [minX, minY, maxX, maxY] = item.bbox;
  if (x < minX || x > maxX || y < minY || y > maxY) return false;
  const ring = item.ring;
  const n = ring.length;
  let band = Math.floor((y - bands.minY) * bands.bandsPerMeter);
  if (band > bands.lastBand) band = bands.lastBand;
  const edges = bands.edges;
  let inside = false;
  for (let k = bands.start[band]!, end = bands.start[band + 1]!; k < end; k++) {
    const i = edges[k]!;
    const pi = ring[i]!;
    const pj = ring[i === 0 ? n - 1 : i - 1]!;
    const xi = pi[0];
    const yi = pi[1];
    const xj = pj[0];
    const yj = pj[1];
    const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function clipSegmentToBox(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  bound: number,
): [Pt, Pt] | null {
  const dx = bx - ax;
  const dy = by - ay;
  let t0 = 0;
  let t1 = 1;
  const check = (p: number, q: number): boolean => {
    if (Math.abs(p) < 1e-12) return q >= 0;
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
    return true;
  };
  if (
    !check(-dx, ax + bound) ||
    !check(dx, bound - ax) ||
    !check(-dy, ay + bound) ||
    !check(dy, bound - ay)
  ) {
    return null;
  }
  return [
    [ax + t0 * dx, ay + t0 * dy],
    [ax + t1 * dx, ay + t1 * dy],
  ];
}

function clipCoordsToLocalRuns(
  coords: Float32Array,
  originLon: number,
  originLat: number,
  mPerDegLon: number,
  mPerDegLat: number,
  boundM: number,
): Pt[][] {
  const runs: Pt[][] = [];
  const count = coords.length >>> 1;
  if (count < 2) return runs;

  let cur: Pt[] = [];
  for (let i = 0; i < count - 1; i++) {
    const ax = (coords[i * 2]! - originLon) * mPerDegLon;
    const ay = (coords[i * 2 + 1]! - originLat) * mPerDegLat;
    const bx = (coords[(i + 1) * 2]! - originLon) * mPerDegLon;
    const by = (coords[(i + 1) * 2 + 1]! - originLat) * mPerDegLat;
    if (
      Math.max(ax, bx) < -boundM ||
      Math.min(ax, bx) > boundM ||
      Math.max(ay, by) < -boundM ||
      Math.min(ay, by) > boundM
    ) {
      if (cur.length >= 2) runs.push(cur);
      cur = [];
      continue;
    }
    const seg = clipSegmentToBox(ax, ay, bx, by, boundM);
    if (!seg) {
      if (cur.length >= 2) runs.push(cur);
      cur = [];
      continue;
    }
    const [p0, p1] = seg;
    if (cur.length === 0) {
      cur.push(p0, p1);
    } else {
      const prev = cur[cur.length - 1]!;
      if (Math.hypot(prev[0] - p0[0], prev[1] - p0[1]) < 0.5) {
        if (Math.hypot(prev[0] - p1[0], prev[1] - p1[1]) >= 0.25) cur.push(p1);
      } else {
        if (cur.length >= 2) runs.push(cur);
        cur = [p0, p1];
      }
    }
  }
  if (cur.length >= 2) runs.push(cur);
  return runs;
}

function computeRiverHalfWidthM(discharge: number): number {
  const q = Math.max(0.05, discharge);
  return Math.max(8, Math.min(80, (14 + 14 * Math.pow(q, 0.42)) * 0.5));
}

function extractRouteBearing(
  coords: Float32Array,
  fromStart: boolean,
  originLon: number,
  originLat: number,
  radiusMeters: number,
  minDistM: number,
): number | null {
  const count = coords.length >>> 1;
  if (count < 2) return null;

  const readPt = (idx: number): Pt =>
    lonLatToLocalMeters(originLon, originLat, coords[idx * 2]!, coords[idx * 2 + 1]!, radiusMeters);

  const p0 = readPt(fromStart ? 0 : count - 1);
  for (let step = 1; step < count; step++) {
    const idx = fromStart ? step : count - 1 - step;
    const p = readPt(idx);
    const dx = p[0] - p0[0];
    const dy = p[1] - p0[1];
    const d = Math.hypot(dx, dy);
    if (d >= minDistM || step === count - 1) {
      if (d > 1e-3) return Math.atan2(dy, dx);
    }
  }
  return null;
}

/** The station proper (tracks, platforms, building, forecourt; not a freight branch) as a rectangle along its axis, local metres. */
function stationOutline(lay: StationLayout): Array<[number, number]> {
  let s0 = Infinity;
  let s1 = -Infinity;
  let c0 = Infinity;
  let c1 = -Infinity;
  for (const [ax, ay, bx, by, r] of lay.coreSegs) {
    for (const [x, y] of [[ax, ay], [bx, by]] as const) {
      const sv = (x - lay.hub[0]) * lay.u[0] + (y - lay.hub[1]) * lay.u[1];
      const cv = (x - lay.hub[0]) * lay.l[0] + (y - lay.hub[1]) * lay.l[1];
      s0 = Math.min(s0, sv - r);
      s1 = Math.max(s1, sv + r);
      c0 = Math.min(c0, cv - r);
      c1 = Math.max(c1, cv + r);
    }
  }
  const at = (sv: number, cv: number): [number, number] => [lay.hub[0] + lay.u[0] * sv + lay.l[0] * cv, lay.hub[1] + lay.u[1] * sv + lay.l[1] * cv];
  return [at(s0, c0), at(s1, c0), at(s1, c1), at(s0, c1)];
}

export function buildCitySiteContext(state: WorldState, settlement: Settlement): CitySiteContext {
  const { meta, cells } = state;
  const radiusM = meta.planetRadiusMeters;

  const culture = state.cultures.find((c) => c.id === settlement.cultureId);
  const style: ArchitecturalStyle =
    settlement.architecture?.primaryStyle ?? culture?.architecturalStyle ?? 'medieval-european';
  const styleIndex = Math.max(0, ARCHITECTURAL_STYLES.indexOf(style));
  const styleSpec = getArchitecturalStyleSpec(style);
  const palimpsest = resolveCityPalimpsest(state, settlement, style);
  const scaleBand = resolveSettlementScaleBand(settlement.population, settlement.administrativeTier);
  const biome: Biome =
    settlement.cellId < cells.biomeId.length
      ? (BIOMES[cells.biomeId[settlement.cellId]!] ?? 'temperate-deciduous-forest')
      : 'temperate-deciduous-forest';

  const rawMult = styleSpec.tileAnchor.footprintScaleMultiplier;
  // Calibrate city physical span (~3,200 people/km^2 pre-industrial density) while honoring cultural multiplier
  const scaleMult = 1.65 * rawMult;
  let envelope: Pt[] = [];
  if (settlement.boundaryPolygon.length >= 3) {
    for (const [lon, lat] of settlement.boundaryPolygon) {
      const [dx, dy] = lonLatToLocalMeters(settlement.lon, settlement.lat, lon, lat, radiusM);
      envelope.push([dx * scaleMult, dy * scaleMult]);
    }
    envelope = ensureClosedUniqueRing(envelope, 100) ?? [];
  }

  if (envelope.length < 3) {
    const fallbackR =
      Math.max(160, Math.sqrt(((Math.max(500, settlement.population) / 3_200) * 1_000_000) / Math.PI)) *
      rawMult;
    envelope = [];
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2;
      envelope.push([Math.cos(a) * fallbackR, Math.sin(a) * fallbackR]);
    }
  }

  let sumR = 0;
  let maxR = 0;
  for (const [x, y] of envelope) {
    const r = Math.hypot(x, y);
    sumR += r;
    if (r > maxR) maxR = r;
  }
  const unclampedR = Math.max(120, sumR / envelope.length);
  // Pre-industrial metropolises grow denser rather than sprawling to modern car-suburb radii
  // (compress normalized human radius before cultural footprintScaleMultiplier so cyclopean/burrow ratios stay exact)
  const normR = unclampedR / Math.max(0.25, rawMult);
  let targetR = unclampedR;
  if (normR > 1_600) {
    const compressedNormR = Math.min(2_800, 1_600 + (normR - 1_600) * 0.45);
    targetR = compressedNormR * rawMult;
    const compScale = targetR / unclampedR;
    envelope = envelope.map(([x, y]) => [x * compScale, y * compScale]);
    maxR *= compScale;
  }
  if (maxR > 7_000) {
    const clampScale = 7_000 / maxR;
    envelope = envelope.map(([x, y]) => [x * clampScale, y * clampScale]);
    maxR = 7_000;
  }
  let baseRadiusM = Math.min(7_000, targetR);
  let maxExtentM = Math.min(7_400, Math.max(baseRadiusM * 1.35, maxR * 1.15));

  // Nearby landmass & lake polygons clipped cleanly to local city box (wider search for harbors)
  const waterIdx = getWorldWaterIndex(state);
  const hasHarbor = settlement.physicalForm.terrainFeatures.includes('harbor');
  const clipBoundM = Math.min(7_600, hasHarbor ? Math.max(maxExtentM + 600, 3_800) : maxExtentM + 400);
  const cosLat = Math.max(1e-5, Math.cos(degToRad(settlement.lat)));
  const mPerDegLat = degToRad(1) * radiusM;
  const mPerDegLon = mPerDegLat * cosLat;
  const dLat = radToDeg(clipBoundM / radiusM);
  const dLon = radToDeg(clipBoundM / (radiusM * cosLat));
  const qMinLon = settlement.lon - dLon;
  const qMaxLon = settlement.lon + dLon;
  const qMinLat = settlement.lat - dLat;
  const qMaxLat = settlement.lat + dLat;

  const landmassRings: MeterRingWithBbox[] = [];
  for (const entry of waterIdx.landmass) {
    const clipped = clipWorldRingToLocalBox(
      entry,
      settlement.lon,
      settlement.lat,
      qMinLon,
      qMaxLon,
      qMinLat,
      qMaxLat,
      mPerDegLon,
      mPerDegLat,
      clipBoundM,
    );
    if (clipped) {
      const bbox = ringBbox(clipped);
      if (bboxOverlapsRange(bbox, clipBoundM - 50)) {
        landmassRings.push({ bbox, ring: clipped });
      }
    }
  }

  const lakeRings: MeterRingWithBbox[] = [];
  for (const entry of waterIdx.lakes) {
    const clipped = clipWorldRingToLocalBox(
      entry,
      settlement.lon,
      settlement.lat,
      qMinLon,
      qMaxLon,
      qMinLat,
      qMaxLat,
      mPerDegLon,
      mPerDegLat,
      clipBoundM,
    );
    if (clipped) {
      const bbox = ringBbox(clipped);
      if (bboxOverlapsRange(bbox, clipBoundM - 50)) {
        lakeRings.push({ bbox, ring: clipped });
      }
    }
  }

  // Sample a 3-point local elevation plane via core's smoothGroundElevation
  const probe = Math.max(40, baseRadiusM * 0.45);
  const e0 = groundElevationAt(state, settlement.lon, settlement.lat);
  const [lonE, latE] = localMetersToLonLat(settlement.lon, settlement.lat, probe, 0, radiusM);
  const [lonN, latN] = localMetersToLonLat(settlement.lon, settlement.lat, 0, probe, radiusM);
  const eX = groundElevationAt(state, lonE, latE);
  const eY = groundElevationAt(state, lonN, latN);
  const dEdx = (eX - e0) / probe;
  const dEdy = (eY - e0) / probe;
  const sampleElevation = (x: number, y: number): number => e0 + dEdx * x + dEdy * y;

  const gxElev = (eX - e0) * 2;
  const gyElev = (eY - e0) * 2;
  const uphillAngleRad = Math.hypot(gxElev, gyElev) > 0.05 ? Math.atan2(gyElev, gxElev) : Math.PI * 0.35;
  const contourAngleRad = uphillAngleRad + Math.PI * 0.5;

  const hasLandmassPolys = state.landmassPolygons.length > 0;
  const fullBoxDryLand =
    hasLandmassPolys &&
    landmassRings.length === 1 &&
    landmassRings[0]!.ring.length === 4 &&
    lakeRings.length === 0 &&
    landmassRings[0]!.ring.every(
      ([rx, ry]) => Math.abs(Math.abs(rx) - clipBoundM) < 0.5 && Math.abs(Math.abs(ry) - clipBoundM) < 0.5,
    );

  const landmassBands: Array<RingBands | null> = landmassRings.map(buildRingBands);
  const lakeBands: Array<RingBands | null> = lakeRings.map(buildRingBands);
  const inRing = (x: number, y: number, item: MeterRingWithBbox, bands: RingBands | null): boolean =>
    bands ? pointInBandedRing(x, y, item, bands) : pointInRingWithBbox(x, y, item);
  const isInOceanOrLake = (x: number, y: number): boolean => {
    if (fullBoxDryLand) return false;
    if (hasLandmassPolys) {
      let insideCount = 0;
      for (let i = 0; i < landmassRings.length; i++) {
        if (inRing(x, y, landmassRings[i]!, landmassBands[i]!)) insideCount++;
      }
      if (insideCount % 2 === 0) return true;
    } else if (sampleElevation(x, y) < 0) {
      return true;
    }
    for (let i = 0; i < lakeRings.length; i++) {
      if (inRing(x, y, lakeRings[i]!, lakeBands[i]!)) return true;
    }
    return false;
  };

  // Extract local rivers via exact Liang-Barsky segment clipping so long river reaches never disappear
  const localRiverRuns: LocalRiverRun[] = [];
  const riverLimit = clipBoundM;
  for (const r of waterIdx.rivers) {
    if (r.maxLon < qMinLon || r.minLon > qMaxLon || r.maxLat < qMinLat || r.minLat > qMaxLat) {
      continue;
    }
    const runs = clipCoordsToLocalRuns(
      r.coords,
      settlement.lon,
      settlement.lat,
      mPerDegLon,
      mPerDegLat,
      riverLimit,
    );
    if (runs.length === 0) continue;
    let maxQ = 0.6;
    const count = r.coords.length >>> 1;
    for (let i = 0; i < count; i++) {
      const rx = (r.coords[i * 2]! - settlement.lon) * mPerDegLon;
      const ry = (r.coords[i * 2 + 1]! - settlement.lat) * mPerDegLat;
      if (Math.abs(rx) <= riverLimit * 1.8 && Math.abs(ry) <= riverLimit * 1.8) {
        const q = r.discharge[i] ?? 0.6;
        if (q > maxQ) maxQ = q;
      }
    }
    const halfWidthM = computeRiverHalfWidthM(maxQ);
    const metaRiver = state.rivers.find((rv) => rv.coordinates === r.coords);
    for (const pts of runs) {
      localRiverRuns.push({
        riverId: metaRiver?.id ?? 0,
        name: metaRiver?.name ?? 'River',
        pts,
        halfWidthM,
        discharge: maxQ,
        bbox: ringBbox(pts),
      });
    }
  }
  const localRivers: Pt[][] = localRiverRuns.map((run) => run.pts);
  const allDry = fullBoxDryLand && localRiverRuns.length === 0;

  const isInRiver = (x: number, y: number, extraMarginM: number = 0): boolean => {
    for (let i = 0; i < localRiverRuns.length; i++) {
      const run = localRiverRuns[i]!;
      const reach = run.halfWidthM + extraMarginM;
      const [bMinX, bMinY, bMaxX, bMaxY] = run.bbox;
      if (x < bMinX - reach || x > bMaxX + reach || y < bMinY - reach || y > bMaxY + reach) continue;
      const reachSq = reach * reach;
      const pts = run.pts;
      for (let j = 0; j < pts.length - 1; j++) {
        const a = pts[j]!;
        const b = pts[j + 1]!;
        // Off the segment's box by more than the reach: not within it.
        if ((x < a[0] - reach && x < b[0] - reach) || (x > a[0] + reach && x > b[0] + reach)) continue;
        if ((y < a[1] - reach && y < b[1] - reach) || (y > a[1] + reach && y > b[1] + reach)) continue;
        if (distPointToSegmentSq(x, y, a[0], a[1], b[0], b[1]) <= reachSq) return true;
      }
    }
    return false;
  };
  /** Whether a box (local metres) comes within `extraMarginM` of any river's box: if not, no point in it is in a river. */
  const boxNearRiver = (minX: number, minY: number, maxX: number, maxY: number, extraMarginM: number): boolean => {
    for (let i = 0; i < localRiverRuns.length; i++) {
      const run = localRiverRuns[i]!;
      const reach = run.halfWidthM + extraMarginM;
      const [bMinX, bMinY, bMaxX, bMaxY] = run.bbox;
      if (maxX >= bMinX - reach && minX <= bMaxX + reach && maxY >= bMinY - reach && minY <= bMaxY + reach) return true;
    }
    return false;
  };

  const isInWater = (x: number, y: number, extraMarginM: number = 0): boolean =>
    isInOceanOrLake(x, y) || isInRiver(x, y, extraMarginM);
  const isDry = (x: number, y: number, extraMarginM: number = 0): boolean =>
    !isInWater(x, y, extraMarginM);

  // Extract closest real ocean/lake shoreline arc & extend harbor boundaries to touch the water
  const isOnBoxEdge = (a: Pt, b: Pt): boolean =>
    (Math.abs(a[0]) >= clipBoundM - 1 &&
      Math.abs(b[0]) >= clipBoundM - 1 &&
      a[0] * b[0] > 0) ||
    (Math.abs(a[1]) >= clipBoundM - 1 &&
      Math.abs(b[1]) >= clipBoundM - 1 &&
      a[1] * b[1] > 0);

  let bestShore: {
    ring: Pt[];
    edgeIdx: number;
    anchor: Pt;
    distSq: number;
    isOcean: boolean;
  } | null = null;
  const shoreSearchR = hasHarbor ? Math.min(clipBoundM - 40, 3_600) : Math.min(clipBoundM - 40, baseRadiusM * 1.45);
  const shoreSearchRSq = shoreSearchR * shoreSearchR;

  const scanShoreRings = (rings: MeterRingWithBbox[], isOcean: boolean, riverMouthClearM: number): void => {
    for (const item of rings) {
      const ring = item.ring;
      const n = ring.length;
      for (let i = 0; i < n; i++) {
        const a = ring[i]!;
        const b = ring[(i + 1) % n]!;
        if (isOnBoxEdge(a, b)) continue;
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const l2 = dx * dx + dy * dy;
        if (l2 < 1e-4) continue;
        const uClosest = Math.max(0, Math.min(1, (-a[0] * dx - a[1] * dy) / l2));
        const nearX = a[0] + uClosest * dx;
        const nearY = a[1] + uClosest * dy;
        if (nearX * nearX + nearY * nearY > shoreSearchRSq * 1.44) continue;

        if (riverMouthClearM <= 0 || localRiverRuns.length === 0) {
          const dSq = nearX * nearX + nearY * nearY;
          if (dSq <= shoreSearchRSq && (!bestShore || dSq < bestShore.distSq)) {
            bestShore = { ring, edgeIdx: i, anchor: [nearX, nearY], distSq: dSq, isOcean };
          }
          continue;
        }
        // Sample along shoreline edge so long coastal segments flanking a river mouth are found cleanly
        const edgeLen = Math.sqrt(l2);
        const samples = Math.max(2, Math.min(20, Math.ceil(edgeLen / 55)));
        for (let s = 0; s <= samples; s++) {
          const t = s / samples;
          const cxPt = a[0] + t * dx;
          const cyPt = a[1] + t * dy;
          const dSq = cxPt * cxPt + cyPt * cyPt;
          if (dSq > shoreSearchRSq) continue;
          if (bestShore && dSq >= bestShore.distSq) continue;
          if (isInRiver(cxPt, cyPt, riverMouthClearM)) continue;
          bestShore = { ring, edgeIdx: i, anchor: [cxPt, cyPt], distSq: dSq, isOcean };
        }
      }
    }
  };
  if (!fullBoxDryLand) {
    // Keep ocean/lake port docks & breakwaters clear of river mouths (relaxing only if no open coast exists)
    const mouthClears = localRiverRuns.length > 0 ? [220, 120, 48, 0] : [0];
    for (const clearM of mouthClears) {
      scanShoreRings(landmassRings, true, clearM);
      scanShoreRings(lakeRings, false, clearM);
      if (bestShore !== null) break;
    }
  }

  let harborWaterfront: HarborWaterfront | null = null;
  if (bestShore !== null) {
    const foundShore: {
      ring: Pt[];
      edgeIdx: number;
      anchor: Pt;
      distSq: number;
      isOcean: boolean;
    } = bestShore;
    const { ring, edgeIdx, anchor, isOcean } = foundShore;
    const n = ring.length;
    const maxArcR = Math.max(480, baseRadiusM * 0.85);
    const backPts: Pt[] = [];
    for (let step = 0; step >= -5; step--) {
      const idx = (edgeIdx + step + n) % n;
      const p = ring[idx]!;
      const prev = ring[(idx - 1 + n) % n]!;
      if (Math.hypot(p[0] - anchor[0], p[1] - anchor[1]) > maxArcR) break;
      if (localRiverRuns.length > 0 && isInRiver(p[0], p[1], 18)) break;
      backPts.push([p[0], p[1]]);
      if (isOnBoxEdge(prev, p) && backPts.length >= 1) break;
    }
    backPts.reverse();
    const fwdPts: Pt[] = [];
    for (let step = 1; step <= 6; step++) {
      const idx = (edgeIdx + step + n) % n;
      const p = ring[idx]!;
      const next = ring[(idx + 1) % n]!;
      if (Math.hypot(p[0] - anchor[0], p[1] - anchor[1]) > maxArcR) break;
      if (localRiverRuns.length > 0 && isInRiver(p[0], p[1], 18)) break;
      fwdPts.push([p[0], p[1]]);
      if (step < 6 && isOnBoxEdge(p, next) && fwdPts.length >= 1) break;
    }
    const arc: Pt[] = [...backPts, ...fwdPts];
    const edgeA = ring[edgeIdx]!;
    const edgeB = ring[(edgeIdx + 1) % n]!;
    const edx = edgeB[0] - edgeA[0];
    const edy = edgeB[1] - edgeA[1];
    const elen = Math.hypot(edx, edy) || 1;
    let nx = -edy / elen;
    let ny = edx / elen;
    // Verify normal points from dry land directly into ocean/lake water
    const testPos = isInOceanOrLake(anchor[0] + nx * 18, anchor[1] + ny * 18);
    const testNeg = isInOceanOrLake(anchor[0] - nx * 18, anchor[1] - ny * 18);
    if (!testPos && testNeg) {
      nx = -nx;
      ny = -ny;
    } else if (testPos === testNeg) {
      const farPos = isInOceanOrLake(anchor[0] + nx * 48, anchor[1] + ny * 48);
      const farNeg = isInOceanOrLake(anchor[0] - nx * 48, anchor[1] - ny * 48);
      if (!farPos && farNeg) {
        nx = -nx;
        ny = -ny;
      }
    }
    // Pull anchor 4m inland from raw coast polygon edge so docks straddle shoreline naturally
    const cleanAnchor: Pt = isInOceanOrLake(anchor[0] - nx * 6, anchor[1] - ny * 6)
      ? [anchor[0], anchor[1]]
      : [anchor[0] - nx * 4, anchor[1] - ny * 4];
    harborWaterfront = {
      isOcean,
      shoreArc: arc.length >= 2 ? arc : [edgeA, edgeB],
      anchorPoint: cleanAnchor,
      waterNormal: [nx, ny],
      tangentAngleRad: Math.atan2(-nx, ny),
    };

    // Harbor settlements extend their urban perimeter cleanly out to the oceanfront!
    const anchorDist = Math.hypot(anchor[0], anchor[1]);
    if (hasHarbor && anchorDist > 80 && !isInOceanOrLake(0, 0)) {
      const aUx = anchor[0] / anchorDist;
      const aUy = anchor[1] / anchorDist;
      const targetReach = Math.min(7_000, anchorDist + 140);
      envelope = envelope.map(([vx, vy]) => {
        const vr = Math.hypot(vx, vy) || 1;
        const dot = (vx / vr) * aUx + (vy / vr) * aUy;
        if (dot <= 0.28 || vr >= targetReach) return [vx, vy];
        const blend = (dot - 0.28) / 0.72;
        const newR = vr + (targetReach - vr) * blend;
        return [(vx / vr) * newR, (vy / vr) * newR];
      });
      let sR = 0;
      let mR = 0;
      for (const [x, y] of envelope) {
        const r = Math.hypot(x, y);
        sR += r;
        if (r > mR) mR = r;
      }
      baseRadiusM = Math.min(7_000, Math.max(120, sR / envelope.length));
      maxExtentM = Math.min(7_400, Math.max(baseRadiusM * 1.35, mR * 1.15));
    }
  } else if (
    (hasHarbor || settlement.physicalForm.terrainFeatures.includes('river-crossing')) &&
    localRiverRuns.length > 0
  ) {
    // River port / wharf along nearest navigable river bank
    let bestRiv: { run: LocalRiverRun; pt: Pt; ux: number; uy: number; dSq: number } | null = null;
    for (const run of localRiverRuns) {
      for (let i = 0; i < run.pts.length - 1; i++) {
        const a = run.pts[i]!;
        const b = run.pts[i + 1]!;
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const l2 = dx * dx + dy * dy;
        if (l2 < 1e-4) continue;
        const u = Math.max(0, Math.min(1, (-a[0] * dx - a[1] * dy) / l2));
        const px = a[0] + u * dx;
        const py = a[1] + u * dy;
        const dSq = px * px + py * py;
        if (!bestRiv || dSq < bestRiv.dSq) {
          const l = Math.sqrt(l2);
          bestRiv = { run, pt: [px, py], ux: dx / l, uy: dy / l, dSq };
        }
      }
    }
    if (bestRiv) {
      const { run, pt, ux, uy } = bestRiv;
      // Pick the riverbank closest to settlement center (fallback: left normal)
      let dryNx = -uy;
      let dryNy = ux;
      if (pt[0] * dryNx + pt[1] * dryNy > 0) {
        dryNx = -dryNx;
        dryNy = -dryNy;
      }
      const bankX = pt[0] + dryNx * run.halfWidthM;
      const bankY = pt[1] + dryNy * run.halfWidthM;
      const waterNx = -dryNx;
      const waterNy = -dryNy;
      harborWaterfront = {
        isOcean: false,
        shoreArc: [
          [bankX - ux * 80, bankY - uy * 80],
          [bankX, bankY],
          [bankX + ux * 80, bankY + uy * 80],
        ],
        anchorPoint: [bankX, bankY],
        waterNormal: [waterNx, waterNy],
        tangentAngleRad: Math.atan2(-waterNx, waterNy),
      };
    }
  }

  const [envMinX, envMinY, envMaxX, envMaxY] = ringBbox(envelope);

  // Extract incoming regional land roads, rail corridors, airship & teleportation bearings
  const incomingRoads: LocalRoadCorridor[] = [];
  const railCorridors: LocalRailCorridor[] = [];
  const landBearings: number[] = [];
  const railBearings: number[] = [];
  const waterBearings: number[] = [];
  const airshipBearings: number[] = [];
  const teleportBearings: number[] = [];
  const probeDist = Math.min(baseRadiusM * 0.4, 250);

  let hasRailEndpoint = false;
  const allRoutesForCity = state.ruralRoutes?.length
    ? [...state.routes, ...state.ruralRoutes]
    : state.routes;
  for (const route of allRoutesForCity) {
    const isFrom = route.fromSettlementId === settlement.id;
    const isTo = route.toSettlementId === settlement.id;
    const passesThrough =
      !isFrom &&
      !isTo &&
      route.cellPath != null &&
      route.cellPath.length > 0 &&
      route.cellPath.includes(settlement.cellId);
    if (!isFrom && !isTo && !passesThrough) continue;
    if (route.medium === 'rail' && (isFrom || isTo)) hasRailEndpoint = true;

    if (route.medium === 'sea' || route.medium === 'river') {
      if (isFrom || isTo) {
        const b = extractRouteBearing(
          route.coordinates,
          isFrom,
          settlement.lon,
          settlement.lat,
          radiusM,
          probeDist,
        );
        if (b !== null) waterBearings.push(b);
      }
      continue;
    }

    if (route.medium === 'airship') {
      if (isFrom || isTo) {
        const b = extractRouteBearing(
          route.coordinates,
          isFrom,
          settlement.lon,
          settlement.lat,
          radiusM,
          probeDist,
        );
        if (b !== null) airshipBearings.push(b);
      }
      continue;
    }

    if (route.medium === 'teleportation') {
      if (isFrom || isTo) {
        const b = extractRouteBearing(
          route.coordinates,
          isFrom,
          settlement.lon,
          settlement.lat,
          radiusM,
          probeDist,
        );
        if (b !== null) teleportBearings.push(b);
      }
      continue;
    }

    if (route.medium !== 'land' && route.medium !== 'rail') continue;

    const runs = clipCoordsToLocalRuns(
      route.coordinates,
      settlement.lon,
      settlement.lat,
      mPerDegLon,
      mPerDegLat,
      clipBoundM,
    );
    if (runs.length === 0) continue;

    // Pick run passing closest to settlement center (0, 0)
    let bestRun = runs[0]!;
    let bestRunDist = Infinity;
    for (const run of runs) {
      for (let i = 0; i < run.length - 1; i++) {
        const dSq = distPointToSegmentSq(0, 0, run[i]![0], run[i]![1], run[i + 1]![0], run[i + 1]![1]);
        if (dSq < bestRunDist) {
          bestRunDist = dSq;
          bestRun = run;
        }
      }
    }

    if (route.medium === 'land') {
      let entryAng: number | null =
        isFrom || isTo
          ? extractRouteBearing(
              route.coordinates,
              isFrom,
              settlement.lon,
              settlement.lat,
              radiusM,
              probeDist,
            )
          : null;
      if (entryAng === null && bestRun.length >= 2) {
        const endPt =
          Math.hypot(bestRun[0]![0], bestRun[0]![1]) >=
          Math.hypot(bestRun[bestRun.length - 1]![0], bestRun[bestRun.length - 1]![1])
            ? bestRun[0]!
            : bestRun[bestRun.length - 1]!;
        entryAng = Math.atan2(endPt[1], endPt[0]);
      }
      if (entryAng !== null) {
        landBearings.push(entryAng);
        const surf: 'paved-road' | 'unpaved-road' | 'trail' =
          route.surface === 'paved-road' || route.surface === 'unpaved-road' || route.surface === 'trail'
            ? route.surface
            : 'paved-road';
        const widthM = surf === 'paved-road' ? 12 : surf === 'unpaved-road' ? 7.5 : 4.5;
        incomingRoads.push({
          routeId: route.id,
          pts: bestRun,
          surface: surf,
          widthM,
          entryAngleRad: entryAng,
        });
      }
    } else {
      // Rail corridor: compute tangent at closest segment + exit angles
      const exitAngles: number[] = [];
      if (isFrom || isTo) {
        const b = extractRouteBearing(
          route.coordinates,
          isFrom,
          settlement.lon,
          settlement.lat,
          radiusM,
          probeDist,
        );
        if (b !== null) {
          exitAngles.push(b);
          railBearings.push(b);
        }
      } else {
        const pFirst = bestRun[0]!;
        const pLast = bestRun[bestRun.length - 1]!;
        if (Math.hypot(pFirst[0], pFirst[1]) > 40) {
          const a0 = Math.atan2(pFirst[1], pFirst[0]);
          exitAngles.push(a0);
          railBearings.push(a0);
        }
        if (Math.hypot(pLast[0], pLast[1]) > 40) {
          const a1 = Math.atan2(pLast[1], pLast[0]);
          exitAngles.push(a1);
          railBearings.push(a1);
        }
      }

      let tangentAngleRad = exitAngles[0] ?? 0;
      let segMinSq = Infinity;
      for (let i = 0; i < bestRun.length - 1; i++) {
        const a = bestRun[i]!;
        const b = bestRun[i + 1]!;
        const dSq = distPointToSegmentSq(0, 0, a[0], a[1], b[0], b[1]);
        if (dSq < segMinSq) {
          segMinSq = dSq;
          tangentAngleRad = Math.atan2(b[1] - a[1], b[0] - a[0]);
        }
      }
      railCorridors.push({
        routeId: route.id,
        pts: bestRun,
        tangentAngleRad,
        entryAngles: exitAngles,
      });
    }
  }

  // Classify rail station topology:
  // - 'central': multi-line junction (>= 3 angularly distinct rail branches OR >= 2 calling railServices)
  // - 'through': single line passing through (2 angularly distinct exits >= 50 deg apart)
  // - 'terminus': single-branch stub terminus
  const distinctRailBranches: number[] = [];
  for (const b of railBearings) {
    const matched = distinctRailBranches.some(
      (u) => Math.abs(Math.atan2(Math.sin(b - u), Math.cos(b - u))) < 0.45,
    );
    if (!matched) distinctRailBranches.push(b);
  }
  const railBranchCount = distinctRailBranches.length;
  // Passenger lines calling here (goods services run over the same track).
  const railServiceCount = (state.railServices ?? []).filter((sv) =>
    sv.kind !== 'goods' && sv.stationIds.includes(settlement.id),
  ).length;

  let hasThroughAnglePair = false;
  for (let i = 0; i < railBearings.length && !hasThroughAnglePair; i++) {
    for (let j = i + 1; j < railBearings.length; j++) {
      const diff = Math.abs(
        Math.atan2(
          Math.sin(railBearings[i]! - railBearings[j]!),
          Math.cos(railBearings[i]! - railBearings[j]!),
        ),
      );
      if (diff >= 0.85) {
        hasThroughAnglePair = true;
        break;
      }
    }
  }

  let railStationMode: RailStationMode = 'none';
  if (
    hasRailEndpoint ||
    settlement.institutions.some((inst) => inst.kind === 'rail-station')
  ) {
    if (railBranchCount >= 3 || railServiceCount >= 2) {
      railStationMode = 'central';
    } else if (hasThroughAnglePair) {
      railStationMode = 'through';
    } else {
      railStationMode = 'terminus';
    }
  }

  // Shoreline points & aggregate water bearing (check ocean/lakes & river banks cleanly)
  const shorelinePoints: Pt[] = [];
  let wxSum = 0;
  let wySum = 0;
  let wCount = 0;
  if (harborWaterfront) {
    for (const pt of harborWaterfront.shoreArc) shorelinePoints.push(pt);
    wxSum += harborWaterfront.waterNormal[0] * 3;
    wySum += harborWaterfront.waterNormal[1] * 3;
    wCount += 3;
  }
  if (!fullBoxDryLand) {
    for (let k = 0; k < 24; k++) {
      const a = (k / 24) * Math.PI * 2;
      const ux = Math.cos(a);
      const uy = Math.sin(a);
      for (let frac = 0.2; frac <= 1.2; frac += 0.2) {
        const px = ux * baseRadiusM * frac;
        const py = uy * baseRadiusM * frac;
        if (isInOceanOrLake(px, py)) {
          const sx = ux * baseRadiusM * Math.max(0.05, frac - 0.1);
          const sy = uy * baseRadiusM * Math.max(0.05, frac - 0.1);
          shorelinePoints.push([sx, sy]);
          wxSum += ux;
          wySum += uy;
          wCount++;
          break;
        }
      }
    }
  }
  const waterBearingRad =
    wCount > 0 && Math.hypot(wxSum, wySum) > 0.1
      ? Math.atan2(wySum, wxSum)
      : harborWaterfront
        ? Math.atan2(harborWaterfront.waterNormal[1], harborWaterfront.waterNormal[0])
        : null;

  // Build dryEnvelope by pulling ocean/lake water vertices radially inward (never collapsing across internal rivers)
  let dryEnvelope: Pt[];
  if (fullBoxDryLand) {
    dryEnvelope = envelope.map((p) => [p[0], p[1]]);
  } else {
    dryEnvelope = envelope.map(([vx, vy]) => {
      if (!isInOceanOrLake(vx, vy)) return [vx, vy];
      let lo = 0.05;
      let hi = 1.0;
      for (let step = 0; step < 10; step++) {
        const mid = (lo + hi) * 0.5;
        if (isInOceanOrLake(vx * mid, vy * mid)) hi = mid;
        else lo = mid;
      }
      return [vx * lo, vy * lo];
    });
  }

  // Ensure central plaza sits on dry land (shift onto riverbank when settlement center sits directly on a river vertex)
  let center: Pt = [0, 0];
  if (isInOceanOrLake(0, 0)) {
    const dc = polygonCentroid(dryEnvelope);
    if (!isInWater(dc[0], dc[1])) {
      center = dc;
    } else if (waterBearingRad !== null) {
      const landAngle = waterBearingRad + Math.PI;
      for (const d of [0.18, 0.35, 0.55, 0.75]) {
        const cx = Math.cos(landAngle) * baseRadiusM * d;
        const cy = Math.sin(landAngle) * baseRadiusM * d;
        if (!isInWater(cx, cy)) {
          center = [cx, cy];
          break;
        }
      }
    }
  } else if (isInRiver(0, 0, 24)) {
    // Shift civic center cleanly onto solid dry riverbank so the central plaza & intersections never sit in the river
    let bestSegA: Pt | null = null;
    let bestSegB: Pt | null = null;
    let bestHalfW = 24;
    let bestDSq = Infinity;
    for (const run of localRiverRuns) {
      for (let i = 0; i < run.pts.length - 1; i++) {
        const a = run.pts[i]!;
        const b = run.pts[i + 1]!;
        const dSq = distPointToSegmentSq(0, 0, a[0], a[1], b[0], b[1]);
        if (dSq < bestDSq) {
          bestDSq = dSq;
          bestSegA = a;
          bestSegB = b;
          bestHalfW = run.halfWidthM;
        }
      }
    }
    if (bestSegA && bestSegB) {
      const dx = bestSegB[0] - bestSegA[0];
      const dy = bestSegB[1] - bestSegA[1];
      const l = Math.hypot(dx, dy) || 1;
      const shift = bestHalfW + Math.max(70, Math.min(145, baseRadiusM * 0.08));
      const c1: Pt = [(-dy / l) * shift, (dx / l) * shift];
      const c2: Pt = [(dy / l) * shift, (-dx / l) * shift];
      if (!isInWater(c1[0], c1[1], 20)) center = c1;
      else if (!isInWater(c2[0], c2[1], 20)) center = c2;
      else if (!isInWater(c1[0], c1[1], 8)) center = c1;
      else if (!isInWater(c2[0], c2[1], 8)) center = c2;
    }
  }

  // O(1) inscribed-circle fast-path for `isInsideEnvelope` centered on finalized `center`
  let envSafeRSq = 0;
  if (envelope.length >= 3 && pointInPoly(center[0], center[1], envelope)) {
    let minD2 = Infinity;
    for (let i = 0, n = envelope.length, j = n - 1; i < n; j = i++) {
      const a = envelope[j]!;
      const b = envelope[i]!;
      const d2 = distPointToSegmentSq(center[0], center[1], a[0], a[1], b[0], b[1]);
      if (d2 < minD2) minD2 = d2;
    }
    envSafeRSq = minD2 * 0.98;
  }
  const isInsideEnvelope = (x: number, y: number): boolean => {
    const dx = x - center[0];
    const dy = y - center[1];
    if (dx * dx + dy * dy <= envSafeRSq) return true;
    return x >= envMinX && x <= envMaxX && y >= envMinY && y <= envMaxY && pointInPoly(x, y, envelope);
  };

  const streetAxisStyle = palimpsest.streetStyle();
  const streetAxisSpec = palimpsest.streetStyleSpec();
  let primaryAxisRad = contourAngleRad;
  if (streetAxisSpec.tileAnchor.snapAxesToIncomingRoutes && landBearings.length > 0) {
    primaryAxisRad = landBearings[0]!;
  } else if (
    streetAxisStyle === 'east-asian' ||
    streetAxisStyle === 'mississippian' ||
    streetAxisStyle === 'central-mexican'
  ) {
    primaryAxisRad = 0; // cardinal / astronomical axis
  } else if (
    harborWaterfront &&
    (streetAxisStyle === 'norse-scandinavian' || streetAxisStyle === 'polynesian')
  ) {
    primaryAxisRad =
      Math.atan2(harborWaterfront.waterNormal[1], harborWaterfront.waterNormal[0]) + Math.PI * 0.5;
  } else if (
    waterBearingRad !== null &&
    (streetAxisStyle === 'norse-scandinavian' || streetAxisStyle === 'polynesian')
  ) {
    primaryAxisRad = waterBearingRad + Math.PI * 0.5;
  }

  // Exact circle-crossing gate entries right at the city wall / outer ring
  const isRectGridStyle =
    streetAxisSpec.streetPattern === 'orthogonal-grid' ||
    streetAxisSpec.streetPattern === 'cardinal-ward-grid';
  const handOffFrac = isRectGridStyle ? 0.85 : 0.78;
  const roadHandOffRadiusM = Math.max(120, Math.min(baseRadiusM * handOffFrac, baseRadiusM - 16));
  const roadGateEntries: RoadGateEntry[] = [];
  const pushGateEntry = (entry: RoadGateEntry): void => {
    if (
      roadGateEntries.some(
        (g) => Math.hypot(g.pos[0] - entry.pos[0], g.pos[1] - entry.pos[1]) < Math.max(28, roadHandOffRadiusM * 0.08),
      )
    ) {
      return;
    }
    roadGateEntries.push(entry);
  };
  for (const road of incomingRoads) {
    let foundOnCircle = false;
    const pts = road.pts;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i]!;
      const b = pts[i + 1]!;
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const A = dx * dx + dy * dy;
      if (A < 1e-8) continue;
      const B = 2 * (a[0] * dx + a[1] * dy);
      const C = a[0] * a[0] + a[1] * a[1] - roadHandOffRadiusM * roadHandOffRadiusM;
      const disc = B * B - 4 * A * C;
      if (disc < 0) continue;
      const sqrtD = Math.sqrt(disc);
      for (const t of [(-B - sqrtD) / (2 * A), (-B + sqrtD) / (2 * A)]) {
        if (t >= -1e-6 && t <= 1 + 1e-6) {
          const tc = Math.max(0, Math.min(1, t));
          const gx = a[0] + tc * dx;
          const gy = a[1] + tc * dy;
          foundOnCircle = true;
          pushGateEntry({
            routeId: road.routeId,
            pos: [gx, gy],
            angleRad: Math.atan2(gy, gx),
            widthM: road.widthM,
            surface: road.surface,
          });
        }
      }
    }
    if (!foundOnCircle) {
      const gx = Math.cos(road.entryAngleRad) * roadHandOffRadiusM;
      const gy = Math.sin(road.entryAngleRad) * roadHandOffRadiusM;
      pushGateEntry({
        routeId: road.routeId,
        pos: [gx, gy],
        angleRad: road.entryAngleRad,
        widthM: road.widthM,
        surface: road.surface,
      });
    }
  }

  // Compute distinct, dry, non-singularity physical transit hubs (harbor, rail, skyport, teleportation)
  const usedHubPositions: Pt[] = [];
  let harborHubMeters: Pt | null = null;
  let harborDeflectRadiusM = 0;
  if (harborWaterfront) {
    const approachDist = harborWaterfront.isOcean ? 62 : 16;
    const hx = harborWaterfront.anchorPoint[0] + harborWaterfront.waterNormal[0] * approachDist;
    const hy = harborWaterfront.anchorPoint[1] + harborWaterfront.waterNormal[1] * approachDist;
    harborHubMeters = [hx, hy];
    harborDeflectRadiusM = Math.min(9_200, Math.max(baseRadiusM * 1.30, Math.hypot(hx, hy) * 2.45));
    usedHubPositions.push([harborWaterfront.anchorPoint[0], harborWaterfront.anchorPoint[1]]);
  }

  const isInsideDry = (x: number, y: number): boolean =>
    dryEnvelope.length >= 3 ? pointInPoly(x, y, dryEnvelope) : isInsideEnvelope(x, y);

  const avgAngle = (angles: ReadonlyArray<number>, fallback: number): number => {
    if (angles.length === 0) return fallback;
    let sx = 0;
    let sy = 0;
    for (const a of angles) {
      sx += Math.cos(a);
      sy += Math.sin(a);
    }
    return Math.hypot(sx, sy) > 1e-4 ? Math.atan2(sy, sx) : angles[0]!;
  };

  // The station's rail node: where its stretches of track end (the first rail route naming it, as
  // tiles/src/city-tile.ts finds it). The overworld line is bent about it onto the hub, so the hub
  // sits near it where it can.
  let railNode: Pt | null = null;
  for (const route of state.routes) {
    if (route.medium !== 'rail') continue;
    const c = route.coordinates;
    if (c.length < 4) continue;
    let lon: number | null = null;
    let lat: number | null = null;
    if (route.fromSettlementId === settlement.id) {
      lon = c[0]!;
      lat = c[1]!;
    } else if (route.toSettlementId === settlement.id) {
      lon = c[c.length - 2]!;
      lat = c[c.length - 1]!;
    }
    if (lon === null || lat === null) continue;
    railNode = [(lon - settlement.lon) * mPerDegLon, (lat - settlement.lat) * mPerDegLat];
    break;
  }

  let railHubMeters: Pt | null = null;
  let railHubAngleRad = railCorridors[0]?.tangentAngleRad ?? railBearings[0] ?? primaryAxisRad + Math.PI * 0.25;
  let railSideNormal: Pt = [-Math.sin(railHubAngleRad), Math.cos(railHubAngleRad)];
  let railDeflectRadiusM = 0;
  let stationLayout: StationLayout | null = null;
  const hasRailHub = railStationMode !== 'none';
  const railIsThrough = railStationMode === 'through' || railStationMode === 'central';
  const isCentralStation = railStationMode === 'central';

  if (hasRailHub) {
    const corridor = railCorridors[0];
    if (railIsThrough && (corridor || distinctRailBranches.length >= 2)) {
      // Align through/central station axis with the straightest pair of opposing branches
      let tang = corridor?.tangentAngleRad ?? railHubAngleRad;
      if (distinctRailBranches.length >= 2) {
        let maxPairDiff = -1;
        let bestA = distinctRailBranches[0]!;
        let bestB = distinctRailBranches[1]!;
        for (let i = 0; i < distinctRailBranches.length; i++) {
          for (let j = i + 1; j < distinctRailBranches.length; j++) {
            const diff = Math.abs(
              Math.atan2(
                Math.sin(distinctRailBranches[i]! - distinctRailBranches[j]!),
                Math.cos(distinctRailBranches[i]! - distinctRailBranches[j]!),
              ),
            );
            if (diff > maxPairDiff) {
              maxPairDiff = diff;
              bestA = distinctRailBranches[i]!;
              bestB = distinctRailBranches[j]!;
            }
          }
        }
        const cxDiff = Math.cos(bestA) - Math.cos(bestB);
        const cyDiff = Math.sin(bestA) - Math.sin(bestB);
        if (Math.hypot(cxDiff, cyDiff) > 1e-4) {
          tang = Math.atan2(cyDiff, cxDiff);
        }
      }
      const ux = Math.cos(tang);
      const uy = Math.sin(tang);
      const nx = -uy;
      const ny = ux;
      const bypassD = isCentralStation
        ? Math.max(Math.min(135, baseRadiusM * 0.42), Math.min(baseRadiusM * 0.34, 680))
        : Math.max(Math.min(120, baseRadiusM * 0.40), Math.min(baseRadiusM * 0.36, 720));
      const dryClearPrimary = isCentralStation ? 36 : 24;
      let bestCand: Pt | null = null;
      let bestScore = -Infinity;
      if (railNode) {
        // Nearest dry spot to the rail node, across or along the axis, off the town's centre.
        const minFromCenter = Math.min(baseRadiusM * 0.3, 220);
        let bestD = Infinity;
        for (const across of [0, 30, -30, 60, -60, 100, -100, 150, -150, 220, -220, 300, -300, 420, -420]) {
          for (const along of [0, 60, -60, 120, -120]) {
            const px = railNode[0] + nx * across + ux * along;
            const py = railNode[1] + ny * across + uy * along;
            const dd = Math.hypot(across, along);
            if (dd >= bestD) continue;
            if (Math.hypot(px - center[0], py - center[1]) < minFromCenter) continue;
            if (!isDry(px, py, dryClearPrimary) || !isInsideDry(px, py)) continue;
            bestD = dd;
            bestCand = [px, py];
          }
        }
      }
      for (const dryClear of bestCand ? [] : isCentralStation ? [dryClearPrimary, 24] : [dryClearPrimary]) {
        for (const mult of [1.0, 0.78, 1.22, 0.56]) {
          for (const side of [1, -1]) {
            for (const along of [0, 75, -75]) {
              const px = center[0] + nx * bypassD * mult * side + ux * along;
              const py = center[1] + ny * bypassD * mult * side + uy * along;
              if (!isDry(px, py, dryClear) || !isInsideDry(px, py)) continue;
              // Prefer dry open quarter well-separated from harbor & center
              const dHarbor = harborWaterfront
                ? Math.hypot(px - harborWaterfront.anchorPoint[0], py - harborWaterfront.anchorPoint[1])
                : 500;
              const score = Math.min(dHarbor, 900) - Math.abs(mult - 1.0) * 400 - Math.abs(along) * 0.4;
              if (score > bestScore) {
                bestScore = score;
                bestCand = [px, py];
              }
            }
          }
          if (bestCand) break;
        }
        if (bestCand) break;
      }
      if (!bestCand) {
        for (const side of [1, -1]) {
          const px = center[0] + nx * bypassD * 0.5 * side;
          const py = center[1] + ny * bypassD * 0.5 * side;
          if (isDry(px, py, 10)) {
            bestCand = [px, py];
            break;
          }
        }
      }
      railHubMeters = bestCand ?? [center[0] + nx * Math.min(140, baseRadiusM * 0.28), center[1] + ny * Math.min(140, baseRadiusM * 0.28)];
      railHubAngleRad = tang;
    } else {
      // Terminus station: sit cleanly along the arriving rail quarter (~0.46 R), never piercing to (0, 0)
      const termD = Math.max(130, Math.min(baseRadiusM * 0.46, 920));
      let bestPt: Pt | null = null;
      let bestScore = Infinity;
      let bestAng = railBearings[0] ?? primaryAxisRad + Math.PI * 0.25;
      // The track's own direction where the station sits (the terminus axis runs along the line).
      let bestTangent: number | null = null;
      if (corridor && corridor.pts.length >= 2) {
        const pts = corridor.pts;
        for (let i = 0; i < pts.length - 1; i++) {
          const a = pts[i]!;
          const b = pts[i + 1]!;
          const segLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
          const steps = Math.max(1, Math.ceil(segLen / 24));
          for (let s = 0; s <= steps; s++) {
            const t = s / steps;
            const px = a[0] + (b[0] - a[0]) * t;
            const py = a[1] + (b[1] - a[1]) * t;
            if (!isDry(px, py, 18) || !isInsideDry(px, py)) continue;
            const dC = Math.hypot(px - center[0], py - center[1]);
            if (dC < Math.min(85, baseRadiusM * 0.20) || dC > baseRadiusM * 0.78) continue;
            // Buffers near the rail node where the line ends, else at the usual distance out.
            const sc = railNode ? Math.abs(Math.hypot(px - railNode[0], py - railNode[1]) - 45) : Math.abs(dC - termD);
            if (sc < bestScore) {
              bestScore = sc;
              bestPt = [px, py];
              bestAng = Math.atan2(py - center[1], px - center[0]);
              bestTangent = Math.atan2(b[1] - a[1], b[0] - a[0]);
            }
          }
        }
      }
      if (!bestPt) {
        const baseA = railBearings[0] ?? primaryAxisRad + Math.PI * 0.25;
        for (const dAng of [0, 0.35, -0.35, 0.7, -0.7, 1.2, -1.2]) {
          const a = baseA + dAng;
          const px = center[0] + Math.cos(a) * termD;
          const py = center[1] + Math.sin(a) * termD;
          if (isDry(px, py, 16) && isInsideDry(px, py)) {
            bestPt = [px, py];
            bestAng = a;
            break;
          }
        }
      }
      railHubMeters = bestPt ?? [
        center[0] + Math.cos(bestAng) * Math.min(termD, baseRadiusM * 0.42),
        center[1] + Math.sin(bestAng) * Math.min(termD, baseRadiusM * 0.42),
      ];
      // Axis along the line, pointing from where the line comes in (the a end, the throat) towards
      // the buffer stops.
      const inBearing = railBearings[0] ?? bestAng;
      let axis = bestTangent ?? inBearing + Math.PI;
      if (Math.cos(axis - inBearing) > 0) axis += Math.PI;
      railHubAngleRad = Math.atan2(Math.sin(axis), Math.cos(axis));
    }

    // Orient station headhouse side normal toward the city center (flip if water blocks that side)
    const rux = Math.cos(railHubAngleRad);
    const ruy = Math.sin(railHubAngleRad);
    let snx = -ruy;
    let sny = rux;
    const toCenterDot = (center[0] - railHubMeters[0]) * snx + (center[1] - railHubMeters[1]) * sny;
    if (toCenterDot < 0) {
      snx = -snx;
      sny = -sny;
    }
    const sideProbeDist = isCentralStation ? 44 : 26;
    if (isInWater(railHubMeters[0] + snx * sideProbeDist, railHubMeters[1] + sny * sideProbeDist)) {
      snx = -snx;
      sny = -sny;
    }
    railSideNormal = [snx, sny];
    const approaches: StationApproach[] = [];
    for (const corr of railCorridors) {
      for (const a of corr.entryAngles) approaches.push({ routeId: corr.routeId, bearingRad: a });
    }
    const railRouteEnds = new Map<number, readonly [number, number]>();
    for (const r of state.routes) if (r.medium === 'rail') railRouteEnds.set(r.id, [r.fromSettlementId, r.toSettlementId]);
    // Water within a margin: rivers by distance (plus the bank clearance), sea and lakes at the point
    // (callers sample densely; the station's whole outline is checked once laid out, below) ...
    const isSea = isInOceanOrLake;
    const isWaterNear = (x: number, y: number, m: number): boolean =>
      isInRiver(x, y, m + STATION_BANK_CLEARANCE_M) || isSea(x, y);
    // ... or at four points round it too, for single points standing for an area.
    const isWaterAround = (x: number, y: number, m: number): boolean =>
      isWaterNear(x, y, m) || isSea(x + m, y) || isSea(x - m, y) || isSea(x, y + m) || isSea(x, y - m);
    // Keep the station (throats, yard, building, branch) off the town's central plaza.
    const plazaKeepR = Math.max(16, Math.min(84, baseRadiusM * 0.16)) * 1.3 + 20;
    // Where a dock branch's depot may stand (plan rule 9d): at the quays, on their side of any water
    // (owner 2026-11-26: a dock branch goes to the quays; a depot across a river from them would have
    // its goods carted over a bridge). Back from the quays, beside the harbour building first, then
    // along the rest of the quays; each kept only where it is dry and the straight line from it to the
    // quays' edge crosses no water (river, sea or lake). Found only when a plan asks for a dock branch.
    let quayTargets: Pt[] | null = null;
    const depotTargetsAtQuays = (): Pt[] => {
      if (quayTargets) return quayTargets;
      const depotTargets: Pt[] = (quayTargets = []);
      if (!harborWaterfront) return depotTargets;
      const [ax, ay] = harborWaterfront.anchorPoint;
      const [wnx, wny] = harborWaterfront.waterNormal;
      // The quays' edge: just inland of the harbour anchor.
      const qx = ax - wnx * 12;
      const qy = ay - wny * 12;
      const onQuaySide = (px: number, py: number): boolean => {
        const n = Math.max(1, Math.ceil(Math.hypot(px - qx, py - qy) / 10));
        for (let k = 0; k < n; k++) {
          const x = px + ((qx - px) * k) / n;
          const y = py + ((qy - py) * k) / n;
          if (isInRiver(x, y, 0) || isSea(x, y)) return false;
        }
        return true;
      };
      const keep = (px: number, py: number): void => {
        if (!isWaterAround(px, py, 12) && onQuaySide(px, py)) depotTargets.push([px, py]);
      };
      for (const back of [50, 95, 150]) {
        for (const off of [130, -130, 230, -230, 330, -330, 0]) keep(ax - wnx * back - wny * off, ay - wny * back + wnx * off);
      }
      // Then along the rest of the quays (the shore the harbour faces): six points spread along it.
      const arc = harborWaterfront.shoreArc;
      for (let i = 0, step = Math.max(1, Math.floor(arc.length / 6)); i < arc.length; i += step) {
        keep(arc[i]![0] - wnx * 60, arc[i]![1] - wny * 60);
      }
      return depotTargets;
    };
    const capacities = railStretchCapacities(state);
    const mainLineServiceIds = railMainLineServiceIds(state);
    const layoutAt = (hub: Pt, plain = false): StationLayout => layoutStation({
      plain,
      settlement,
      railServices: state.railServices ?? [],
      routeEnds: (id) => railRouteEnds.get(id),
      approaches,
      hub,
      axisRad: railHubAngleRad,
      townNormal: railSideNormal,
      terminus: !railIsThrough,
      goodsTarget: harborWaterfront ? harborWaterfront.anchorPoint : null,
      depotTargets: depotTargetsAtQuays,
      // The commercial side: towards the town centre from the station.
      commercialTarget: [hub[0] + (center[0] - hub[0]) * 0.6, hub[1] + (center[1] - hub[1]) * 0.6],
      isWet: (x, y, m) => {
        if (isInWater(x, y, m)) return true;
        // Keep the yard off the regional roads coming into town.
        for (const road of incomingRoads) {
          const reach = road.widthM * 0.5 + m + 4;
          for (let i = 0; i < road.pts.length - 1; i++) {
            const a = road.pts[i]!;
            const b = road.pts[i + 1]!;
            if (distPointToSegmentSq(x, y, a[0], a[1], b[0], b[1]) < reach * reach) return true;
          }
        }
        return false;
      },
      isWater: isWaterNear,
      isOpenWater: isSea,
      keepClear: (x, y, m) => Math.hypot(x - center[0], y - center[1]) < plazaKeepR + m,
      stretchCapacity: (id) => capacities.get(id),
      mainLineServiceIds,
    });
    // Site the station on dry land (owner 2026-11-25: no station track, platform, yard, branch,
    // building or forecourt in a river, lake or the sea; the line may bridge water on the open line
    // beyond the throats, never inside them) and off the plaza. Moving the hub moves the layout
    // rigidly, so positions are tested by moving the first layout's outline: along the line first
    // (the overworld line is bent onto the axis there), then across it, nearest first. The station is
    // laid out again at the first clear position and checked whole (a new hub can move the yard or
    // the branch); a few such tries, then the original position is kept and the station reported.
    const hub0: Pt = [railHubMeters[0], railHubMeters[1]];
    const first = layoutAt(hub0);
    // The station proper as the first site lays it, less its exchange sidings and engine turntable,
    // and without an end moved out for them (each site lays its own where it has room, so they are
    // tested at each site, below).
    const firstPlain = layoutAt(hub0, true);
    const firstExchange = new Set(firstPlain.exchangeSegs);
    const firstCore = firstPlain.coreSegs.filter((sg) => !firstExchange.has(sg));
    const outline = footprintOutlineSamples(firstCore, 8);
    let lastWet = 0;
    // Each sample set's box: where it is dry land all round and clear of every river's box, it is dry.
    const sampleBoxes = new WeakMap<Float64Array, readonly [number, number, number, number]>();
    const boxOf = (pts: Float64Array): readonly [number, number, number, number] => {
      let b = sampleBoxes.get(pts);
      if (!b) {
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        for (let i = 0; i < pts.length; i += 2) {
          const x = pts[i]!;
          const y = pts[i + 1]!;
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
        b = [minX, minY, maxX, maxY] as const;
        sampleBoxes.set(pts, b);
      }
      return b;
    };
    const wetAt = (ox: number, oy: number, pts: Float64Array): boolean => {
      const n = pts.length >> 1;
      if (n === 0) return false;
      const [minX, minY, maxX, maxY] = boxOf(pts);
      const riverNear = boxNearRiver(minX + ox, minY + oy, maxX + ox, maxY + oy, STATION_BANK_CLEARANCE_M);
      if (fullBoxDryLand && !riverNear) return false;
      // The river segments that come within reach of the samples' box: only those are tested.
      const segs: number[] = [];
      if (riverNear) {
        for (const run of localRiverRuns) {
          const reach = run.halfWidthM + STATION_BANK_CLEARANCE_M;
          const rp = run.pts;
          for (let j = 0; j + 1 < rp.length; j++) {
            const a = rp[j]!;
            const b = rp[j + 1]!;
            if (Math.min(a[0], b[0]) > maxX + ox + reach || Math.max(a[0], b[0]) < minX + ox - reach) continue;
            if (Math.min(a[1], b[1]) > maxY + oy + reach || Math.max(a[1], b[1]) < minY + oy - reach) continue;
            segs.push(a[0], a[1], b[0], b[1], reach * reach);
          }
        }
      }
      const inNearRiver = (x: number, y: number): boolean => {
        for (let j = 0; j < segs.length; j += 5) if (distPointToSegmentSq(x, y, segs[j]!, segs[j + 1]!, segs[j + 2]!, segs[j + 3]!) <= segs[j + 4]!) return true;
        return false;
      };
      const k0 = lastWet < n ? lastWet : 0;
      for (let k = 0; k < n; k++) {
        const i = (k0 + k) % n;
        const x = pts[i * 2]! + ox;
        const y = pts[i * 2 + 1]! + oy;
        if ((segs.length > 0 && inNearRiver(x, y)) || isSea(x, y)) {
          lastWet = i;
          return true;
        }
      }
      return false;
    };
    const plazaHit = (lay: StationLayout, ox: number, oy: number): boolean =>
      onStationFootprint(lay, center[0] - ox, center[1] - oy, plazaKeepR);
    // The whole footprint on dry land and off the plaza (the first layout's core was just tested in place).
    // A freight branch's river bridge (plan rule 9d) stands over water.
    const notBridged = (lay: StationLayout): typeof lay.footprintSegs => {
      if (lay.bridgeSegs.length === 0) return lay.footprintSegs;
      const bridged = new Set(lay.bridgeSegs);
      return lay.footprintSegs.filter((sg) => !bridged.has(sg));
    };
    const fullyClear = (lay: StationLayout): boolean => {
      if (lay.building === null || plazaHit(lay, 0, 0)) return false;
      return !wetAt(0, 0, footprintOutlineSamples(notBridged(lay), 8));
    };
    // Existing regional road corridors (city radial spokes from center to each external gate, regional
    // approaches outside the hand-off circle, and the main harbor avenue). Real railways sited stations
    // beside existing highways rather than dropping headhouses onto them or grazing them at shallow
    // angles. Tiered preference: clear of ALL incoming routes (including trails) first; if constrained,
    // clear of paved & unpaved roads (allowing a trail to yield); last resort, keep dry land & dock
    // branch invariants intact.
    interface SitingRoadSeg {
      a: Pt;
      b: Pt;
      pad: number;
      isTrail: boolean;
    }
    const sitingRoadSegs: SitingRoadSeg[] = [];
    // Add a 10 m frontage/curvature clearance beyond the carriageway half-width so stations never
    // graze slightly curved city radials (e.g. adaptive Greco-Roman or organic avenues).
    const roadClearMarginM = 10;
    for (const g of roadGateEntries) {
      sitingRoadSegs.push({
        a: center,
        b: g.pos,
        pad: Math.max(g.widthM, 9) * 0.5 + 1.5 + roadClearMarginM,
        isTrail: g.surface === 'trail',
      });
    }
    if (harborWaterfront) {
      sitingRoadSegs.push({
        a: center,
        b: harborWaterfront.anchorPoint,
        pad: 6.5 + roadClearMarginM,
        isTrail: false,
      });
    }
    const outerRoadMaxR = Math.max(baseRadiusM * 1.45, 1600);
    for (const road of incomingRoads) {
      const pad = road.widthM * 0.5 + 1.5 + roadClearMarginM;
      const isTrail = road.surface === 'trail';
      for (let i = 0; i + 1 < road.pts.length; i++) {
        const a = road.pts[i]!;
        const b = road.pts[i + 1]!;
        if (Math.min(Math.hypot(a[0], a[1]), Math.hypot(b[0], b[1])) > outerRoadMaxR) continue;
        sitingRoadSegs.push({ a, b, pad, isTrail });
      }
    }
    const cosMinRoadCrossing = Math.cos(Math.PI / 6); // 30°, matching street-networks.ts
    const maxRoadSpanM = 58; // margin under street-networks.ts maxStationCrossingM (65 m)
    const roadConflictAt = (lay: StationLayout, ox: number, oy: number, includeTrails: boolean): boolean => {
      const bb = lay.bbox;
      const tt = lay.turntable;
      const ttR = tt ? tt.diameterM * 0.5 : 0;
      for (let si = 0; si < sitingRoadSegs.length; si++) {
        const seg = sitingRoadSegs[si]!;
        if (seg.isTrail && !includeTrails) continue;
        const pad = seg.pad;
        const ax = seg.a[0] - ox;
        const ay = seg.a[1] - oy;
        const bx = seg.b[0] - ox;
        const by = seg.b[1] - oy;
        if (!segmentNearStation(lay, ax, ay, bx, by, pad)) continue;
        const dx = bx - ax;
        const dy = by - ay;
        const len = Math.hypot(dx, dy);
        if (len < 1e-6) {
          if (onStationFootprint(lay, ax, ay, pad, true)) return true;
          continue;
        }
        // Clip [0, 1] to padded station bbox so long corridors only sample near the station
        let t0 = 0;
        let t1 = 1;
        let ok = true;
        const xMin = bb[0] - pad;
        const xMax = bb[2] + pad;
        const yMin = bb[1] - pad;
        const yMax = bb[3] + pad;
        for (const [p, q] of [
          [-dx, ax - xMin],
          [dx, xMax - ax],
          [-dy, ay - yMin],
          [dy, yMax - ay],
        ] as const) {
          if (Math.abs(p) < 1e-12) {
            if (q < 0) {
              ok = false;
              break;
            }
          } else {
            const r = q / p;
            if (p < 0) t0 = Math.max(t0, r);
            else t1 = Math.min(t1, r);
          }
        }
        if (!ok || t0 > t1) continue;
        const cosAng = Math.abs((dx * lay.u[0] + dy * lay.u[1]) / len);
        const isShallow = cosAng > cosMinRoadCrossing;
        const subLen = (t1 - t0) * len;
        const steps = Math.max(1, Math.ceil(subLen / 5));
        const stepM = subLen / steps;
        let inFootprintM = 0;
        for (let k = 0; k <= steps; k++) {
          const t = t0 + ((t1 - t0) * k) / steps;
          const x = ax + dx * t;
          const y = ay + dy * t;
          if (onStationStreetBlock(lay, x, y, pad)) return true;
          if (tt && Math.hypot(x - tt.center[0], y - tt.center[1]) < ttR + pad) return true;
          if (onStationFootprint(lay, x, y, pad, true)) {
            if (isShallow) return true;
            if (t <= 1e-4 || t >= 1 - 1e-4) return true;
            inFootprintM += stepM;
            if (inFootprintM > maxRoadSpanM) return true;
          } else {
            inFootprintM = 0;
          }
        }
      }
      return false;
    };

    const rux2 = Math.cos(railHubAngleRad);
    const ruy2 = Math.sin(railHubAngleRad);
    const offsets: Array<[number, number, number]> = [];
    for (const along of [0, 30, -30, 60, -60, 100, -100, 150, -150, 220, -220, 300, -300, 400, -400, 520, -520, 680, -680, 850, -850]) {
      for (const acrossM of [0, 20, -20, 45, -45, 80, -80, 130, -130]) {
        // Strongly prefer sliding along the arriving track over bending sideways across it
        offsets.push([along, acrossM, Math.hypot(along, acrossM * 2.2)]);
      }
    }
    offsets.sort((p, q) => p[2] - q[2]);
    stationLayout = null;
    // A clear site whose plan's goods depot fell back to a yard (no dry branch reaches the quays from
    // there) is kept only if no other clear site within a few more tries lays the depot: the plan asks
    // for the dock branch, so a site that can carry it is preferred over the nearer one.
    let bestTier0: StationLayout | null = null;
    let bestTier1: StationLayout | null = null;
    let bestTier2: StationLayout | null = null;
    let fallbackSite: StationLayout | null = null;
    let tries = 0;
    let depotTries = 0;
    let roadTries = 0;
    const maxRoadShiftM = Math.max(260, baseRadiusM * 0.65);
    const maxRoadTries = 4;
    const siteComplete = (lay: StationLayout): boolean =>
      lay.goodsFallback === null && lay.turntableFallback === null && lay.exchangeFallback === null;
    for (const [along, acrossM, dist] of offsets) {
      const ox = rux2 * along - ruy2 * acrossM;
      const oy = ruy2 * along + rux2 * acrossM;
      if (plazaHit(first, ox, oy) || wetAt(ox, oy, outline)) continue;
      if (bestTier1 || bestTier2) {
        if (dist > maxRoadShiftM || roadTries >= maxRoadTries) break;
        if (bestTier1) {
          if (roadConflictAt(first, ox, oy, true)) continue;
        } else if (roadConflictAt(first, ox, oy, false)) {
          continue;
        }
      }
      const lay = along === 0 && acrossM === 0 ? first : layoutAt([hub0[0] + ox, hub0[1] + oy]);
      if (fullyClear(lay)) {
        if (siteComplete(lay)) {
          const clearPaved = !roadConflictAt(lay, 0, 0, false);
          const clearAll = clearPaved && !roadConflictAt(lay, 0, 0, true);
          if (clearAll) {
            bestTier0 = lay;
            break;
          }
          if (clearPaved && !bestTier1) bestTier1 = lay;
          if (!bestTier2) bestTier2 = lay;
          roadTries++;
          continue;
        }
        if (bestTier1 || bestTier2) {
          if (++roadTries >= maxRoadTries) break;
          continue;
        }
        if (
          !fallbackSite ||
          (lay.turntableFallback === null && fallbackSite.turntableFallback !== null) ||
          (!roadConflictAt(lay, 0, 0, true) && roadConflictAt(fallbackSite, 0, 0, true) && lay.turntableFallback === fallbackSite.turntableFallback)
        ) {
          fallbackSite = lay;
        }
        const maxFallbackTries = fallbackSite?.turntableFallback !== null ? 16 : 6;
        if (++depotTries >= maxFallbackTries) break;
        continue;
      }
      if (bestTier1 || bestTier2) {
        if (++roadTries >= maxRoadTries) break;
      } else if (fallbackSite) {
        const maxFallbackTries = fallbackSite.turntableFallback !== null ? 16 : 6;
        if (++depotTries >= maxFallbackTries) break;
      } else if (++tries >= 6) {
        break;
      }
    }
    stationLayout = bestTier0 ?? bestTier1 ?? bestTier2 ?? fallbackSite;
    if (stationLayout) {
      stationLayout.onDryLand = true;
    } else {
      // Nothing clear within reach: keep the first layout, moved off the plaza if it can be.
      stationLayout = first;
      for (const [along, acrossM] of offsets) {
        const ox = rux2 * along - ruy2 * acrossM;
        const oy = ruy2 * along + rux2 * acrossM;
        if (plazaHit(first, ox, oy)) continue;
        if (along !== 0 || acrossM !== 0) stationLayout = layoutAt([hub0[0] + ox, hub0[1] + oy]);
        break;
      }
      stationLayout.onDryLand = !wetAt(0, 0, footprintOutlineSamples(notBridged(stationLayout), 8));
    }
    stationLayout.movedM = Math.hypot(stationLayout.hub[0] - hub0[0], stationLayout.hub[1] - hub0[1]);
    railHubMeters = stationLayout.hub;
    railDeflectRadiusM = Math.min(
      9_200,
      Math.max(baseRadiusM * 1.25, Math.hypot(railHubMeters[0], railHubMeters[1]) * 2.45),
    );
    usedHubPositions.push(railHubMeters);
  }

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
      railHubMeters && railDeflectRadiusM > 0
        ? Math.min(260, railDeflectRadiusM * 0.28)
        : 0;
    const shouldDeflect =
      railHubMeters !== null &&
      railDeflectRadiusM > 0 &&
      minD2 <= visitThresh * visitThresh;

    const maxStep = shouldDeflect
      ? Math.max(24, Math.min(38, railDeflectRadiusM / 24))
      : 42;
    const cityKeepBound = baseRadiusM * 1.25;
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
    if (shouldDeflect && railHubMeters) {
      const hx = railHubMeters[0];
      const hy = railHubMeters[1];
      const deflectR = railDeflectRadiusM;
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
  const throatEnds = stationLayout?.throatEndsM ?? { a: 0, b: 0 };
  const stationThroat =
    stationLayout && railNode && railHubMeters && railDeflectRadiusM > 0 && (throatEnds.a > 0 || throatEnds.b > 0)
      ? (() => {
          const sx = railHubMeters[0] - railNode[0];
          const sy = railHubMeters[1] - railNode[1];
          const axisToA = stationLayout.axisRad + Math.PI;
          const lead = 60;
          const bend = Math.max(320, 1.5 * Math.max(throatEnds.a, throatEnds.b));
          return {
            cx: railNode[0],
            cy: railNode[1],
            sx,
            sy,
            bellR: Math.max(railDeflectRadiusM, 2.5 * Math.hypot(sx, sy)),
            hx: railHubMeters[0],
            hy: railHubMeters[1],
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
    const keep = baseRadiusM * 1.25;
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
      const innerR = Math.max(60, Math.min(baseRadiusM * 0.23, 260));
      const ax = center[0] + ux * innerR;
      const ay = center[1] + uy * innerR;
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
      const dist = Math.max(95, Math.min(baseRadiusM * frac, maxRadiusM));
      for (const off of angleOffsets) {
        const a = preferredAngle + off;
        const px = center[0] + Math.cos(a) * dist;
        const py = center[1] + Math.sin(a) * dist;
        if (!isDry(px, py, marginM) || !isInsideDry(px, py)) continue;
        if (usedHubPositions.some((u) => Math.hypot(u[0] - px, u[1] - py) < minClearanceM)) continue;
        if (!isClearOfMajorCorridors(px, py, 88)) continue;
        if (onStationFootprint(stationLayout, px, py, 60)) continue;
        return [px, py];
      }
    }
    // Secondary pass: relax road-corridor clearance slightly while keeping dry land & hub separation
    for (const frac of radiiFrac) {
      const dist = Math.max(95, Math.min(baseRadiusM * frac, maxRadiusM));
      for (const off of angleOffsets) {
        const a = preferredAngle + off;
        const px = center[0] + Math.cos(a) * dist;
        const py = center[1] + Math.sin(a) * dist;
        if (!isDry(px, py, Math.max(14, marginM * 0.65)) || !isInsideDry(px, py)) continue;
        if (usedHubPositions.some((u) => Math.hypot(u[0] - px, u[1] - py) < minClearanceM * 0.8)) continue;
        return [px, py];
      }
    }
    // Relaxed separation pass
    for (const frac of radiiFrac) {
      const dist = Math.max(80, Math.min(baseRadiusM * frac, maxRadiusM));
      for (const off of angleOffsets) {
        const a = preferredAngle + off;
        const px = center[0] + Math.cos(a) * dist;
        const py = center[1] + Math.sin(a) * dist;
        if (!isDry(px, py, 10) || !isInsideDry(px, py)) continue;
        return [px, py];
      }
    }
    const fallbackR = Math.min(baseRadiusM * 0.35, maxRadiusM);
    return [center[0] + Math.cos(preferredAngle) * fallbackR, center[1] + Math.sin(preferredAngle) * fallbackR];
  };

  let skyportHubMeters: Pt | null = null;
  let skyportDeflectRadiusM = 0;
  const hasAirshipHub =
    airshipBearings.length > 0 || settlement.institutions.some((inst) => inst.kind === 'skyport');
  if (hasAirshipHub) {
    const pref = avgAngle(airshipBearings, uphillAngleRad);
    skyportHubMeters = pickDistinctDryHub(
      pref,
      [0.50, 0.34, 0.65, 0.48],
      1_080,
      Math.max(160, Math.min(520, baseRadiusM * 0.26)),
      34,
    );
    skyportDeflectRadiusM = Math.min(
      9_200,
      Math.max(baseRadiusM * 1.25, Math.hypot(skyportHubMeters[0], skyportHubMeters[1]) * 2.45),
    );
    usedHubPositions.push(skyportHubMeters);
  }

  let teleportHubMeters: Pt | null = null;
  let teleportDeflectRadiusM = 0;
  const hasTeleportHub =
    teleportBearings.length > 0 ||
    settlement.institutions.some((inst) => inst.kind === 'teleportation-circle');
  if (hasTeleportHub) {
    const pref = avgAngle(teleportBearings, primaryAxisRad + Math.PI * 0.72);
    teleportHubMeters = pickDistinctDryHub(
      pref,
      [0.33, 0.50, 0.65, 0.28],
      840,
      Math.max(150, Math.min(480, baseRadiusM * 0.24)),
      34,
    );
    teleportDeflectRadiusM = Math.min(
      9_200,
      Math.max(baseRadiusM * 1.25, Math.hypot(teleportHubMeters[0], teleportHubMeters[1]) * 2.45),
    );
    usedHubPositions.push(teleportHubMeters);
  }

  const transitHubs: CityTransitHubs = {
    roadHandOffRadiusM,
    railHubMeters,
    railIsThrough,
    railDeflectRadiusM,
    // tiles/src/city-tile.ts: +axis points to the a end (the layout's own u points a→b).
    railAxisRad: stationLayout ? Math.atan2(-stationLayout.u[1], -stationLayout.u[0]) : 0,
    railThroatEndsM: stationLayout ? { ...stationLayout.throatEndsM } : { a: 0, b: 0 },
    railStationOutlineM: stationLayout ? stationOutline(stationLayout) : null,
    railServices: stationLayout
      ? {
          throatEndsM: { ...stationLayout.throatEndsM },
          routeEnds: { ...stationLayout.routeEnds },
          paths: stationLayout.servicePaths.map((p) => ({
            serviceId: p.serviceId,
            from: p.from,
            to: p.to,
            pts: p.pts,
            endWeights: p.endWeights,
            trackBand: p.trackBand,
            endBands: p.endBands,
            ...(stationLayout.freightTracks.includes(p.track) ? { freight: true } : {}),
          })),
        }
      : null,
    harborHubMeters,
    harborDeflectRadiusM,
    skyportHubMeters,
    skyportDeflectRadiusM,
    teleportHubMeters,
    teleportDeflectRadiusM,
  };

  return {
    state,
    settlement,
    style,
    styleIndex,
    styleSpec,
    palimpsest,
    scaleBand,
    biome,
    baseRadiusM,
    maxExtentM,
    envelope,
    dryEnvelope,
    center,
    landmassRings,
    lakeRings,
    localRivers,
    localRiverRuns,
    incomingRoads,
    roadGateEntries,
    railCorridors,
    deflectedRailCorridors,
    railStationMode,
    railBranchCount,
    railServiceCount,
    railHubAngleRad,
    railSideNormal,
    station: stationLayout,
    harborWaterfront,
    transitHubs,
    landBearings,
    railBearings,
    waterBearings,
    primaryAxisRad,
    waterBearingRad,
    shorelinePoints,
    uphillAngleRad,
    contourAngleRad,
    allDry,
    hasOceanOrLakeWater: !fullBoxDryLand,
    isInOceanOrLake,
    isInRiver,
    isInWater,
    isDry,
    isInsideEnvelope,
    sampleElevation,
  };
}
