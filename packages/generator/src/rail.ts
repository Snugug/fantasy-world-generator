import {
  BIOMES,
  type Route,
  type Settlement,
  type WorldState,
} from '@fantasy-maps/core';
import { haversineMeters, lonLatToMercatorNormalized, mercatorNormalizedToLonLat } from './det-geo.js';
import { detAcos, detCos, detSin } from './det-math.js';
import { MinHeap } from './min-heap.js';
import { BULK_EXPORT_GOODS, bulkExporterIds } from './bulk-exporters.js';
import { collectSettlementHinterland, computeDryLandComponents } from './road-graph.js';
import type { Point2D } from './spline.js';
import { findNearestCell, getSharedVoronoiEdge } from './voronoi-geom.js';

/**
 * Codified civil-engineering alignment rules for mainland railways:
 * 1. Vertical alignment: strict ruling gradient (2.2%) with flange curve-grade compensation
 *    and summit-tunnel capping so lines thread valleys and pierce mountain passes.
 * 2. Political neutrality: zero border penalty (1.0x); capitals keep a 34° sector between lines.
 * 3. Track sharing & anti-parallel right-of-way: cheap running on existing track, a penalty on
 *    adjacent parallel corridors, and strict planarity. Tracks meet only at stations.
 * 4. Horizontal kinematics: edge-based turn-constrained A* banning countryside switchbacks,
 *    continuous station tangents, and dry-land-verified spline fairing (<= 12° per vertex).
 */
export const RAILWAY_ENGINEERING_RULES = {
  rulingGradient: 0.022,
  curveGradeCompensationFactor: 0.85,
  maxPassElevMeters: 1650,
  maxBaseTunnelElevMeters: 2200,
  politicalBorderPenalty: 1.0,
  sharedTrackCostMultiplier: 0.035,
  parallelCorridorPenalty: 32.0,
  minCapitalDivergenceDeg: 34,
  minStationDivergenceDeg: 50,
  maxRunningDeflectionDeg: 96,
  maxRenderedVertexDeflectionDeg: 12,
} as const;

const DEG_TO_RAD = Math.PI / 180;
const COS_MAX_RUNNING = detCos(RAILWAY_ENGINEERING_RULES.maxRunningDeflectionDeg * DEG_TO_RAD);
const COS_MIN_CAPITAL_SECTOR = detCos(
  RAILWAY_ENGINEERING_RULES.minCapitalDivergenceDeg * DEG_TO_RAD,
);
const COS_MIN_STATION_SECTOR = detCos(
  RAILWAY_ENGINEERING_RULES.minStationDivergenceDeg * DEG_TO_RAD,
);

export interface SettlementCommodityProfile {
  settlementId: number;
  grainScore: number;
  timberScore: number;
  miningScore: number;
  livestockScore: number;
  maritimeScore: number;
  isPolityTopGrain: boolean;
  isPolityTopTimber: boolean;
  isPolityTopMining: boolean;
  isContinentalTopProducer: boolean;
  isStrategicCommodityTown: boolean;
  dominantCommodity: 'grain' | 'timber' | 'mining' | null;
}

/**
 * Evaluates each settlement's 2-ring Voronoi hinterland for primary bulk commodity output
 * (breadbasket grain, forest timber/lumber, mountain ore/coal, livestock, and maritime freight)
 * and flags polity-level and continental-level commodity leaders that attract rail freight lines.
 */
export function computeSettlementCommodityProfiles(
  state: WorldState,
  landCompIn?: Int32Array,
): Map<number, SettlementCommodityProfile> {
  const { mesh, cells, settlements } = state;
  const landComp = landCompIn ?? computeDryLandComponents(state);
  const profiles = new Map<number, SettlementCommodityProfile>();

  for (const s of settlements) {
    const c0 = s.cellId;
    const { ring, coastalEdges } = collectSettlementHinterland(state, landComp, c0);

    let grainAcc = 0;
    let timberAcc = 0;
    let miningAcc = 0;
    let livestockAcc = 0;
    let weightSum = 0;

    for (const c of ring) {
      const w = c === c0 ? 2.2 : 1.0;
      weightSum += w;
      const biome = BIOMES[cells.biomeId[c]!]!;
      const elev = Math.max(0, cells.elevationMeters[c]!);
      const temp = cells.tempMeanC[c]!;
      const precip = cells.precipMm[c]!;
      const flux = cells.runoffFlux[c]!;

      // Local topographic relief across immediate neighbors
      let maxDiff = 0;
      const cs = mesh.cellNeighborOffsets[c]!;
      const ce = mesh.cellNeighborOffsets[c + 1]!;
      for (let k = cs; k < ce; k++) {
        const cnb = mesh.cellNeighborIds[k]!;
        if (cells.elevationMeters[cnb]! >= 0) {
          maxDiff = Math.max(maxDiff, Math.abs(elev - cells.elevationMeters[cnb]!));
        }
      }

      // 1. Grain / Breadbasket fertility: flat arable plains, temperate/warm temps, rain or river irrigation
      const biomeGrain =
        biome === 'temperate-grassland'
          ? 1.0
          : biome === 'temperate-deciduous-forest'
            ? 0.78
            : biome === 'savanna' || biome === 'mediterranean-scrub'
              ? 0.68
              : biome === 'tropical-seasonal-forest'
                ? 0.65
                : 0.08;
      const flatBonus = elev < 380 && maxDiff < 180 ? 1.0 : elev < 650 ? 0.55 : 0.1;
      const climateBonus =
        temp >= 6 && temp <= 26 && (precip >= 360 || flux >= 10) ? 1.0 : 0.35;
      const alluvialBonus = Math.min(0.28, flux / 45);
      grainAcc += w * Math.min(1.25, biomeGrain * flatBonus * climateBonus + alluvialBonus);

      // 2. Timber / Lumber output: dense forest biomes + river log-drive / sawmill waterpower
      const biomeTimber =
        biome === 'temperate-rainforest' || biome === 'boreal-forest'
          ? 1.05
          : biome === 'temperate-deciduous-forest' || biome === 'tropical-rainforest'
            ? 0.88
            : biome === 'tropical-seasonal-forest'
              ? 0.72
              : 0.0;
      const logDriveBonus = biomeTimber > 0 ? Math.min(0.25, flux / 50) : 0;
      timberAcc += w * (biomeTimber + logDriveBonus);

      // 3. Mining / Ore & Coal output: upland/mountainous hinterland or steep mineralized escarpments
      const elevOre = elev > 950 ? 1.05 : elev > 550 ? 0.78 : elev > 340 ? 0.35 : 0;
      const reliefOre = maxDiff > 340 ? 0.55 : maxDiff > 200 ? 0.32 : 0;
      miningAcc += w * Math.min(1.25, elevOre + reliefOre);

      // 4. Pastoral / Livestock output
      const biomePasture =
        biome === 'savanna' || biome === 'temperate-grassland'
          ? 0.85
          : biome === 'mediterranean-scrub'
            ? 0.75
            : biome === 'tundra'
              ? 0.35
              : 0.12;
      livestockAcc += w * biomePasture;
    }

    const invW = 1 / Math.max(1, weightSum);
    const grainScore = grainAcc * invW;
    const timberScore = timberAcc * invW;
    const miningScore = miningAcc * invW;
    const livestockScore = livestockAcc * invW;
    const maritimeScore = coastalEdges > 0 ? Math.min(1.0, 0.55 + coastalEdges * 0.15) : 0;

    let dominantCommodity: 'grain' | 'timber' | 'mining' | null = null;
    const topVal = Math.max(grainScore, timberScore, miningScore);
    if (topVal >= 0.42) {
      if (miningScore === topVal) dominantCommodity = 'mining';
      else if (timberScore === topVal) dominantCommodity = 'timber';
      else dominantCommodity = 'grain';
    }

    profiles.set(s.id, {
      settlementId: s.id,
      grainScore,
      timberScore,
      miningScore,
      livestockScore,
      maritimeScore,
      isPolityTopGrain: false,
      isPolityTopTimber: false,
      isPolityTopMining: false,
      isContinentalTopProducer: false,
      isStrategicCommodityTown: false,
      dominantCommodity,
    });
  }

  // Polity-level #1 breadbasket, lumber, and mining producers
  const byPolity = new Map<number, Settlement[]>();
  const byComp = new Map<number, Settlement[]>();
  for (const s of settlements) {
    if (s.polityId > 0) {
      const list = byPolity.get(s.polityId) ?? [];
      list.push(s);
      byPolity.set(s.polityId, list);
    }
    const comp = landComp[s.cellId]!;
    if (comp >= 0) {
      const clist = byComp.get(comp) ?? [];
      clist.push(s);
      byComp.set(comp, clist);
    }
  }

  for (const [, pList] of byPolity.entries()) {
    if (pList.length < 2) continue;
    const townPool = pList.filter((s) => s.administrativeTier !== 'none');
    const pool = townPool.length >= 2 ? townPool : pList;
    let bestG: SettlementCommodityProfile | null = null;
    let bestT: SettlementCommodityProfile | null = null;
    let bestM: SettlementCommodityProfile | null = null;
    for (const s of pool) {
      const p = profiles.get(s.id)!;
      if (p.grainScore >= 0.44 && (!bestG || p.grainScore > bestG.grainScore)) bestG = p;
      if (p.timberScore >= 0.44 && (!bestT || p.timberScore > bestT.timberScore)) bestT = p;
      if (p.miningScore >= 0.44 && (!bestM || p.miningScore > bestM.miningScore)) bestM = p;
    }
    if (bestG) bestG.isPolityTopGrain = true;
    if (bestT) bestT.isPolityTopTimber = true;
    if (bestM) bestM.isPolityTopMining = true;
  }

  // Continental-level top grain, lumber, and mining producers on major landmasses
  for (const [, cList] of byComp.entries()) {
    if (cList.length < 3) continue;
    const cTownPool = cList.filter((s) => s.administrativeTier !== 'none');
    const cPool = cTownPool.length >= 3 ? cTownPool : cList;
    const topK = cList.length >= 12 ? 2 : 1;
    const gSorted = [...cPool]
      .map((s) => profiles.get(s.id)!)
      .filter((p) => p.grainScore >= 0.48)
      .sort((a, b) => b.grainScore - a.grainScore);
    const tSorted = [...cPool]
      .map((s) => profiles.get(s.id)!)
      .filter((p) => p.timberScore >= 0.48)
      .sort((a, b) => b.timberScore - a.timberScore);
    const mSorted = [...cPool]
      .map((s) => profiles.get(s.id)!)
      .filter((p) => p.miningScore >= 0.46)
      .sort((a, b) => b.miningScore - a.miningScore);
    for (const p of [
      ...gSorted.slice(0, topK),
      ...tSorted.slice(0, topK),
      ...mSorted.slice(0, topK),
    ]) {
      p.isContinentalTopProducer = true;
    }
  }

  for (const p of profiles.values()) {
    p.isStrategicCommodityTown =
      p.isPolityTopGrain ||
      p.isPolityTopTimber ||
      p.isPolityTopMining ||
      p.isContinentalTopProducer;
  }

  return profiles;
}

function isDryLandCell(state: WorldState, c: number): boolean {
  return state.cells.elevationMeters[c]! >= 0 && state.cells.waterbodyId[c] === -1;
}

function edgeKey(u: number, v: number): string {
  return u < v ? `${u}:${v}` : `${v}:${u}`;
}

function unitVec(dx: number, dy: number): [number, number] {
  const len = Math.hypot(dx, dy);
  return len > 1e-12 ? [dx / len, dy / len] : [1, 0];
}

function deflectionDeg3(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
): number {
  const v1x = bx - ax;
  const v1y = by - ay;
  const v2x = cx - bx;
  const v2y = cy - by;
  const l1 = Math.hypot(v1x, v1y);
  const l2 = Math.hypot(v2x, v2y);
  if (l1 < 1e-11 || l2 < 1e-11) return 0;
  const cos = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (l1 * l2)));
  return detAcos(cos) / DEG_TO_RAD;
}

function mercPointDryCell(
  state: WorldState,
  mx: number,
  my: number,
  hintCell: number,
): number {
  const [lon, lat] = mercatorNormalizedToLonLat(mx, my);
  const c = findNearestCell(state.mesh, Math.fround(lon), Math.fround(lat), hintCell);
  return isDryLandCell(state, c) ? c : -1;
}

interface RailDryCache {
  stamp: string;
  deepDry: Uint8Array;
}

const railDryCacheMap = new WeakMap<WorldState, RailDryCache>();

