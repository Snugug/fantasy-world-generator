// `RoadSurface`, `halfEdgeRiseFallMeters`, `riseFallOn`, `halfEdgeGrade`, `gradeOn`, `switchbackFactor` and what goes with them.
import { getRouteSpatialCache, type PlanarRoadGraphState, roadEdgeKey, type RouteSpatialCache } from '../road-graph.js';
import { BIOMES, type WorldState } from '@fantasy-maps/core';

export type RoadSurface = 'trail' | 'unpaved-road' | 'paved-road';

/**
 * Absolute grade limit per buildable tier, in the mesh-scale ruggedness units of `halfEdgeGrade`:
 * above it an edge cannot be built at that tier however much traffic it would carry (a cliff is a
 * cliff). Measured on seed 2026 `continents` (dry, non-ice half-edges): p98 = 0.031 and
 * p99.5 = 0.052, so about 2% of edges are too steep to pave and well under 1% too steep for a cart road.
 * Below the limit steepness is a cost (`roadEffectiveKm`, `buildCost`), not a cutoff.
 */
export const MAX_GRADE = { 'unpaved-road': 0.05, 'paved-road': 0.03 } as const;

/**
 * Switchback grade per tier. A road gains height by switchbacks, so on grade g its length is
 * sqrt(1 + (g / SWITCHBACK_GRADE)^2) times the edge's: about 1.4x at the switchback grade, rising
 * almost linearly beyond it. A paved road keeps a gentler gradient than a cart track, so its
 * switchback grade is lower (cart 0.012 is about the p90 grade on seed 2026, paved 0.005 about p75). Calibrated so that one steep step barely moves the traffic at which a link is
 * paved (about 1.15x), while a link that is steep for half its length needs about 3x that traffic (test
 * 'rework B calibration').
 */
export const SWITCHBACK_GRADE = { 'unpaved-road': 0.012, 'paved-road': 0.005 } as const;

/**
 * Rise and fall: every metre a road climbs or descends counts as this many km of level road, in
 * build cost (earthworks, drainage, retaining) and in travel (haulage against gravity). Road and
 * railway location engineering has priced rise and fall since at least Wellington (1887); here one
 * metre is worth 80 m of level road, so a 600 m climb adds 48 km.
 */
export const RISE_AND_FALL_KM_PER_METER = 0.08;

/**
 * Yearly build + upkeep cost per km on flat, dry, open ground. Cart 550 since the roads rework (was
 * 330): with whole-link upgrades a cart road covers its whole link, and at 330 most links on the
 * island worlds became cart road.
 */
export const BUILD_COST_PER_KM = { 'unpaved-road': 550, 'paved-road': 1300 } as const;

/** Run clamp (metres) used by `halfEdgeGrade`. */
export const GRADE_MIN_RUN_METERS = 120;

export const GRADE_MAX_RUN_METERS = 38_000;

/** Trail grade factor: chosen so the p90 grade on seed 2026 (0.0113) costs about 3x flat ground. */
export const TRAIL_GRADE_FACTOR = 180;

/** Altitude below which trails pay nothing extra, and the metres over it that add one more 1x. */
export const TRAIL_ALTITUDE_FREE_METERS = 300;

export const TRAIL_ALTITUDE_SCALE_METERS = 1500;

/** Trail biome multipliers on the destination cell; any other biome is 1. */
export const TRAIL_BIOME_FACTOR = { ice: 60, alpine: 3, wetland: 1.6 } as const;

/**
 * Trail multiplier for entering a summit (peakClass 4) or sub-summit (peakClass 3) cell. Trails only,
 * on purpose: a trail over a local top is slow, scrambling up and down it, while a cart or paved road
 * has been graded through and pays its effective length (`roadEffectiveKm`). So upgrading looks more
 * worthwhile on these cells than elsewhere; that is intended, not a bug.
 */
