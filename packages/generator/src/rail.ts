import {
  BIOMES,
  haversineMeters,
  lonLatToMercatorNormalized,
  mercatorNormalizedToLonLat,
  type Route,
  type Settlement,
  type WorldState,
} from '@fantasy-maps/core';
import { MinHeap } from './min-heap.js';
import { scoreCellHabitability } from './polities.js';
import { collectSettlementHinterland, computeDryLandComponents } from './road-graph.js';
import type { Point2D } from './spline.js';
import { findNearestCell, getSharedVoronoiEdge } from './voronoi-geom.js';

/**
 * Codified civil-engineering alignment & network topology rules for mainland railways:
 * 1. Vertical alignment: strict ruling gradient (2.2%) with flange curve-grade compensation
 *    and summit-tunnel capping so trunk lines thread valleys and pierce mountain passes.
 * 2. Political neutrality & European hub-and-spoke hierarchy: zero border penalty (1.0x) —
 *    continental trunk MST connects all polity capitals across frontiers, capitals act as
 *    multi-line radial central/terminus hubs (34° sector), and major grain, lumber, and ore
 *    producing towns attract dedicated freight/regional rail infrastructure.
 * 3. Track sharing & anti-parallel right-of-way: 0.08x operational cost on existing rail edges,
 *    22.0x penalty on redundant adjacent parallel corridors, and strict planarity.
 * 4. Horizontal kinematics: edge-based turn-constrained A* banning countryside switchbacks
 *    (<= 78° forward turnout limit), continuous station platform throat tangents, sweeping
 *    cubic Bezier wyes (Δ / Y-forks), and dry-land-verified spline fairing (<= 12° per vertex).
 */
export const RAILWAY_ENGINEERING_RULES = {
  rulingGradient: 0.022,
  curveGradeCompensationFactor: 0.85,
  maxPassElevMeters: 1650,
  maxBaseTunnelElevMeters: 2200,
  politicalBorderPenalty: 1.0,
  sharedTrackCostMultiplier: 0.035,
  parallelCorridorPenalty: 32.0,
  pavedRoadCorridorBonus: 0.72,
  minCapitalDivergenceDeg: 34,
  minStationDivergenceDeg: 50,
  maxRunningDeflectionDeg: 96,
  maxJunctionTurnoutDeflectionDeg: 78,
  maxRenderedVertexDeflectionDeg: 12,
} as const;