function getRailDeepDry(state: WorldState): Uint8Array {
  const { mesh, cells } = state;
  const n = mesh.cellCount;
  const last = Math.max(0, n - 1);
  const stamp = `${n}:${mesh.cellLon[0] ?? 0}:${mesh.cellLat[0] ?? 0}:${mesh.cellLon[last] ?? 0}:${mesh.cellLat[last] ?? 0}:${cells.waterbodyId[0] ?? -2}:${cells.waterbodyId[last] ?? -2}`;
  const cached = railDryCacheMap.get(state);
  if (cached && cached.stamp === stamp) {
    return cached.deepDry;
  }

  const dry1Ring = new Uint8Array(n);
  for (let c = 0; c < n; c++) {
    if (mesh.cellBoundaryFlags[c] !== 0 || !isDryLandCell(state, c)) continue;
    let ok = true;
    const s = mesh.cellNeighborOffsets[c]!;
    const e = mesh.cellNeighborOffsets[c + 1]!;
    for (let i = s; i < e; i++) {
      if (!isDryLandCell(state, mesh.cellNeighborIds[i]!)) {
        ok = false;
        break;
      }
    }
    if (ok) dry1Ring[c] = 1;
  }

  const deepDry = new Uint8Array(n);
  for (let c = 0; c < n; c++) {
    if (dry1Ring[c] !== 1) continue;
    let ok = true;
    const s = mesh.cellNeighborOffsets[c]!;
    const e = mesh.cellNeighborOffsets[c + 1]!;
    for (let i = s; i < e; i++) {
      if (dry1Ring[mesh.cellNeighborIds[i]!] !== 1) {
        ok = false;
        break;
      }
    }
    if (ok) deepDry[c] = 1;
  }

  railDryCacheMap.set(state, { stamp, deepDry });
  return deepDry;
}

function areCellsEqualOrNeighbors(state: WorldState, a: number, b: number): boolean {
  if (a === b) return true;
  const { mesh } = state;
  const s = mesh.cellNeighborOffsets[a]!;
  const e = mesh.cellNeighborOffsets[a + 1]!;
  for (let i = s; i < e; i++) {
    if (mesh.cellNeighborIds[i] === b) return true;
  }
  return false;
}

function mercSegmentStaysDryLand(
  state: WorldState,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  hintCell: number,
  samples: number = 14,
): boolean {
  const deepDry = getRailDeepDry(state);
  if (deepDry[hintCell] === 1) {
    const cStart = mercPointDryCell(state, ax, ay, hintCell);
    if (cStart >= 0 && deepDry[cStart] === 1) {
      const cEnd = mercPointDryCell(state, bx, by, cStart);
      if (cEnd >= 0 && areCellsEqualOrNeighbors(state, cStart, cEnd)) {
        return true;
      }
    }
  }
  let hint = hintCell;
  for (let s = 0; s <= samples; s++) {
    const t = s / samples;
    const [lon, lat] = mercatorNormalizedToLonLat(ax + (bx - ax) * t, ay + (by - ay) * t);
    hint = findNearestCell(state.mesh, Math.fround(lon), Math.fround(lat), hint);
    if (!isDryLandCell(state, hint)) return false;
  }
  return true;
}

function segmentsProperlyCross2D(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
): boolean {
  const minABx = ax < bx ? ax : bx;
  const maxABx = ax > bx ? ax : bx;
  const minCDx = cx < dx ? cx : dx;
  const maxCDx = cx > dx ? cx : dx;
  if (maxABx < minCDx || maxCDx < minABx) return false;

  const minABy = ay < by ? ay : by;
  const maxABy = ay > by ? ay : by;
  const minCDy = cy < dy ? cy : dy;
  const maxCDy = cy > dy ? cy : dy;
  if (maxABy < minCDy || maxCDy < minABy) return false;

  const eps = 1e-8;
  if (
    (Math.abs(ax - cx) < eps && Math.abs(ay - cy) < eps) ||
    (Math.abs(ax - dx) < eps && Math.abs(ay - dy) < eps) ||
    (Math.abs(bx - cx) < eps && Math.abs(by - cy) < eps) ||
    (Math.abs(bx - dx) < eps && Math.abs(by - dy) < eps)
  ) {
    return false;
  }

  const d1 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  const d2 = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax);
  if ((d1 >= -1e-13 && d2 >= -1e-13) || (d1 <= 1e-13 && d2 <= 1e-13)) return false;

  const d3 = (dx - cx) * (ay - cy) - (dy - cy) * (ax - cx);
  const d4 = (dx - cx) * (by - cy) - (dy - cy) * (bx - cx);
  if ((d3 >= -1e-13 && d4 >= -1e-13) || (d3 <= 1e-13 && d4 <= 1e-13)) return false;

  return true;
}

interface HalfEdgeMetrics {
  origin: Int32Array;
  validDry: Uint8Array;
  distMeters: Float32Array;
  staticMultiplier: Float32Array;
  rawSlope: Float32Array;
}

function precomputeHalfEdgeMetrics(state: WorldState, riverThreshold: number): HalfEdgeMetrics {
  const { meta, mesh, cells } = state;
  const total = mesh.cellNeighborIds.length;
  const origin = new Int32Array(total);
  const validDry = new Uint8Array(total);
  const distMeters = new Float32Array(total);
  const staticMultiplier = new Float32Array(total);
  const rawSlope = new Float32Array(total);
  const iceBiomeIdx = BIOMES.indexOf('ice');
  const alpineBiomeIdx = BIOMES.indexOf('alpine');

  for (let u = 0; u < mesh.cellCount; u++) {
    const uDry = isDryLandCell(state, u);
    const s = mesh.cellNeighborOffsets[u]!;
    const e = mesh.cellNeighborOffsets[u + 1]!;
    for (let he = s; he < e; he++) {
      origin[he] = u;
      const v = mesh.cellNeighborIds[he]!;
      if (!uDry || !isDryLandCell(state, v)) continue;
      if (!getSharedVoronoiEdge(mesh, u, v)) continue;

      const uIce = cells.biomeId[u] === iceBiomeIdx;
      const vIce = cells.biomeId[v] === iceBiomeIdx;
      if (uIce || vIce) continue;

      const rawElev = Math.max(cells.elevationMeters[u]!, cells.elevationMeters[v]!);
      if (rawElev > 2800) continue;
      // 1 = standard civil pass/base-tunnel envelope (<= 2200m); 2 = emergency continental-divide saddle only
      validDry[he] = rawElev <= RAILWAY_ENGINEERING_RULES.maxBaseTunnelElevMeters ? 1 : 2;

      const dist = haversineMeters(
        mesh.cellLon[u]!,
        mesh.cellLat[u]!,
        mesh.cellLon[v]!,
        mesh.cellLat[v]!,
        meta.planetRadiusMeters,
      );
      distMeters[he] = dist;

      // Normalize horizontal run to <= 36 km so 150 km macro Voronoi cells on continental maps
      // never disguise a 2,000m mountain wall as a gentle 1.3% grade!
      const effectiveRun = Math.max(120, Math.min(dist, 36_000));
      rawSlope[he] = Math.abs(cells.elevationMeters[v]! - cells.elevationMeters[u]!) / effectiveRun;

      let elevPenalty = 1.0;
      if (rawElev <= 500) {
        elevPenalty = 1.0;
      } else if (rawElev <= 1150) {
        elevPenalty = 1 + Math.pow((rawElev - 500) / 205, 2.2);
      } else if (rawElev <= RAILWAY_ENGINEERING_RULES.maxPassElevMeters) {
        elevPenalty = 9.5 + Math.pow((rawElev - 1150) / 88, 2.45);
      } else if (rawElev <= RAILWAY_ENGINEERING_RULES.maxBaseTunnelElevMeters) {
        // Single-cell narrow base-tunnel saddle (consecutive >1650m cells are forbidden in Pass 1!)
        elevPenalty = 145 + Math.pow((rawElev - RAILWAY_ENGINEERING_RULES.maxPassElevMeters) / 75, 2.5);
      } else {
        elevPenalty =
          420 + Math.pow((rawElev - RAILWAY_ENGINEERING_RULES.maxBaseTunnelElevMeters) / 70, 2.6);
      }

      const alpinePenalty =
        cells.biomeId[u] === alpineBiomeIdx || cells.biomeId[v] === alpineBiomeIdx ? 4.2 : 1.0;
      const valleyBonus =
        cells.runoffFlux[v]! > 3.0 && cells.runoffFlux[v]! <= riverThreshold ? 0.76 : 1.0;
      const bridgePenalty = cells.runoffFlux[v]! > riverThreshold ? 2.15 : 1.0;

      staticMultiplier[he] =
        elevPenalty *
        alpinePenalty *
        valleyBonus *
        bridgePenalty *
        RAILWAY_ENGINEERING_RULES.politicalBorderPenalty;
    }
  }

  return { origin, validDry, distMeters, staticMultiplier, rawSlope };
}

interface RailSegmentMerc {
  u: number;
  v: number;
  ax: number;
  ay: number;
  bx: number;
  by: number;
}

const RAIL_GRID_SIZE = 64;

class PlanarRailGraphState {
  readonly edges = new Set<string>();
  readonly nodes = new Set<number>();
  readonly nearRailCell: Uint8Array;
  readonly railRingDist: Uint8Array;
  readonly nearRailNodeCount: Uint8Array;
  /** 1 for every mesh half-edge (u → v) whose edge {u, v} is in `edges`. */
  readonly builtHalfEdge: Uint8Array;
  readonly segments: RailSegmentMerc[] = [];
  /** 1 within two cells of a station or a search's end station: lines converge there, so no parallel-corridor penalty. */
  readonly stationRing: Uint8Array;
  readonly nodeNeighbors = new Map<number, Set<number>>();
  private readonly segBuckets: number[][];
  private readonly minNx: number;
  private readonly minNy: number;
  private readonly invSpanNx: number;
  private readonly invSpanNy: number;
  private segSeenTick = new Int32Array(256);
  private checkTick = 0;

  constructor(
    private readonly state: WorldState,
    readonly nodeNx: Float64Array,
    readonly nodeNy: Float64Array,
    private readonly capitalCells: ReadonlySet<number>,
  ) {
    this.nearRailCell = new Uint8Array(state.mesh.cellCount);
    this.railRingDist = new Uint8Array(state.mesh.cellCount).fill(255);
    this.nearRailNodeCount = new Uint8Array(state.mesh.cellCount);
    this.builtHalfEdge = new Uint8Array(state.mesh.cellNeighborIds.length);
    this.stationRing = new Uint8Array(state.mesh.cellCount);
    this.segBuckets = Array.from({ length: RAIL_GRID_SIZE * RAIL_GRID_SIZE }, () => []);
    const { bounds } = state.meta;
    const [nx0, ny0] = lonLatToMercatorNormalized(bounds.minLon, bounds.minLat);
    const [nx1, ny1] = lonLatToMercatorNormalized(bounds.maxLon, bounds.maxLat);
    this.minNx = Math.min(nx0, nx1);
    this.minNy = Math.min(ny0, ny1);
    this.invSpanNx = RAIL_GRID_SIZE / Math.max(1e-6, Math.abs(nx1 - nx0));
    this.invSpanNy = RAIL_GRID_SIZE / Math.max(1e-6, Math.abs(ny1 - ny0));
  }

  private bucketX(nx: number): number {
    const bx = Math.floor((nx - this.minNx) * this.invSpanNx);
    return bx < 0 ? 0 : bx >= RAIL_GRID_SIZE ? RAIL_GRID_SIZE - 1 : bx;
  }

  private bucketY(ny: number): number {
    const by = Math.floor((ny - this.minNy) * this.invSpanNy);
    return by < 0 ? 0 : by >= RAIL_GRID_SIZE ? RAIL_GRID_SIZE - 1 : by;
  }

  addPath(cellPath: ReadonlyArray<number>): void {
    const { mesh } = this.state;
    for (let i = 0; i < cellPath.length; i++) {
      const c = cellPath[i]!;
      const isNewNode = !this.nodes.has(c);
      this.nodes.add(c);
      this.nearRailCell[c] = 1;
      this.railRingDist[c] = 0;
      const s = mesh.cellNeighborOffsets[c]!;
      const e = mesh.cellNeighborOffsets[c + 1]!;
      for (let k = s; k < e; k++) {
        const nb = mesh.cellNeighborIds[k]!;
        this.nearRailCell[nb] = 1;
        if (this.railRingDist[nb]! > 1) this.railRingDist[nb] = 1;
        if (isNewNode && this.nearRailNodeCount[nb]! < 255) {
          this.nearRailNodeCount[nb]!++;
        }
        const s2 = mesh.cellNeighborOffsets[nb]!;
        const e2 = mesh.cellNeighborOffsets[nb + 1]!;
        for (let k2 = s2; k2 < e2; k2++) {
          const nb2 = mesh.cellNeighborIds[k2]!;
          if (this.railRingDist[nb2]! > 2) this.railRingDist[nb2] = 2;
        }
      }
    }
    for (let i = 0; i < cellPath.length - 1; i++) {
      const u = cellPath[i]!;
      const v = cellPath[i + 1]!;
      if (u === v) continue;
      const key = edgeKey(u, v);
      if (this.edges.has(key)) continue;
      this.edges.add(key);
      this.markBuiltHalfEdges(u, v);
      this.markBuiltHalfEdges(v, u);
      const ax = this.nodeNx[u]!;
      const ay = this.nodeNy[u]!;
      const bx = this.nodeNx[v]!;
      const by = this.nodeNy[v]!;
      const segIdx = this.segments.length;
      this.segments.push({ u, v, ax, ay, bx, by });
      if (segIdx >= this.segSeenTick.length) {
        const nextTick = new Int32Array(this.segSeenTick.length * 2);
        nextTick.set(this.segSeenTick);
        this.segSeenTick = nextTick;
      }
      const x0 = this.bucketX(ax < bx ? ax : bx);
      const x1 = this.bucketX(ax > bx ? ax : bx);
      const y0 = this.bucketY(ay < by ? ay : by);
      const y1 = this.bucketY(ay > by ? ay : by);
      for (let byCell = y0; byCell <= y1; byCell++) {
        const rowOffset = byCell * RAIL_GRID_SIZE;
        for (let bxCell = x0; bxCell <= x1; bxCell++) {
          this.segBuckets[rowOffset + bxCell]!.push(segIdx);
        }
      }
      let setU = this.nodeNeighbors.get(u);
      if (!setU) {
        setU = new Set<number>();
        this.nodeNeighbors.set(u, setU);
      }
      setU.add(v);
      let setV = this.nodeNeighbors.get(v);
      if (!setV) {
        setV = new Set<number>();
        this.nodeNeighbors.set(v, setV);
      }
      setV.add(u);
    }
  }