export const TRAIL_SUMMIT_FACTOR = 20;

export const TRAIL_SUB_SUMMIT_FACTOR = 6;

/** Trail multiplier for fording into a river cell. */
export const TRAIL_FORD_FACTOR = 1.8;

/** Trail multiplier on an edge that already carries a road; also the lowest possible cost per metre. */
export const TRAIL_REUSE_FACTOR = 0.5;

/** Build terrain multipliers on the destination cell; any other biome is 1. */
export const BUILD_WETLAND_FACTOR = 1.3;

export const BUILD_FOREST_FACTOR = 1.1;

/** River crossing lump: BASE x BUILD_COST_PER_KM[tier] / REFERENCE_PER_KM x min(MAX_RATIO, flux / threshold). */
export const RIVER_CROSSING_BASE_COST = 20;

export const RIVER_CROSSING_REFERENCE_PER_KM = 400;

export const RIVER_CROSSING_MAX_FLUX_RATIO = 5;

/** A Delaunay edge joins the trail candidates when the Urquhart path between its ends is longer than this x direct. */
export const DELAUNAY_DETOUR_RATIO = 2;

const ICE_BIOME = BIOMES.indexOf('ice');

const ALPINE_BIOME = BIOMES.indexOf('alpine');

const WETLAND_BIOME = BIOMES.indexOf('wetland');

const FOREST_BIOMES = new Set<number>(
  BIOMES.flatMap((b, i) => (b.includes('forest') ? [i] : [])),
);

/**
 * Climb plus descent (metres) over a half-edge's effective crossing height: a plain slope gives its
 * rise, a ridge between two level cells counts both the climb and the descent.
 */
export function halfEdgeRiseFallMeters(state: WorldState, u: number, v: number, halfEdgeIndex: number): number {
  return riseFallOn(getRouteSpatialCache(state), u, v, halfEdgeIndex);
}

/** halfEdgeRiseFallMeters with the state's spatial cache already in hand. */
function riseFallOn(spatial: RouteSpatialCache, u: number, v: number, halfEdgeIndex: number): number {
  const eff = spatial.halfEdgeEffElev[halfEdgeIndex]!;
  const elevU = Math.max(0, spatial.cellVisualElev[u]!);
  const elevV = Math.max(0, spatial.cellVisualElev[v]!);
  return Math.max(0, eff - elevU) + Math.max(0, eff - elevV);
}

/**
 * Mesh-scale ruggedness of a half-edge: `halfEdgeRiseFallMeters` divided by the clamped run. A plain
 * slope gives rise/run; a ridge between two level cells counts both the climb and the descent.
 */
export function halfEdgeGrade(state: WorldState, u: number, v: number, halfEdgeIndex: number): number {
  return gradeOn(getRouteSpatialCache(state), u, v, halfEdgeIndex);
}

/** halfEdgeGrade with the state's spatial cache already in hand. */
function gradeOn(spatial: RouteSpatialCache, u: number, v: number, halfEdgeIndex: number): number {
  const run = Math.min(
    GRADE_MAX_RUN_METERS,
    Math.max(GRADE_MIN_RUN_METERS, spatial.halfEdgeDistMeters[halfEdgeIndex]!),
  );
  return riseFallOn(spatial, u, v, halfEdgeIndex) / run;
}

/** Switchback lengthening of a road at `tier` on `grade`: sqrt(1 + (grade / SWITCHBACK_GRADE)^2), 1 on the flat. */
export function switchbackFactor(grade: number, tier: 'unpaved-road' | 'paved-road'): number {
  const r = grade / SWITCHBACK_GRADE[tier];
  return Math.sqrt(1 + r * r);
}

/**
 * Effective length (km) of a road at `tier` along a half-edge: its length lengthened by switchbacks,
 * plus RISE_AND_FALL_KM_PER_METER for every metre of climb and descent. A road's travel cost per
 * tonne is this times its mode cost, and its build cost scales with it (`buildCost`), so both rise
 * with grade and lines prefer to go round high ground. Finite at any grade: a road that exists (a
 * pinned one, say) can always be travelled.
 */
