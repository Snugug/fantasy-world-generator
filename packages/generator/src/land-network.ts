import {
  BIOMES,
  type Settlement,
  type WorldState,
} from '@fantasy-maps/core';
import { haversineMeters, lonLatToMercatorNormalized } from './det-geo.js';
import { MinHeap } from './min-heap.js';
import {
  PlanarRoadGraphState,
  computeDelaunayAndUrquhartEdges,
  computeDryLandComponents,
  createRouteSearchScratch,
  findMeshPath,
  getRouteSpatialCache,
  roadEdgeKey,
  type RouteSearchScratch,
  type RouteSpatialCache,
  type SettlementEdge,
} from './road-graph.js';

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

export interface LandNetwork {
  roadGraph: PlanarRoadGraphState;
  links: LandLink[];
  /** key = roadEdgeKey(u, v) */
  surfaceOfEdge: Map<string, RoadSurface>;
  pinnedEdges: Set<string>;
  /** Ids of links that could not avoid ice and summit cells and were pathed at finite cost (phase 2). */
  icePhase2LinkIds: number[];
}

/** Union-find over mesh cells, tracking which cells the road network has joined. */
class CellUnion {
  private readonly parent: Int32Array;
  constructor(n: number) {
    this.parent = new Int32Array(n);
    for (let i = 0; i < n; i++) this.parent[i] = i;
  }
  find(c: number): number {
    let r = c;
    while (this.parent[r] !== r) r = this.parent[r]!;
    while (this.parent[c] !== r) {
      const next = this.parent[c]!;
      this.parent[c] = r;
      c = next;
    }
    return r;
  }
  union(a: number, b: number): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra === rb) return;
    if (ra < rb) this.parent[rb] = ra;
    else this.parent[ra] = rb;
  }
}

/** Shortest Urquhart-graph distance (haversine-weighted) between every pair that needs it. */
function urquhartDistances(
  nodes: readonly Settlement[],
  urquhart: readonly SettlementEdge[],
): (fromId: number, toId: number) => number {
  const index = new Map<number, number>();
  nodes.forEach((s, i) => index.set(s.id, i));
  const adj: Array<Array<{ to: number; dist: number }>> = nodes.map(() => []);
  for (const e of urquhart) {
    const a = index.get(e.a.id)!;
    const b = index.get(e.b.id)!;
    adj[a]!.push({ to: b, dist: e.dist });
    adj[b]!.push({ to: a, dist: e.dist });
  }
  const rows = new Map<number, Float64Array>();
  return (fromId, toId) => {
    const from = index.get(fromId)!;
    let row = rows.get(from);
    if (!row) {
      row = new Float64Array(nodes.length).fill(Infinity);
      row[from] = 0;
      const heap = new MinHeap();
      heap.push(from, 0);
      while (heap.size > 0) {
        const { id, key } = heap.pop()!;
        if (key > row[id]!) continue;
        for (const { to, dist } of adj[id]!) {
          const d = key + dist;
          if (d < row[to]!) {
            row[to] = d;
            heap.push(to, d);
          }
        }
      }
      rows.set(from, row);
    }
    return row[index.get(toId)!]!;
  };
}