  /** Cells within two cells of `cell`. */
  ringOf(cell: number): number[] {
    const { mesh } = this.state;
    const out = [cell];
    const seen = new Set<number>(out);
    for (let hop = 0, from = 0; hop < 2; hop++) {
      const to = out.length;
      for (let i = from; i < to; i++) {
        const c = out[i]!;
        for (let k = mesh.cellNeighborOffsets[c]!; k < mesh.cellNeighborOffsets[c + 1]!; k++) {
          const nb = mesh.cellNeighborIds[k]!;
          if (!seen.has(nb)) {
            seen.add(nb);
            out.push(nb);
          }
        }
      }
      from = to;
    }
    return out;
  }

  markStation(cell: number): void {
    for (const c of this.ringOf(cell)) this.stationRing[c] = 1;
  }

  private markBuiltHalfEdges(u: number, v: number): void {
    const { mesh } = this.state;
    const e = mesh.cellNeighborOffsets[u + 1]!;
    for (let he = mesh.cellNeighborOffsets[u]!; he < e; he++) {
      if (mesh.cellNeighborIds[he] === v) this.builtHalfEdge[he] = 1;
    }
  }

  /** Whether mesh half-edge `he` (u → v) would properly cross a built segment it does not share an end with. */
  wouldCrossExisting(he: number, u: number, v: number): boolean {
    if (this.builtHalfEdge[he] === 1) return false;
    const ax = this.nodeNx[u]!;
    const ay = this.nodeNy[u]!;
    const bx = this.nodeNx[v]!;
    const by = this.nodeNy[v]!;
    const x0 = this.bucketX(ax < bx ? ax : bx);
    const x1 = this.bucketX(ax > bx ? ax : bx);
    const y0 = this.bucketY(ay < by ? ay : by);
    const y1 = this.bucketY(ay > by ? ay : by);
    const tick = ++this.checkTick;
    for (let byCell = y0; byCell <= y1; byCell++) {
      const rowOffset = byCell * RAIL_GRID_SIZE;
      for (let bxCell = x0; bxCell <= x1; bxCell++) {
        const bucket = this.segBuckets[rowOffset + bxCell]!;
        for (let i = 0; i < bucket.length; i++) {
          const segIdx = bucket[i]!;
          if (this.segSeenTick[segIdx] === tick) continue;
          this.segSeenTick[segIdx] = tick;
          const seg = this.segments[segIdx]!;
          if (seg.u === u || seg.u === v || seg.v === u || seg.v === v) continue;
          if (segmentsProperlyCross2D(ax, ay, bx, by, seg.ax, seg.ay, seg.bx, seg.by)) {
            return true;
          }
        }
      }
    }
    return false;
  }

  violatesStationSector(stationCell: number, targetNeighborCell: number): boolean {
    if (this.edges.has(edgeKey(stationCell, targetNeighborCell))) return false;
    const existing = this.nodeNeighbors.get(stationCell);
    if (!existing || existing.size === 0) return false;
    const sx = this.nodeNx[stationCell]!;
    const sy = this.nodeNy[stationCell]!;
    const dx = this.nodeNx[targetNeighborCell]! - sx;
    const dy = this.nodeNy[targetNeighborCell]! - sy;
    const dLen = Math.hypot(dx, dy);
    if (dLen < 1e-12) return false;

    const maxCos = this.capitalCells.has(stationCell)
      ? COS_MIN_CAPITAL_SECTOR
      : COS_MIN_STATION_SECTOR;
    for (const nb of existing) {
      const ex = this.nodeNx[nb]! - sx;
      const ey = this.nodeNy[nb]! - sy;
      const eLen = Math.hypot(ex, ey);
      if (eLen < 1e-12) continue;
      const cos = (dx * ex + dy * ey) / (dLen * eLen);
      if (cos > maxCos) {
        return true;
      }
    }
    return false;
  }

}

interface EngineeredPathResult {
  path: number[];
  cost: number;
}

interface RailSearchScratch {
  gScore: Float64Array;
  cameFrom: Int32Array;
  closed: Uint8Array;
  stamp: Uint32Array;
  gen: number;
}

function createRailSearchScratch(totalHalfEdges: number): RailSearchScratch {
  return {
    gScore: new Float64Array(totalHalfEdges),
    cameFrom: new Int32Array(totalHalfEdges),
    closed: new Uint8Array(totalHalfEdges),
    stamp: new Uint32Array(totalHalfEdges),
    gen: 0,
  };
}

function findEngineeredRailPath(
  state: WorldState,
  heMetrics: HalfEdgeMetrics,
  startCell: number,
  goalCell: number,
  railState: PlanarRailGraphState,
  settlementCells: Set<number>,
  relaxedTurnPass: boolean = false,
  allowEmergencyDivide: boolean = false,
  scratch?: RailSearchScratch,
  blockedCell?: Uint8Array,
): EngineeredPathResult | null {
  const { meta, mesh, cells } = state;
  if (startCell === goalCell) return null;
  if (!isDryLandCell(state, startCell) || !isDryLandCell(state, goalCell)) return null;

  const totalHalfEdges = mesh.cellNeighborIds.length;
  const activeScratch = scratch ?? createRailSearchScratch(totalHalfEdges);
  activeScratch.gen++;
  const gen = activeScratch.gen;
  const { gScore, cameFrom, closed, stamp } = activeScratch;
  const { origin, validDry, distMeters, staticMultiplier, rawSlope } = heMetrics;
  const maxValidCode = relaxedTurnPass && allowEmergencyDivide ? 2 : 1;

  const open = new MinHeap();
  const goalLon = mesh.cellLon[goalCell]!;
  const goalLat = mesh.cellLat[goalCell]!;
  const cosGoalLat = detCos(goalLat * DEG_TO_RAD);
  const heuristicDegToMeters = DEG_TO_RAD * meta.planetRadiusMeters * 0.94;
  const { nodeNx, nodeNy } = railState;
  const heuristicScale =
    railState.edges.size > 0 ? RAILWAY_ENGINEERING_RULES.sharedTrackCostMultiplier : 0.62;

  const endRing = new Set<number>([...railState.ringOf(startCell), ...railState.ringOf(goalCell)]);
  const nearStation = (c: number): boolean => railState.stationRing[c] === 1 || endRing.has(c);
  const computeStepCost = (he: number, u: number, v: number, turnAngleRad: number): number => {
    const compSlope =
      rawSlope[he]! *
      (1 + RAILWAY_ENGINEERING_RULES.curveGradeCompensationFactor * detSin(turnAngleRad * 0.5));
    const overRuling = Math.max(0, compSlope - RAILWAY_ENGINEERING_RULES.rulingGradient);
    const gradePenalty =
      1 + Math.pow(compSlope / 0.013, 2.1) + Math.pow(overRuling / 0.007, 3.2) * 0.65;

    const isSharedEdge = railState.builtHalfEdge[he] === 1;
    if (isSharedEdge) {
      // Track, bridges, and earthworks are already built — pay operational haulage cost only!
      return (
        distMeters[he]! *
        (1 + compSlope * 4.5) *
        RAILWAY_ENGINEERING_RULES.sharedTrackCostMultiplier
      );
    }

    const curvePenalty =
      turnAngleRad > 0
        ? 1 +
          2.5 * Math.pow(turnAngleRad / (Math.PI / 3), 2.5) +
          (turnAngleRad > RAILWAY_ENGINEERING_RULES.maxRunningDeflectionDeg * DEG_TO_RAD ? 9.0 : 0)
        : 1.0;

    let corridorFactor = 1.0;
    if (railState.nodes.has(u) && railState.nodes.has(v)) {
      corridorFactor = 55.0;
    } else if (nearStation(u) && nearStation(v)) {
      corridorFactor = 1.0;
    } else if (
      (!railState.nodes.has(v) && railState.nearRailNodeCount[v]! >= 2) ||
      (!railState.nodes.has(u) && railState.nearRailNodeCount[u]! >= 2) ||
      (railState.nearRailCell[u] === 1 &&
        railState.nearRailCell[v] === 1 &&
        !railState.nodes.has(u) &&
        !railState.nodes.has(v))
    ) {
      corridorFactor = RAILWAY_ENGINEERING_RULES.parallelCorridorPenalty;
    } else if (
      u !== startCell &&
      v !== goalCell &&
      !railState.nodes.has(u) &&
      !railState.nodes.has(v) &&
      (railState.railRingDist[u]! <= 2 || railState.railRingDist[v]! <= 2)
    ) {
      // 2-ring anti-parallel buffer: strongly discourage building a second parallel mainline 2 cells away!
      corridorFactor = 11.5;
    }

    const throughStation =
      (settlementCells.has(v) && v !== goalCell) || (settlementCells.has(u) && u !== startCell);
    const stationSnap = throughStation ? 0.52 : 1.0;
    return (
      distMeters[he]! *
      staticMultiplier[he]! *
      gradePenalty *
      curvePenalty *
      corridorFactor *
      stationSnap
    );
  };

  const s0 = mesh.cellNeighborOffsets[startCell]!;
  const e0 = mesh.cellNeighborOffsets[startCell + 1]!;
  for (let he = s0; he < e0; he++) {
    const vd = validDry[he]!;
    if (vd === 0 || vd > maxValidCode) continue;
    const nb = mesh.cellNeighborIds[he]!;
    if (blockedCell?.[nb] === 1) continue;
    if (
      railState.builtHalfEdge[he] !== 1 &&
      railState.nodes.has(nb) &&
      !settlementCells.has(nb)
    ) {
      continue;
    }
    if (railState.violatesStationSector(startCell, nb)) continue;
    if (railState.wouldCrossExisting(he, startCell, nb)) continue;
    if (nb === goalCell && railState.violatesStationSector(goalCell, startCell)) continue;

    const stepCost = computeStepCost(he, startCell, nb, 0);
    stamp[he] = gen;
    closed[he] = 0;
    cameFrom[he] = -1;
    gScore[he] = stepCost;
    const h =
      Math.hypot((mesh.cellLon[nb]! - goalLon) * cosGoalLat, mesh.cellLat[nb]! - goalLat) *
      heuristicDegToMeters *
      heuristicScale;
    open.push(he, stepCost + h);
  }

  const cosRelaxedRunning = detCos(104 * DEG_TO_RAD);
  const cosCountrysideSharedMax = detCos(94 * DEG_TO_RAD);

  while (open.size > 0) {
    const top = open.pop()!;
    const heIn = top.id;
    if (stamp[heIn] === gen && closed[heIn]) continue;
    stamp[heIn] = gen;
    closed[heIn] = 1;

    const prev = origin[heIn]!;
    const cur = mesh.cellNeighborIds[heIn]!;
    const curG = gScore[heIn]!;

    if (cur === goalCell) {
      const rev: number[] = [goalCell];
      let stepHe = heIn;
      while (stepHe !== -1) {
        rev.push(origin[stepHe]!);
        stepHe = stamp[stepHe] === gen ? cameFrom[stepHe]! : -1;
      }
      rev.reverse();
      return { path: rev, cost: curG };
    }

    const v1x = nodeNx[cur]! - nodeNx[prev]!;
    const v1y = nodeNy[cur]! - nodeNy[prev]!;
    const l1 = Math.hypot(v1x, v1y);
    const inShared = railState.builtHalfEdge[heIn] === 1;

    const s = mesh.cellNeighborOffsets[cur]!;
    const e = mesh.cellNeighborOffsets[cur + 1]!;
    for (let heOut = s; heOut < e; heOut++) {
      const vdOut = validDry[heOut]!;
      if (vdOut === 0 || vdOut > maxValidCode) continue;
      if (stamp[heOut] === gen && closed[heOut]) continue;
      const nb = mesh.cellNeighborIds[heOut]!;
      if (nb === prev) continue;
      if (blockedCell?.[nb] === 1) continue;

      const outShared = railState.builtHalfEdge[heOut] === 1;

      // Ban multi-hundred-mile mountain tunnels: a >1650m base-tunnel saddle may NEVER span consecutive unshared cells!
      if (
        !outShared &&
        !(relaxedTurnPass && allowEmergencyDivide) &&
        cells.elevationMeters[cur]! > RAILWAY_ENGINEERING_RULES.maxPassElevMeters &&
        cells.elevationMeters[nb]! > RAILWAY_ENGINEERING_RULES.maxPassElevMeters
      ) {
        continue;
      }

      const v2x = nodeNx[nb]! - nodeNx[cur]!;
      const v2y = nodeNy[nb]! - nodeNy[cur]!;
      const l2 = Math.hypot(v2x, v2y);
      let cosTurn = 1;
      if (l1 > 1e-12 && l2 > 1e-12) {
        cosTurn = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (l1 * l2)));
      }

      const bothShared = inShared && outShared;
      const curIsStation = settlementCells.has(cur);

      // Tracks meet only at stations: new track may not touch existing track outside a settlement,
      // and a line rides existing track on and off only at a station.
      if (!outShared) {
        if (railState.nodes.has(nb) && !settlementCells.has(nb)) continue;
        if (inShared && !curIsStation) continue;
      }

      // Forbid 1-cell switchback spikes on unshared or countryside transitions
      if (!curIsStation) {
        const dPrevNb = Math.hypot(nodeNx[nb]! - nodeNx[prev]!, nodeNy[nb]! - nodeNy[prev]!);
        if (!bothShared && dPrevNb < 0.90 * Math.max(l1, l2)) continue;
      }

      // Countryside turnouts must ALWAYS merge forward (<= 78°), never double back at a hairpin!
      const minCos = curIsStation
        ? cosRelaxedRunning
        : bothShared
          ? cosCountrysideSharedMax
          : relaxedTurnPass
            ? cosRelaxedRunning
            : COS_MAX_RUNNING;

      if (cosTurn < minCos) continue;

      if (curIsStation && !outShared && railState.violatesStationSector(cur, nb)) {
        continue;
      }
      if (nb === goalCell && !outShared && railState.violatesStationSector(goalCell, cur)) {
        continue;
      }
      if (railState.wouldCrossExisting(heOut, cur, nb)) continue;

      const turnAngleRad = detAcos(cosTurn);
      const tentativeG = curG + computeStepCost(heOut, cur, nb, turnAngleRad);
      const bestOutG = stamp[heOut] === gen ? gScore[heOut]! : Infinity;
      if (tentativeG < bestOutG) {
        stamp[heOut] = gen;
        closed[heOut] = 0;
        cameFrom[heOut] = heIn;
        gScore[heOut] = tentativeG;
        const h =
          Math.hypot((mesh.cellLon[nb]! - goalLon) * cosGoalLat, mesh.cellLat[nb]! - goalLat) *
          heuristicDegToMeters *
          heuristicScale;
        open.push(heOut, tentativeG + h);
      }
    }
  }

  if (!relaxedTurnPass) {
    return findEngineeredRailPath(
      state,
      heMetrics,
      startCell,
      goalCell,
      railState,
      settlementCells,
      true,
      allowEmergencyDivide,
      activeScratch,
      blockedCell,
    );
  }
  return null;
}