const DEG_TO_RAD = Math.PI / 180;
const COS_MAX_RUNNING = Math.cos(RAILWAY_ENGINEERING_RULES.maxRunningDeflectionDeg * DEG_TO_RAD);
const COS_MAX_JUNCTION = Math.cos(
  RAILWAY_ENGINEERING_RULES.maxJunctionTurnoutDeflectionDeg * DEG_TO_RAD,
);
const COS_MIN_CAPITAL_SECTOR = Math.cos(
  RAILWAY_ENGINEERING_RULES.minCapitalDivergenceDeg * DEG_TO_RAD,
);
const COS_MIN_STATION_SECTOR = Math.cos(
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
  return Math.acos(cos) / DEG_TO_RAD;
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

function precomputeHalfEdgeMetrics(
  state: WorldState,
  riverThreshold: number,
  pavedRoadEdges?: ReadonlySet<string>,
): HalfEdgeMetrics {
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
      const pavedCorridorBonus = pavedRoadEdges?.has(edgeKey(u, v))
        ? RAILWAY_ENGINEERING_RULES.pavedRoadCorridorBonus
        : 1.0;

      staticMultiplier[he] =
        elevPenalty *
        alpinePenalty *
        valleyBonus *
        bridgePenalty *
        pavedCorridorBonus *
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

  private findShortExistingSubpath(startC: number, goalC: number, maxHops: number): number[] | null {
    if (!this.nodes.has(startC) || !this.nodes.has(goalC)) return null;
    const prevMap = new Map<number, number>([[startC, -1]]);
    const depthMap = new Map<number, number>([[startC, 0]]);
    const queue: number[] = [startC];
    for (let q = 0; q < queue.length; q++) {
      const cur = queue[q]!;
      const depth = depthMap.get(cur)!;
      if (cur === goalC) {
        const rev: number[] = [goalC];
        let p = prevMap.get(goalC)!;
        while (p !== -1) {
          rev.push(p);
          p = prevMap.get(p)!;
        }
        rev.reverse();
        return rev;
      }
      if (depth >= maxHops) continue;
      const nbs = this.nodeNeighbors.get(cur);
      if (!nbs) continue;
      for (const nb of nbs) {
        if (!prevMap.has(nb)) {
          prevMap.set(nb, cur);
          depthMap.set(nb, depth + 1);
          queue.push(nb);
        }
      }
    }
    return null;
  }

  collapseShortBypassChords(
    cellPath: ReadonlyArray<number>,
    settlementCells: ReadonlySet<number>,
  ): number[] {
    if (this.edges.size === 0 || cellPath.length < 3) return cellPath.slice();
    const { mesh, meta } = this.state;
    const out: number[] = [];
    let i = 0;
    while (i < cellPath.length) {
      const u = cellPath[i]!;
      out.push(u);
      if (i === cellPath.length - 1) break;
      if (!this.nodes.has(u) || this.edges.has(edgeKey(u, cellPath[i + 1]!))) {
        i++;
        continue;
      }
      // Scan forward along unbuilt interior cells until we hit another existing rail node (up to 16 hops)
      let j = i + 1;
      let hasNewSettlement = false;
      while (j < cellPath.length && !this.nodes.has(cellPath[j]!) && j - i <= 16) {
        if (settlementCells.has(cellPath[j]!)) {
          hasNewSettlement = true;
          break;
        }
        j++;
      }
      if (
        !hasNewSettlement &&
        j < cellPath.length &&
        j - i <= 16 &&
        this.nodes.has(cellPath[j]!)
      ) {
        const existingSub = this.findShortExistingSubpath(u, cellPath[j]!, (j - i) + 6);
        if (existingSub && existingSub.length >= 2) {
          let chordLen = 0;
          for (let k = i; k < j; k++) {
            chordLen += haversineMeters(
              mesh.cellLon[cellPath[k]!]!,
              mesh.cellLat[cellPath[k]!]!,
              mesh.cellLon[cellPath[k + 1]!]!,
              mesh.cellLat[cellPath[k + 1]!]!,
              meta.planetRadiusMeters,
            );
          }
          let existLen = 0;
          for (let k = 0; k < existingSub.length - 1; k++) {
            existLen += haversineMeters(
              mesh.cellLon[existingSub[k]!]!,
              mesh.cellLat[existingSub[k]!]!,
              mesh.cellLon[existingSub[k + 1]!]!,
              mesh.cellLat[existingSub[k + 1]!]!,
              meta.planetRadiusMeters,
            );
          }
          if (existLen <= chordLen * 2.15) {
            for (let k = 1; k < existingSub.length - 1; k++) {
              out.push(existingSub[k]!);
            }
            i = j;
            continue;
          }
        }
      }
      i++;
    }
    return out;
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
  const cosGoalLat = Math.cos(goalLat * DEG_TO_RAD);
  const heuristicDegToMeters = DEG_TO_RAD * meta.planetRadiusMeters * 0.94;
  const { nodeNx, nodeNy } = railState;
  const heuristicScale =
    railState.edges.size > 0 ? RAILWAY_ENGINEERING_RULES.sharedTrackCostMultiplier : 0.62;

  const computeStepCost = (he: number, u: number, v: number, turnAngleRad: number): number => {
    const compSlope =
      rawSlope[he]! *
      (1 + RAILWAY_ENGINEERING_RULES.curveGradeCompensationFactor * Math.sin(turnAngleRad * 0.5));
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

  const cosRelaxedRunning = Math.cos(104 * DEG_TO_RAD);
  const cosCountrysideSharedMax = Math.cos(94 * DEG_TO_RAD);
  const cosNearStationHijack = Math.cos(54 * DEG_TO_RAD);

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
      const isTurnoutTransition = inShared !== outShared && railState.nodes.has(cur);

      // Forbid 1-cell switchback spikes on unshared or countryside transitions
      if (!curIsStation) {
        const dPrevNb = Math.hypot(nodeNx[nb]! - nodeNx[prev]!, nodeNy[nb]! - nodeNy[prev]!);
        if (!bothShared && dPrevNb < 0.90 * Math.max(l1, l2)) continue;
      }

      // Countryside turnouts must ALWAYS merge forward (<= 78°), never double back at a hairpin!
      const minCos = curIsStation
        ? cosRelaxedRunning
        : isTurnoutTransition
          ? COS_MAX_JUNCTION
          : bothShared
            ? cosCountrysideSharedMax
            : relaxedTurnPass
              ? cosRelaxedRunning
              : COS_MAX_RUNNING;

      if (cosTurn < minCos) continue;

      // Prevent hijacking onto an outbound rail edge 1 cell outside `goalCell` at a sharp bend
      // instead of entering `goalCell` (especially Capital Hub stations) directly!
      if (
        !relaxedTurnPass &&
        !inShared &&
        nb !== goalCell &&
        !settlementCells.has(nb) &&
        railState.edges.has(edgeKey(nb, goalCell))
      ) {
        const gvx = nodeNx[goalCell]! - nodeNx[nb]!;
        const gvy = nodeNy[goalCell]! - nodeNy[nb]!;
        const gl = Math.hypot(gvx, gvy);
        if (l2 > 1e-12 && gl > 1e-12) {
          const cosIntoGoal = (v2x * gvx + v2y * gvy) / (l2 * gl);
          if (cosIntoGoal < cosNearStationHijack) continue;
        }
      }

      if (curIsStation && !outShared && railState.violatesStationSector(cur, nb)) {
        continue;
      }
      if (nb === goalCell && !outShared && railState.violatesStationSector(goalCell, cur)) {
        continue;
      }
      if (railState.wouldCrossExisting(heOut, cur, nb)) continue;

      const turnAngleRad = Math.acos(cosTurn);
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

function buildCubicTurnoutArcMercator(
  state: WorldState,
  prevBeforeP0: MercPoint,
  p0: MercPoint,
  dir0: [number, number],
  junctionPt: MercPoint,
  p1: MercPoint,
  dir1: [number, number],
  nextAfterP1: MercPoint,
  steps: number = 28,
  builtSegs: ReadonlyArray<CurveSeg> = [],
): MercPoint[] | null {
  const leg0 = Math.hypot(junctionPt.x - p0.x, junctionPt.y - p0.y);
  const leg1 = Math.hypot(p1.x - junctionPt.x, p1.y - junctionPt.y);
  const chord = Math.hypot(p1.x - p0.x, p1.y - p0.y);
  if (chord < 1e-9 || leg0 < 1e-9 || leg1 < 1e-9) return null;

  for (const scale of [0.58, 0.45, 0.34, 0.24, 0.16]) {
    const h0 = leg0 * scale;
    const h1 = leg1 * scale;
    const c1x = p0.x + dir0[0] * h0;
    const c1y = p0.y + dir0[1] * h0;
    const c2x = p1.x - dir1[0] * h1;
    const c2y = p1.y - dir1[1] * h1;

    const pts: MercPoint[] = [{ ...p0 }];
    let allDry = true;

    for (let s = 1; s <= steps; s++) {
      // Cosine-eased parameter clusters points near switch heels p0 (t=0) and p1 (t=1)
      // so the turnout departs and merges tangentially (< 1° heel deflection) without ever moving p0 or p1!
      const t = s === steps ? 1 : 0.5 * (1 - Math.cos((Math.PI * s) / steps));
      const u = 1 - t;
      const x =
        s === steps
          ? p1.x
          : u * u * u * p0.x +
            3 * u * u * t * c1x +
            3 * u * t * t * c2x +
            t * t * t * p1.x;
      const y =
        s === steps
          ? p1.y
          : u * u * u * p0.y +
            3 * u * u * t * c1y +
            3 * u * t * t * c2y +
            t * t * t * p1.y;
      const prev = pts[pts.length - 1]!;
      const [prevSx, prevSy] = snapMercToFloat32(prev.x, prev.y);
      const [sx, sy] = snapMercToFloat32(x, y);
      if (s < steps && Math.hypot(sx - prevSx, sy - prevSy) < 1e-8) {
        continue;
      }
      const nextX = s === steps ? p1.x : sx;
      const nextY = s === steps ? p1.y : sy;
      const cPt = s === steps ? p1.hintCell : mercPointDryCell(state, nextX, nextY, prev.hintCell);
      if (
        cPt < 0 ||
        crossesBuiltCurves(prevSx, prevSy, sx, sy, builtSegs) ||
        !mercSegmentStaysDryLand(state, prev.x, prev.y, nextX, nextY, prev.hintCell, 6)
      ) {
        allDry = false;
        break;
      }
      pts.push({ x: nextX, y: nextY, hintCell: cPt });
    }

    if (!allDry) continue;

    // Check EVERY vertex including switch heels at p0 and p1 (keeping p0 and p1 strictly pinned!)
    let maxDefl = Math.max(
      deflectionDeg3(prevBeforeP0.x, prevBeforeP0.y, p0.x, p0.y, pts[1]!.x, pts[1]!.y),
      deflectionDeg3(
        pts[pts.length - 2]!.x,
        pts[pts.length - 2]!.y,
        p1.x,
        p1.y,
        nextAfterP1.x,
        nextAfterP1.y,
      ),
    );
    for (let i = 1; i < pts.length - 1; i++) {
      const defl = deflectionDeg3(
        pts[i - 1]!.x,
        pts[i - 1]!.y,
        pts[i]!.x,
        pts[i]!.y,
        pts[i + 1]!.x,
        pts[i + 1]!.y,
      );
      if (defl > maxDefl) maxDefl = defl;
    }
    if (maxDefl <= 10.5) return pruneFloat32MicroStepsMercator(state, pts, builtSegs);

    // Round ONLY interior arc vertices so endpoints p0 and p1 remain exact shared trunk vertices!
    const locallyRounded = roundResidualCornersMercator(state, pts, 9.8, builtSegs);
    if (locallyRounded.length >= 3) {
      let roundedMax = Math.max(
        deflectionDeg3(
          prevBeforeP0.x,
          prevBeforeP0.y,
          locallyRounded[0]!.x,
          locallyRounded[0]!.y,
          locallyRounded[1]!.x,
          locallyRounded[1]!.y,
        ),
        deflectionDeg3(
          locallyRounded[locallyRounded.length - 2]!.x,
          locallyRounded[locallyRounded.length - 2]!.y,
          locallyRounded[locallyRounded.length - 1]!.x,
          locallyRounded[locallyRounded.length - 1]!.y,
          nextAfterP1.x,
          nextAfterP1.y,
        ),
      );
      for (let i = 1; i < locallyRounded.length - 1; i++) {
        const d = deflectionDeg3(
          locallyRounded[i - 1]!.x,
          locallyRounded[i - 1]!.y,
          locallyRounded[i]!.x,
          locallyRounded[i]!.y,
          locallyRounded[i + 1]!.x,
          locallyRounded[i + 1]!.y,
        );
        if (d > roundedMax) roundedMax = d;
      }
      if (roundedMax <= 12.5) {
        return locallyRounded;
      }
    }
  }

  return null;
}

function spliceSmoothTurnoutMercator(
  state: WorldState,
  ptsToJunction: ReadonlyArray<MercPoint>,
  ptsFromJunction: ReadonlyArray<MercPoint>,
  builtSegs: ReadonlyArray<CurveSeg> = [],
): MercPoint[] | null {
  if (ptsToJunction.length < 4 || ptsFromJunction.length < 4) return null;
  const jPt = ptsFromJunction[0]!;

  let totalToLen = 0;
  for (let i = 0; i < ptsToJunction.length - 1; i++) {
    totalToLen += Math.hypot(
      ptsToJunction[i + 1]!.x - ptsToJunction[i]!.x,
      ptsToJunction[i + 1]!.y - ptsToJunction[i]!.y,
    );
  }
  let totalFromLen = 0;
  for (let i = 0; i < ptsFromJunction.length - 1; i++) {
    totalFromLen += Math.hypot(
      ptsFromJunction[i + 1]!.x - ptsFromJunction[i]!.x,
      ptsFromJunction[i + 1]!.y - ptsFromJunction[i]!.y,
    );
  }
  const maxArm = Math.min(totalToLen * 0.44, totalFromLen * 0.44, 0.018);

  const pickIndexBackByArc = (targetDist: number): number => {
    let acc = 0;
    for (let i = ptsToJunction.length - 1; i >= 2; i--) {
      acc += Math.hypot(
        ptsToJunction[i]!.x - ptsToJunction[i - 1]!.x,
        ptsToJunction[i]!.y - ptsToJunction[i - 1]!.y,
      );
      if (acc >= targetDist) return i - 1;
    }
    return Math.max(1, ptsToJunction.length - 2);
  };

  const pickIndexFwdByArc = (targetDist: number): number => {
    let acc = 0;
    for (let i = 0; i < ptsFromJunction.length - 2; i++) {
      acc += Math.hypot(
        ptsFromJunction[i + 1]!.x - ptsFromJunction[i]!.x,
        ptsFromJunction[i + 1]!.y - ptsFromJunction[i]!.y,
      );
      if (acc >= targetDist) return i + 1;
    }
    return Math.min(ptsFromJunction.length - 2, 1);
  };

  for (const armScale of [1.0, 0.72, 0.48, 0.28, 0.16, 0.08]) {
    const targetArm = maxArm * armScale;
    const idxW0 = pickIndexBackByArc(targetArm);
    const fwd = pickIndexFwdByArc(targetArm);
    const w0 = ptsToJunction[idxW0]!;
    const w0Prev = ptsToJunction[idxW0 - 1]!;
    const dirW0 = unitVec(w0.x - w0Prev.x, w0.y - w0Prev.y);

    const w1 = ptsFromJunction[fwd]!;
    const w1Next = ptsFromJunction[fwd + 1]!;
    const dirW1 = unitVec(w1Next.x - w1.x, w1Next.y - w1.y);

    const arc = buildCubicTurnoutArcMercator(
      state,
      w0Prev,
      w0,
      dirW0,
      jPt,
      w1,
      dirW1,
      w1Next,
      36,
      builtSegs,
    );
    if (arc) {
      return [...ptsToJunction.slice(0, idxW0), ...arc, ...ptsFromJunction.slice(fwd + 1)];
    }
  }

  // Tight coastal junction fallback: round ONLY the immediate vertex jPt between pinned trunk vertices
  // ptsToJunction[last-2] and ptsFromJunction[1] so no shared trunk chord is ever split mid-segment!
  const collarInput: MercPoint[] = [
    ptsToJunction[ptsToJunction.length - 2]!,
    jPt,
    ptsFromJunction[1]!,
  ];
  const collar = roundResidualCornersMercator(state, collarInput, 9.2, builtSegs);
  for (let i = 0; i < collar.length - 1; i++) {
    if (crossesBuiltCurves(collar[i]!.x, collar[i]!.y, collar[i + 1]!.x, collar[i + 1]!.y, builtSegs)) {
      return null;
    }
  }
  const candidate = [
    ...ptsToJunction.slice(0, ptsToJunction.length - 2),
    ...collar,
    ...ptsFromJunction.slice(2),
  ];
  for (let i = 1; i < candidate.length - 1; i++) {
    if (
      deflectionDeg3(
        candidate[i - 1]!.x,
        candidate[i - 1]!.y,
        candidate[i]!.x,
        candidate[i]!.y,
        candidate[i + 1]!.x,
        candidate[i + 1]!.y,
      ) > 12.5
    ) {
      return null;
    }
  }
  return candidate;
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

/** Raw goods whose surplus makes a settlement a bulk exporter that attracts a rail spur. */
const BULK_EXPORT_GOODS = ['grain', 'timber', 'stone', 'ore'] as const;
/** Share of a landmass's settlements, ranked by bulk surplus, counted as bulk exporters. */
const BULK_EXPORTER_SHARE = 0.15;

/**
 * Settlements whose summed positive `surplusDeficit` over grain, timber, stone and ore is above 0
 * and in the top 15% of their landmass (ranked by that sum, ties by lower id; at least one per
 * landmass with any exporter). Reads only the state.
 */
function bulkExporterIds(state: WorldState, landComp: Int32Array): Set<number> {
  const byLandmass = new Map<number, Array<{ id: number; tonnes: number }>>();
  for (const s of state.settlements) {
    const comp = landComp[s.cellId]!;
    if (comp < 0) continue;
    let tonnes = 0;
    for (const g of BULK_EXPORT_GOODS) tonnes += Math.max(0, s.economy.surplusDeficit[g] ?? 0);
    let list = byLandmass.get(comp);
    if (!list) {
      list = [];
      byLandmass.set(comp, list);
    }
    list.push({ id: s.id, tonnes });
  }
  const out = new Set<number>();
  for (const list of byLandmass.values()) {
    const quota = Math.max(1, Math.floor(list.length * BULK_EXPORTER_SHARE));
    const ranked = list.filter((e) => e.tonnes > 0).sort((a, b) => b.tonnes - a.tonnes || a.id - b.id);
    for (const e of ranked.slice(0, quota)) out.add(e.id);
  }
  return out;
}

/**
 * Rail follows the roads (design §6.9): a settlement may be a terminal, hub, waystation or spur
 * end only if it is in `roadComponentOf` (settlement id → road component over unpaved-or-better
 * land routes), and every emitted route's two ends share a component. Corridors are built per
 * road component and may not enter another component's settlements or track.
 */
export function generateEngineeredRailRoutes(
  state: WorldState,
  orderedSettlements: ReadonlyArray<Settlement>,
  riverThreshold: number,
  startRouteId: number,
  existingPinnedRailRoutes: ReadonlyArray<Route>,
  roadComponentOf: ReadonlyMap<number, number>,
  pavedRoadEdges?: ReadonlySet<string>,
): Route[] {
  const { meta, mesh, cells } = state;
  if (orderedSettlements.length < 2) return [];

  const settlementByCell = new Map<number, Settlement>();
  for (const s of orderedSettlements) {
    if (!settlementByCell.has(s.cellId)) {
      settlementByCell.set(s.cellId, s);
    }
  }
  const settlementCells = new Set<number>(settlementByCell.keys());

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

  const capitals = orderedSettlements.filter((s) => s.administrativeTier === 'capital');
  const capitalCells = new Set<number>(capitals.map((s) => s.cellId));
  const commodityProfiles = computeSettlementCommodityProfiles(state);

  const heMetrics = precomputeHalfEdgeMetrics(state, riverThreshold, pavedRoadEdges);
  const railScratch = createRailSearchScratch(mesh.cellNeighborIds.length);
  const railGraph = new PlanarRailGraphState(state, nodeNx, nodeNy, capitalCells);
  // Road component that owns each rail cell: -1 none yet, -2 a pinned line no component owns.
  const railOwner = new Int32Array(mesh.cellCount).fill(-1);
  const claimRailCells = (path: Iterable<number>, owner: number): void => {
    for (const c of path) if (railOwner[c] === -1) railOwner[c] = owner;
  };
  for (const r of existingPinnedRailRoutes) {
    railGraph.addPath(Array.from(r.cellPath));
    const compA = roadComponentOf.get(r.fromSettlementId);
    const compB = roadComponentOf.get(r.toSettlementId);
    claimRailCells(r.cellPath, compA !== undefined && compA === compB ? compA : -2);
  }

  // Rail follows the roads: terminals, hubs, waystations and spur ends must be on a road component.
  const isRoadServed = (s: Settlement): boolean => roadComponentOf.has(s.id);
  const landComp = computeDryLandComponents(state);
  const bulkExporters = bulkExporterIds(state, landComp);
  const isBulkExporter = (s: Settlement): boolean => bulkExporters.has(s.id);

  const provincials = orderedSettlements.filter(
    (s) => s.administrativeTier === 'provincial' && isRoadServed(s),
  );
  const bulkExporterTowns = orderedSettlements.filter((s) => isBulkExporter(s) && isRoadServed(s));
  const municipalCandidates = orderedSettlements
    .filter((s) => s.administrativeTier === 'municipal' && isRoadServed(s))
    .map((s) => {
      const prof = commodityProfiles.get(s.id);
      const commodityBonus = prof
        ? Math.max(prof.grainScore, prof.timberScore, prof.miningScore) * 0.65 +
          prof.maritimeScore * 0.28
        : 0;
      const riverBonus = Math.min(0.35, cells.runoffFlux[s.cellId]! / 35);
      const popScore = s.population > 500 ? s.population / 18_000 : 0;
      return {
        s,
        score: scoreCellHabitability(state, s.cellId) + commodityBonus + riverBonus + popScore,
      };
    })
    .sort((x, y) => y.score - x.score || x.s.id - y.s.id)
    .slice(0, 7)
    .map((x) => x.s);

  const hubIdSet = new Set<number>([
    ...capitals.filter(isRoadServed).map((s) => s.id),
    ...provincials.map((s) => s.id),
    ...bulkExporterTowns.map((s) => s.id),
    ...municipalCandidates.map((s) => s.id),
  ]);
  if (hubIdSet.size < 6) {
    for (const s of orderedSettlements) {
      if (hubIdSet.size >= Math.min(6, orderedSettlements.length)) break;
      if (isRoadServed(s)) hubIdSet.add(s.id);
    }
  }

  // Hubs grouped by road component: no corridor may join two components.
  const hubsByComp = new Map<number, Settlement[]>();
  for (const s of orderedSettlements) {
    if (!hubIdSet.has(s.id)) continue;
    const comp = roadComponentOf.get(s.id)!;
    const list = hubsByComp.get(comp) ?? [];
    list.push(s);
    hubsByComp.set(comp, list);
  }

  const rawCorridors: number[][] = [];
  const connectedHubIds = new Set<number>();
  for (const r of existingPinnedRailRoutes) {
    connectedHubIds.add(r.fromSettlementId);
    connectedHubIds.add(r.toSettlementId);
  }

  const blocked = new Uint8Array(mesh.cellCount);
  for (const [compId, compHubs] of hubsByComp.entries()) {
    if (compHubs.length < 2) continue;

    // Another component's settlements and track are off limits to this component's corridors.
    blocked.fill(0);
    for (const [cell, s] of settlementByCell) {
      if (roadComponentOf.get(s.id) !== compId) blocked[cell] = 1;
    }
    for (const c of railGraph.nodes) {
      if (railOwner[c] !== -1 && railOwner[c] !== compId) blocked[c] = 1;
    }

    const compCapitals = compHubs.filter((s) => s.administrativeTier === 'capital');
    const trunkTerminals: Settlement[] = [...compCapitals];
    if (trunkTerminals.length < Math.min(4, compHubs.length)) {
      for (const s of compHubs) {
        if (trunkTerminals.length >= Math.min(5, compHubs.length)) break;
        if (!trunkTerminals.some((t) => t.id === s.id)) {
          trunkTerminals.push(s);
        }
      }
    }

    const markAllPathSettlements = (path: ReadonlyArray<number>): void => {
      for (const cid of path) {
        const s = settlementByCell.get(cid);
        if (s) connectedHubIds.add(s.id);
      }
    };

    // Tier 1: Continental Inter-Capital Trunk MST + Cross-Border Chords
    if (trunkTerminals.length >= 2) {
      const inTree = new Set<number>([trunkTerminals[0]!.id]);
      const markPathSettlements = (path: ReadonlyArray<number>): void => {
        for (const cid of path) {
          const s = settlementByCell.get(cid);
          if (s && trunkTerminals.some((t) => t.id === s.id)) {
            inTree.add(s.id);
          }
          if (s) connectedHubIds.add(s.id);
        }
      };

      let guard = 0;
      while (inTree.size < trunkTerminals.length && guard++ < trunkTerminals.length + 4) {
        const candidateBridges: Array<{ src: Settlement; target: Settlement; geoDist: number }> =
          [];
        for (const target of trunkTerminals) {
          if (inTree.has(target.id)) continue;
          let bestSrc: Settlement | null = null;
          let secondSrc: Settlement | null = null;
          let bestD = Infinity;
          let secondD = Infinity;
          for (const src of trunkTerminals) {
            if (!inTree.has(src.id)) continue;
            const d = haversineMeters(
              src.lon,
              src.lat,
              target.lon,
              target.lat,
              meta.planetRadiusMeters,
            );
            if (d < bestD) {
              secondD = bestD;
              secondSrc = bestSrc;
              bestD = d;
              bestSrc = src;
            } else if (d < secondD) {
              secondD = d;
              secondSrc = src;
            }
          }
          if (bestSrc) candidateBridges.push({ src: bestSrc, target, geoDist: bestD });
          if (secondSrc && secondD < bestD * 1.3) {
            candidateBridges.push({ src: secondSrc, target, geoDist: secondD });
          }
        }
        candidateBridges.sort((a, b) => a.geoDist - b.geoDist);

        let bestRes: EngineeredPathResult | null = null;
        let bestTarget: Settlement | null = null;
        // First try strict non-divide mountain routing across top candidate bridges
        for (const { src, target } of candidateBridges.slice(0, 4)) {
          const res = findEngineeredRailPath(
            state,
            heMetrics,
            src.cellId,
            target.cellId,
            railGraph,
            settlementCells,
            false,
            false,
            railScratch,
            blocked,
          );
          if (res && (!bestRes || res.cost < bestRes.cost)) {
            bestRes = res;
            bestTarget = target;
          }
        }

        // Only if an enclosed continental ring (e.g. Taklamakan) blocks all <=2200m passes,
        // allow a narrow continental-divide saddle crossing on the Continental Capital Trunk!
        if (!bestRes) {
          for (const { src, target } of candidateBridges) {
            const res = findEngineeredRailPath(
              state,
              heMetrics,
              src.cellId,
              target.cellId,
              railGraph,
              settlementCells,
              false,
              true,
              railScratch,
              blocked,
            );
            if (res) {
              bestRes = res;
              bestTarget = target;
              break;
            }
          }
        }

        if (!bestRes || !bestTarget) break;
        const cleanTrunkPath = railGraph.collapseShortBypassChords(bestRes.path, settlementCells);
        railGraph.addPath(cleanTrunkPath);
        claimRailCells(cleanTrunkPath, compId);
        rawCorridors.push(cleanTrunkPath);
        inTree.add(bestTarget.id);
        markPathSettlements(cleanTrunkPath);
      }

      if (compCapitals.length >= 3) {
        const crossPairs: Array<{ a: Settlement; b: Settlement; geoDist: number }> = [];
        for (let i = 0; i < compCapitals.length; i++) {
          for (let j = i + 1; j < compCapitals.length; j++) {
            const a = compCapitals[i]!;
            const b = compCapitals[j]!;
            if (a.polityId === b.polityId) continue;
            crossPairs.push({
              a,
              b,
              geoDist: haversineMeters(a.lon, a.lat, b.lon, b.lat, meta.planetRadiusMeters),
            });
          }
        }
        crossPairs.sort((x, y) => x.geoDist - y.geoDist);

        const currentRailCellDist = (startC: number, goalC: number): number => {
          if (!railGraph.nodes.has(startC) || !railGraph.nodes.has(goalC)) return Infinity;
          const distMap = new Map<number, number>([[startC, 0]]);
          const pq = new MinHeap();
          pq.push(startC, 0);
          while (pq.size > 0) {
            const top = pq.pop()!;
            if (top.id === goalC) return top.key;
            if (top.key > (distMap.get(top.id) ?? Infinity) + 1e-3) continue;
            const nbs = railGraph.nodeNeighbors.get(top.id);
            if (!nbs) continue;
            for (const nb of nbs) {
              const d =
                top.key +
                haversineMeters(
                  mesh.cellLon[top.id]!,
                  mesh.cellLat[top.id]!,
                  mesh.cellLon[nb]!,
                  mesh.cellLat[nb]!,
                  meta.planetRadiusMeters,
                );
              if (d < (distMap.get(nb) ?? Infinity)) {
                distMap.set(nb, d);
                pq.push(nb, d);
              }
            }
          }
          return Infinity;
        };

        const maxChords = compCapitals.length >= 5 ? 2 : 1;
        let chordsAdded = 0;
        for (const { a, b, geoDist } of crossPairs.slice(0, 4)) {
          if (chordsAdded >= maxChords) break;
          const existingDist = currentRailCellDist(a.cellId, b.cellId);
          // Only build a cross-border loop when existing rail detours > 2.65x (prevents redundant double-tracking!)
          if (existingDist <= geoDist * 2.65) continue;
          const res = findEngineeredRailPath(
            state,
            heMetrics,
            a.cellId,
            b.cellId,
            railGraph,
            settlementCells,
            false,
            false,
            railScratch,
            blocked,
          );
          if (!res) continue;
          const cleanChordPath = railGraph.collapseShortBypassChords(res.path, settlementCells);
          railGraph.addPath(cleanChordPath);
          claimRailCells(cleanChordPath, compId);
          rawCorridors.push(cleanChordPath);
          markPathSettlements(cleanChordPath);
          chordsAdded++;
        }
      }
    }

    // Tier 2: European-Style Capital Radial Hub Spokes (connecting capitals to domestic
    // paved-road provincial seats, ports, and #1 grain/lumber/mining commodity towns)
    for (const cap of compCapitals) {
      const domesticSpokeTargets = compHubs
        .filter(
          (h) =>
            h.id !== cap.id &&
            h.polityId === cap.polityId &&
            !connectedHubIds.has(h.id) &&
            !railGraph.nodes.has(h.cellId),
        )
        .map((h) => {
          const prof = commodityProfiles.get(h.id);
          const econWeight =
            (h.administrativeTier === 'provincial' ? 1.5 : 0.7) +
            (isBulkExporter(h) ? 1.4 : 0) +
            (prof?.maritimeScore ?? 0) * 0.6;
          const dist = haversineMeters(cap.lon, cap.lat, h.lon, h.lat, meta.planetRadiusMeters);
          return { h, dist, priority: econWeight / Math.max(40_000, dist) };
        })
        .sort((a, b) => b.priority - a.priority || a.h.id - b.h.id);

      let spokesForCap = 0;
      for (const { h } of domesticSpokeTargets) {
        if (spokesForCap >= 2) break;
        if (connectedHubIds.has(h.id) || railGraph.nodes.has(h.cellId)) continue;
        const res = findEngineeredRailPath(
          state,
          heMetrics,
          h.cellId,
          cap.cellId,
          railGraph,
          settlementCells,
          false,
          false,
          railScratch,
          blocked,
        );
        if (!res) continue;
        const cleanSpoke = railGraph.collapseShortBypassChords(res.path, settlementCells);
        railGraph.addPath(cleanSpoke);
        claimRailCells(cleanSpoke, compId);
        rawCorridors.push(cleanSpoke);
        connectedHubIds.add(h.id);
        connectedHubIds.add(cap.id);
        markAllPathSettlements(cleanSpoke);
        spokesForCap++;
      }
    }

    // Tier 3: bulk-exporter spurs & regional feeders (all on this road component)
    const orderedFeeders = [...compHubs].sort((a, b) => {
      const pa = isBulkExporter(a) ? 1 : 0;
      const pb = isBulkExporter(b) ? 1 : 0;
      if (pb !== pa) return pb - pa;
      const ta = a.administrativeTier === 'provincial' ? 2 : a.administrativeTier === 'municipal' ? 1 : 0;
      const tb = b.administrativeTier === 'provincial' ? 2 : b.administrativeTier === 'municipal' ? 1 : 0;
      return tb - ta || a.id - b.id;
    });

    const strategicCountOnComp = orderedFeeders.filter(isBulkExporter).length;
    const feederLimit = Math.min(
      9,
      Math.max(3 + Math.min(3, strategicCountOnComp), Math.floor(compHubs.length * 0.48)),
    );
    let feedersAdded = 0;
    for (const feeder of orderedFeeders) {
      if (feedersAdded >= feederLimit) break;
      if (connectedHubIds.has(feeder.id) || railGraph.nodes.has(feeder.cellId)) continue;

      // Include ANY station already on the rail network on this landmass (even waystations!) so feeders
      // branch cleanly from the nearest mainline station instead of laying long parallel tracks!
      const allActiveStations = orderedSettlements.filter(
        (h) =>
          h.id !== feeder.id &&
          roadComponentOf.get(h.id) === compId &&
          (connectedHubIds.has(h.id) || railGraph.nodes.has(h.cellId)),
      );
      const anchorCandidates = allActiveStations
        .map((h) => {
          const rawD = haversineMeters(feeder.lon, feeder.lat, h.lon, h.lat, meta.planetRadiusMeters);
          const hubBias =
            h.administrativeTier === 'capital' && h.polityId === feeder.polityId
              ? 0.82
              : h.administrativeTier === 'capital'
                ? 0.90
                : 1.0;
          return { h, d: rawD * hubBias };
        })
        .sort((a, b) => a.d - b.d)
        .slice(0, 3);

      let bestFeeder: EngineeredPathResult | null = null;
      for (const { h } of anchorCandidates) {
        const res = findEngineeredRailPath(
          state,
          heMetrics,
          feeder.cellId,
          h.cellId,
          railGraph,
          settlementCells,
          false,
          false,
          railScratch,
          blocked,
        );
        if (res && (!bestFeeder || res.cost < bestFeeder.cost)) {
          bestFeeder = res;
        }
      }
      if (bestFeeder) {
        const cleanFeederPath = railGraph.collapseShortBypassChords(
          bestFeeder.path,
          settlementCells,
        );
        railGraph.addPath(cleanFeederPath);
        claimRailCells(cleanFeederPath, compId);
        rawCorridors.push(cleanFeederPath);
        connectedHubIds.add(feeder.id);
        markAllPathSettlements(cleanFeederPath);
        feedersAdded++;
      }
    }
  }

  if (railGraph.edges.size === 0) return [];

  const isTopoNode = new Set<number>();
  for (const [cell, nbs] of railGraph.nodeNeighbors.entries()) {
    if (nbs.size !== 2 || settlementByCell.has(cell)) {
      isTopoNode.add(cell);
    }
  }

  interface ElementaryChain {
    id: number;
    u: number;
    v: number;
    cells: number[];
    dirAtU: [number, number];
    dirAtV: [number, number];
    smoothedMerc?: MercPoint[];
  }

  const chains: ElementaryChain[] = [];
  const visitedUndirectedEdges = new Set<string>();
  const incidentChainsByNode = new Map<number, ElementaryChain[]>();

  const sortedTopoNodes = [...isTopoNode].sort((a, b) => a - b);
  for (const startNode of sortedTopoNodes) {
    const nbs = [...(railGraph.nodeNeighbors.get(startNode) ?? [])].sort((a, b) => a - b);
    for (const firstStep of nbs) {
      const firstKey = edgeKey(startNode, firstStep);
      if (visitedUndirectedEdges.has(firstKey)) continue;

      const chainCells: number[] = [startNode, firstStep];
      visitedUndirectedEdges.add(firstKey);
      let prev = startNode;
      let curr = firstStep;

      while (!isTopoNode.has(curr)) {
        const currNbs = railGraph.nodeNeighbors.get(curr);
        if (!currNbs) break;
        let next = -1;
        for (const cand of currNbs) {
          if (cand !== prev && !visitedUndirectedEdges.has(edgeKey(curr, cand))) {
            next = cand;
            break;
          }
        }
        if (next === -1) break;
        visitedUndirectedEdges.add(edgeKey(curr, next));
        chainCells.push(next);
        prev = curr;
        curr = next;
      }

      const endNode = chainCells[chainCells.length - 1]!;
      const c1 = chainCells[1]!;
      const cPenult = chainCells[chainCells.length - 2]!;
      const ch: ElementaryChain = {
        id: chains.length,
        u: startNode,
        v: endNode,
        cells: chainCells,
        dirAtU: unitVec(nodeNx[c1]! - nodeNx[startNode]!, nodeNy[c1]! - nodeNy[startNode]!),
        dirAtV: unitVec(nodeNx[cPenult]! - nodeNx[endNode]!, nodeNy[cPenult]! - nodeNy[endNode]!),
      };
      chains.push(ch);

      const listU = incidentChainsByNode.get(startNode) ?? [];
      listU.push(ch);
      incidentChainsByNode.set(startNode, listU);
      const listV = incidentChainsByNode.get(endNode) ?? [];
      listV.push(ch);
      incidentChainsByNode.set(endNode, listV);
    }
  }

  const outwardDirOfChainAt = (ch: ElementaryChain, node: number): [number, number] =>
    ch.u === node ? ch.dirAtU : ch.dirAtV;

  const chainTangentLeavingNode = new Map<string, [number, number]>();
  const nodeAxisByCell = new Map<number, [number, number]>();
  const mainlinePairByJunction = new Map<number, [ElementaryChain, ElementaryChain]>();

  const resolveStationLeaveTangent = (
    stationCell: number,
    nextCell: number,
  ): [number, number] | null => {
    const axis = nodeAxisByCell.get(stationCell);
    if (!axis) return null;
    const dir = unitVec(nodeNx[nextCell]! - nodeNx[stationCell]!, nodeNy[nextCell]! - nodeNy[stationCell]!);
    const dot = dir[0] * axis[0] + dir[1] * axis[1];
    const sign = dot >= 0 ? 1 : -1;
    return [axis[0] * sign, axis[1] * sign];
  };

  // Map "chainId:stationNode" -> trunk chain whose station throat `chainId` shares at degree>=3 stations
  const stationThroatParent = new Map<string, ElementaryChain>();

  for (const [node, inc] of incidentChainsByNode.entries()) {
    if (inc.length <= 1) continue;

    let bestPair: [ElementaryChain, ElementaryChain] = [inc[0]!, inc[1]!];
    let minDot = Infinity;
    for (let i = 0; i < inc.length; i++) {
      const d1 = outwardDirOfChainAt(inc[i]!, node);
      for (let j = i + 1; j < inc.length; j++) {
        const d2 = outwardDirOfChainAt(inc[j]!, node);
        const dot = d1[0] * d2[0] + d1[1] * d2[1];
        if (dot < minDot) {
          minDot = dot;
          bestPair = [inc[i]!, inc[j]!];
        }
      }
    }

    const [chA, chB] = bestPair;
    const uA = outwardDirOfChainAt(chA, node);
    const uB = outwardDirOfChainAt(chB, node);

    // If all incident tracks at a settlement depart within a single <75.5° sector (acute Y-throat, e.g. coastal/peninsula terminal),
    // share a single station throat along their bisector instead of forcing an S-hook back toward water/hills!
    if (settlementByCell.has(node) && minDot > 0.25) {
      const throatDir = unitVec(uA[0] + uB[0], uA[1] + uB[1]);
      nodeAxisByCell.set(node, throatDir);
      chainTangentLeavingNode.set(`${chA.id}:${node}`, throatDir);
      for (const chOther of inc) {
        if (chOther.id === chA.id) continue;
        chainTangentLeavingNode.set(`${chOther.id}:${node}`, throatDir);
        stationThroatParent.set(`${chOther.id}:${node}`, chA);
      }
      continue;
    }

    let axis = unitVec(uB[0] - uA[0], uB[1] - uA[1]);
    if (Math.hypot(uB[0] - uA[0], uB[1] - uA[1]) < 1e-6) {
      axis = [-uA[1], uA[0]];
    }
    nodeAxisByCell.set(node, axis);

    if (!settlementByCell.has(node) && inc.length >= 3) {
      mainlinePairByJunction.set(node, [chA, chB]);
    }

    const leaveA: [number, number] = [-axis[0], -axis[1]];
    const leaveB: [number, number] = [axis[0], axis[1]];
    chainTangentLeavingNode.set(`${chA.id}:${node}`, leaveA);
    chainTangentLeavingNode.set(`${chB.id}:${node}`, leaveB);

    if (settlementByCell.has(node) && inc.length >= 3) {
      for (const chOther of inc) {
        if (chOther.id === chA.id || chOther.id === chB.id) continue;
        const uO = outwardDirOfChainAt(chOther, node);
        const dotAxis = uO[0] * axis[0] + uO[1] * axis[1];
        // If `chOther` leaves within <68° of either station throat, share that throat;
        // if it radiates near-perpendicularly (a 3rd radial arm of a Capital Hub!), depart smoothly along `uO`!
        if (Math.abs(dotAxis) > 0.38) {
          const parent = dotAxis >= 0 ? chB : chA;
          const parentLeave = dotAxis >= 0 ? leaveB : leaveA;
          chainTangentLeavingNode.set(`${chOther.id}:${node}`, parentLeave);
          stationThroatParent.set(`${chOther.id}:${node}`, parent);
        } else {
          chainTangentLeavingNode.set(`${chOther.id}:${node}`, uO);
        }
      }
    }
  }

  const builtCurveSegs: CurveSeg[] = [];
  curveSegGridMap.set(builtCurveSegs, new CurveSegSpatialGrid(state, builtCurveSegs));
  const spliceSharedStationThroat = (
    parentFromStation: ReadonlyArray<MercPoint>,
    branchFromStation: ReadonlyArray<MercPoint>,
  ): MercPoint[] | null => {
    if (parentFromStation.length < 6 || branchFromStation.length < 6) {
      return null;
    }
    for (const frac of [0.18, 0.12, 0.07]) {
      const wIdx = Math.max(
        2,
        Math.min(parentFromStation.length - 3, Math.min(9, Math.floor(parentFromStation.length * frac))),
      );
      const fwd = Math.max(
        wIdx + 1,
        Math.min(branchFromStation.length - 3, Math.min(14, Math.floor(branchFromStation.length * (frac + 0.09)))),
      );
      if (fwd >= branchFromStation.length - 1) continue;
      const w0 = parentFromStation[wIdx]!;
      const w0Prev = parentFromStation[wIdx - 1]!;
      const dirW0 = unitVec(w0.x - w0Prev.x, w0.y - w0Prev.y);
      const w1 = branchFromStation[fwd]!;
      const w1Next = branchFromStation[fwd + 1]!;
      const dirW1 = unitVec(w1Next.x - w1.x, w1Next.y - w1.y);
      const midThroat: MercPoint = {
        x: (w0.x + w1.x) * 0.5,
        y: (w0.y + w1.y) * 0.5,
        hintCell: w0.hintCell,
      };
      const arc = buildCubicTurnoutArcMercator(
        state,
        w0Prev,
        w0,
        dirW0,
        midThroat,
        w1,
        dirW1,
        w1Next,
        30,
        builtCurveSegs,
      );
      if (arc) {
        return [...parentFromStation.slice(0, wIdx), ...arc, ...branchFromStation.slice(fwd + 1)];
      }
    }
    return null;
  };

  const chainVisiting = new Set<number>();
  const ensureChainSmoothed = (ch: ElementaryChain): void => {
    if (ch.smoothedMerc || chainVisiting.has(ch.id)) return;
    chainVisiting.add(ch.id);

    const parentStart = stationThroatParent.get(`${ch.id}:${ch.u}`);
    if (parentStart) ensureChainSmoothed(parentStart);
    const parentEnd = stationThroatParent.get(`${ch.id}:${ch.v}`);
    if (parentEnd) ensureChainSmoothed(parentEnd);

    let effStartLeave = chainTangentLeavingNode.get(`${ch.id}:${ch.u}`) ?? null;
    let effEndLeave = chainTangentLeavingNode.get(`${ch.id}:${ch.v}`) ?? null;
    const endInto: [number, number] | null = effEndLeave ? [-effEndLeave[0], -effEndLeave[1]] : null;
    let pts = buildSmoothChainMercator(
      state,
      ch.cells,
      nodeNx,
      nodeNy,
      effStartLeave,
      endInto,
      builtCurveSegs,
    );

    let needRebuild = false;
    if (parentStart && parentStart.smoothedMerc) {
      const parentPts =
        parentStart.u === ch.u
          ? parentStart.smoothedMerc
          : parentStart.smoothedMerc.slice().reverse();
      const spliced = spliceSharedStationThroat(parentPts, pts);
      if (spliced) {
        pts = spliced;
      } else {
        effStartLeave = ch.dirAtU;
        needRebuild = true;
      }
    }

    if (parentEnd && parentEnd.smoothedMerc) {
      const parentPtsFromV =
        parentEnd.u === ch.v
          ? parentEnd.smoothedMerc
          : parentEnd.smoothedMerc.slice().reverse();
      const spliced = spliceSharedStationThroat(parentPtsFromV, pts.slice().reverse());
      if (spliced) {
        pts = spliced.reverse();
      } else {
        effEndLeave = ch.dirAtV;
        needRebuild = true;
      }
    }

    if (needRebuild) {
      const naturalEndInto: [number, number] | null = effEndLeave
        ? [-effEndLeave[0], -effEndLeave[1]]
        : null;
      pts = buildSmoothChainMercator(
        state,
        ch.cells,
        nodeNx,
        nodeNy,
        effStartLeave,
        naturalEndInto,
        builtCurveSegs,
      );
    }

    ch.smoothedMerc = pts;
    appendCurveSegs(pts, builtCurveSegs);
    chainVisiting.delete(ch.id);
  };

  const primaryChains = chains.filter(
    (ch) => !stationThroatParent.has(`${ch.id}:${ch.u}`) && !stationThroatParent.has(`${ch.id}:${ch.v}`),
  );
  const secondaryChains = chains.filter(
    (ch) => stationThroatParent.has(`${ch.id}:${ch.u}`) || stationThroatParent.has(`${ch.id}:${ch.v}`),
  );
  for (const ch of [...primaryChains, ...secondaryChains]) {
    ensureChainSmoothed(ch);
  }

  const chainByUndirectedEdge = new Map<string, ElementaryChain>();
  for (const ch of chains) {
    for (let i = 0; i < ch.cells.length - 1; i++) {
      chainByUndirectedEdge.set(edgeKey(ch.cells[i]!, ch.cells[i + 1]!), ch);
    }
  }

  const getOrientedChain = (
    ch: ElementaryChain,
    fromNode: number,
  ): { cells: number[]; pts: MercPoint[] } => {
    if (ch.u === fromNode) {
      return { cells: ch.cells.slice(), pts: ch.smoothedMerc!.slice() };
    }
    return { cells: ch.cells.slice().reverse(), pts: ch.smoothedMerc!.slice().reverse() };
  };

  const traceToSettlement = (
    startChain: ElementaryChain,
    fromJunction: number,
  ): { settlement: Settlement; cellsFromJunction: number[]; ptsFromJunction: MercPoint[] } | null => {
    const visitedNodes = new Set<number>([fromJunction]);
    let curChain = startChain;
    let curFrom = fromJunction;
    const accCells: number[] = [fromJunction];
    let accPts: MercPoint[] = [];

    for (let step = 0; step < 12; step++) {
      const oriented = getOrientedChain(curChain, curFrom);
      for (let i = 1; i < oriented.cells.length; i++) accCells.push(oriented.cells[i]!);
      if (accPts.length === 0) {
        accPts = oriented.pts.slice();
      } else {
        // Check if join at curFrom is smooth; if curChain entered a chained junction on a branch, splice turnout!
        const prevPt = accPts[accPts.length - 2]!;
        const joinPt = accPts[accPts.length - 1]!;
        const nextPt = oriented.pts[1]!;
        const joinDefl = deflectionDeg3(
          prevPt.x,
          prevPt.y,
          joinPt.x,
          joinPt.y,
          nextPt.x,
          nextPt.y,
        );
        if (joinDefl <= 10.5) {
          for (let i = 1; i < oriented.pts.length; i++) accPts.push(oriented.pts[i]!);
        } else {
          const spliced = spliceSmoothTurnoutMercator(state, accPts, oriented.pts, builtCurveSegs);
          if (spliced) {
            appendCurveSegs(spliced, builtCurveSegs);
            accPts = spliced;
          } else {
            const startT = resolveStationLeaveTangent(accCells[0]!, accCells[1]!);
            const endLeave = resolveStationLeaveTangent(
              accCells[accCells.length - 1]!,
              accCells[accCells.length - 2]!,
            );
            const endInto: [number, number] | null = endLeave
              ? [-endLeave[0], -endLeave[1]]
              : null;
            accPts = buildSmoothChainMercator(
              state,
              accCells,
              nodeNx,
              nodeNy,
              startT,
              endInto,
              builtCurveSegs,
            );
            appendCurveSegs(accPts, builtCurveSegs);
          }
        }
      }

      const nextNode = curChain.u === curFrom ? curChain.v : curChain.u;
      const s = settlementByCell.get(nextNode);
      if (s) {
        return { settlement: s, cellsFromJunction: accCells, ptsFromJunction: accPts };
      }
      if (visitedNodes.has(nextNode)) break;
      visitedNodes.add(nextNode);

      const mlPair = mainlinePairByJunction.get(nextNode);
      if (!mlPair) break;
      let nextMain: ElementaryChain;
      if (mlPair[0].id === curChain.id) {
        nextMain = mlPair[1];
      } else if (mlPair[1].id === curChain.id) {
        nextMain = mlPair[0];
      } else {
        // Choose whichever mainline leg makes the gentler forward angle with curChain!
        const inDir = outwardDirOfChainAt(curChain, nextNode);
        const d0 = outwardDirOfChainAt(mlPair[0], nextNode);
        const d1 = outwardDirOfChainAt(mlPair[1], nextNode);
        const dot0 = -(inDir[0] * d0[0] + inDir[1] * d0[1]);
        const dot1 = -(inDir[0] * d1[0] + inDir[1] * d1[1]);
        nextMain = dot0 >= dot1 ? mlPair[0] : mlPair[1];
      }
      curChain = nextMain;
      curFrom = nextNode;
    }
    return null;
  };

  interface SynthesizedRailSpec {
    fromSettlement: Settlement;
    toSettlement: Settlement;
    cellPath: number[];
    mercPts: MercPoint[];
  }

  const specs: SynthesizedRailSpec[] = [];
  const emittedPairs = new Set<string>();
  for (const r of existingPinnedRailRoutes) {
    const lo = Math.min(r.fromSettlementId, r.toSettlementId);
    const hi = Math.max(r.fromSettlementId, r.toSettlementId);
    emittedPairs.add(`${lo}:${hi}`);
  }

  const addSpec = (
    sA: Settlement,
    sB: Settlement,
    cellPath: number[],
    mercPts: MercPoint[],
    turnoutKey?: string,
  ): void => {
    if (sA.id === sB.id || cellPath.length < 2 || mercPts.length < 2) return;
    // Should be unreachable: every rail chain is pathed inside one road component, so its two ends
    // always share it. Kept as a last guard so a rail route can never break the §6.9 road rule.
    const compA = roadComponentOf.get(sA.id);
    if (compA === undefined || compA !== roadComponentOf.get(sB.id)) return;
    const lo = Math.min(sA.id, sB.id);
    const hi = Math.max(sA.id, sB.id);
    const key = turnoutKey ? `${lo}:${hi}:${turnoutKey}` : `${lo}:${hi}`;
    if (emittedPairs.has(key)) return;
    if (!turnoutKey && emittedPairs.has(`${lo}:${hi}`)) return;
    emittedPairs.add(key);
    emittedPairs.add(`${lo}:${hi}`);
    specs.push({ fromSettlement: sA, toSettlement: sB, cellPath, mercPts });
  };

  for (const ch of chains) {
    const sU = settlementByCell.get(ch.u);
    const sV = settlementByCell.get(ch.v);
    if (sU && sV) {
      addSpec(sU, sV, ch.cells, ch.smoothedMerc!);
    }
  }

  for (const [jNode, [mainA, mainB]] of mainlinePairByJunction.entries()) {
    const endA = traceToSettlement(mainA, jNode);
    const endB = traceToSettlement(mainB, jNode);
    if (!endA || !endB) continue;

    const mainCells = [
      ...endA.cellsFromJunction.slice().reverse(),
      ...endB.cellsFromJunction.slice(1),
    ];
    const ptsAtoJ = endA.ptsFromJunction.slice().reverse();
    const ptsJtoB = endB.ptsFromJunction;
    const mainPts = [...ptsAtoJ, ...ptsJtoB.slice(1)];
    addSpec(endA.settlement, endB.settlement, mainCells, mainPts, `main:${jNode}`);

    const dirMainA = outwardDirOfChainAt(mainA, jNode);
    const dirMainB = outwardDirOfChainAt(mainB, jNode);

    const inc = incidentChainsByNode.get(jNode) ?? [];
    for (const branchCh of inc) {
      if (branchCh.id === mainA.id || branchCh.id === mainB.id) continue;
      const endC = traceToSettlement(branchCh, jNode);
      if (!endC) continue;

      const dirBranch = outwardDirOfChainAt(branchCh, jNode);
      // Forward cosine of train traveling A -> jNode -> C and B -> jNode -> C
      const cosTurnAC = -(dirMainA[0] * dirBranch[0] + dirMainA[1] * dirBranch[1]);
      const cosTurnBC = -(dirMainB[0] * dirBranch[0] + dirMainB[1] * dirBranch[1]);

      // Build dual triangular wye (Δ) when perpendicular/moderate (both <= ~96° deflection),
      // or clean single-direction Y-fork when one side would fold back into an acute hairpin!
      const allowAC = cosTurnAC >= -0.11 || cosTurnAC >= cosTurnBC;
      const allowBC = cosTurnBC >= -0.11 || cosTurnBC > cosTurnAC;

      const ptsJtoC = endC.ptsFromJunction;

      if (allowAC && endA.settlement.id !== endC.settlement.id) {
        const cellsAC = [
          ...endA.cellsFromJunction.slice().reverse(),
          ...endC.cellsFromJunction.slice(1),
        ];
        const wyeAC = spliceSmoothTurnoutMercator(state, ptsAtoJ, ptsJtoC, builtCurveSegs);
        if (wyeAC) {
          appendCurveSegs(wyeAC, builtCurveSegs);
          addSpec(
            endA.settlement,
            endC.settlement,
            cellsAC,
            wyeAC,
            `wye:${jNode}:${mainA.id}:${branchCh.id}`,
          );
        }
      }

      if (allowBC && endB.settlement.id !== endC.settlement.id) {
        const ptsBtoJ = ptsJtoB.slice().reverse();
        const cellsBC = [
          ...endB.cellsFromJunction.slice().reverse(),
          ...endC.cellsFromJunction.slice(1),
        ];
        const wyeBC = spliceSmoothTurnoutMercator(state, ptsBtoJ, ptsJtoC, builtCurveSegs);
        if (wyeBC) {
          appendCurveSegs(wyeBC, builtCurveSegs);
          addSpec(
            endB.settlement,
            endC.settlement,
            cellsBC,
            wyeBC,
            `wye:${jNode}:${mainB.id}:${branchCh.id}`,
          );
        }
      }
    }
  }

  const assemblePathFromBuiltChains = (subCells: ReadonlyArray<number>): MercPoint[] | null => {
    if (subCells.length < 2) return null;
    let accPts: MercPoint[] = [];
    let idx = 0;
    while (idx < subCells.length - 1) {
      const ch = chainByUndirectedEdge.get(edgeKey(subCells[idx]!, subCells[idx + 1]!));
      if (!ch || !ch.smoothedMerc) return null;
      const oriented = getOrientedChain(ch, subCells[idx]!);
      const stepCount = oriented.cells.length - 1;
      if (stepCount < 1 || idx + stepCount >= subCells.length) return null;
      for (let k = 1; k <= stepCount; k++) {
        if (subCells[idx + k] !== oriented.cells[k]) return null;
      }

      if (accPts.length === 0) {
        accPts = oriented.pts.slice();
      } else {
        const prevPt = accPts[accPts.length - 2]!;
        const joinPt = accPts[accPts.length - 1]!;
        const nextPt = oriented.pts[1]!;
        const joinDefl = deflectionDeg3(
          prevPt.x,
          prevPt.y,
          joinPt.x,
          joinPt.y,
          nextPt.x,
          nextPt.y,
        );
        if (joinDefl <= 10.5) {
          for (let i = 1; i < oriented.pts.length; i++) accPts.push(oriented.pts[i]!);
        } else {
          const spliced = spliceSmoothTurnoutMercator(state, accPts, oriented.pts, builtCurveSegs);
          if (!spliced) return null;
          appendCurveSegs(spliced, builtCurveSegs);
          accPts = spliced;
        }
      }
      idx += stepCount;
    }
    return accPts.length >= 2 ? accPts : null;
  };

  for (const corr of rawCorridors) {
    let segStart = 0;
    for (let i = 1; i < corr.length; i++) {
      const sMid = settlementByCell.get(corr[i]!);
      if (sMid || i === corr.length - 1) {
        const subCells = corr.slice(segStart, i + 1);
        const a = settlementByCell.get(subCells[0]!);
        const b = settlementByCell.get(subCells[subCells.length - 1]!);
        if (a && b && a.id !== b.id) {
          const lo = Math.min(a.id, b.id);
          const hi = Math.max(a.id, b.id);
          if (!emittedPairs.has(`${lo}:${hi}`)) {
            const assembled = assemblePathFromBuiltChains(subCells);
            if (assembled) {
              addSpec(a, b, subCells, assembled);
            }
          }
        }
        segStart = i;
      }
    }
  }

  const outRoutes: Route[] = [];
  let nextId = startRouteId;
  for (const spec of specs) {
    const coords = mercPointsToLonLatFloat32(
      spec.mercPts,
      [spec.fromSettlement.lon, spec.fromSettlement.lat],
      [spec.toSettlement.lon, spec.toSettlement.lat],
      settlementByCell,
      nodeNx,
      nodeNy,
    );
    const samePolity =
      spec.fromSettlement.polityId > 0 &&
      spec.fromSettlement.polityId === spec.toSettlement.polityId;
    outRoutes.push({
      id: nextId++,
      medium: 'rail',
      surface: null,
      cellPath: Uint32Array.from(spec.cellPath),
      coordinates: coords,
      fromSettlementId: spec.fromSettlement.id,
      toSettlementId: spec.toSettlement.id,
      traffic: {
        trade: 0.92,
        administrative: samePolity ? 0.8 : 0.45,
        pilgrimage: 0.25,
        military: 0.65,
      },
      pinned: false,
    });
  }

  return outRoutes;
}