/** Seeds pinned land routes at their surface, then builds the trail web per landmass (§6.4). */
export function buildTrailWeb(state: WorldState, riverThreshold: number): LandNetwork {
  const { mesh, meta } = state;
  const settlements = state.settlements;

  const settlementByCell = new Map<number, Settlement>();
  for (const s of settlements) {
    if (!settlementByCell.has(s.cellId)) settlementByCell.set(s.cellId, s);
  }
  const nodeNx = new Float64Array(mesh.cellCount);
  const nodeNy = new Float64Array(mesh.cellCount);
  for (let c = 0; c < mesh.cellCount; c++) {
    const s = settlementByCell.get(c);
    const [nx, ny] = s
      ? lonLatToMercatorNormalized(s.lon, s.lat)
      : lonLatToMercatorNormalized(mesh.cellLon[c]!, mesh.cellLat[c]!);
    nodeNx[c] = nx;
    nodeNy[c] = ny;
  }

  const roadGraph = new PlanarRoadGraphState(state, nodeNx, nodeNy);
  const links: LandLink[] = [];
  const surfaceOfEdge = new EdgeSurfaces(state.mesh);
  const pinnedEdges = new Set<string>();
  const icePhase2LinkIds: number[] = [];
  const joined = new CellUnion(mesh.cellCount);

  // A pinned route may hop between cells that are not mesh neighbours (hand-made routes); such a
  // hop has no half-edge to cost, so only its mesh steps join the network.
  const isMeshStep = (u: number, v: number): boolean => {
    for (let i = mesh.cellNeighborOffsets[u]!; i < mesh.cellNeighborOffsets[u + 1]!; i++) {
      if (mesh.cellNeighborIds[i] === v) return true;
    }
    return false;
  };
  for (const r of state.routes) {
    if (!r.pinned || r.medium !== 'land') continue;
    const cellPath = Array.from(r.cellPath);
    const surface: RoadSurface = r.surface ?? 'trail';
    for (let i = 0; i < cellPath.length - 1; i++) {
      const u = cellPath[i]!;
      const v = cellPath[i + 1]!;
      if (u === v || !isMeshStep(u, v)) continue;
      roadGraph.addPath([u, v]);
      const key = roadEdgeKey(u, v);
      surfaceOfEdge.set(key, surface);
      pinnedEdges.add(key);
      joined.union(u, v);
    }
  }

  const scratch: RouteSearchScratch = createRouteSearchScratch(mesh.cellCount);

  const spatial = getRouteSpatialCache(state);
  const pathTrail = (from: Settlement, to: Settlement, forbidIceAndSummits: boolean) => {
    const context = { roadGraph, goalCell: to.cellId, forbidIceAndSummits };
    return findMeshPath(
      state,
      from.cellId,
      to.cellId,
      roadGraph,
      (u, v, i) =>
        trailCostPerMeter(state, u, v, i, riverThreshold, context) * spatial.halfEdgeDistMeters[i]!,
      { minCostPerMeter: TRAIL_REUSE_FACTOR, scratch },
    );
  };

  // Phase 1 keeps off ice and summit cells; phase 2 (finite costs) runs only when no such path
  // exists in the network, whether terrain or the no-crossing rule is what blocks phase 1.
  const tryLink = (from: Settlement, to: Settlement): boolean => {
    let found = pathTrail(from, to, true);
    if (!found) {
      found = pathTrail(from, to, false);
      if (!found) return false;
      icePhase2LinkIds.push(links.length);
    }
    roadGraph.addPath(found.path);
    for (let i = 0; i < found.path.length - 1; i++) {
      const u = found.path[i]!;
      const v = found.path[i + 1]!;
      const key = roadEdgeKey(u, v);
      if (!surfaceOfEdge.has(key)) surfaceOfEdge.set(key, 'trail');
      joined.union(u, v);
    }
    links.push({ id: links.length, fromSettlementId: from.id, toSettlementId: to.id, cells: found.path });
    return true;
  };

  // One node per occupied dry cell (lowest settlement id), grouped by landmass.
  const landComp = computeDryLandComponents(state);
  const nodesByComp = new Map<number, Settlement[]>();
  const nodeCells = new Set<number>();
  for (const s of [...settlements].sort((a, b) => a.id - b.id)) {
    const comp = landComp[s.cellId]!;
    if (comp < 0 || nodeCells.has(s.cellId)) continue;
    nodeCells.add(s.cellId);
    const list = nodesByComp.get(comp) ?? [];
    list.push(s);
    nodesByComp.set(comp, list);
  }

  const comps = [...nodesByComp.keys()].sort((a, b) => a - b);
  for (const comp of comps) {
    const nodes = nodesByComp.get(comp)!;
    if (nodes.length < 2) continue;

    // Candidate edges, decided before any pathing.
    const { urquhart, delaunay } = computeDelaunayAndUrquhartEdges(nodes, meta.planetRadiusMeters);
    const urquhartKeys = new Set(urquhart.map((e) => `${e.a.id}:${e.b.id}`));
    const urqDist = urquhartDistances(nodes, urquhart);
    const candidates: SettlementEdge[] = [...urquhart];
    for (const e of delaunay) {
      if (urquhartKeys.has(`${e.a.id}:${e.b.id}`)) continue;
      if (urqDist(e.a.id, e.b.id) > DELAUNAY_DETOUR_RATIO * e.dist) candidates.push(e);
    }
    candidates.sort((x, y) => x.dist - y.dist || x.a.id - y.a.id || x.b.id - y.b.id);
    for (const e of candidates) tryLink(e.a, e.b);

    // Connectivity fallback: a settlement off the web (outside the component holding the most
    // settlements) tries its nearest settlements in other components, in distance order, until one
    // connects. Passes repeat until the landmass is whole or a pass merges nothing.
    const webRoot = (): number => {
      const counts = new Map<number, number>();
      for (const s of nodes) {
        const r = joined.find(s.cellId);
        counts.set(r, (counts.get(r) ?? 0) + 1);
      }
      let best = -1;
      let bestCount = 0;
      for (const s of nodes) {
        const r = joined.find(s.cellId);
        const n = counts.get(r)!;
        if (n > bestCount) {
          best = r;
          bestCount = n;
        }
      }
      return bestCount === nodes.length ? -1 : best;
    };
    let merged = true;
    while (merged) {
      merged = false;
      for (const s of nodes) {
        const root = webRoot();
        if (root === -1) break;
        if (joined.find(s.cellId) === root) continue;
        const others = nodes
          .filter((t) => t.id !== s.id)
          .map((t) => ({ t, d: haversineMeters(s.lon, s.lat, t.lon, t.lat, meta.planetRadiusMeters) }))
          .sort((x, y) => x.d - y.d || x.t.id - y.t.id);
        for (const { t } of others) {
          if (joined.find(t.cellId) === joined.find(s.cellId)) continue;
          if (tryLink(s, t)) {
            merged = true;
            break;
          }
        }
      }
    }
  }

  return { roadGraph, links, surfaceOfEdge, pinnedEdges, icePhase2LinkIds };
}