interface MercPoint {
  x: number;
  y: number;
  hintCell: number;
}

interface CurveSeg {
  ax: number;
  ay: number;
  bx: number;
  by: number;
}

const CURVE_GRID_SIZE = 128;

class CurveSegSpatialGrid {
  private readonly buckets: number[][];
  private readonly minNx: number;
  private readonly minNy: number;
  private readonly invSpanNx: number;
  private readonly invSpanNy: number;
  private seenTick = new Int32Array(512);
  private checkTick = 0;

  constructor(private readonly state: WorldState, private readonly segs: CurveSeg[]) {
    this.buckets = Array.from({ length: CURVE_GRID_SIZE * CURVE_GRID_SIZE }, () => []);
    const { bounds } = state.meta;
    const [nx0, ny0] = lonLatToMercatorNormalized(bounds.minLon, bounds.minLat);
    const [nx1, ny1] = lonLatToMercatorNormalized(bounds.maxLon, bounds.maxLat);
    this.minNx = Math.min(nx0, nx1);
    this.minNy = Math.min(ny0, ny1);
    this.invSpanNx = CURVE_GRID_SIZE / Math.max(1e-6, Math.abs(nx1 - nx0));
    this.invSpanNy = CURVE_GRID_SIZE / Math.max(1e-6, Math.abs(ny1 - ny0));
  }

  private bucketX(nx: number): number {
    const bx = Math.floor((nx - this.minNx) * this.invSpanNx);
    return bx < 0 ? 0 : bx >= CURVE_GRID_SIZE ? CURVE_GRID_SIZE - 1 : bx;
  }

  private bucketY(ny: number): number {
    const by = Math.floor((ny - this.minNy) * this.invSpanNy);
    return by < 0 ? 0 : by >= CURVE_GRID_SIZE ? CURVE_GRID_SIZE - 1 : by;
  }

  indexSegment(segIdx: number): void {
    const s = this.segs[segIdx]!;
    if (segIdx >= this.seenTick.length) {
      const next = new Int32Array(this.seenTick.length * 2);
      next.set(this.seenTick);
      this.seenTick = next;
    }
    const x0 = this.bucketX(s.ax < s.bx ? s.ax : s.bx);
    const x1 = this.bucketX(s.ax > s.bx ? s.ax : s.bx);
    const y0 = this.bucketY(s.ay < s.by ? s.ay : s.by);
    const y1 = this.bucketY(s.ay > s.by ? s.ay : s.by);
    for (let by = y0; by <= y1; by++) {
      const rowOffset = by * CURVE_GRID_SIZE;
      for (let bx = x0; bx <= x1; bx++) {
        this.buckets[rowOffset + bx]!.push(segIdx);
      }
    }
  }

  crosses(ax: number, ay: number, bx: number, by: number): boolean {
    const x0 = this.bucketX(ax < bx ? ax : bx);
    const x1 = this.bucketX(ax > bx ? ax : bx);
    const y0 = this.bucketY(ay < by ? ay : by);
    const y1 = this.bucketY(ay > by ? ay : by);
    const tick = ++this.checkTick;
    for (let byCell = y0; byCell <= y1; byCell++) {
      const rowOffset = byCell * CURVE_GRID_SIZE;
      for (let bxCell = x0; bxCell <= x1; bxCell++) {
        const bucket = this.buckets[rowOffset + bxCell]!;
        for (let i = 0; i < bucket.length; i++) {
          const segIdx = bucket[i]!;
          if (this.seenTick[segIdx] === tick) continue;
          this.seenTick[segIdx] = tick;
          const s = this.segs[segIdx]!;
          if (segmentsProperlyCross2D(ax, ay, bx, by, s.ax, s.ay, s.bx, s.by)) {
            return true;
          }
        }
      }
    }
    return false;
  }
}

const curveSegGridMap = new WeakMap<ReadonlyArray<CurveSeg>, CurveSegSpatialGrid>();

function crossesBuiltCurves(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  built: ReadonlyArray<CurveSeg>,
): boolean {
  const grid = curveSegGridMap.get(built);
  if (grid) {
    return grid.crosses(ax, ay, bx, by);
  }
  for (let i = 0; i < built.length; i++) {
    const s = built[i]!;
    if (segmentsProperlyCross2D(ax, ay, bx, by, s.ax, s.ay, s.bx, s.by)) return true;
  }
  return false;
}

function appendCurveSegs(pts: ReadonlyArray<MercPoint>, out: CurveSeg[]): void {
  const grid = curveSegGridMap.get(out);
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, ay] = snapMercToFloat32(pts[i]!.x, pts[i]!.y);
    const [bx, by] = snapMercToFloat32(pts[i + 1]!.x, pts[i + 1]!.y);
    if (Math.hypot(bx - ax, by - ay) < 1e-9) continue;
    const idx = out.length;
    out.push({ ax, ay, bx, by });
    grid?.indexSegment(idx);
  }
}

function dryLandChaikinSmooth(
  state: WorldState,
  anchors: ReadonlyArray<MercPoint>,
  passes: number = 4,
  builtSegs: ReadonlyArray<CurveSeg> = [],
): MercPoint[] {
  if (anchors.length <= 2) return anchors.map((p) => ({ ...p }));
  let cur: MercPoint[] = anchors.map((p) => ({ ...p }));

  for (let pass = 0; pass < passes; pass++) {
    const m = cur.length;
    if (m <= 2) break;

    const alphaAtVertex = new Float64Array(m).fill(0.25);
    const cellR = new Int32Array(m).fill(-1);
    const cellQ = new Int32Array(m).fill(-1);

    for (let i = 1; i < m - 1; i++) {
      const prev = cur[i - 1]!;
      const mid = cur[i]!;
      const next = cur[i + 1]!;
      let chosenAlpha = 0;
      let chosenCR = mid.hintCell;
      let chosenCQ = mid.hintCell;

      for (const candAlpha of [0.25, 0.17, 0.11, 0.06, 0.03, 0.015, 0.007, 0.003]) {
        const rx = mid.x + (prev.x - mid.x) * candAlpha;
        const ry = mid.y + (prev.y - mid.y) * candAlpha;
        const qx = mid.x + (next.x - mid.x) * candAlpha;
        const qy = mid.y + (next.y - mid.y) * candAlpha;
        const cR = mercPointDryCell(state, rx, ry, mid.hintCell);
        const cQ = mercPointDryCell(state, qx, qy, mid.hintCell);
        if (
          cR >= 0 &&
          cQ >= 0 &&
          !crossesBuiltCurves(rx, ry, qx, qy, builtSegs) &&
          mercSegmentStaysDryLand(state, rx, ry, qx, qy, cR, 12)
        ) {
          chosenAlpha = candAlpha;
          chosenCR = cR;
          chosenCQ = cQ;
          break;
        }
      }
      if (chosenAlpha === 0) {
        for (const fbAlpha of [0.02, 0.01, 0.005]) {
          const rx = mid.x + (prev.x - mid.x) * fbAlpha;
          const ry = mid.y + (prev.y - mid.y) * fbAlpha;
          const qx = mid.x + (next.x - mid.x) * fbAlpha;
          const qy = mid.y + (next.y - mid.y) * fbAlpha;
          if (!crossesBuiltCurves(rx, ry, qx, qy, builtSegs)) {
            chosenAlpha = fbAlpha;
            break;
          }
        }
      }
      alphaAtVertex[i] = chosenAlpha;
      cellR[i] = chosenCR;
      cellQ[i] = chosenCQ;
    }

    const nextPts: MercPoint[] = [{ ...cur[0]! }];
    for (let i = 0; i < m - 1; i++) {
      const p0 = cur[i]!;
      const p1 = cur[i + 1]!;
      if (i > 0) {
        const a0 = alphaAtVertex[i]!;
        if (a0 > 0) {
          nextPts.push({
            x: p0.x + (p1.x - p0.x) * a0,
            y: p0.y + (p1.y - p0.y) * a0,
            hintCell: cellQ[i]! >= 0 ? cellQ[i]! : p0.hintCell,
          });
        } else {
          nextPts.push({ ...p0 });
        }
      }
      if (i < m - 2) {
        const a1 = alphaAtVertex[i + 1]!;
        if (a1 > 0) {
          nextPts.push({
            x: p1.x + (p0.x - p1.x) * a1,
            y: p1.y + (p0.y - p1.y) * a1,
            hintCell: cellR[i + 1]! >= 0 ? cellR[i + 1]! : p1.hintCell,
          });
        }
      }
    }
    nextPts.push({ ...cur[m - 1]! });
    cur = nextPts;
  }

  return cur;
}

const MIN_MERC_STEP = 1.5e-6;

function snapMercToFloat32(mx: number, my: number): [number, number] {
  const [lon, lat] = mercatorNormalizedToLonLat(mx, my);
  return lonLatToMercatorNormalized(Math.fround(lon), Math.fround(lat));
}