export function roadEffectiveKm(
  state: WorldState,
  u: number,
  v: number,
  halfEdgeIndex: number,
  tier: 'unpaved-road' | 'paved-road',
): number {
  // Asked for at every step of the road searches: the spatial cache is looked up once.
  const spatial = getRouteSpatialCache(state);
  const km = spatial.halfEdgeDistMeters[halfEdgeIndex]! / 1000;
  const grade = gradeOn(spatial, u, v, halfEdgeIndex);
  return (
    km * switchbackFactor(grade, tier) +
    RISE_AND_FALL_KM_PER_METER * riseFallOn(spatial, u, v, halfEdgeIndex)
  );
}

/** True for a cell a new trail may enter only as a last resort: ice, or a summit (peakClass 4). */
export function isTrailForbiddenCell(state: WorldState, c: number): boolean {
  return state.cells.biomeId[c] === ICE_BIOME || getRouteSpatialCache(state).peakClass[c] === 4;
}

/**
 * Per-metre travel cost for a trail stepping from `u` into `v`. Never Infinity on dry land unless
 * `context.forbidIceAndSummits` is set, which forbids stepping into an ice or summit (peakClass 4)
 * cell other than the goal. `context.roadGraph` enables the reuse discount; `context.goalCell` is
 * exempt from the summit factor and from the ban.
 */
export function trailCostPerMeter(
  state: WorldState,
  u: number,
  v: number,
  halfEdgeIndex: number,
  riverThreshold: number,
  context: { roadGraph?: PlanarRoadGraphState; goalCell?: number; forbidIceAndSummits?: boolean } = {},
): number {
  const { cells } = state;
  const spatial = getRouteSpatialCache(state);
  if (
    context.forbidIceAndSummits &&
    v !== context.goalCell &&
    isTrailForbiddenCell(state, v)
  ) {
    return Infinity;
  }
  const grade = halfEdgeGrade(state, u, v, halfEdgeIndex);
  const effElev = spatial.halfEdgeEffElev[halfEdgeIndex]!;
  const biomeId = cells.biomeId[v]!;
  const biome =
    biomeId === ICE_BIOME
      ? TRAIL_BIOME_FACTOR.ice
      : biomeId === ALPINE_BIOME
        ? TRAIL_BIOME_FACTOR.alpine
        : biomeId === WETLAND_BIOME
          ? TRAIL_BIOME_FACTOR.wetland
          : 1;
  const peak = v === context.goalCell ? 0 : spatial.peakClass[v]!;
  const summit = peak === 4 ? TRAIL_SUMMIT_FACTOR : peak === 3 ? TRAIL_SUB_SUMMIT_FACTOR : 1;
  const ford = cells.runoffFlux[v]! > riverThreshold ? TRAIL_FORD_FACTOR : 1;
  const reuse = context.roadGraph?.edges.has(roadEdgeKey(u, v)) ? TRAIL_REUSE_FACTOR : 1;
  return (
    (1 + TRAIL_GRADE_FACTOR * grade) *
    (1 + Math.max(0, effElev - TRAIL_ALTITUDE_FREE_METERS) / TRAIL_ALTITUDE_SCALE_METERS) *
    biome *
    summit *
    ford *
    reuse
  );
}

/**
 * Yearly cost to build this edge at `tier`: `roadEffectiveKm` x BUILD_COST_PER_KM x the switchback
 * factor again (work on a side slope: cuttings, retaining, drainage) x terrain, plus a river
 * crossing lump. Infinity on ice or over MAX_GRADE[tier]. Who may build where is not decided here.
 */
