// `MeterRingWithBbox`, `LonLatRingEntry`, `CachedWorldWaterIndex`, `worldWaterCache`, `indexLonLatRing`, `getWorldWaterIndex` and what goes with them.
import type { ArchitecturalStyleSpec } from '../../architectural-styles.js';
import type { Pt } from '../geom-helpers.js';
import type { CityPalimpsest } from '../palimpsest.js';
import type { StationLayout } from '../station-layout.js';
import type { ArchitecturalStyle, Biome, CityTransitHubs, Settlement, SettlementScaleBand, WorldState } from '@fantasy-maps/core';

export interface MeterRingWithBbox {
  bbox: [number, number, number, number];
  ring: Pt[];
}

export interface LonLatRingEntry {
  minLon: number;
  minLat: number;
  maxLon: number;
  maxLat: number;
  ring: ReadonlyArray<readonly [number, number]>;
}

export interface CachedWorldWaterIndex {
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

export function getWorldWaterIndex(state: WorldState): CachedWorldWaterIndex {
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

export function projectPolyRingToMetersFast(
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

export function bboxOverlapsRange(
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
export function collapseRunsOutsideBox(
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