function pruneFloat32MicroStepsMercator(
  state: WorldState,
  pts: ReadonlyArray<MercPoint>,
  builtSegs: ReadonlyArray<CurveSeg> = [],
): MercPoint[] {
  if (pts.length <= 6) return pts.slice();
  const working = pts.slice();
  const snapped = working.map((p) => snapMercToFloat32(p.x, p.y));
  const blocked = new Set<number>();
  while (working.length > 6) {
    let bestIdx = -1;
    let bestScore = Infinity;
    for (let i = 1; i < working.length - 1; i++) {
      if (blocked.has(i)) continue;
      const prev = snapped[i - 1]!;
      const curr = snapped[i]!;
      const next = snapped[i + 1]!;
      const dPrev = Math.hypot(curr[0] - prev[0], curr[1] - prev[1]);
      const dNext = Math.hypot(next[0] - curr[0], next[1] - curr[1]);
      const minAdj = Math.min(dPrev, dNext);
      if (minAdj >= MIN_MERC_STEP) continue;
      const dBridge = Math.hypot(next[0] - prev[0], next[1] - prev[1]);
      if (dBridge > MIN_MERC_STEP * 8) continue;

      // Ensure collapsing `curr` never sharpens an adjacent Float32 vertex angle above 12°
      if (i >= 2) {
        const p2 = snapped[i - 2]!;
        if (deflectionDeg3(p2[0], p2[1], prev[0], prev[1], next[0], next[1]) > 12.0) continue;
      }
      if (i <= working.length - 3) {
        const n2 = snapped[i + 2]!;
        if (deflectionDeg3(prev[0], prev[1], next[0], next[1], n2[0], n2[1]) > 12.0) continue;
      }
      if (minAdj < bestScore) {
        bestScore = minAdj;
        bestIdx = i;
      }
    }
    if (bestIdx < 0) break;
    const a = working[bestIdx - 1]!;
    const b = working[bestIdx + 1]!;
    if (
      crossesBuiltCurves(a.x, a.y, b.x, b.y, builtSegs) ||
      !mercSegmentStaysDryLand(state, a.x, a.y, b.x, b.y, a.hintCell, 6)
    ) {
      blocked.add(bestIdx);
      continue;
    }
    working.splice(bestIdx, 1);
    snapped.splice(bestIdx, 1);
    blocked.clear();
  }
  return working;
}

function roundResidualCornersMercator(
  state: WorldState,
  pts: ReadonlyArray<MercPoint>,
  maxAllowedDeg: number = 9.8,
  builtSegs: ReadonlyArray<CurveSeg> = [],
): MercPoint[] {
  let smoothed = pts.slice();
  for (let pass = 0; pass < 10; pass++) {
    let hadSharp = false;
    const refined: MercPoint[] = [smoothed[0]!];
    for (let i = 1; i < smoothed.length - 1; i++) {
      const prevRef = refined[refined.length - 1]!;
      const a = smoothed[i - 1]!;
      const b = smoothed[i]!;
      const c = smoothed[i + 1]!;
      const deflDeg = deflectionDeg3(prevRef.x, prevRef.y, b.x, b.y, c.x, c.y);
      if (deflDeg > maxAllowedDeg) {
        let rounded = false;
        for (const alpha of [0.32, 0.24, 0.17, 0.11, 0.07, 0.04, 0.02, 0.008]) {
          const [q1x, q1y] = snapMercToFloat32(
            b.x + (a.x - b.x) * alpha,
            b.y + (a.y - b.y) * alpha,
          );
          const [q2x, q2y] = snapMercToFloat32(
            b.x + (c.x - b.x) * alpha,
            b.y + (c.y - b.y) * alpha,
          );
          const [prevSx, prevSy] = snapMercToFloat32(prevRef.x, prevRef.y);
          const [csx, csy] = snapMercToFloat32(c.x, c.y);
          const c1 = mercPointDryCell(state, q1x, q1y, b.hintCell);
          const c2 = mercPointDryCell(state, q2x, q2y, b.hintCell);
          if (
            c1 >= 0 &&
            c2 >= 0 &&
            !crossesBuiltCurves(prevSx, prevSy, q1x, q1y, builtSegs) &&
            !crossesBuiltCurves(q1x, q1y, q2x, q2y, builtSegs) &&
            !crossesBuiltCurves(q2x, q2y, csx, csy, builtSegs) &&
            mercSegmentStaysDryLand(state, q1x, q1y, q2x, q2y, c1, 8)
          ) {
            refined.push(
              { x: q1x, y: q1y, hintCell: c1 },
              { x: q2x, y: q2y, hintCell: c2 },
            );
            rounded = true;
            hadSharp = true;
            break;
          }
        }
        if (!rounded) {
          refined.push(b);
        }
      } else {
        refined.push(b);
      }
    }
    refined.push(smoothed[smoothed.length - 1]!);
    smoothed = refined;
    if (!hadSharp) break;
  }
  return pruneFloat32MicroStepsMercator(state, smoothed, builtSegs);
}

function buildSmoothChainMercator(
  state: WorldState,
  cellChain: ReadonlyArray<number>,
  nodeNx: Float64Array,
  nodeNy: Float64Array,
  startTangent: [number, number] | null,
  endTangent: [number, number] | null,
  builtSegs: ReadonlyArray<CurveSeg> = [],
): MercPoint[] {
  const { mesh } = state;
  const raw: MercPoint[] = [];

  for (let i = 0; i < cellChain.length; i++) {
    const c = cellChain[i]!;
    const pCurr: MercPoint = { x: nodeNx[c]!, y: nodeNy[c]!, hintCell: c };
    if (i > 0) {
      const prev = raw[raw.length - 1]!;
      if (
        !mercSegmentStaysDryLand(state, prev.x, prev.y, pCurr.x, pCurr.y, prev.hintCell, 12) ||
        crossesBuiltCurves(prev.x, prev.y, pCurr.x, pCurr.y, builtSegs)
      ) {
        const edge = getSharedVoronoiEdge(mesh, cellChain[i - 1]!, c);
        if (edge) {
          for (const alpha of [0.5, 0.35, 0.65, 0.2, 0.8, 0.1, 0.9]) {
            const ex = edge.v0[0] + (edge.v1[0] - edge.v0[0]) * alpha;
            const ey = edge.v0[1] + (edge.v1[1] - edge.v0[1]) * alpha;
            const [mx, my] = lonLatToMercatorNormalized(ex, ey);
            const cMid = mercPointDryCell(state, mx, my, prev.hintCell);
            if (
              cMid >= 0 &&
              !crossesBuiltCurves(prev.x, prev.y, mx, my, builtSegs) &&
              !crossesBuiltCurves(mx, my, pCurr.x, pCurr.y, builtSegs) &&
              mercSegmentStaysDryLand(state, prev.x, prev.y, mx, my, prev.hintCell, 10) &&
              mercSegmentStaysDryLand(state, mx, my, pCurr.x, pCurr.y, c, 10)
            ) {
              raw.push({ x: mx, y: my, hintCell: cMid });
              break;
            }
          }
        }
      }
    }
    raw.push(pCurr);
  }

  for (let pass = 0; pass < 3; pass++) {
    for (let i = 1; i < raw.length - 1; i++) {
      const prev = raw[i - 1]!;
      const curr = raw[i]!;
      const next = raw[i + 1]!;
      const rx = curr.x * 0.44 + (prev.x + next.x) * 0.28;
      const ry = curr.y * 0.44 + (prev.y + next.y) * 0.28;
      const cR = mercPointDryCell(state, rx, ry, curr.hintCell);
      if (
        cR >= 0 &&
        !crossesBuiltCurves(prev.x, prev.y, rx, ry, builtSegs) &&
        !crossesBuiltCurves(rx, ry, next.x, next.y, builtSegs) &&
        mercSegmentStaysDryLand(state, prev.x, prev.y, rx, ry, prev.hintCell, 10) &&
        mercSegmentStaysDryLand(state, rx, ry, next.x, next.y, cR, 10)
      ) {
        curr.x = rx;
        curr.y = ry;
        curr.hintCell = cR;
      }
    }
  }

  const withHandles: MercPoint[] = [raw[0]!];
  if (startTangent && raw.length >= 2) {
    const p0 = raw[0]!;
    const p1 = raw[1]!;
    const segLen = Math.hypot(p1.x - p0.x, p1.y - p0.y);
    let addedStart = false;
    for (const frac of [0.34, 0.22, 0.13, 0.07, 0.035, 0.016, 0.007, 0.003]) {
      const hx = p0.x + startTangent[0] * segLen * frac;
      const hy = p0.y + startTangent[1] * segLen * frac;
      const cH = mercPointDryCell(state, hx, hy, p0.hintCell);
      if (
        cH >= 0 &&
        !crossesBuiltCurves(p0.x, p0.y, hx, hy, builtSegs) &&
        !crossesBuiltCurves(hx, hy, p1.x, p1.y, builtSegs) &&
        mercSegmentStaysDryLand(state, p0.x, p0.y, hx, hy, p0.hintCell, 8) &&
        mercSegmentStaysDryLand(state, hx, hy, p1.x, p1.y, cH, 10)
      ) {
        withHandles.push({ x: hx, y: hy, hintCell: cH });
        addedStart = true;
        break;
      }
    }
    if (!addedStart) {
      const hx = p0.x + startTangent[0] * segLen * 0.0015;
      const hy = p0.y + startTangent[1] * segLen * 0.0015;
      if (
        !crossesBuiltCurves(p0.x, p0.y, hx, hy, builtSegs) &&
        !crossesBuiltCurves(hx, hy, p1.x, p1.y, builtSegs)
      ) {
        withHandles.push({ x: hx, y: hy, hintCell: p0.hintCell });
      }
    }
  }

  for (let i = 1; i < raw.length - 1; i++) {
    withHandles.push(raw[i]!);
  }

  if (endTangent && raw.length >= 2) {
    const pPrev = withHandles[withHandles.length - 1]!;
    const pLast = raw[raw.length - 1]!;
    const segLen = Math.hypot(pLast.x - pPrev.x, pLast.y - pPrev.y);
    let addedEnd = false;
    for (const frac of [0.34, 0.22, 0.13, 0.07, 0.035, 0.016, 0.007, 0.003]) {
      const hx = pLast.x - endTangent[0] * segLen * frac;
      const hy = pLast.y - endTangent[1] * segLen * frac;
      const cH = mercPointDryCell(state, hx, hy, pLast.hintCell);
      if (
        cH >= 0 &&
        !crossesBuiltCurves(pPrev.x, pPrev.y, hx, hy, builtSegs) &&
        !crossesBuiltCurves(hx, hy, pLast.x, pLast.y, builtSegs) &&
        mercSegmentStaysDryLand(state, pPrev.x, pPrev.y, hx, hy, pPrev.hintCell, 10) &&
        mercSegmentStaysDryLand(state, hx, hy, pLast.x, pLast.y, pLast.hintCell, 8)
      ) {
        withHandles.push({ x: hx, y: hy, hintCell: cH });
        addedEnd = true;
        break;
      }
    }
    if (!addedEnd) {
      const hx = pLast.x - endTangent[0] * segLen * 0.0015;
      const hy = pLast.y - endTangent[1] * segLen * 0.0015;
      if (
        !crossesBuiltCurves(pPrev.x, pPrev.y, hx, hy, builtSegs) &&
        !crossesBuiltCurves(hx, hy, pLast.x, pLast.y, builtSegs)
      ) {
        withHandles.push({ x: hx, y: hy, hintCell: pLast.hintCell });
      }
    }
  }
  withHandles.push(raw[raw.length - 1]!);

  const smoothed = roundResidualCornersMercator(
    state,
    dryLandChaikinSmooth(state, withHandles, 4, builtSegs),
    9.8,
    builtSegs,
  );

  const minTargetCount = Math.max(10, (cellChain.length - 1) * 5 + 3);
  let result =
    smoothed.length <= minTargetCount * 2
      ? smoothed
      : (() => {
          const stride = Math.max(1, Math.floor(smoothed.length / (minTargetCount * 1.6)));
          const compact: MercPoint[] = [smoothed[0]!, smoothed[1]!];
          for (let i = 2; i < smoothed.length - 2; i++) {
            const prev = compact[compact.length - 1]!;
            const curr = smoothed[i]!;
            const next = smoothed[i + 1]!;
            const defl = deflectionDeg3(prev.x, prev.y, curr.x, curr.y, next.x, next.y);
            if (
              i % stride === 0 ||
              defl > 2.0 ||
              crossesBuiltCurves(prev.x, prev.y, next.x, next.y, builtSegs)
            ) {
              compact.push(curr);
            }
          }
          const penultimate = smoothed[smoothed.length - 2]!;
          const prevBeforePen = compact[compact.length - 1]!;
          if (crossesBuiltCurves(prevBeforePen.x, prevBeforePen.y, penultimate.x, penultimate.y, builtSegs)) {
            return smoothed;
          }
          compact.push(penultimate, smoothed[smoothed.length - 1]!);
          return roundResidualCornersMercator(state, compact, 9.8, builtSegs);
        })();

  while (result.length < minTargetCount && result.length >= 2) {
    const expanded: MercPoint[] = [result[0]!];
    for (let i = 0; i < result.length - 1; i++) {
      const a = result[i]!;
      const b = result[i + 1]!;
      expanded.push({ x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5, hintCell: a.hintCell }, b);
    }
    result = expanded;
  }
  return result;
}