export function buildCost(
  state: WorldState,
  u: number,
  v: number,
  halfEdgeIndex: number,
  tier: 'unpaved-road' | 'paved-road',
  riverThreshold: number,
): number {
  const { cells } = state;
  if (cells.biomeId[u] === ICE_BIOME || cells.biomeId[v] === ICE_BIOME) return Infinity;
  const grade = halfEdgeGrade(state, u, v, halfEdgeIndex);
  if (grade > MAX_GRADE[tier]) return Infinity;
  const biomeId = cells.biomeId[v]!;
  const terrain =
    biomeId === WETLAND_BIOME ? BUILD_WETLAND_FACTOR : FOREST_BIOMES.has(biomeId) ? BUILD_FOREST_FACTOR : 1;
  const flux = cells.runoffFlux[v]!;
  const crossing =
    flux > riverThreshold
      ? ((RIVER_CROSSING_BASE_COST * BUILD_COST_PER_KM[tier]) / RIVER_CROSSING_REFERENCE_PER_KM) *
        Math.min(RIVER_CROSSING_MAX_FLUX_RATIO, flux / riverThreshold)
      : 0;
  return (
    roadEffectiveKm(state, u, v, halfEdgeIndex, tier) *
      BUILD_COST_PER_KM[tier] *
      switchbackFactor(grade, tier) *
      terrain +
    crossing
  );
}

export interface LandLink {
  id: number;
  fromSettlementId: number;
  toSettlementId: number;
  cells: number[];
}

const SURFACE_CODE: Record<RoadSurface, number> = { trail: 1, 'unpaved-road': 2, 'paved-road': 3 };

const SURFACE_OF_CODE: Array<RoadSurface | undefined> = [undefined, 'trail', 'unpaved-road', 'paved-road'];

/**
 * A network's road surfaces by edge key (a plain Map to everything that reads or writes it), which
 * also keeps them by mesh half-edge, so the searches that ask about millions of steps need build no
 * key for each. `ofStep` answers what `get(roadEdgeKey(u, v))` answers.
 */
export class EdgeSurfaces extends Map<string, RoadSurface> {
  private readonly byHalfEdge: Uint8Array;

  constructor(private readonly mesh: WorldState['mesh']) {
    super();
    this.byHalfEdge = new Uint8Array(mesh.cellNeighborIds.length);
  }

  private mirror(key: string, code: number): void {
    const at = key.indexOf(':');
    const u = Number(key.slice(0, at));
    const v = Number(key.slice(at + 1));
    const { cellNeighborOffsets: offsets, cellNeighborIds: ids } = this.mesh;
    if (!(u >= 0 && v >= 0 && u < this.mesh.cellCount && v < this.mesh.cellCount)) return;
    for (let i = offsets[u]!; i < offsets[u + 1]!; i++) if (ids[i] === v) this.byHalfEdge[i] = code;
    for (let i = offsets[v]!; i < offsets[v + 1]!; i++) if (ids[i] === u) this.byHalfEdge[i] = code;
  }

  override set(key: string, surface: RoadSurface): this {
    super.set(key, surface);
    this.mirror(key, SURFACE_CODE[surface]);
    return this;
  }

  override delete(key: string): boolean {
    this.mirror(key, 0);
    return super.delete(key);
  }

  override clear(): void {
    this.byHalfEdge.fill(0);
    super.clear();
  }

  /** The surface of the edge that half-edge `i` (from `u` to its neighbour `v`) lies on, if it has one. */
  ofStep(u: number, v: number, i: number): RoadSurface | undefined {
    // A caller's `i` is trusted only where it is that step's half-edge.
    if (this.mesh.cellNeighborIds[i] !== v || i < this.mesh.cellNeighborOffsets[u]! || i >= this.mesh.cellNeighborOffsets[u + 1]!) {
      return this.get(u < v ? `${u}:${v}` : `${v}:${u}`);
    }
    return SURFACE_OF_CODE[this.byHalfEdge[i]!];
  }
}