function mercPointsToLonLatFloat32(
  pts: ReadonlyArray<MercPoint>,
  exactStart: Point2D,
  exactEnd: Point2D,
  settlementByCell: ReadonlyMap<number, Settlement>,
  nodeNx: Float64Array,
  nodeNy: Float64Array,
): Float32Array {
  let working = pts.slice();
  while (working.length < 4 && working.length >= 2) {
    const expanded: MercPoint[] = [working[0]!];
    for (let i = 0; i < working.length - 1; i++) {
      const a = working[i]!;
      const b = working[i + 1]!;
      expanded.push({ x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5, hintCell: a.hintCell }, b);
    }
    working = expanded;
  }

  const out = new Float32Array(working.length * 2);
  for (let i = 0; i < working.length; i++) {
    if (i === 0) {
      out[0] = Math.fround(exactStart[0]);
      out[1] = Math.fround(exactStart[1]);
    } else if (i === working.length - 1) {
      out[i * 2] = Math.fround(exactEnd[0]);
      out[i * 2 + 1] = Math.fround(exactEnd[1]);
    } else {
      const p = working[i]!;
      const s = settlementByCell.get(p.hintCell);
      if (
        s &&
        Math.abs(p.x - nodeNx[p.hintCell]!) < 1e-12 &&
        Math.abs(p.y - nodeNy[p.hintCell]!) < 1e-12
      ) {
        out[i * 2] = Math.fround(s.lon);
        out[i * 2 + 1] = Math.fround(s.lat);
      } else {
        const [lon, lat] = mercatorNormalizedToLonLat(p.x, p.y);
        out[i * 2] = Math.fround(lon);
        out[i * 2 + 1] = Math.fround(lat);
      }
    }
  }
  return out;
}

/**
 * How much rail a world gets and where its lines go (rail rework, design §10). Rail is built only
 * when `transportTech.rail` is on; these limits set how much each polity builds.
 */
export const RAIL_NETWORK_RULES = {
  /** A polity builds rail on a landmass only if its settlements there hold at least this many people. */
  minPolityPopulation: 40_000,
  /** Besides provincial seats, municipal towns at least this large are trunk destinations. */
  largeTownPopulation: 10_000,
  /** Most trunk destinations (E.2) per polity per landmass, by gravity; provincial seats are always destinations. */
  maxTrunkTargetsPerPolity: 6,
  /** Most ports (E.3) per polity per landmass, largest first. */
  maxPortsPerPolity: 2,
  /** A frontier town lies within this many cells of a bordering polity's land. */
  frontierHops: 3,
  /** A bulk line (E.1) runs to a port no farther than this, straight-line metres. */
  maxBulkLineMeters: 160_000,
  /** A bulk line whose nearest station is within this many straight-line metres of the network is tied into it. */
  bulkTieInMeters: 320_000,
  /** Extra length a line accepts to call at a town on the way, per town, as a share of the direct line. */
  detourAllowance: { none: 0.1, municipal: 0.15, provincial: 0.25, capital: 0.35 },
  /** Most extra length a line accepts for all its calls together, as a share of the direct line. */
  maxTotalDetour: 0.45,
  /** A line that would leave a terminus back beside its only track is costed this much more when choosing where it starts. */
  terminusHairpinCostFactor: 1.6,
  /** Most towns a line adds as calls between its two destinations. */
  maxCallsPerLine: 6,
} as const;

/**
 * Rail network as lines through stations (rail rework, design §10).
 * - Stations are existing settlements. A settlement whose cell the track passes is a station, and
 *   one route is emitted per stretch of track between two consecutive stations.
 * - Tracks join or part only at a station: new track may meet existing track only at a settlement
 *   cell, and outside settlements every track cell has exactly two track neighbours.
 * - Lines are planned in order: bulk exporters to the nearest port or river port (may stand alone);
 *   each capital (or, on a landmass without its capital, its largest port) to its polity's large
 *   settlements by gravity; to its ports and frontier towns; bordering networks joined at their
 *   nearest stations; finally any remaining pieces on a landmass joined, so each landmass has one
 *   network plus standalone bulk lines. Every non-bulk line starts at a station on the network.
 * - A line calls at towns near its course when the detour is small, and never passes a town in the
 *   next cell without calling there.
 * Rail does not read roads.
 */
export function generateEngineeredRailRoutes(
  state: WorldState,
  orderedSettlements: ReadonlyArray<Settlement>,
  riverThreshold: number,
  startRouteId: number,
  existingPinnedRailRoutes: ReadonlyArray<Route>,
  waterPortIds: ReadonlySet<number>,
): Route[] {
  const { meta, mesh, cells } = state;
  if (orderedSettlements.length < 2) return [];
  const R = meta.planetRadiusMeters;

  const settlementByCell = new Map<number, Settlement>();
  for (const s of orderedSettlements) {
    if (!settlementByCell.has(s.cellId)) settlementByCell.set(s.cellId, s);
  }
  const settlementCells = new Set<number>(settlementByCell.keys());
  // Only the settlement that owns its cell can be a station.
  const stationable = orderedSettlements.filter((s) => settlementByCell.get(s.cellId) === s);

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

  const capitals = stationable.filter((s) => s.administrativeTier === 'capital');
  const capitalCells = new Set<number>(capitals.map((s) => s.cellId));
  const heMetrics = precomputeHalfEdgeMetrics(state, riverThreshold);
  const railScratch = createRailSearchScratch(mesh.cellNeighborIds.length);
  const railGraph = new PlanarRailGraphState(state, nodeNx, nodeNy, capitalCells);
  const landComp = computeDryLandComponents(state);
  const dist = (a: Settlement, b: Settlement): number => haversineMeters(a.lon, a.lat, b.lon, b.lat, R);

  // Stations joined by track: union-find over settlement ids; a piece is "network" once it holds a seed.
  const parent = new Map<number, number>();
  const find = (x: number): number => {
    let root = x;
    while ((parent.get(root) ?? root) !== root) root = parent.get(root)!;
    let cur = x;
    while (cur !== root) {
      const next = parent.get(cur) ?? cur;
      parent.set(cur, root);
      cur = next;
    }
    return root;
  };
  const seedRoot = new Set<number>();
  const union = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return;
    const [keep, drop] = ra < rb ? [ra, rb] : [rb, ra];
    parent.set(drop, keep);
    if (seedRoot.has(drop)) {
      seedRoot.delete(drop);
      seedRoot.add(keep);
    }
  };
  const isNetwork = (id: number): boolean => seedRoot.has(find(id));
  const stations = new Set<number>();

  // Track between two consecutive stations, keyed by unordered station pair, cells low id → high id.
  const chainByPair = new Map<string, number[]>();
  const pairKeyOf = (a: number, b: number): string => `${Math.min(a, b)}:${Math.max(a, b)}`;
  const splitAtStations = (path: ReadonlyArray<number>): number[][] => {
    const out: number[][] = [];
    let start = -1;
    for (let i = 0; i < path.length; i++) {
      if (!settlementCells.has(path[i]!)) continue;
      if (start >= 0 && i > start) out.push(path.slice(start, i + 1));
      start = i;
    }
    return out;
  };
  const registerPath = (path: ReadonlyArray<number>): void => {
    for (const c of path) {
      const s = settlementByCell.get(c);
      if (s) {
        stations.add(s.id);
        railGraph.markStation(c);
      }
    }
    for (const seg of splitAtStations(path)) {
      const a = settlementByCell.get(seg[0]!)!;
      const b = settlementByCell.get(seg[seg.length - 1]!)!;
      if (a.id === b.id) continue;
      const key = pairKeyOf(a.id, b.id);
      if (!chainByPair.has(key)) chainByPair.set(key, a.id < b.id ? seg.slice() : seg.slice().reverse());
      union(a.id, b.id);
    }
  };

  const pinnedEdges = new Set<string>();
  for (const r of existingPinnedRailRoutes) {
    const path = Array.from(r.cellPath);
    railGraph.addPath(path);
    for (let i = 0; i + 1 < path.length; i++) pinnedEdges.add(edgeKey(path[i]!, path[i + 1]!));
    registerPath(path);
    stations.add(r.fromSettlementId);
    stations.add(r.toSettlementId);
    union(r.fromSettlementId, r.toSettlementId);
  }

  const halfEdgeOf = (u: number, v: number): number => {
    const e = mesh.cellNeighborOffsets[u + 1]!;
    for (let he = mesh.cellNeighborOffsets[u]!; he < e; he++) {
      if (mesh.cellNeighborIds[he] === v) return he;
    }
    return -1;
  };
  const isNeighbour = (u: number, v: number): boolean => halfEdgeOf(u, v) >= 0;
  /** A new track edge u → v: dry, within the pass envelope, and crossing no built track. */
  const canLayEdge = (u: number, v: number): boolean => {
    const he = halfEdgeOf(u, v);
    if (he < 0) return false;
    const vd = heMetrics.validDry[he]!;
    if (vd !== 1) return false;
    return !railGraph.wouldCrossExisting(he, u, v);
  };

  const avoid = new Uint8Array(mesh.cellCount);
  const routeLeg = (a: number, b: number, emergency: boolean): EngineeredPathResult | null => {
    let res = findEngineeredRailPath(state, heMetrics, a, b, railGraph, settlementCells, false, false, railScratch, avoid);
    if (!res && emergency) {
      res = findEngineeredRailPath(state, heMetrics, a, b, railGraph, settlementCells, false, true, railScratch, avoid);
    }
    return res;
  };

  const removeLoops = (path: ReadonlyArray<number>): number[] => {
    const out: number[] = [];
    const at = new Map<number, number>();
    for (const c of path) {
      const k = at.get(c);
      if (k !== undefined) {
        for (let i = k + 1; i < out.length; i++) at.delete(out[i]!);
        out.length = k + 1;
        continue;
      }
      at.set(c, out.length);
      out.push(c);
    }
    return out;
  };

  /** Stretches between two stations that already have track between them ride that track. */
  const reuseStationPairs = (path: ReadonlyArray<number>): number[] => {
    const out: number[] = [path[0]!];
    let start = 0;
    for (let i = 1; i < path.length; i++) {
      if (!settlementCells.has(path[i]!) && i !== path.length - 1) continue;
      const seg = path.slice(start, i + 1);
      const a = settlementByCell.get(seg[0]!);
      const b = settlementByCell.get(seg[seg.length - 1]!);
      let use = seg;
      if (a && b && a.id !== b.id) {
        const chain = chainByPair.get(pairKeyOf(a.id, b.id));
        if (chain) use = a.id < b.id ? chain : chain.slice().reverse();
      } else if (a && b && a.id === b.id) {
        use = [seg[0]!];
      }
      for (let k = 1; k < use.length; k++) out.push(use[k]!);
      start = i;
    }
    return out;
  };

  /**
   * A line never runs in the cell next to a town without calling there: route it through the town
   * when the two cells either side of it are its neighbours. Returns the settlement it could not
   * fit, if any.
   */
  const callAtAdjacentTowns = (pathIn: ReadonlyArray<number>): { path: number[]; failed: Settlement | null } => {
    let path = pathIn.slice();
    for (let guard = 0; guard < 64; guard++) {
      const onPath = new Set(path);
      let fix: Settlement | null = null;
      let lo = -1;
      let hi = -1;
      for (let i = 0; i < path.length && !fix; i++) {
        const c = path[i]!;
        if (railGraph.nodes.has(c) && !settlementCells.has(c)) continue; // existing track is already clear
        const e = mesh.cellNeighborOffsets[c + 1]!;
        for (let k = mesh.cellNeighborOffsets[c]!; k < e; k++) {
          const nb = mesh.cellNeighborIds[k]!;
          const s = settlementByCell.get(nb);
          if (!s || onPath.has(nb) || railGraph.nodes.has(nb)) continue;
          fix = s;
          break;
        }
      }
      if (!fix) return { path, failed: null };
      for (let i = 0; i < path.length; i++) {
        if (!isNeighbour(path[i]!, fix.cellId)) continue;
        if (lo < 0) lo = i;
        hi = i;
      }
      const x = fix.cellId;
      const removedHasStation = (a: number, b: number): boolean => {
        for (let k = a; k <= b; k++) if (settlementCells.has(path[k]!)) return true;
        return false;
      };
      let next: number[] | null = null;
      if (hi > lo && !removedHasStation(lo + 1, hi - 1) && canLayEdge(path[lo]!, x) && canLayEdge(x, path[hi]!)) {
        next = [...path.slice(0, lo + 1), x, ...path.slice(hi)];
      } else if (hi === lo) {
        const c = path[lo]!;
        const prev = lo > 0 ? path[lo - 1]! : -1;
        const nxt = lo + 1 < path.length ? path[lo + 1]! : -1;
        if (!settlementCells.has(c) && prev >= 0 && nxt >= 0 && isNeighbour(prev, x) && isNeighbour(x, nxt) && canLayEdge(prev, x) && canLayEdge(x, nxt)) {
          next = [...path.slice(0, lo), x, ...path.slice(lo + 1)];
        } else if (nxt >= 0 && isNeighbour(x, nxt) && canLayEdge(c, x) && canLayEdge(x, nxt)) {
          next = [...path.slice(0, lo + 1), x, ...path.slice(lo + 1)];
        } else if (prev >= 0 && isNeighbour(prev, x) && canLayEdge(prev, x) && canLayEdge(x, c)) {
          next = [...path.slice(0, lo), x, ...path.slice(lo)];
        }
      }
      if (!next) return { path, failed: fix };
      path = removeLoops(next);
    }
    return { path, failed: null };
  };

  const segCrossesAny = (path: ReadonlyArray<number>, others: ReadonlyArray<ReadonlyArray<number>>): boolean => {
    for (let i = 0; i + 1 < path.length; i++) {
      const u = path[i]!;
      const v = path[i + 1]!;
      for (const o of others) {
        for (let k = 0; k + 1 < o.length; k++) {
          const a = o[k]!;
          const b = o[k + 1]!;
          if (a === u || a === v || b === u || b === v) continue;
          if (segmentsProperlyCross2D(nodeNx[u]!, nodeNy[u]!, nodeNx[v]!, nodeNy[v]!, nodeNx[a]!, nodeNy[a]!, nodeNx[b]!, nodeNy[b]!)) return true;
        }
      }
    }
    return false;
  };

  const allowanceOf = (s: Settlement): number => RAIL_NETWORK_RULES.detourAllowance[s.administrativeTier];

  /**
   * Towns near the direct path from `a` to `b` worth a call, in order along it (D). A call adds
   * about twice the town's distance from the path; it is worth it while that stays within the
   * town's allowance (a share of the path length, larger for larger towns) and all calls together
   * stay within maxTotalDetour.
   */
  const chooseCalls = (a: Settlement, b: Settlement, path: ReadonlyArray<number>): Settlement[] => {
    let L = 0;
    for (let i = 0; i + 1 < path.length; i++) {
      L += haversineMeters(mesh.cellLon[path[i]!]!, mesh.cellLat[path[i]!]!, mesh.cellLon[path[i + 1]!]!, mesh.cellLat[path[i + 1]!]!, R);
    }
    if (L < 1 || path.length < 3) return [];
    const land = landComp[a.cellId];
    const onPath = new Set(path);
    const cands: Array<{ s: Settlement; at: number; extra: number; near: boolean }> = [];
    for (const s of stationable) {
      if (s.id === a.id || s.id === b.id || landComp[s.cellId] !== land || railGraph.nodes.has(s.cellId)) continue;
      if (onPath.has(s.cellId)) continue;
      const maxExtra = Math.max(allowanceOf(s) * L, 0);
      let best = Infinity;
      let at = -1;
      for (let i = 1; i + 1 < path.length; i++) {
        const c = path[i]!;
        const d = haversineMeters(s.lon, s.lat, mesh.cellLon[c]!, mesh.cellLat[c]!, R);
        if (d < best) {
          best = d;
          at = i;
        }
      }
      const extra = 2 * best;
      // A town within two cells of the line always gets a call: passing that close without a station reads wrong.
      const near = railGraph.ringOf(s.cellId).some((c) => onPath.has(c));
      if (at < 0 || (!near && extra > maxExtra)) continue;
      cands.push({ s, at, extra: near ? 0 : extra, near });
    }
    cands.sort(
      (p, q) =>
        Number(q.near) - Number(p.near) ||
        allowanceOf(q.s) - allowanceOf(p.s) ||
        q.s.population - p.s.population ||
        p.s.id - q.s.id,
    );
    const chosen: Array<{ s: Settlement; at: number }> = [];
    let extraTotal = 0;
    for (const c of cands) {
      if (chosen.length >= RAIL_NETWORK_RULES.maxCallsPerLine) break;
      if (extraTotal + c.extra > RAIL_NETWORK_RULES.maxTotalDetour * L) continue;
      extraTotal += c.extra;
      chosen.push(c);
    }
    chosen.sort((p, q) => p.at - q.at || p.s.id - q.s.id);
    return chosen.map((c) => c.s);
  };

  /**
   * Plans a line from station `a` to `b`, calling at towns on the way. Returns the cell path or null.
   * `direct` may carry an already computed direct path from `a` to `b`.
   */
  const planLine = (
    a: Settlement,
    b: Settlement,
    opts: { calls: boolean; emergency: boolean },
    directIn?: EngineeredPathResult | null,
  ): number[] | null => {
    for (let attempt = 0; attempt < 4; attempt++) {
      const direct = attempt === 0 && directIn !== undefined ? directIn : routeLeg(a.cellId, b.cellId, opts.emergency);
      if (!direct) break;
      let path = direct.path;
      const calls = opts.calls ? chooseCalls(a, b, direct.path) : [];
      if (calls.length > 0) {
        const way = [a, ...calls, b];
        const legs: number[][] = [];
        let cost = 0;
        const blockedNow: number[] = [];
        let ok = true;
        for (let i = 0; i + 1 < way.length; i++) {
          const leg = routeLeg(way[i]!.cellId, way[i + 1]!.cellId, opts.emergency);
          if (!leg || segCrossesAny(leg.path, legs)) {
            ok = false;
            break;
          }
          legs.push(leg.path);
          cost += leg.cost;
          for (const c of leg.path) {
            if (!settlementCells.has(c) && avoid[c] === 0) {
              avoid[c] = 1;
              blockedNow.push(c);
            }
          }
        }
        for (const c of blockedNow) avoid[c] = 0;
        let allow = 0;
        for (const s of calls) allow += allowanceOf(s);
        if (ok && cost <= direct.cost * (1 + Math.min(allow, RAIL_NETWORK_RULES.maxTotalDetour) + 0.15)) {
          path = [legs[0]![0]!];
          for (const leg of legs) for (let k = 1; k < leg.length; k++) path.push(leg[k]!);
        }
      }
      path = reuseStationPairs(removeLoops(path));
      const called = callAtAdjacentTowns(path);
      if (!called.failed) return reuseStationPairs(removeLoops(called.path));
      // The town could not be fitted onto the line: keep the line clear of it and plan again.
      const x = called.failed.cellId;
      const e = mesh.cellNeighborOffsets[x + 1]!;
      for (let k = mesh.cellNeighborOffsets[x]!; k < e; k++) {
        const nb = mesh.cellNeighborIds[k]!;
        if (!settlementCells.has(nb)) avoidPersistent.push(nb);
        if (!settlementCells.has(nb)) avoid[nb] = 1;
      }
    }
    return null;
  };
  const avoidPersistent: number[] = [];
  const clearAvoid = (): void => {
    for (const c of avoidPersistent) avoid[c] = 0;
    avoidPersistent.length = 0;
  };

  const commit = (path: ReadonlyArray<number>): void => {
    railGraph.addPath(path);
    registerPath(path);
  };

  /** Plans and lays a line from the best network station to `target` (F). */
  const lineFromNetwork = (root: number, origin: Settlement, target: Settlement): boolean => {
    const land = landComp[target.cellId];
    const pool = stationable.filter(
      (s) => s.id !== target.id && landComp[s.cellId] === land && find(s.id) === root && (stations.has(s.id) || s.id === origin.id),
    );
    if (pool.length === 0) return false;
    const dOT = dist(origin, target);
    const ranked = pool
      .map((s) => {
        const dST = dist(s, target);
        return { s, score: dST + 0.25 * Math.max(0, dist(origin, s) + dST - dOT) };
      })
      .sort((p, q) => p.score - q.score || p.s.id - q.s.id)
      .slice(0, 3);
    let best: { s: Settlement; res: EngineeredPathResult; score: number } | null = null;
    for (const { s, score } of ranked) {
      const res = routeLeg(s.cellId, target.cellId, false);
      if (!res) continue;
      let total = res.cost * (1 + (score - dist(s, target)) / Math.max(1, dist(s, target) + 1));
      // Branching back out of a terminus beside its only track makes a hairpin: prefer another station.
      const tracks = railGraph.nodeNeighbors.get(s.cellId);
      if (tracks && tracks.size === 1) {
        const [only] = tracks;
        const ex = nodeNx[only!]! - nodeNx[s.cellId]!;
        const ey = nodeNy[only!]! - nodeNy[s.cellId]!;
        const tx = nodeNx[target.cellId]! - nodeNx[s.cellId]!;
        const ty = nodeNy[target.cellId]! - nodeNy[s.cellId]!;
        const l = Math.hypot(ex, ey) * Math.hypot(tx, ty);
        if (l > 0 && (ex * tx + ey * ty) / l > 0) total *= RAIL_NETWORK_RULES.terminusHairpinCostFactor;
      }
      if (!best || total < best.score) best = { s, res, score: total };
    }
    if (!best) return false;
    const path = planLine(best.s, target, { calls: true, emergency: false }, best.res);
    clearAvoid();
    if (!path || path.length < 2) return false;
    commit(path);
    return true;
  };

  // ---- E.1: bulk exporters to the nearest port or river port on their landmass (may stand alone).
  const bulkIds = bulkExporterIds(state, landComp);
  const bulkTonnes = (s: Settlement): number => {
    let t = 0;
    for (const g of BULK_EXPORT_GOODS) t += Math.max(0, s.economy.surplusDeficit[g] ?? 0);
    return t;
  };
  const ports = stationable.filter((s) => waterPortIds.has(s.id));
  const exporters = stationable
    .filter((s) => bulkIds.has(s.id) && !waterPortIds.has(s.id))
    .sort((p, q) => bulkTonnes(q) - bulkTonnes(p) || p.id - q.id);
  for (const ex of exporters) {
    if (stations.has(ex.id)) continue;
    let port: Settlement | null = null;
    let bestD: number = RAIL_NETWORK_RULES.maxBulkLineMeters;
    for (const p of ports) {
      if (landComp[p.cellId] !== landComp[ex.cellId]) continue;
      const d = dist(ex, p);
      if (d < bestD) {
        bestD = d;
        port = p;
      }
    }
    if (!port) continue;
    const path = planLine(ex, port, { calls: false, emergency: false });
    clearAvoid();
    if (path && path.length >= 2) commit(path);
  }

  // ---- Seeds: each polity's capital; on a landmass without its capital, its largest port.
  interface PolitySeed {
    polityId: number;
    land: number;
    seed: Settlement;
    members: Settlement[];
  }
  const groups = new Map<string, Settlement[]>();
  for (const s of stationable) {
    const land = landComp[s.cellId]!;
    if (land < 0 || s.polityId <= 0) continue;
    const key = `${s.polityId}:${land}`;
    const list = groups.get(key) ?? [];
    list.push(s);
    groups.set(key, list);
  }
  const seeds: PolitySeed[] = [];
  for (const members of groups.values()) {
    let pop = 0;
    for (const s of members) pop += s.population;
    if (pop < RAIL_NETWORK_RULES.minPolityPopulation) continue;
    const cap = members.find((s) => s.administrativeTier === 'capital');
    const seed =
      cap ??
      members
        .filter((s) => waterPortIds.has(s.id))
        .sort((p, q) => q.population - p.population || p.id - q.id)[0];
    if (!seed) continue;
    seeds.push({ polityId: seed.polityId, land: landComp[seed.cellId]!, seed, members });
  }
  seeds.sort((p, q) => q.seed.population - p.seed.population || p.seed.id - q.seed.id);
  for (const ps of seeds) seedRoot.add(find(ps.seed.id));

  const lineTo = (ps: PolitySeed, target: Settlement): void => {
    if (isNetwork(target.id) && find(target.id) === find(ps.seed.id)) return;
    lineFromNetwork(find(ps.seed.id), ps.seed, target);
  };

  // ---- E.2: capital to its polity's large settlements, by gravity (population product over distance squared).
  for (const ps of seeds) {
    const targets = ps.members
      .filter(
        (s) =>
          s.id !== ps.seed.id &&
          (s.administrativeTier === 'provincial' ||
            s.administrativeTier === 'capital' ||
            (s.administrativeTier === 'municipal' && s.population >= RAIL_NETWORK_RULES.largeTownPopulation)),
      )
      .map((s) => {
        const d = Math.max(1_000, dist(ps.seed, s)) / 1_000;
        return { s, g: (ps.seed.population * s.population) / (d * d) };
      })
      .sort((p, q) => q.g - p.g || p.s.id - q.s.id);
    // Every provincial seat is a destination; large towns fill the rest up to the limit.
    let towns = Math.max(0, RAIL_NETWORK_RULES.maxTrunkTargetsPerPolity - targets.filter((t) => t.s.administrativeTier !== 'municipal').length);
    for (const { s } of targets) {
      if (s.administrativeTier === 'municipal') {
        if (towns === 0) continue;
        towns--;
      }
      lineTo(ps, s);
    }
  }

  // ---- E.3: capital to its ports and to its frontier towns facing each bordering polity.
  const polityOfCell = cells.polityId;
  const facing = (s: Settlement): Set<number> => {
    const out = new Set<number>();
    const seen = new Set<number>([s.cellId]);
    let frontier = [s.cellId];
    for (let hop = 0; hop < RAIL_NETWORK_RULES.frontierHops; hop++) {
      const next: number[] = [];
      for (const c of frontier) {
        const e = mesh.cellNeighborOffsets[c + 1]!;
        for (let k = mesh.cellNeighborOffsets[c]!; k < e; k++) {
          const nb = mesh.cellNeighborIds[k]!;
          if (seen.has(nb) || landComp[nb] !== landComp[s.cellId]) continue;
          seen.add(nb);
          next.push(nb);
          const p = polityOfCell[nb]!;
          if (p > 0 && p !== s.polityId) out.add(p);
        }
      }
      frontier = next;
    }
    return out;
  };
  for (const ps of seeds) {
    const portTargets = ps.members
      .filter((s) => s.id !== ps.seed.id && waterPortIds.has(s.id) && s.administrativeTier !== 'none')
      .sort((p, q) => q.population - p.population || p.id - q.id)
      .slice(0, RAIL_NETWORK_RULES.maxPortsPerPolity);
    for (const s of portTargets) lineTo(ps, s);
    const bestFacing = new Map<number, Settlement>();
    for (const s of ps.members) {
      if (s.id === ps.seed.id || s.administrativeTier === 'none') continue;
      for (const q of facing(s)) {
        const cur = bestFacing.get(q);
        if (!cur || s.population > cur.population || (s.population === cur.population && s.id < cur.id)) {
          bestFacing.set(q, s);
        }
      }
    }
    for (const q of [...bestFacing.keys()].sort((x, y) => x - y)) lineTo(ps, bestFacing.get(q)!);
  }

  /** Joins two network pieces at their nearest stations; true if laid. */
  const joinPieces = (rootA: number, rootB: number, land: number, emergency: boolean): boolean => {
    const inA = stationable.filter((s) => landComp[s.cellId] === land && stations.has(s.id) && find(s.id) === rootA);
    const inB = stationable.filter((s) => landComp[s.cellId] === land && stations.has(s.id) && find(s.id) === rootB);
    // A seed without track yet is its own piece's only station.
    for (const ps of seeds) {
      if (ps.land !== land) continue;
      if (find(ps.seed.id) === rootA && !inA.includes(ps.seed)) inA.push(ps.seed);
      if (find(ps.seed.id) === rootB && !inB.includes(ps.seed)) inB.push(ps.seed);
    }
    const pairs: Array<{ a: Settlement; b: Settlement; d: number }> = [];
    for (const a of inA) for (const b of inB) pairs.push({ a, b, d: dist(a, b) });
    pairs.sort((p, q) => p.d - q.d || p.a.id - q.a.id || p.b.id - q.b.id);
    for (const { a, b } of pairs.slice(0, 4)) {
      const path = planLine(a, b, { calls: true, emergency }, undefined);
      clearAvoid();
      if (!path || path.length < 2) continue;
      commit(path);
      if (find(a.id) === find(b.id)) return true;
    }
    return false;
  };

  // ---- E.4: bordering polities' networks joined at the stations nearest each other, last.
  const borders = new Set<string>();
  for (let u = 0; u < mesh.cellCount; u++) {
    const pu = polityOfCell[u]!;
    if (pu <= 0 || landComp[u]! < 0) continue;
    const e = mesh.cellNeighborOffsets[u + 1]!;
    for (let k = mesh.cellNeighborOffsets[u]!; k < e; k++) {
      const v = mesh.cellNeighborIds[k]!;
      const pv = polityOfCell[v]!;
      if (pv > 0 && pv !== pu && landComp[v] === landComp[u]) borders.add(`${Math.min(pu, pv)}:${Math.max(pu, pv)}:${landComp[u]}`);
    }
  }
  const borderPairs: Array<{ a: PolitySeed; b: PolitySeed; d: number }> = [];
  for (let i = 0; i < seeds.length; i++) {
    for (let j = i + 1; j < seeds.length; j++) {
      const a = seeds[i]!;
      const b = seeds[j]!;
      if (a.land !== b.land) continue;
      if (!borders.has(`${Math.min(a.polityId, b.polityId)}:${Math.max(a.polityId, b.polityId)}:${a.land}`)) continue;
      borderPairs.push({ a, b, d: dist(a.seed, b.seed) });
    }
  }
  borderPairs.sort((p, q) => p.d - q.d || p.a.seed.id - q.a.seed.id || p.b.seed.id - q.b.seed.id);
  for (const { a, b } of borderPairs) {
    const ra = find(a.seed.id);
    const rb = find(b.seed.id);
    if (ra !== rb) joinPieces(ra, rb, a.land, false);
  }

  // ---- F: one network per landmass. Join the nearest remaining network pieces until one is left.
  const lands = [...new Set(seeds.map((s) => s.land))].sort((x, y) => x - y);
  for (const land of lands) {
    const failed = new Set<string>();
    for (let guard = 0; guard < 32; guard++) {
      const roots = [...new Set(seeds.filter((s) => s.land === land).map((s) => find(s.seed.id)))].sort((x, y) => x - y);
      if (roots.length < 2) break;
      // Nearest pair of pieces by their closest stations.
      const members = new Map<number, Settlement[]>();
      for (const s of stationable) {
        if (landComp[s.cellId] !== land) continue;
        const r = find(s.id);
        if (!roots.includes(r)) continue;
        if (!stations.has(s.id) && !seeds.some((ps) => ps.seed.id === s.id)) continue;
        const list = members.get(r) ?? [];
        list.push(s);
        members.set(r, list);
      }
      let bestPair: [number, number] | null = null;
      let bestD = Infinity;
      for (let i = 0; i < roots.length; i++) {
        for (let j = i + 1; j < roots.length; j++) {
          if (failed.has(`${roots[i]}:${roots[j]}`)) continue;
          for (const a of members.get(roots[i]!) ?? []) {
            for (const b of members.get(roots[j]!) ?? []) {
              const d = dist(a, b);
              if (d < bestD) {
                bestD = d;
                bestPair = [roots[i]!, roots[j]!];
              }
            }
          }
        }
      }
      if (!bestPair) break;
      if (!joinPieces(bestPair[0], bestPair[1], land, true)) failed.add(`${bestPair[0]}:${bestPair[1]}`);
    }
  }

  // ---- Bulk lines near the network are tied into it at their nearest stations (trunks absorb the
  // first lines); a bulk line stays standalone only where the network cannot reach it.
  for (const land of lands) {
    const netRoot = find(seeds.find((ps) => ps.land === land)!.seed.id);
    const loose = [
      ...new Set(
        stationable
          .filter((s) => landComp[s.cellId] === land && stations.has(s.id) && !isNetwork(s.id))
          .map((s) => find(s.id)),
      ),
    ].sort((x, y) => x - y);
    for (const root of loose) {
      if (find(root) !== root || isNetwork(root)) continue;
      let near = Infinity;
      for (const a of stationable) {
        if (landComp[a.cellId] !== land || !stations.has(a.id) || find(a.id) !== root) continue;
        for (const b of stationable) {
          if (landComp[b.cellId] !== land || find(b.id) !== find(netRoot)) continue;
          if (!stations.has(b.id) && !seeds.some((ps) => ps.seed.id === b.id)) continue;
          near = Math.min(near, dist(a, b));
        }
      }
      if (near <= RAIL_NETWORK_RULES.bulkTieInMeters) joinPieces(find(netRoot), root, land, false);
    }
  }

  if (railGraph.edges.size === 0) return [];
  return emitStationToStationRoutes(
    state,
    railGraph,
    settlementByCell,
    nodeNx,
    nodeNy,
    pinnedEdges,
    existingPinnedRailRoutes,
    startRouteId,
  );
}

/** One rail route per stretch of track between two consecutive stations, smoothed. */
function emitStationToStationRoutes(
  state: WorldState,
  railGraph: PlanarRailGraphState,
  settlementByCell: ReadonlyMap<number, Settlement>,
  nodeNx: Float64Array,
  nodeNy: Float64Array,
  pinnedEdges: ReadonlySet<string>,
  existingPinnedRailRoutes: ReadonlyArray<Route>,
  startRouteId: number,
): Route[] {
  interface Chain {
    u: number;
    v: number;
    cells: number[];
    dirAtU: [number, number];
    dirAtV: [number, number];
  }
  const chains: Chain[] = [];
  const visited = new Set<string>();
  const nodes = [...railGraph.nodeNeighbors.keys()]
    .filter((c) => settlementByCell.has(c) || railGraph.nodeNeighbors.get(c)!.size !== 2)
    .sort((a, b) => a - b);
  const isStop = new Set(nodes);
  for (const start of nodes) {
    const nbs = [...railGraph.nodeNeighbors.get(start)!].sort((a, b) => a - b);
    for (const first of nbs) {
      if (visited.has(edgeKey(start, first))) continue;
      visited.add(edgeKey(start, first));
      const cellsOut = [start, first];
      let prev = start;
      let cur = first;
      while (!isStop.has(cur)) {
        let next = -1;
        for (const cand of railGraph.nodeNeighbors.get(cur)!) {
          if (cand !== prev && !visited.has(edgeKey(cur, cand))) {
            next = cand;
            break;
          }
        }
        if (next === -1) break;
        visited.add(edgeKey(cur, next));
        cellsOut.push(next);
        prev = cur;
        cur = next;
      }
      const end = cellsOut[cellsOut.length - 1]!;
      const c1 = cellsOut[1]!;
      const cp = cellsOut[cellsOut.length - 2]!;
      chains.push({
        u: start,
        v: end,
        cells: cellsOut,
        dirAtU: unitVec(nodeNx[c1]! - nodeNx[start]!, nodeNy[c1]! - nodeNy[start]!),
        dirAtV: unitVec(nodeNx[cp]! - nodeNx[end]!, nodeNy[cp]! - nodeNy[end]!),
      });
    }
  }

  // A through line keeps one axis at a station: the two most opposite tracks share it.
  const incident = new Map<number, Array<{ ch: Chain; dir: [number, number]; atU: boolean }>>();
  for (const ch of chains) {
    for (const atU of [true, false]) {
      const node = atU ? ch.u : ch.v;
      const list = incident.get(node) ?? [];
      list.push({ ch, dir: atU ? ch.dirAtU : ch.dirAtV, atU });
      incident.set(node, list);
    }
  }
  const leave = new Map<Chain, { atU: [number, number] | null; atV: [number, number] | null }>();
  for (const ch of chains) leave.set(ch, { atU: null, atV: null });
  for (const node of [...incident.keys()].sort((a, b) => a - b)) {
    const inc = incident.get(node)!;
    if (inc.length < 2) continue;
    let bi = 0;
    let bj = 1;
    let minDot = Infinity;
    for (let i = 0; i < inc.length; i++) {
      for (let j = i + 1; j < inc.length; j++) {
        const d = inc[i]!.dir[0] * inc[j]!.dir[0] + inc[i]!.dir[1] * inc[j]!.dir[1];
        if (d < minDot) {
          minDot = d;
          bi = i;
          bj = j;
        }
      }
    }
    // Tracks meeting at less than 120° make a reversing station: each keeps its own direction.
    if (minDot > -0.5) continue;
    const A = inc[bi]!;
    const B = inc[bj]!;
    let axis = unitVec(B.dir[0] - A.dir[0], B.dir[1] - A.dir[1]);
    if (Math.hypot(B.dir[0] - A.dir[0], B.dir[1] - A.dir[1]) < 1e-6) axis = [-A.dir[1], A.dir[0]];
    const set = (e: { ch: Chain; atU: boolean }, t: [number, number]): void => {
      const l = leave.get(e.ch)!;
      if (e.atU) l.atU = t;
      else l.atV = t;
    };
    set(A, [-axis[0], -axis[1]]);
    set(B, axis);
  }

  const builtCurveSegs: CurveSeg[] = [];
  curveSegGridMap.set(builtCurveSegs, new CurveSegSpatialGrid(state, builtCurveSegs));
  const emittedPairs = new Set<string>();
  for (const r of existingPinnedRailRoutes) {
    emittedPairs.add(`${Math.min(r.fromSettlementId, r.toSettlementId)}:${Math.max(r.fromSettlementId, r.toSettlementId)}`);
  }
  const out: Route[] = [];
  let nextId = startRouteId;
  for (const ch of chains) {
    const sU = settlementByCell.get(ch.u);
    const sV = settlementByCell.get(ch.v);
    if (!sU || !sV || sU.id === sV.id) continue;
    let allPinned = true;
    for (let i = 0; i + 1 < ch.cells.length; i++) {
      if (!pinnedEdges.has(edgeKey(ch.cells[i]!, ch.cells[i + 1]!))) {
        allPinned = false;
        break;
      }
    }
    if (allPinned) continue;
    const key = `${Math.min(sU.id, sV.id)}:${Math.max(sU.id, sV.id)}`;
    if (emittedPairs.has(key)) continue;
    emittedPairs.add(key);
    const l = leave.get(ch)!;
    const endInto: [number, number] | null = l.atV ? [-l.atV[0], -l.atV[1]] : null;
    const pts = buildSmoothChainMercator(state, ch.cells, nodeNx, nodeNy, l.atU, endInto, builtCurveSegs);
    appendCurveSegs(pts, builtCurveSegs);
    const coords = mercPointsToLonLatFloat32(pts, [sU.lon, sU.lat], [sV.lon, sV.lat], settlementByCell, nodeNx, nodeNy);
    const samePolity = sU.polityId > 0 && sU.polityId === sV.polityId;
    out.push({
      id: nextId++,
      medium: 'rail',
      surface: null,
      cellPath: Uint32Array.from(ch.cells),
      coordinates: coords,
      fromSettlementId: sU.id,
      toSettlementId: sV.id,
      traffic: { trade: 0.92, administrative: samePolity ? 0.8 : 0.45, pilgrimage: 0.25, military: 0.65 },
      pinned: false,
    });
  }
  return out;
}
