import {
  BIOMES,
  type Route,
  type Settlement,
  type TransportTechParams,
  type WorldState,
} from '@fantasy-maps/core';
import { haversineMeters, lonLatToMercatorNormalized, mercatorNormalizedToLonLat } from './det-geo.js';
import { detAcos, detCos, detSin } from './det-math.js';
import { MinHeap } from './min-heap.js';
import { BULK_EXPORT_GOODS, bulkExporterIds } from './bulk-exporters.js';
import type { TrafficByClass } from './economy-trade.js';
import { scaleTraffic } from './land-routes.js';
import {
  buildRailEconomy,
  lineScore,
  pavedKmByPolityLand,
  RAIL_ECONOMICS,
  railJourneyCost,
  railShare,
  shareByRail,
  terrainCostFactor,
  tunnelCapMeters,
  tunnelCostFactor,
  tunnelMetersOfStep,
} from './rail-economics.js';
import { collectSettlementHinterland, computeDryLandComponents } from './road-graph.js';
import type { Point2D } from './spline.js';
import { findNearestCell, getSharedVoronoiEdge } from './voronoi-geom.js';

/**
 * Codified civil-engineering alignment rules for mainland railways:
 * 1. Vertical alignment: a hard ruling gradient (3%) and a cost that rises steeply from 1.25%, with flange curve-grade compensation
 *    and summit-tunnel capping so lines thread valleys and pierce mountain passes.
 * 2. Political neutrality: zero border penalty (1.0x); capitals keep a 34° sector between lines.
 * 3. Track sharing & anti-parallel right-of-way: cheap running on existing track, a penalty on
 *    adjacent parallel corridors, and strict planarity. Tracks meet only at stations.
 * 4. Horizontal kinematics: edge-based turn-constrained A* banning countryside switchbacks,
 *    and dry-land-verified spline fairing (<= 12° per vertex).
 * 5. A station is a point on a line, not a corner. Open country lets the smoothed track cut a cell
 *    corner; a station fixes the track to a point, so the cells either side of it must lie within
 *    `maxStationDeflectionDeg` of a straight line. Every track at a station leaves along the
 *    station's one axis, so tracks that continue each other share a tangent there.
 */
export const RAILWAY_ENGINEERING_RULES = {
  /** Hard limit on a step of new track outside a summit tunnel, curve-compensated. */
  rulingGradient: 0.03,
  /** Grade starts to cost steeply from here, so a line goes round high ground where a way exists. */
  steepGradeOnset: 0.0125,
  /** Level metres of new track that one metre of rise or fall costs (cumulative climb). */
  climbCostMetersPerMeter: 75,
  curveGradeCompensationFactor: 0.85,
  maxPassElevMeters: 1650,
  maxBaseTunnelElevMeters: 2200,
  politicalBorderPenalty: 1.0,
  sharedTrackCostMultiplier: 0.035,
  parallelCorridorPenalty: 32.0,
  minCapitalDivergenceDeg: 34,
  minStationDivergenceDeg: 34,
  maxRunningDeflectionDeg: 96,
  /** New track through a station, and new track carrying on from a station's track, turns at most this much there... */
  maxStationDeflectionDeg: 60,
  /** ...except that a line may start from a station's track at up to the open-country limit when no station lets it start straighter. */
  maxStationStartDeflectionDeg: 96,
  stationCurveReferenceDeg: 40,
  /** Two stretches out of one station run to stations whose bearings from it differ by at least this. */
  sideBySideDeg: 30,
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
const COS_MAX_STATION = detCos(RAILWAY_ENGINEERING_RULES.maxStationDeflectionDeg * DEG_TO_RAD);
/** Limits tried in turn for new track that carries on from a station's existing track: straightest first. */
const STATION_START_COS_TIERS = [
  COS_MAX_STATION,
  detCos(RAILWAY_ENGINEERING_RULES.maxStationStartDeflectionDeg * DEG_TO_RAD),
] as const;
const COS_RELAXED_RUNNING = detCos(104 * DEG_TO_RAD);
/** Least a metre of new track costs in the search, as a share of its length (valley and station discounts together). */
const NEW_TRACK_HEURISTIC_SCALE = 0.39;
/**
 * The same for a search for a line of its own (rail round 5): a weighted search, which promises
 * more than the least a metre can cost, so it settles far fewer states for a line very near the
 * cheapest; the planned lines are searched many times over as calls are added.
 */
const NEW_ONLY_HEURISTIC_SCALE = 0.8;
const COS_SIDE_BY_SIDE = detCos(RAILWAY_ENGINEERING_RULES.sideBySideDeg * DEG_TO_RAD);
/** The curve cost reaches at this turn through a station what it reaches at 60° in open country. */
const STATION_CURVE_REFERENCE_RAD = RAILWAY_ENGINEERING_RULES.stationCurveReferenceDeg * DEG_TO_RAD;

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

  // Ends count as shared when they agree to within the Float32 rounding of a stored coordinate.
  const eps = 1e-7;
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
  /** 1 where the step's own grade (rise over its length) is over the ruling gradient: buildable only as tunnel. */
  steep: Uint8Array;
}

/** Tunnelling, per half-edge, for a world with `railTunnels` on. */
interface TunnelRules {
  /** Metres of the step that run underground (0 unless the step is steep). */
  meters: Float32Array;
  /** Longest single tunnel allowed where the step lies. */
  capMeters: Float32Array;
  /** Cost of a metre of that tunnel, in metres of level line. */
  costPerMeter: Float32Array;
  /** Grade the track holds on a tunnelled step. */
  grade: number;
}

function precomputeHalfEdgeMetrics(state: WorldState, riverThreshold: number): HalfEdgeMetrics {
  const { meta, mesh, cells } = state;
  const total = mesh.cellNeighborIds.length;
  const origin = new Int32Array(total);
  const validDry = new Uint8Array(total);
  const distMeters = new Float32Array(total);
  const staticMultiplier = new Float32Array(total);
  const rawSlope = new Float32Array(total);
  const steep = new Uint8Array(total);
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
      if (Math.abs(cells.elevationMeters[v]! - cells.elevationMeters[u]!) / Math.max(1, dist) > RAILWAY_ENGINEERING_RULES.rulingGradient) {
        steep[he] = 1;
      }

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

  return { origin, validDry, distMeters, staticMultiplier, rawSlope, steep };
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
  /** Axis of a station with two or more tracks: every track there leaves along it, one way or the other. */
  readonly stationAxis = new Map<number, [number, number]>();
  /** The way a seed station without track yet should lie to serve its destinations (see `planSeedAxis`). */
  readonly plannedAxis = new Map<number, [number, number]>();
  /** For a station laid out with `plannedAxis`, the neighbour direction at the other end of that axis: its first track leaves along one or the other. */
  readonly plannedPartner = new Map<number, [number, number]>();
  /** Tangent a pinned route's geometry has at a station; it is that station's axis. */
  readonly pinnedTangent = new Map<number, [number, number]>();
  /** Cosine of the most new track may turn from the station track it carries on from (one of STATION_START_COS_TIERS). */
  startCos: number = STATION_START_COS_TIERS[0];
  /**
   * Capitals laid out as head-on termini (owner ruling, 2026-11-18): two lines both end there, so the
   * second may come in from any side clear of the first; no third track is taken.
   */
  readonly headOn = new Set<number>();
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

  private dirFrom(station: number, nb: number): [number, number] {
    return unitVec(this.nodeNx[nb]! - this.nodeNx[station]!, this.nodeNy[nb]! - this.nodeNy[station]!);
  }

  /** Which end of the station's axis a track towards `nb` leaves from: +1, -1, or 0 before the station has an axis. */
  sideOf(station: number, nb: number): number {
    const axis = this.stationAxis.get(station);
    if (!axis) return 0;
    const d = this.dirFrom(station, nb);
    return d[0] * axis[0] + d[1] * axis[1] >= 0 ? 1 : -1;
  }

  /**
   * Whether new track from `station` to its neighbour cell `nb` fits the station: it must carry
   * straight on from one of the tracks already there (its partner, within the station limit and at
   * the other end of the station's axis) and keep clear of every existing track. So a line carries
   * on from the end of a line, or leaves a through station alongside one track as the continuation
   * of the opposite one. `partners`, when given, are the only tracks it may continue.
   * Returns the cosine of its deflection from the partner's straight-on, or REFUSED.
   */
  admitNewTrack(station: number, nb: number, partners?: ReadonlySet<number> | null): number {
    const existing = this.nodeNeighbors.get(station);
    if (existing?.has(nb)) return 1;
    const d = this.dirFrom(station, nb);
    if (!existing || existing.size === 0) {
      // A station laid out for its destinations takes its first tracks along that layout.
      const planned = this.plannedAxis.get(station);
      if (!planned) return 1;
      const partner = this.plannedPartner.get(station);
      if (partner) return d[0] * planned[0] + d[1] * planned[1] >= 0.999 || d[0] * partner[0] + d[1] * partner[1] >= 0.999 ? 1 : REFUSED;
      return Math.abs(d[0] * planned[0] + d[1] * planned[1]) >= this.startCos ? 1 : REFUSED;
    }
    const minSeparationCos = this.capitalCells.has(station) ? COS_MIN_CAPITAL_SECTOR : COS_MIN_STATION_SECTOR;
    if (this.headOn.has(station)) {
      if (existing.size >= 2) return REFUSED;
      for (const t of existing) {
        const e = this.dirFrom(station, t);
        if (d[0] * e[0] + d[1] * e[1] > minSeparationCos) return REFUSED;
      }
      return 1;
    }
    const side = this.sideOf(station, nb);
    let best = REFUSED;
    for (const t of existing) {
      const e = this.dirFrom(station, t);
      const cos = d[0] * e[0] + d[1] * e[1];
      if (cos > minSeparationCos) return REFUSED;
      if (partners && !partners.has(t)) continue;
      if (side !== 0 && this.sideOf(station, t) === side) continue;
      if (-cos >= this.startCos && -cos > best) best = -cos;
    }
    return best;
  }

  /** Fixes the axis of a station once it has two tracks: the line through its two most opposite tracks. */
  settleAxis(station: number): void {
    if (this.stationAxis.has(station)) return;
    const existing = this.nodeNeighbors.get(station);
    if (!existing || existing.size < 2) return;
    const pinned = this.pinnedTangent.get(station);
    if (pinned) {
      this.stationAxis.set(station, pinned);
      return;
    }
    const dirs = [...existing].sort((a, b) => a - b).map((nb) => this.dirFrom(station, nb));
    let bi = 0;
    let bj = 1;
    let minDot = Infinity;
    for (let i = 0; i < dirs.length; i++) {
      for (let j = i + 1; j < dirs.length; j++) {
        const dot = dirs[i]![0] * dirs[j]![0] + dirs[i]![1] * dirs[j]![1];
        if (dot < minDot) {
          minDot = dot;
          bi = i;
          bj = j;
        }
      }
    }
    const A = dirs[bi]!;
    const B = dirs[bj]!;
    // The axis halves the turn between the two tracks. Where the track could not leave along that
    // (a town at the water's edge), lean the axis towards one track or the other until it can.
    const sx = this.nodeNx[station]!;
    const sy = this.nodeNy[station]!;
    let reach = Infinity;
    for (const nb of existing) reach = Math.min(reach, Math.hypot(this.nodeNx[nb]! - sx, this.nodeNy[nb]! - sy));
    reach *= 0.07;
    let chosen: [number, number] | null = null;
    for (const lean of [0.5, 0.35, 0.65, 0.2, 0.8, 0, 1]) {
      const ax = lean * B[0] - (1 - lean) * A[0];
      const ay = lean * B[1] - (1 - lean) * A[1];
      const len = Math.hypot(ax, ay);
      if (len < 1e-6) continue;
      const axis: [number, number] = [ax / len, ay / len];
      chosen ??= axis;
      if (
        mercSegmentStaysDryLand(this.state, sx, sy, sx + axis[0] * reach, sy + axis[1] * reach, station, 6) &&
        mercSegmentStaysDryLand(this.state, sx, sy, sx - axis[0] * reach, sy - axis[1] * reach, station, 6)
      ) {
        chosen = axis;
        break;
      }
    }
    this.stationAxis.set(station, chosen ?? [-A[1], A[0]]);
  }
}

/** `admitNewTrack` result for track a station cannot take. */
const REFUSED = -2;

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

/** Makes the scratch hold at least `size` search states, keeping its generation counter. */
function growRailSearchScratch(scratch: RailSearchScratch, size: number): void {
  if (scratch.gScore.length >= size) return;
  scratch.gScore = new Float64Array(size);
  scratch.cameFrom = new Int32Array(size);
  scratch.closed = new Uint8Array(size);
  scratch.stamp = new Uint32Array(size);
  scratch.gen = 0;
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

interface RailSearchOptions {
  allowEmergencyDivide?: boolean;
  scratch?: RailSearchScratch;
  blockedCell?: Uint8Array;
  /** Cells the line must pass through on the way, in order (its calls). */
  via?: ReadonlyArray<number>;
  /** Set by a failed search: how many of `via` the search got through before it ran out of ways on. */
  reached?: number;
  /**
   * By station cell, the only tracks there that new track may carry on from (cells next to the
   * station). Applies where the line starts, where it leaves track it has ridden, and where it
   * reaches one of `goals`. A station not listed may be left along any of its tracks.
   */
  partnersAt?: ReadonlyMap<number, ReadonlySet<number>>;
  /**
   * Instead of one goal: search new track outwards from the start until it reaches any of these
   * station cells, each with a price added for ending there. Existing track is not ridden.
   */
  goals?: ReadonlyMap<number, number>;
  /** When given, the search keeps to cells marked 1. */
  corridor?: Uint8Array;
  /** When given, the search keeps to cells marked 1, like `corridor`, but is otherwise an open search (it bounds a search that may fail). */
  area?: Uint8Array;
  /** Station cells new track may run through at up to the open-country limit (see `bentThrough`). */
  bentThrough?: ReadonlySet<number>;
  /** Tunnelling rules; absent when the world builds no tunnels. */
  tunnel?: TunnelRules;
  /** Give up once the cheapest line left to try would cost more than this. */
  maxCost?: number;
  /** Give up once this many states have been settled without reaching a goal. */
  maxSettled?: number;
  /** Set by the search: states it settled. */
  settled?: number;
  /** New track only: existing track is not ridden (a line of its own from end to end). */
  newOnly?: boolean;
}

/**
 * Whether new track cannot be laid on half-edge `he`, entered with a turn of `turnAngleRad` from
 * half-edge `heIn` (-1 at a start). In the open the curve-compensated grade may not pass the
 * ruling gradient. A step whose own grade is over it can only be tunnelled: where tunnels are
 * allowed, and the tunnel, together with the one on the step before, is within the length cap.
 */
function gradeForbids(
  heMetrics: HalfEdgeMetrics,
  tunnel: TunnelRules | undefined,
  he: number,
  heIn: number,
  turnAngleRad: number,
): boolean {
  if (heMetrics.steep[he] === 1) {
    if (!tunnel) return true;
    let meters = tunnel.meters[he]!;
    let cap = tunnel.capMeters[he]!;
    if (heIn >= 0 && heMetrics.steep[heIn] === 1) {
      meters += tunnel.meters[heIn]!;
      cap = Math.min(cap, tunnel.capMeters[heIn]!);
    }
    return meters > cap;
  }
  const compSlope =
    heMetrics.rawSlope[he]! *
    (1 + RAILWAY_ENGINEERING_RULES.curveGradeCompensationFactor * detSin(turnAngleRad * 0.5));
  return compSlope > RAILWAY_ENGINEERING_RULES.rulingGradient;
}

function findEngineeredRailPath(
  state: WorldState,
  heMetrics: HalfEdgeMetrics,
  startCell: number,
  goalCell: number,
  railState: PlanarRailGraphState,
  settlementCells: Set<number>,
  opts: RailSearchOptions = {},
  relaxedTurnPass: boolean = false,
): EngineeredPathResult | null {
  const { meta, mesh, cells } = state;
  const goals = opts.goals;
  const corridor = opts.corridor;
  const area = opts.area;
  if (startCell === goalCell) return null;
  if (!isDryLandCell(state, startCell) || (!goals && !isDryLandCell(state, goalCell))) return null;

  const allowEmergencyDivide = opts.allowEmergencyDivide === true;
  const blockedCell = opts.blockedCell;
  // A search state is a half-edge and how many of the line's calls lie behind it: the line is
  // searched as one alignment through its calls, under the same turn limits all the way.
  const totalHalfEdges = mesh.cellNeighborIds.length;
  const targets = goals ? [] : [...(opts.via ?? []), goalCell];
  const targetCount = targets.length;
  const targetIndex = new Map<number, number>();
  targets.forEach((c, i) => targetIndex.set(c, i));
  const activeScratch = opts.scratch ?? createRailSearchScratch(totalHalfEdges);
  growRailSearchScratch(activeScratch, totalHalfEdges * (targetCount + 1));
  activeScratch.gen++;
  const gen = activeScratch.gen;
  const { gScore, cameFrom, closed, stamp } = activeScratch;
  const { origin, validDry, distMeters, staticMultiplier, rawSlope } = heMetrics;
  const maxValidCode = relaxedTurnPass && allowEmergencyDivide ? 2 : 1;

  const open = new MinHeap();
  const cosGoalLat = detCos(mesh.cellLat[goals ? startCell : goalCell]! * DEG_TO_RAD);
  const heuristicDegToMeters = DEG_TO_RAD * meta.planetRadiusMeters * 0.94;
  const degreesBetween = (a: number, b: number): number =>
    Math.hypot((mesh.cellLon[a]! - mesh.cellLon[b]!) * cosGoalLat, mesh.cellLat[a]! - mesh.cellLat[b]!);
  /** Straight-line degrees still to run after reaching target i. */
  const beyondTarget = new Float64Array(targetCount);
  for (let i = targetCount - 2; i >= 0; i--) beyondTarget[i] = beyondTarget[i + 1]! + degreesBetween(targets[i]!, targets[i + 1]!);
  const { nodeNx, nodeNy } = railState;
  // Riding track already laid costs next to nothing, so in general little can be promised about
  // the cost left. A search kept to a corridor is for new track along it: there the cheapest rate
  // of new track is promised (a way that rides existing track instead may be missed).
  const heuristicScale = opts.newOnly
    ? NEW_ONLY_HEURISTIC_SCALE
    : corridor
    ? NEW_TRACK_HEURISTIC_SCALE
    : railState.edges.size > 0
      ? RAILWAY_ENGINEERING_RULES.sharedTrackCostMultiplier
      : 0.62;

  // With a set of goals the search is new track only, so what is left costs at least the
  // straight way to the nearest of them at the cheapest rate new track is laid.
  const goalCells = goals ? [...goals.keys()] : [];
  const heuristic = (cell: number, behind: number): number =>
    goals
      ? goalHeuristic(cell)
      : behind >= targetCount
      ? 0
      : (degreesBetween(cell, targets[behind]!) + beyondTarget[behind]!) * heuristicDegToMeters * heuristicScale;
  const goalHeuristic = (cell: number): number => {
    let best = Infinity;
    const lon = mesh.cellLon[cell]!;
    const lat = mesh.cellLat[cell]!;
    for (let i = 0; i < goalCells.length; i++) {
      const g = goalCells[i]!;
      const dx = (lon - mesh.cellLon[g]!) * cosGoalLat;
      const dy = lat - mesh.cellLat[g]!;
      const d = dx * dx + dy * dy;
      if (d < best) best = d;
    }
    return Math.sqrt(best) * heuristicDegToMeters * NEW_TRACK_HEURISTIC_SCALE;
  };
  const endRing = new Set<number>(railState.ringOf(startCell));
  for (const c of targets) for (const r of railState.ringOf(c)) endRing.add(r);
  const nearStation = (c: number): boolean => railState.stationRing[c] === 1 || endRing.has(c);
  const { steep } = heMetrics;
  const tunnel = opts.tunnel;
  const computeStepCost = (he: number, u: number, v: number, turnAngleRad: number, atStation: boolean = false): number => {
    // A tunnelled step holds the tunnel grade; the tunnel takes the rest of the height.
    const tunnelled = steep[he] === 1 && tunnel !== undefined && railState.builtHalfEdge[he] !== 1;
    const compSlope = tunnelled
      ? tunnel.grade
      : rawSlope[he]! *
        (1 + RAILWAY_ENGINEERING_RULES.curveGradeCompensationFactor * detSin(turnAngleRad * 0.5));
    const overOnset = Math.max(0, compSlope - RAILWAY_ENGINEERING_RULES.steepGradeOnset);
    const gradePenalty =
      1 + Math.pow(compSlope / 0.013, 2.1) + Math.pow(overOnset / 0.007, 3.2) * 0.65;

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
          2.5 * Math.pow(turnAngleRad / (atStation ? STATION_CURVE_REFERENCE_RAD : Math.PI / 3), 2.5) +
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
      (settlementCells.has(v) && !targetIndex.has(v)) || (settlementCells.has(u) && u !== startCell && !targetIndex.has(u));
    const stationSnap = throughStation ? 0.52 : 1.0;
    // Every metre climbed or descended costs as much as this many metres of level track, so a line
    // goes round high ground rather than up and over it when the way round is not much longer.
    const under = tunnelled ? tunnel.meters[he]! : 0;
    const climb =
      (tunnelled ? tunnel.grade * distMeters[he]! : Math.abs(cells.elevationMeters[v]! - cells.elevationMeters[u]!)) *
      RAILWAY_ENGINEERING_RULES.climbCostMetersPerMeter;
    return (
      ((distMeters[he]! - under) * staticMultiplier[he]! * gradePenalty * curvePenalty +
        under * (tunnelled ? tunnel.costPerMeter[he]! : 0) +
        climb) *
      corridorFactor *
      stationSnap
    );
  };

  let reached = 0;
  let settled = 0;
  const s0 = mesh.cellNeighborOffsets[startCell]!;
  const e0 = mesh.cellNeighborOffsets[startCell + 1]!;
  for (let he = s0; he < e0; he++) {
    const vd = validDry[he]!;
    if (vd === 0 || vd > maxValidCode) continue;
    const nb = mesh.cellNeighborIds[he]!;
    if (blockedCell?.[nb] === 1) continue;
    if (corridor && corridor[nb] !== 1) continue;
    if (area && area[nb] !== 1) continue;
    const nbTarget = targetIndex.get(nb);
    if (nbTarget !== undefined && nbTarget !== 0) continue;
    const behind = nbTarget === 0 ? 1 : 0;
    const nbGoalPrice = goals?.get(nb);
    let turnAngleRad = 0;
    if (railState.builtHalfEdge[he] === 1) {
      if (goals || opts.newOnly) continue;
    } else {
      if (railState.nodes.has(nb) && !settlementCells.has(nb)) continue;
      const cosTurn = railState.admitNewTrack(startCell, nb, opts.partnersAt?.get(startCell));
      if (cosTurn === REFUSED) continue;
      turnAngleRad = detAcos(cosTurn);
      if (
        settlementCells.has(nb) &&
        railState.admitNewTrack(nb, startCell, nbGoalPrice !== undefined ? opts.partnersAt?.get(nb) : undefined) === REFUSED
      ) {
        continue;
      }
      if (gradeForbids(heMetrics, opts.tunnel, he, -1, turnAngleRad)) continue;
      if (railState.wouldCrossExisting(he, startCell, nb)) continue;
    }

    const stepCost = computeStepCost(he, startCell, nb, turnAngleRad, true);
    const sid = behind * totalHalfEdges + he;
    stamp[sid] = gen;
    closed[sid] = 0;
    cameFrom[sid] = -1;
    gScore[sid] = stepCost;
    open.push(sid, stepCost + (nbGoalPrice ?? heuristic(nb, behind)));
  }

  while (open.size > 0) {
    const top = open.pop()!;
    const sidIn = top.id;
    const heIn = sidIn % totalHalfEdges;
    const behind = (sidIn - heIn) / totalHalfEdges;
    if (stamp[sidIn] === gen && closed[sidIn]) continue;
    if (opts.maxCost !== undefined && top.key > opts.maxCost) {
      opts.reached = reached;
      return null;
    }
    stamp[sidIn] = gen;
    closed[sidIn] = 1;
    if (behind > reached) reached = behind;
    settled++;
    if (opts.maxSettled !== undefined && settled > opts.maxSettled) {
      opts.reached = reached;
      opts.settled = settled;
      return null;
    }

    const prev = origin[heIn]!;
    const cur = mesh.cellNeighborIds[heIn]!;
    const curG = gScore[sidIn]!;

    if (goals ? goals.has(cur) : behind === targetCount) {
      const rev: number[] = [cur];
      let step = sidIn;
      while (step !== -1) {
        rev.push(origin[step % totalHalfEdges]!);
        step = stamp[step] === gen ? cameFrom[step]! : -1;
      }
      rev.reverse();
      opts.settled = settled;
      return { path: rev, cost: curG };
    }

    const v1x = nodeNx[cur]! - nodeNx[prev]!;
    const v1y = nodeNy[cur]! - nodeNy[prev]!;
    const l1 = Math.hypot(v1x, v1y);
    const inShared = railState.builtHalfEdge[heIn] === 1;
    const curIsStation = settlementCells.has(cur);

    const s = mesh.cellNeighborOffsets[cur]!;
    const e = mesh.cellNeighborOffsets[cur + 1]!;
    for (let heOut = s; heOut < e; heOut++) {
      const vdOut = validDry[heOut]!;
      if (vdOut === 0 || vdOut > maxValidCode) continue;
      const nb = mesh.cellNeighborIds[heOut]!;
      if (nb === prev) continue;
      if (corridor && corridor[nb] !== 1) continue;
      if (area && area[nb] !== 1) continue;
      // The calls are taken in order, each once.
      const nbTarget = targetIndex.get(nb);
      if (nbTarget !== undefined && nbTarget !== behind) continue;
      const behindOut = nbTarget === undefined ? behind : behind + 1;
      const sidOut = behindOut * totalHalfEdges + heOut;
      if (stamp[sidOut] === gen && closed[sidOut]) continue;
      if (blockedCell?.[nb] === 1) continue;

      const outShared = railState.builtHalfEdge[heOut] === 1;
      if ((goals || opts.newOnly) && outShared) continue;
      const nbGoalPrice = goals?.get(nb);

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

      // Tracks meet only at stations: new track may not touch existing track outside a settlement,
      // and a line rides existing track on and off only at a station.
      if (!outShared) {
        if (railState.nodes.has(nb) && !settlementCells.has(nb)) continue;
        if (inShared && !curIsStation) continue;
      }

      if (curIsStation) {
        // A station is a point on the line, not a corner. New track through it runs straight within
        // the station limit; new track that starts here (the line came in on existing track, where
        // trains may reverse) must carry on from one of the station's tracks, and so must new track
        // through a station that already has track.
        if (!inShared && !outShared && cosTurn < (opts.bentThrough?.has(cur) ? COS_MAX_RUNNING : COS_MAX_STATION)) continue;
        if (!outShared) {
          const admitted = railState.admitNewTrack(cur, nb, inShared ? opts.partnersAt?.get(cur) : undefined);
          if (admitted === REFUSED) continue;
          if (inShared) cosTurn = admitted;
        }
      } else {
        // Forbid 1-cell switchback spikes on unshared or countryside transitions
        const dPrevNb = Math.hypot(nodeNx[nb]! - nodeNx[prev]!, nodeNy[nb]! - nodeNy[prev]!);
        if (!bothShared && dPrevNb < 0.90 * Math.max(l1, l2)) continue;
        // New track never doubles back at a hairpin; track already built is ridden as it lies.
        if (!bothShared && cosTurn < (relaxedTurnPass ? COS_RELAXED_RUNNING : COS_MAX_RUNNING)) continue;
      }

      const turnAngleRad = detAcos(cosTurn);
      if (!outShared) {
        if (
          settlementCells.has(nb) &&
          railState.admitNewTrack(nb, cur, nbGoalPrice !== undefined ? opts.partnersAt?.get(nb) : undefined) === REFUSED
        ) {
          continue;
        }
        if (gradeForbids(heMetrics, opts.tunnel, heOut, inShared ? -1 : heIn, turnAngleRad)) continue;
      }
      if (railState.wouldCrossExisting(heOut, cur, nb)) continue;

      const tentativeG = curG + computeStepCost(heOut, cur, nb, turnAngleRad, curIsStation);
      const bestOutG = stamp[sidOut] === gen ? gScore[sidOut]! : Infinity;
      if (tentativeG < bestOutG) {
        stamp[sidOut] = gen;
        closed[sidOut] = 0;
        cameFrom[sidOut] = sidIn;
        gScore[sidOut] = tentativeG;
        open.push(sidOut, tentativeG + (nbGoalPrice ?? heuristic(nb, behindOut)));
      }
    }
  }

  opts.reached = reached;
  if (!relaxedTurnPass && !opts.newOnly) {
    return findEngineeredRailPath(state, heMetrics, startCell, goalCell, railState, settlementCells, opts, true);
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
  startHandleSpan: number = Infinity,
  endHandleSpan: number = Infinity,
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
    const segLen = Math.min(Math.hypot(p1.x - p0.x, p1.y - p0.y), startHandleSpan);
    // The handle itself lies along the station's axis, where the other tracks leaving that end
    // of the station run too: it is not tested against them, only the bend that follows it is.
    let addedStart = false;
    for (const frac of [0.34, 0.22, 0.13, 0.07, 0.035]) {
      const hx = p0.x + startTangent[0] * segLen * frac;
      const hy = p0.y + startTangent[1] * segLen * frac;
      const cH = mercPointDryCell(state, hx, hy, p0.hintCell);
      if (
        cH >= 0 &&
        !crossesBuiltCurves(hx, hy, p1.x, p1.y, builtSegs) &&
        mercSegmentStaysDryLand(state, p0.x, p0.y, hx, hy, p0.hintCell, 8) &&
        mercSegmentStaysDryLand(state, hx, hy, p1.x, p1.y, cH, 10)
      ) {
        withHandles.push({ x: hx, y: hy, hintCell: cH });
        addedStart = true;
        break;
      }
    }
    // On a tight coast the bend from the handle to the next cell can clip water whatever the handle's
    // length. The station's tangent still holds: keep a handle that is itself on dry land.
    for (const frac of addedStart ? [] : [0.13, 0.07, 0.035, 0.016, 0.007, 0.003]) {
      const hx = p0.x + startTangent[0] * segLen * frac;
      const hy = p0.y + startTangent[1] * segLen * frac;
      const cH = mercPointDryCell(state, hx, hy, p0.hintCell);
      if (
        cH >= 0 &&
        !crossesBuiltCurves(hx, hy, p1.x, p1.y, builtSegs) &&
        mercSegmentStaysDryLand(state, p0.x, p0.y, hx, hy, p0.hintCell, 8)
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
    const segLen = Math.min(Math.hypot(pLast.x - pPrev.x, pLast.y - pPrev.y), endHandleSpan);
    let addedEnd = false;
    for (const frac of [0.34, 0.22, 0.13, 0.07, 0.035]) {
      const hx = pLast.x - endTangent[0] * segLen * frac;
      const hy = pLast.y - endTangent[1] * segLen * frac;
      const cH = mercPointDryCell(state, hx, hy, pLast.hintCell);
      if (
        cH >= 0 &&
        !crossesBuiltCurves(pPrev.x, pPrev.y, hx, hy, builtSegs) &&
        mercSegmentStaysDryLand(state, pPrev.x, pPrev.y, hx, hy, pPrev.hintCell, 10) &&
        mercSegmentStaysDryLand(state, hx, hy, pLast.x, pLast.y, pLast.hintCell, 8)
      ) {
        withHandles.push({ x: hx, y: hy, hintCell: cH });
        addedEnd = true;
        break;
      }
    }
    for (const frac of addedEnd ? [] : [0.13, 0.07, 0.035, 0.016, 0.007, 0.003]) {
      const hx = pLast.x - endTangent[0] * segLen * frac;
      const hy = pLast.y - endTangent[1] * segLen * frac;
      const cH = mercPointDryCell(state, hx, hy, pLast.hintCell);
      if (
        cH >= 0 &&
        !crossesBuiltCurves(pPrev.x, pPrev.y, hx, hy, builtSegs) &&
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

/** Limits on the shape of a line, whatever planned it (rail rework and through-running rounds, design §10). */
export const RAIL_NETWORK_RULES = {
  /** A stretch of new track between two consecutive stations is at most this many times the straight distance between them. */
  maxStretchDetour: 1.4,
  /** New track does not run within two cells of other track that is more than this many cells away along the track, away from stations. */
  parallelApartCells: 6,
  /** No hook near a station: within this many cells of a station on new track ... */
  stationApproachCells: 5,
  /** ... the straight distance between two cells of the line is at least this share of the track between them. */
  minApproachChordToArc: 0.62,
} as const;

/**
 * How the mature railway is planned and in what order it is built (rail round 5, design §10).
 * Every distance is in real kilometres; mesh cells are 13 to 15 km apart on a 3,200 km map and
 * proportionally more on a wider one.
 */
export const RAIL_PLAN_RULES = {
  /** The network is planned as it will be in this railway age; `railMaturity` shows how far its build list has got. */
  planMaturity: 1,
  /** Rail a landmass has in that age, as a share of its paved road (the share at maturity 1). */
  matureShare: 1,
  /** Besides the capitals, provincial seats and port towns at least this large are the places trunks join. */
  majorPopulation: 20_000,
  /** A line calls at every seat, and every town at least this large, that lies within callKm of it. */
  callPopulation: 5_000,
  callKm: 30,
  /** callKm as planned on the line through cell centres: the drawn line cuts corners, so the plan keeps a margin. */
  callPlanKm: 34,
  /** In choosing the trunks, a way to or from a capital counts as this share of its cost (each capital end). */
  capitalTrunkFactor: 0.75,
  /** Most items of one line taken together where one alone would leave near stations far apart by rail. */
  groupItems: 4,
  /** Trunks beyond those that join every major place are laid while the landmass's rail stays within this share of its mature share. */
  optionalTrunkShare: 0.85,
  /** An extra trunk is laid only where the way by rail between its two places is over this many times its own estimated length. */
  extraTrunkDetour: 1.6,
  /** A capital with one trunk tries this many of the next places by build cost for its second. */
  secondTrunkTries: 3,
  /** A line also calls, where it can, at smaller places within callKm of it that lie this near either of its ends, km. */
  junctionCallKm: 80,
  /** ... and no nearer than this to it, km. */
  minSoftCallKm: 25,
  /** A trunk is searched within this many cells of the cheapest way between its two places at most. */
  maxBandCells: 10,
  /** Searches a corridor makes, calls added and dropped, before it is given up. */
  maxCorridorAttempts: 12,
  /** A major place's station is laid out along its trunks' bearings, sighted this far along each. */
  axisSightKm: 40,
  /** A line is laid until a landmass has its share of rail; one that would take it more than this share past it is left out. */
  capOvershoot: 0.1,
  /** A line not yet planned is ranked as if it ran this many times the straight distance. */
  estimateDetour: 1.15,
  /** A trunk that cannot run into one of its places joins that place's line at a station no farther from it than this share of the trunk, */
  attachNearShare: 0.5,
  /** priced at this much per metre of the detour the join makes (new track on the level costs about 1). */
  attachDetourWeight: 0.25,
  /** A branch may start at one of this many stations nearest the place it runs to. */
  attachStations: 6,
  /** A branch's search for where it starts keeps within this many times the steps over land to the nearest station it could start from, */
  attachAreaFactor: 1.6,
  /** and never within fewer steps than this of the place. */
  minAttachAreaSteps: 10,
  /** A search for where a branch starts is given up after settling this many states. */
  maxAttachStates: 150_000,
  /** A bulk exporter's line to the water may stand alone when it is no longer than this, km. */
  maxLoneBulkKm: 50,
  /** Two stations nearer than this, km, on one piece of network ... */
  neighbourKm: 150,
  /** ... are no more than this many times that apart by rail. */
  neighbourDetour: 2,
  /** Two stations nearer than this, km, on one piece of network ... */
  farKm: 220,
  /** ... are no more than this many times that apart by rail (lines that meet only far round read as a lattice). */
  farDetour: 3,
  /** No ring of the network is shorter than this, km of track. */
  minRingKm: 250,
  /** Pairs of stations, nearest first, tried for a line joining two pieces that hold the capitals of bordering polities. */
  joinTries: 8,
  /** Candidate lines planned in each round of the ranking before the round gives up. */
  plansPerRound: 3,
} as const;

/** Least maturity (0..1) whose tunnel cap admits a tunnel of `meters`; above 1 when none does. */
function maturityForTunnel(meters: number, tunneller: boolean): number {
  if (!(meters > 0) || tunnelCapMeters(0, tunneller) >= meters) return 0;
  if (tunnelCapMeters(1, tunneller) < meters) return 2;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (tunnelCapMeters(mid, tunneller) >= meters) hi = mid;
    else lo = mid;
  }
  return hi;
}

export type RailLineKind = 'bulk' | 'main' | 'link';

/** What the last rail plan for a world built and what it left out, for reports and tests. */
export interface RailPlanReport {
  /** The rail a landmass is to have, km, by landmass: its share of the paved road there. */
  capKm: Record<string, number>;
  /** Rail laid on each landmass, km, by the same key. */
  chargedKm: Record<string, number>;
  /** The mature plan's lines in the order they were planned, before the build list is cut (kind, stations, km). */
  planned: Array<{ kind: RailLineKind; stationIds: number[]; km: number }>;
  /** Lines in the order they were laid, with what each costs and would carry. */
  lines: Array<{ kind: RailLineKind; stationIds: number[]; km: number; costKm: number; tonnes: number; score: number }>;
  /** Lines considered and not laid, with the reason and the score they had. */
  skipped: Array<{ targetId: number; why: string; score: number }>;
  /** Stations of bulk exporters' own lines to a port. */
  bulkStationIds: number[];
  /** Pairs of stations near each other and far apart by rail that no link was laid between. */
  gapsLeft: Array<{ aId: number; bId: number; straightKm: number; railKm: number; why: string; score: number }>;
}

const railPlanReports = new WeakMap<WorldState, RailPlanReport>();
/** By world: tonnes a year a settlement would send or receive by rail through a given station (see `railFeederTonnesFor`). */
const railFeederTonnes = new WeakMap<WorldState, (stationId: number, settlementId: number, legCost: number) => number>();

/**
 * Tonnes a year that settlement `settlementId` would send to, or receive from, other stations by
 * rail through station `stationId`, for the rail last planned for `state`: each of its demand pairs
 * with a station other than this one, times the share rail wins when the journey costs `legCost`
 * per tonne by road to the station plus the journey by rail from it. 0 when no rail was planned.
 */
export function railFeederTonnesFor(state: WorldState): (stationId: number, settlementId: number, legCost: number) => number {
  return railFeederTonnes.get(state) ?? (() => 0);
}

/** The report of the last rail plan made for `state`, if rail was planned for it. */
export function railPlanReportFor(state: WorldState): RailPlanReport | undefined {
  return railPlanReports.get(state);
}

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
  baseRoutes: ReadonlyArray<Route>,
  tech: TransportTechParams,
): Route[] {
  const { meta, mesh, cells } = state;
  const report: RailPlanReport = { capKm: {}, chargedKm: {}, planned: [], lines: [], skipped: [], bulkStationIds: [], gapsLeft: [] };
  railPlanReports.set(state, report);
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
  const settlementById = new Map(orderedSettlements.map((s) => [s.id, s]));

  // Tunnels: a step too steep to climb in the open may be tunnelled. The track holds the tunnel
  // grade from the foot of the step and runs under the part of it the ground has risen past.
  const tunnelGrade = RAIL_ECONOMICS.tunnelGradeShare * RAILWAY_ENGINEERING_RULES.rulingGradient;
  const tunnellerCultures = new Set(
    state.cultures.filter((c) => RAIL_ECONOMICS.tunnellerStyles.includes(c.architecturalStyle)).map((c) => c.id),
  );
  const tunnellerPolities = new Set(state.polities.filter((p) => tunnellerCultures.has(p.dominantCultureId)).map((p) => p.id));
  /** Ground a tunnel is driven through: 1 sound rock, 2 wet (heavy rain), 3 water-bearing (a river over it). */
  const groundFactor = (u: number, v: number): number => {
    if (cells.runoffFlux[u]! > riverThreshold || cells.runoffFlux[v]! > riverThreshold) return 3;
    return cells.precipMm[u]! > RAIL_ECONOMICS.wetGroundPrecipMm || cells.precipMm[v]! > RAIL_ECONOMICS.wetGroundPrecipMm ? 2 : 1;
  };
  let tunnelRules: TunnelRules | undefined;
  const tunnellerHalfEdge = new Uint8Array(mesh.cellNeighborIds.length);
  if (tech.railTunnels) {
    const total = mesh.cellNeighborIds.length;
    tunnelRules = { meters: new Float32Array(total), capMeters: new Float32Array(total), costPerMeter: new Float32Array(total), grade: tunnelGrade };
    for (let he = 0; he < total; he++) {
      if (heMetrics.steep[he] !== 1) continue;
      const u = heMetrics.origin[he]!;
      const v = mesh.cellNeighborIds[he]!;
      const tunneller = tunnellerPolities.has(cells.polityId[u]!) || tunnellerPolities.has(cells.polityId[v]!);
      tunnelRules.meters[he] = tunnelMetersOfStep(cells.elevationMeters[v]! - cells.elevationMeters[u]!, heMetrics.distMeters[he]!, tunnelGrade);
      // The mature network is planned once, with the tunnels of a mature railway age; a maturity builds an item only once its tunnels fit that maturity's cap.
      tunnelRules.capMeters[he] = tunnelCapMeters(RAIL_PLAN_RULES.planMaturity, tunneller);
      if (tunneller) tunnellerHalfEdge[he] = 1;
      tunnelRules.costPerMeter[he] = tunnelCostFactor(groundFactor(u, v), tunneller);
    }
  }
  const tunnelMetersOfHalfEdge = (u: number, v: number): number => {
    const he = halfEdgeOf(u, v);
    return he >= 0 && tunnelRules && heMetrics.steep[he] === 1 ? tunnelRules.meters[he]! : 0;
  };
  const tunnelCostOfStep = (u: number, v: number): number => {
    const he = halfEdgeOf(u, v);
    return he >= 0 && tunnelRules ? tunnelRules.costPerMeter[he]! : 0;
  };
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
    // A pinned route keeps its geometry, so the tangent it has at a station is that station's axis.
    const n = r.coordinates.length;
    if (path.length >= 2 && n >= 4) {
      const ends: Array<[number, number, number]> = [
        [path[0]!, 0, 2],
        [path[path.length - 1]!, n - 2, n - 4],
      ];
      for (const [cell, at, next] of ends) {
        if (!settlementCells.has(cell) || railGraph.pinnedTangent.has(cell)) continue;
        const [x0, y0] = lonLatToMercatorNormalized(r.coordinates[at]!, r.coordinates[at + 1]!);
        const [x1, y1] = lonLatToMercatorNormalized(r.coordinates[next]!, r.coordinates[next + 1]!);
        if (Math.hypot(x1 - x0, y1 - y0) > 1e-12) railGraph.pinnedTangent.set(cell, unitVec(x1 - x0, y1 - y0));
      }
    }
  }
  for (const r of existingPinnedRailRoutes) for (const c of r.cellPath) if (settlementCells.has(c)) railGraph.settleAxis(c);

  const halfEdgeOf = (u: number, v: number): number => {
    const e = mesh.cellNeighborOffsets[u + 1]!;
    for (let he = mesh.cellNeighborOffsets[u]!; he < e; he++) {
      if (mesh.cellNeighborIds[he] === v) return he;
    }
    return -1;
  };
  const isNeighbour = (u: number, v: number): boolean => halfEdgeOf(u, v) >= 0;
  const avoid = new Uint8Array(mesh.cellCount);
  /**
   * Towns a line could neither run straight through nor keep clear of (a town in a strait the
   * only way lies through): there, and only there, new track may run through the station at up to
   * the open-country limit, and wind as the ground makes it, rather than lose the line.
   */
  const bentThrough = new Set<number>();
  const routeLeg = (
    a: number,
    b: number,
    emergency: boolean,
    how: RailSearchOptions = {},
  ): EngineeredPathResult | null => {
    how.scratch = railScratch;
    how.blockedCell = avoid;
    how.bentThrough = bentThrough;
    how.tunnel = tunnelRules;
    let res = findEngineeredRailPath(state, heMetrics, a, b, railGraph, settlementCells, how);
    if (!res && emergency) {
      how.allowEmergencyDivide = true;
      res = findEngineeredRailPath(state, heMetrics, a, b, railGraph, settlementCells, how);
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

  const cosOfTurn = (a: number, b: number, c: number): number => {
    const v1x = nodeNx[b]! - nodeNx[a]!;
    const v1y = nodeNy[b]! - nodeNy[a]!;
    const v2x = nodeNx[c]! - nodeNx[b]!;
    const v2y = nodeNy[c]! - nodeNy[b]!;
    const l1 = Math.hypot(v1x, v1y);
    const l2 = Math.hypot(v2x, v2y);
    if (l1 <= 1e-12 || l2 <= 1e-12) return 1;
    return Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (l1 * l2)));
  };

  /**
   * No loop, hairpin or spiral near a station: within `stationApproachCells` of each station on
   * new track `path[lo..hi]`, the straight distance between any two cells is at least
   * `minApproachChordToArc` of the track between them. Returns the index of the station at fault, or -1.
   */
  const hookNearStation = (path: ReadonlyArray<number>, lo: number, hi: number): number => {
    const reach = RAIL_NETWORK_RULES.stationApproachCells;
    const along: number[] = [0];
    for (let i = lo; i < hi; i++) {
      along.push(along[i - lo]! + Math.hypot(nodeNx[path[i + 1]!]! - nodeNx[path[i]!]!, nodeNy[path[i + 1]!]! - nodeNy[path[i]!]!));
    }
    for (let k = lo; k <= hi; k++) {
      if (k !== lo && k !== hi && (!settlementCells.has(path[k]!) || bentThrough.has(path[k]!))) continue;
      const from = Math.max(lo, k - reach);
      const to = Math.min(hi, k + reach);
      for (let p = from; p <= to; p++) {
        for (let q = p + 2; q <= to; q++) {
          const chord = Math.hypot(nodeNx[path[q]!]! - nodeNx[path[p]!]!, nodeNy[path[q]!]! - nodeNy[path[p]!]!);
          if (chord < RAIL_NETWORK_RULES.minApproachChordToArc * (along[q - lo]! - along[p - lo]!)) return k;
        }
      }
    }
    return -1;
  };

  const HOOK = 'hooks near a station';
  /** Stations joined to `id` by one stretch of track. */
  const joinedStations = (id: number): number[] => {
    const out: number[] = [];
    for (const key of chainByPair.keys()) {
      const [lo, hi] = key.split(':').map(Number) as [number, number];
      if (lo === id) out.push(hi);
      else if (hi === id) out.push(lo);
    }
    return out;
  };
  const cellMeters = (u: number, v: number): number =>
    haversineMeters(mesh.cellLon[u]!, mesh.cellLat[u]!, mesh.cellLon[v]!, mesh.cellLat[v]!, R);
  const meshRing2 = (c: number): number[] => railGraph.ringOf(c);

  /**
   * Faults of a line as a whole, which no turn limit catches: a stretch of new track between two
   * consecutive stations longer than `maxStretchDetour` times the straight distance between them,
   * and new track running beside other track (within two cells of it, more than
   * `parallelApartCells` cells away along the track, neither cell within two cells of a station).
   */
  const wanders = (path: ReadonlyArray<number>, shared: ReadonlyArray<boolean>): { why: string; at: number } | null => {
    const n = path.length;
    // Stretches.
    {
      let from = -1;
      let meters = 0;
      for (let i = 0; i < n; i++) {
        if (i > 0) meters += cellMeters(path[i - 1]!, path[i]!);
        if (i > 0 && shared[i - 1]) from = -1;
        const town = settlementByCell.get(path[i]!);
        if (!town) continue;
        if (from >= 0) {
          const a = settlementByCell.get(path[from]!)!;
          if (meters > RAIL_NETWORK_RULES.maxStretchDetour * dist(a, town)) return { why: 'winds between two stations', at: from };
        }
        from = i;
        meters = 0;
      }
    }
    // Two lines side by side out of one station: a new stretch may not head for a station that
    // lies within sideBySideDeg of the bearing of a station already joined to this one. Such a
    // place is reached by a branch farther along the existing line.
    {
      const stops: number[] = [];
      for (let i = 0; i < n; i++) if (settlementCells.has(path[i]!)) stops.push(i);
      const bearing = (from: number, to: number): [number, number] =>
        unitVec(nodeNx[to]! - nodeNx[from]!, nodeNy[to]! - nodeNy[from]!);
      for (let k = 0; k + 1 < stops.length; k++) {
        if (shared[stops[k]!]) continue;
        for (const [here, there] of [
          [stops[k]!, stops[k + 1]!],
          [stops[k + 1]!, stops[k]!],
        ] as const) {
          const station = settlementByCell.get(path[here]!)!;
          const toward = bearing(path[here]!, path[there]!);
          for (const otherId of joinedStations(station.id)) {
            const other = settlementById.get(otherId);
            if (!other || other.cellId === path[there]) continue;
            const b = bearing(path[here]!, other.cellId);
            if (toward[0] * b[0] + toward[1] * b[1] > COS_SIDE_BY_SIDE) return { why: 'leaves beside another line', at: here };
          }
        }
      }
    }
    // Running beside other track.
    const byStation = new Set<number>();
    for (const c of path) if (settlementCells.has(c)) for (const r of meshRing2(c)) byStation.add(r);
    const awayFromStations = (c: number): boolean => railGraph.stationRing[c] !== 1 && !byStation.has(c);
    const next = new Map<number, number[]>();
    for (let i = 0; i + 1 < n; i++) {
      (next.get(path[i]!) ?? next.set(path[i]!, []).get(path[i]!)!).push(path[i + 1]!);
      (next.get(path[i + 1]!) ?? next.set(path[i + 1]!, []).get(path[i + 1]!)!).push(path[i]!);
    }
    const onPath = new Set(path);
    for (let i = 0; i < n; i++) {
      const c = path[i]!;
      if ((i > 0 && shared[i - 1]) || (i + 1 < n && shared[i]) || !awayFromStations(c)) continue;
      let near: number[] | null = null;
      for (const o of meshRing2(c)) {
        if (o === c || (!onPath.has(o) && !railGraph.nodes.has(o)) || !awayFromStations(o)) continue;
        (near ??= []).push(o);
      }
      if (!near) continue;
      // Cells within parallelApartCells along the track, this line and the track already laid together.
      const along = new Set<number>([c]);
      let frontier = [c];
      for (let step = 0; step < RAIL_NETWORK_RULES.parallelApartCells; step++) {
        const out: number[] = [];
        for (const x of frontier) {
          for (const y of next.get(x) ?? []) if (!along.has(y)) (along.add(y), out.push(y));
          for (const y of railGraph.nodeNeighbors.get(x) ?? []) if (!along.has(y)) (along.add(y), out.push(y));
        }
        frontier = out;
      }
      if (near.some((o) => !along.has(o))) return { why: 'runs beside another line', at: i };
    }
    return null;
  };

  /**
   * Every rule a line must meet before it is laid, whatever built it (search, calls, splices):
   * new track is dry, within the pass envelope and the ruling gradient, crosses and touches no
   * track outside a station, fits every station it meets (`admitNewTrack`), runs through stations
   * within the station limit and through open country within the running limit, gets on and off
   * existing track only at stations, visits no cell twice and makes no hook near a station.
   * Returns what is wrong and where (path index), or null.
   */
  const lineDefect = (path: ReadonlyArray<number>, emergency: boolean): { why: string; at: number } | null => {
    const n = path.length;
    if (n < 2) return { why: 'empty', at: 0 };
    const seen = new Set<number>();
    for (let i = 0; i < n; i++) {
      if (seen.has(path[i]!)) return { why: 'visits a cell twice', at: i };
      seen.add(path[i]!);
    }
    const shared: boolean[] = [];
    for (let i = 0; i + 1 < n; i++) shared.push(railGraph.edges.has(edgeKey(path[i]!, path[i + 1]!)));
    for (let i = 1; i + 1 < n; i++) {
      const c = path[i]!;
      const station = settlementCells.has(c);
      if (shared[i - 1] !== shared[i] && !station) return { why: 'joins track outside a station', at: i };
      if (shared[i - 1] || shared[i]) continue;
      const limit = !station ? COS_RELAXED_RUNNING : bentThrough.has(c) ? COS_MAX_RUNNING : COS_MAX_STATION;
      if (cosOfTurn(path[i - 1]!, c, path[i + 1]!) < limit) {
        return { why: station ? 'turns at a station' : 'turns too sharply', at: i };
      }
    }
    for (let i = 0; i + 1 < n; i++) {
      if (shared[i]) continue;
      const u = path[i]!;
      const v = path[i + 1]!;
      const he = halfEdgeOf(u, v);
      if (he < 0) return { why: 'not neighbours', at: i };
      const vd = heMetrics.validDry[he]!;
      if (vd === 0 || vd > (emergency ? 2 : 1)) return { why: 'not buildable ground', at: i };
      if (railGraph.wouldCrossExisting(he, u, v)) return { why: 'crosses track', at: i };
      if (railGraph.nodes.has(u) && !settlementCells.has(u)) return { why: 'touches track', at: i };
      if (railGraph.nodes.has(v) && !settlementCells.has(v)) return { why: 'touches track', at: i + 1 };
      let cosTurn = 1;
      if (settlementCells.has(u)) {
        const admitted = railGraph.admitNewTrack(u, v);
        if (admitted === REFUSED) return { why: 'does not fit the station', at: i };
        if (i === 0 || shared[i - 1]) cosTurn = admitted;
      }
      if (settlementCells.has(v) && railGraph.admitNewTrack(v, u) === REFUSED) return { why: 'does not fit the station', at: i + 1 };
      if (i > 0 && !shared[i - 1]) cosTurn = cosOfTurn(path[i - 1]!, u, v);
      const heBefore = i > 0 && !shared[i - 1] ? halfEdgeOf(path[i - 1]!, u) : -1;
      if (gradeForbids(heMetrics, tunnelRules, he, heBefore, detAcos(cosTurn))) return { why: 'over the ruling gradient', at: i };
    }
    for (let i = 0; i + 1 < n; ) {
      if (shared[i]) {
        i++;
        continue;
      }
      let j = i;
      while (j + 1 < n && !shared[j]) j++;
      const hook = hookNearStation(path, i, j);
      if (hook >= 0) return { why: HOOK, at: hook };
      i = j;
    }
    return wanders(path, shared);
  };

  const commit = (path: ReadonlyArray<number>): void => {
    railGraph.addPath(path);
    registerPath(path);
    for (const c of path) if (settlementCells.has(c)) railGraph.settleAxis(c);
  };

  /** Marks 1 every cell within `width` cells of `path`. */
  const corridorAround = (path: ReadonlyArray<number>, width: number): Uint8Array => {
    const mask = new Uint8Array(mesh.cellCount);
    let frontier: number[] = [];
    for (const c of path) {
      if (mask[c] === 1) continue;
      mask[c] = 1;
      frontier.push(c);
    }
    for (let ring = 0; ring < width; ring++) {
      const next: number[] = [];
      for (const c of frontier) {
        const e = mesh.cellNeighborOffsets[c + 1]!;
        for (let k = mesh.cellNeighborOffsets[c]!; k < e; k++) {
          const nb = mesh.cellNeighborIds[k]!;
          if (mask[nb] === 1) continue;
          mask[nb] = 1;
          next.push(nb);
        }
      }
      frontier = next;
    }
    return mask;
  };

  /**
   * Dry cells within reach of `centre` over land: RAIL_PLAN_RULES.attachAreaFactor times as many steps as the
   * nearest of `goalCells` is (and minAttachAreaSteps at least). Null when none can be reached.
   */
  const areaAround = (centre: Settlement, goalCells: ReadonlyMap<number, number>): Uint8Array | null => {
    const mask = new Uint8Array(mesh.cellCount);
    let frontier = [centre.cellId];
    mask[centre.cellId] = 1;
    let limit = Infinity;
    for (let depth = 1; frontier.length > 0 && depth <= limit; depth++) {
      const nextFrontier: number[] = [];
      for (const c of frontier) {
        const e = mesh.cellNeighborOffsets[c + 1]!;
        for (let k = mesh.cellNeighborOffsets[c]!; k < e; k++) {
          const nb = mesh.cellNeighborIds[k]!;
          if (mask[nb] === 1 || landComp[nb]! < 0) continue;
          mask[nb] = 1;
          nextFrontier.push(nb);
          if (limit === Infinity && goalCells.has(nb)) {
            limit = Math.max(RAIL_PLAN_RULES.minAttachAreaSteps, Math.ceil(RAIL_PLAN_RULES.attachAreaFactor * depth));
          }
        }
      }
      frontier = nextFrontier;
    }
    return limit === Infinity ? null : mask;
  };
  // ---------------------------------------------------------------------------------------------
  // What the railway is for (rail round 3): how much each polity may build, what each line would
  // carry, and what it would cost.
  // ---------------------------------------------------------------------------------------------
  const economy = buildRailEconomy(state, baseRoutes);
  const share = railShare(tech.railMaturity);
  const pavedKm = pavedKmByPolityLand(state, baseRoutes, landComp, cellMeters);

  const pathMeters = (path: ReadonlyArray<number>): number => {
    let m = 0;
    for (let i = 0; i + 1 < path.length; i++) m += cellMeters(path[i]!, path[i + 1]!);
    return m;
  };
  /** Station id → [station id, metres of track] for every stretch laid, plus `extra` stretches. */
  const railLinks = (extra: ReadonlyArray<ReadonlyArray<number>> = []): Map<number, Array<[number, number]>> => {
    const links = new Map<number, Array<[number, number]>>();
    const add = (a: number, b: number, m: number): void => {
      (links.get(a) ?? links.set(a, []).get(a)!).push([b, m]);
      (links.get(b) ?? links.set(b, []).get(b)!).push([a, m]);
    };
    for (const [key, chain] of chainByPair) {
      const [lo, hi] = key.split(':').map(Number) as [number, number];
      add(lo, hi, pathMeters(chain));
    }
    for (const seg of extra) {
      const a = settlementByCell.get(seg[0]!)!;
      const b = settlementByCell.get(seg[seg.length - 1]!)!;
      if (a.id !== b.id && !chainByPair.has(pairKeyOf(a.id, b.id))) add(a.id, b.id, pathMeters(seg));
    }
    return links;
  };
  /** Metres by rail from station `from` to every station it reaches, and the station before each on the way. */
  const railMetersOver = (
    links: ReadonlyMap<number, ReadonlyArray<readonly [number, number]>>,
    from: number,
  ): { meters: Map<number, number>; via: Map<number, number> } => {
    const meters = new Map<number, number>([[from, 0]]);
    const via = new Map<number, number>();
    const done = new Set<number>();
    for (;;) {
      let u = -1;
      let d = Infinity;
      for (const [id, m] of meters) {
        if (!done.has(id) && (m < d || (m === d && id < u))) {
          d = m;
          u = id;
        }
      }
      if (u < 0) break;
      done.add(u);
      for (const [v, m] of links.get(u) ?? []) {
        if ((meters.get(v) ?? Infinity) > d + m) {
          meters.set(v, d + m);
          via.set(v, u);
        }
      }
    }
    return { meters, via };
  };
  // Rail distances over the network as laid, kept until more track is laid.
  let linksAsLaid: Map<number, Array<[number, number]>> | null = null;
  const metersAsLaid = new Map<number, Map<number, number>>();
  let laidAt = -1;
  const railMetersFrom = (from: number): Map<number, number> => {
    if (laidAt !== railGraph.edges.size) {
      laidAt = railGraph.edges.size;
      linksAsLaid = null;
      metersAsLaid.clear();
    }
    let m = metersAsLaid.get(from);
    if (!m) {
      linksAsLaid ??= railLinks();
      m = railMetersOver(linksAsLaid, from).meters;
      metersAsLaid.set(from, m);
    }
    return m;
  };

  interface Assessment {
    /** Kilometres of new track. */
    km: number;
    /** Cost in kilometres of level line. */
    costKm: number;
    /** Tonnes a year the line would carry that do not go by rail today. */
    tonnes: number;
    score: number;
  }
  /**
   * What laying `path` would cost and carry. Cost: each kilometre of new track times its ground
   * (level 1, foothill 2, mountain 3), tunnel at the tunnel rate. Tonnes: every demand pair between
   * two stations that the line newly joins by rail, or joins by a shorter way, and that rail then
   * carries for less than the pair pays today.
   */
  /** Share of a pair's traffic won to rail when its journey by rail becomes `metersNow` (from `metersBefore`, or from none). */
  const gainByRail = (presentCost: number, metersNow: number, metersBefore: number | undefined): number =>
    Math.max(
      0,
      shareByRail(railJourneyCost(metersNow / 1000), presentCost) -
        (metersBefore === undefined ? 0 : shareByRail(railJourneyCost(metersBefore / 1000), presentCost)),
    );
  const assess = (path: ReadonlyArray<number>): Assessment => {
    let km = 0;
    let costKm = 0;
    for (let i = 0; i + 1 < path.length; i++) {
      const u = path[i]!;
      const v = path[i + 1]!;
      if (railGraph.edges.has(edgeKey(u, v))) continue;
      const meters = cellMeters(u, v);
      const rise = Math.abs(cells.elevationMeters[v]! - cells.elevationMeters[u]!);
      const under = tunnelMetersOfHalfEdge(u, v);
      km += meters / 1000;
      costKm += ((meters - under) / 1000) * terrainCostFactor(Math.min(rise / meters, tunnelGrade)) + (under / 1000) * tunnelCostOfStep(u, v);
    }
    // Stations before and after: every pair of them whose journey by rail gets shorter.
    const stretches = splitAtStations(path);
    const after = railLinks(stretches);
    const touched = new Set<number>();
    for (const c of path) {
      const s = settlementByCell.get(c);
      if (s) touched.add(s.id);
    }
    let tonnes = 0;
    const counted = new Set<number>();
    for (const id of [...touched].sort((x, y) => x - y)) {
      const before = stations.has(id) ? railMetersFrom(id) : null;
      const now = railMetersOver(after, id).meters;
      // Every station whose distance from this one changed has its pairs with all others re-priced
      // below; here, this station's own pairs.
      for (const i of economy.pairsOf.get(id) ?? []) {
        if (counted.has(i)) continue;
        const p = economy.pairs[i]!;
        const other = p.a === id ? p.b : p.a;
        const mNow = now.get(other);
        if (mNow === undefined) continue;
        const mBefore = before?.get(other);
        if (mBefore !== undefined && mNow >= mBefore) continue;
        counted.add(i);
        tonnes += p.tonnes * gainByRail(p.presentCost, mNow, mBefore);
      }
    }
    // A line that joins two pieces, or closes a gap, also shortens journeys between stations it
    // does not touch: those that pass over it.
    const ends = [...touched].filter((id) => stations.has(id));
    if (ends.length >= 2) {
      const a = ends[0]!;
      const b = ends[ends.length - 1]!;
      const fromA = railMetersOver(after, a).meters;
      const fromB = railMetersOver(after, b).meters;
      const oldA = railMetersFrom(a);
      const oldB = railMetersFrom(b);
      const nearA = [...oldA.keys()].filter((id) => !touched.has(id));
      const nearB = new Set([...oldB.keys()].filter((id) => !touched.has(id)));
      for (const i of nearA) {
        for (const pi of economy.pairsOf.get(i) ?? []) {
          if (counted.has(pi)) continue;
          const p = economy.pairs[pi]!;
          const j = p.a === i ? p.b : p.a;
          if (!nearB.has(j)) continue;
          const mNow = Math.min(fromA.get(i)! + fromA.get(j)!, fromB.get(i)! + fromB.get(j)!, oldA.get(i)! + fromA.get(b)! + oldB.get(j)!);
          const mBefore = railMetersFrom(i).get(j);
          if (mBefore !== undefined && mNow >= mBefore) continue;
          counted.add(pi);
          tonnes += p.tonnes * gainByRail(p.presentCost, mNow, mBefore);
        }
      }
    }
    return { km, costKm, tonnes, score: lineScore(tonnes, costKm) };
  };
  /** Tonnes a year that would go by rail between `s` and stations `metersTo` away by rail. */
  const tonnesWith = (s: Settlement, metersTo: (otherId: number) => number | undefined): number => {
    let tonnes = 0;
    for (const i of economy.pairsOf.get(s.id) ?? []) {
      const p = economy.pairs[i]!;
      const meters = metersTo(p.a === s.id ? p.b : p.a);
      if (meters !== undefined) tonnes += p.tonnes * shareByRail(railJourneyCost(meters / 1000), p.presentCost);
    }
    return tonnes;
  };
  /**
   * What each stretch of `links` carries: of every demand pair between two of its stations, the
   * share that rail's cost against what the pair pays today wins (`shareByRail`), over the shortest
   * way by rail.
   */
  const trafficOver = (links: Map<number, Array<[number, number]>>): Map<string, TrafficByClass> => {
    const out = new Map<string, TrafficByClass>();
    for (const from of [...links.keys()].sort((x, y) => x - y)) {
      let search: { meters: Map<number, number>; via: Map<number, number> } | null = null;
      for (const i of economy.pairsOf.get(from) ?? []) {
        const p = economy.pairs[i]!;
        if (p.a !== from || !links.has(p.b)) continue;
        search ??= railMetersOver(links, from);
        const meters = search.meters.get(p.b);
        if (meters === undefined) continue;
        const byRail = p.tonnes * shareByRail(railJourneyCost(meters / 1000), p.presentCost);
        for (let at = p.b; at !== from; ) {
          const before = search.via.get(at)!;
          const key = pairKeyOf(before, at);
          const t = out.get(key) ?? out.set(key, { market: 0, goods: 0, state: 0 }).get(key)!;
          t[p.cls] += byRail;
          at = before;
        }
      }
    }
    return out;
  };
  /** Cells no farther from `a` and `b` together than a line of the longest allowed detour could reach. */
  const gapCorridor = (a: Settlement, b: Settlement): Uint8Array => {
    const mask = new Uint8Array(mesh.cellCount);
    const reach = RAIL_NETWORK_RULES.maxStretchDetour * dist(a, b) + 2 * cellKm * 1000;
    const queue = [a.cellId];
    mask[a.cellId] = 1;
    for (let i = 0; i < queue.length; i++) {
      const c = queue[i]!;
      const e = mesh.cellNeighborOffsets[c + 1]!;
      for (let k = mesh.cellNeighborOffsets[c]!; k < e; k++) {
        const nb = mesh.cellNeighborIds[k]!;
        if (mask[nb] === 1) continue;
        const lon = mesh.cellLon[nb]!;
        const lat = mesh.cellLat[nb]!;
        if (haversineMeters(a.lon, a.lat, lon, lat, R) + haversineMeters(lon, lat, b.lon, b.lat, R) > reach) continue;
        mask[nb] = 1;
        queue.push(nb);
      }
    }
    mask[b.cellId] = 1;
    return mask;
  };

  // =============================================================================================
  // Rail round 5: the mature network is planned top-down, once, whatever the maturity; the plan is
  // cut into an ordered build list, and `railMaturity` shows the part of that list that fits.
  // =============================================================================================
  const RULES = RAIL_PLAN_RULES;
  const bulkIds = bulkExporterIds(state, landComp);
  const pavedOnLand = new Map<number, number>();
  for (const [key, km] of pavedKm) {
    const land = Number(key.split(':')[1]);
    pavedOnLand.set(land, (pavedOnLand.get(land) ?? 0) + km);
  }
  const hasPaved = (polityId: number, land: number): boolean => (pavedKm.get(`${polityId}:${land}`) ?? 0) > 0;
  const isSeat = (s: Settlement): boolean => s.administrativeTier === 'capital' || s.administrativeTier === 'provincial';
  /** A place a line may end at: a capital, a provincial seat, a bulk exporter, or a port town. */
  const isLineEnd = (s: Settlement): boolean =>
    isSeat(s) || bulkIds.has(s.id) || (waterPortIds.has(s.id) && s.administrativeTier !== 'none');
  /** A seat or a town large enough that a line within callKm of it calls there. */
  const isCallingPlace = (s: Settlement): boolean => isSeat(s) || s.population >= RULES.callPopulation;

  // Mean length of a step between neighbouring land cells, km (13–15 km on a 3,200 km map).
  let stepSum = 0;
  let stepCount = 0;
  for (let he = 0; he < heMetrics.distMeters.length; he += 7) {
    if (heMetrics.validDry[he] !== 1) continue;
    stepSum += heMetrics.distMeters[he]!;
    stepCount++;
  }
  const cellKm = stepCount > 0 ? stepSum / stepCount / 1000 : 15;
  const KM_PER_DEG = (Math.PI / 180) * (R / 1000);
  const lonLatOf = (c: number): [number, number] => {
    const s = settlementByCell.get(c);
    return s ? [s.lon, s.lat] : [mesh.cellLon[c]!, mesh.cellLat[c]!];
  };
  /** Least distance, km, from the point (lon, lat) to the polyline through `path`'s cells. */
  const kmToPath = (lon: number, lat: number, path: ReadonlyArray<number>): number => {
    const cos = detCos(lat * DEG_TO_RAD);
    let best = Infinity;
    let px = 0;
    let py = 0;
    for (let i = 0; i < path.length; i++) {
      const [clon, clat] = lonLatOf(path[i]!);
      const x = (clon - lon) * cos * KM_PER_DEG;
      const y = (clat - lat) * KM_PER_DEG;
      if (i === 0) {
        best = Math.hypot(x, y);
      } else {
        const dx = x - px;
        const dy = y - py;
        const q = dx * dx + dy * dy;
        const t = q < 1e-12 ? 0 : Math.max(0, Math.min(1, -(px * dx + py * dy) / q));
        best = Math.min(best, Math.hypot(px + t * dx, py + t * dy));
      }
      px = x;
      py = y;
    }
    return best;
  };
  /** Settlements by cell for each landmass, for the checks below. */
  const settlementsOnLand = new Map<number, Settlement[]>();
  for (const s of stationable) {
    const land = landComp[s.cellId]!;
    if (land < 0) continue;
    (settlementsOnLand.get(land) ?? settlementsOnLand.set(land, []).get(land)!).push(s);
  }

  interface CallNeed {
    s: Settlement;
    /** 'adjacent': in a cell next to the line; 'seat': a seat within two cells; 'near': a calling place within callKm. */
    how: 'adjacent' | 'seat' | 'near' | 'soft';
    /** Index of the nearest cell of the line. */
    at: number;
  }
  /**
   * The first settlement, along `path`, that the line passes without calling: any settlement in a
   * cell next to the line, a seat within two cells of it, or a seat or town of callPopulation or
   * more within callKm of it (measured with a margin on the cell line, since the drawn line cuts
   * corners). Settlements on the line are its stations.
   */
  const passedWithoutCall = (path: ReadonlyArray<number>, soft?: { ends: ReadonlyArray<Settlement>; skip: ReadonlySet<number> }): CallNeed | null =>
    placesPassed(path, soft)[0] ?? null;
  /** Every place `path` passes without calling (see passedWithoutCall), in order along it. */
  const placesPassed = (path: ReadonlyArray<number>, soft?: { ends: ReadonlyArray<Settlement>; skip: ReadonlySet<number> }): CallNeed[] => {
    const found: CallNeed[] = [];
    const onPath = new Set(path);
    const near = corridorAround(path, Math.max(2, Math.ceil((RULES.callPlanKm + cellKm) / cellKm)));
    const land = landComp[path[0]!]!;
    const ringOfPath = new Map<number, number>();
    path.forEach((c, i) => {
      for (const r of meshRing2(c)) if (!ringOfPath.has(r)) ringOfPath.set(r, i);
    });
    // Ends with no station of the line within junctionCallKm of them: a call near them is wanted.
    const softEnds: Settlement[] = [];
    if (soft) {
      for (const e of soft.ends) {
        const has = path.some((c, i) => i > 0 && i < path.length - 1 && settlementCells.has(c) && dist(settlementByCell.get(c)!, e) <= RULES.junctionCallKm * 1000);
        if (!has) softEnds.push(e);
      }
    }
    for (const s of settlementsOnLand.get(land) ?? []) {
      if (onPath.has(s.cellId) || near[s.cellId] !== 1) continue;
      let need: CallNeed | null = null;
      for (let i = 0; i < path.length && !need; i++) if (isNeighbour(path[i]!, s.cellId)) need = { s, how: 'adjacent', at: i };
      if (!need && isSeat(s) && ringOfPath.has(s.cellId)) need = { s, how: 'seat', at: ringOfPath.get(s.cellId)! };
      if (!need && isCallingPlace(s) && kmToPath(s.lon, s.lat, path) < RULES.callPlanKm) {
        let at = 0;
        let d = Infinity;
        path.forEach((c, i) => {
          const [lon, lat] = lonLatOf(c);
          const dd = haversineMeters(lon, lat, s.lon, s.lat, R);
          if (dd < d) (d = dd), (at = i);
        });
        need = { s, how: 'near', at };
      }
      if (!need && soft && !soft.skip.has(s.id) && ringOfPath.has(s.cellId) && softEnds.some((e) => dist(e, s) <= RULES.junctionCallKm * 1000 && dist(e, s) >= RULES.minSoftCallKm * 1000)) {
        let at = 0;
        let d = Infinity;
        path.forEach((c, i) => {
          const [lon, lat] = lonLatOf(c);
          const dd = haversineMeters(lon, lat, s.lon, s.lat, R);
          if (dd < d) (d = dd), (at = i);
        });
        need = { s, how: 'soft', at };
      }
      if (need) found.push(need);
    }
    return found.sort((p, q) => p.at - q.at || p.s.id - q.s.id);
  };

  /** Cells a line kept clear of `s` may not use (its neighbours; two rings for a seat; callKm for a calling place). */
  const clearanceOf = (s: Settlement): number[] => {
    const out = new Set<number>([s.cellId]);
    for (const c of meshRing2(s.cellId)) {
      const [lon, lat] = lonLatOf(c);
      const km = haversineMeters(lon, lat, s.lon, s.lat, R) / 1000;
      if (isNeighbour(c, s.cellId) || isSeat(s) || (isCallingPlace(s) && km < RULES.callPlanKm + cellKm / 2)) out.add(c);
    }
    if (isCallingPlace(s)) {
      const wide = corridorAround([s.cellId], Math.ceil((RULES.callPlanKm + cellKm) / cellKm) + 1);
      for (let c = 0; c < mesh.cellCount; c++) {
        if (wide[c] !== 1 || out.has(c)) continue;
        if (haversineMeters(mesh.cellLon[c]!, mesh.cellLat[c]!, s.lon, s.lat, R) / 1000 < RULES.callPlanKm + cellKm / 2) out.add(c);
      }
    }
    return [...out].sort((x, y) => x - y);
  };

  /**
   * One line from `a` to `b` on new track of its own, kept to `band`, calling at every place it
   * passes (see passedWithoutCall): such a place is made a call, and the line is searched again
   * through all its calls as one alignment; a call it cannot make (the search cannot get through
   * it within the rules) is dropped and the line kept clear of that place instead. Returns the
   * cell path, or null when no line within the rules exists.
   */
  /** The places a line along `sketch` (cells from `a` to `b`) would pass and so call at, in order: the first calls to search it through. */
  const callsAlong = (sketch: ReadonlyArray<number>, a: Settlement, b: Settlement): Settlement[] => {
    const forward = sketch[0] === a.cellId ? sketch : sketch.slice().reverse();
    return placesPassed(forward)
      .filter((n) => n.s.id !== a.id && n.s.id !== b.id)
      .map((n) => n.s);
  };
  /** Why the last corridor search failed, for the plan report. */
  let corridorWhy = '';
  const planCorridor = (a: Settlement, b: Settlement, band: Uint8Array, seedCalls: ReadonlyArray<Settlement> = []): number[] | null => {
    corridorWhy = 'out of attempts';
    // The start limit matters only where the line meets track already laid.
    const tiers = (railGraph.nodeNeighbors.get(a.cellId)?.size ?? 0) > 0 || (railGraph.nodeNeighbors.get(b.cellId)?.size ?? 0) > 0 || seedCalls.some((s) => stations.has(s.id))
      ? STATION_START_COS_TIERS
      : STATION_START_COS_TIERS.slice(0, 1);
    for (const startCos of tiers) {
      railGraph.startCos = startCos;
      const blocked: number[] = [];
      const release = (): void => {
        for (const c of blocked) avoid[c] = 0;
        blocked.length = 0;
      };
      const ends = new Set([a.cellId, b.cellId]);
      let calls: Settlement[] = seedCalls.filter((s) => !ends.has(s.cellId));
      const tried = new Set<number>(calls.map((s) => s.id));
      // Smaller places near the line's ends it calls at where it can (so a junction has stations
      // near it); one it cannot call at is passed by, not kept clear of.
      const softCalls = new Set<number>();
      const softSkip = new Set<number>();
      const keepClear = (s: Settlement): boolean => {
        if (softCalls.has(s.id)) {
          softSkip.add(s.id);
          return true;
        }
        let any = false;
        const keep = new Set([...ends, ...calls.map((c) => c.cellId)]);
        for (const c of clearanceOf(s)) {
          if (keep.has(c) || avoid[c] === 1) continue;
          avoid[c] = 1;
          blocked.push(c);
          any = true;
        }
        return any;
      };
      let result: number[] | null = null;
      let probed = false;
      for (let attempt = 0; attempt < RULES.maxCorridorAttempts; attempt++) {
        const reach = corridorAround(calls.map((s) => s.cellId), 2);
        const mask = new Uint8Array(mesh.cellCount);
        for (let c = 0; c < mesh.cellCount; c++) mask[c] = band[c] === 1 || reach[c] === 1 ? 1 : 0;
        const how: RailSearchOptions = { newOnly: true, corridor: mask, via: calls.map((s) => s.cellId) };
        const res = routeLeg(a.cellId, b.cellId, false, how);
        if (!res) {
          corridorWhy = 'no search within the rules';
          if (calls.length === 0) break;
          // When the line cannot be laid even without its calls, it cannot be laid with fewer of them.
          if (!probed) {
            probed = true;
            if (!routeLeg(a.cellId, b.cellId, false, { newOnly: true, corridor: mask })) break;
          }
          const k = Math.min(how.reached ?? 0, calls.length - 1);
          const drop = calls[k]!;
          calls = calls.filter((_, i) => i !== k);
          keepClear(drop);
          continue;
        }
        const path = res.path;
        const need = passedWithoutCall(path, { ends: [a, b], skip: softSkip });
        if (need) {
          if (!tried.has(need.s.id) && !ends.has(need.s.cellId)) {
            tried.add(need.s.id);
            if (need.how === 'soft') softCalls.add(need.s.id);
            // A call, in order along the line.
            const at = new Map<number, number>();
            path.forEach((c, i) => at.set(c, i));
            calls.push(need.s);
            const pos = (s: Settlement): number => at.get(s.cellId) ?? need.at;
            calls.sort((p, q) => pos(p) - pos(q) || p.id - q.id);
            continue;
          }
          if (!keepClear(need.s)) {
            corridorWhy = `passes ${need.s.name} and cannot keep clear`;
            break;
          }
          continue;
        }
        const defect = lineDefect(path, false);
        if (!defect) {
          // No short ring, and no second track between two stations already joined.
          const doubled = splitAtStations(path).some((seg) =>
            chainByPair.has(pairKeyOf(settlementByCell.get(seg[0]!)!.id, settlementByCell.get(seg[seg.length - 1]!)!.id)),
          );
          if (!doubled && ringClosedBy(path) >= RULES.minRingKm * 1000) {
            // Stations near each other stay near by rail.
            if (!keepsNeighboursNear(path, railLinks(splitAtStations(path)))) {
              corridorWhy = `leaves near stations far apart by rail (${neighboursWhy})`;
              break;
            }
            result = path;
            break;
          }
          const onNet = calls.findIndex((c) => stations.has(c.id));
          corridorWhy = doubled ? 'doubles a stretch' : 'closes a short ring';
          if (onNet < 0) break;
          const drop = calls[onNet]!;
          calls = calls.filter((_, i) => i !== onNet);
          keepClear(drop);
          continue;
        }
        if (defect.why === 'winds between two stations') {
          // A stretch the ground makes wind is cut at its bend by a call at a town there, if there is one.
          let to = defect.at + 1;
          while (to < path.length - 1 && !settlementCells.has(path[to]!)) to++;
          const ax = nodeNx[path[defect.at]!]!;
          const ay = nodeNy[path[defect.at]!]!;
          const [ux, uy] = unitVec(nodeNx[path[to]!]! - ax, nodeNy[path[to]!]! - ay);
          let bend = -1;
          let off = -1;
          for (let i = defect.at + 1; i < to; i++) {
            const o = Math.abs((nodeNx[path[i]!]! - ax) * uy - (nodeNy[path[i]!]! - ay) * ux);
            if (o > off) (off = o), (bend = i);
          }
          let town: Settlement | null = null;
          if (bend > 0) {
            const around = corridorAround([path[bend]!], 3);
            for (const s of settlementsOnLand.get(landComp[path[bend]!]!) ?? []) {
              const c = s.cellId;
              if (around[c] !== 1) continue;
              if (!s || tried.has(s.id) || ends.has(c) || calls.includes(s)) continue;
              if (!town || cellMeters(c, path[bend]!) < cellMeters(town.cellId, path[bend]!)) town = s;
            }
          }
          if (town) {
            tried.add(town.id);
            const at = new Map<number, number>();
            path.forEach((c, i) => at.set(c, i));
            calls.push(town);
            const pos = (s: Settlement): number => at.get(s.cellId) ?? bend;
            calls.sort((p, q) => pos(p) - pos(q) || p.id - q.id);
            continue;
          }
        }
        corridorWhy = defect.why;
        if (calls.length === 0) break;
        // Drop the call nearest the fault and keep clear of it.
        let k = 0;
        let nearest = Infinity;
        calls.forEach((s, i) => {
          const at = path.indexOf(s.cellId);
          if (at >= 0 && Math.abs(at - defect.at) < nearest) (nearest = Math.abs(at - defect.at)), (k = i);
        });
        const drop = calls[k]!;
        calls = calls.filter((_, i) => i !== k);
        keepClear(drop);
      }
      release();
      railGraph.startCos = STATION_START_COS_TIERS[0];
      if (result) return result;
    }
    return null;
  };

  /** Cost of a step in the plain search the trunk graph is made from: the search's own cost, straight on, on new track. */
  const plainStepCost = (he: number, v: number): number => {
    if (heMetrics.validDry[he] !== 1) return Infinity;
    if (gradeForbids(heMetrics, tunnelRules, he, -1, 0)) return Infinity;
    const tunnelled = heMetrics.steep[he] === 1 && tunnelRules !== undefined;
    const slope = tunnelled ? tunnelRules!.grade : heMetrics.rawSlope[he]!;
    const over = Math.max(0, slope - RAILWAY_ENGINEERING_RULES.steepGradeOnset);
    const gradePenalty = 1 + Math.pow(slope / 0.013, 2.1) + Math.pow(over / 0.007, 3.2) * 0.65;
    const d = heMetrics.distMeters[he]!;
    const under = tunnelled ? tunnelRules!.meters[he]! : 0;
    const u = heMetrics.origin[he]!;
    const climb = (tunnelled ? tunnelRules!.grade * d : Math.abs(cells.elevationMeters[v]! - cells.elevationMeters[u]!)) * RAILWAY_ENGINEERING_RULES.climbCostMetersPerMeter;
    const snap = settlementCells.has(v) ? 0.52 : 1;
    return ((d - under) * heMetrics.staticMultiplier[he]! * gradePenalty + under * (tunnelled ? tunnelRules!.costPerMeter[he]! : 0) + climb) * snap;
  };

  /** Rail km between every two stations of the network as planned so far that are joined, from `from`. */
  const stationsNear = (s: Settlement, km: number, pool: Iterable<number>): Settlement[] => {
    const out: Settlement[] = [];
    for (const id of pool) {
      const o = settlementById.get(id)!;
      if (o.id !== s.id && dist(o, s) < km * 1000) out.push(o);
    }
    return out;
  };
  /**
   * Whether laying `path` keeps every pair of stations under neighbourKm apart, on one piece, within
   * neighbourDetour times their straight distance by rail (for pairs with a station of the path).
   */
  const keepsNeighboursNear = (path: ReadonlyArray<number>, links: Map<number, Array<[number, number]>>): boolean => {
    const ids = path.filter((c) => settlementCells.has(c)).map((c) => settlementByCell.get(c)!.id);
    const all = [...links.keys()];
    for (const id of ids) {
      const me = settlementById.get(id)!;
      const near = stationsNear(me, RULES.neighbourKm, all);
      if (near.length === 0) continue;
      const by = railMetersOver(links, id).meters;
      for (const o of near) {
        const m = by.get(o.id);
        if (m !== undefined && m > RULES.neighbourDetour * dist(me, o)) {
          neighboursWhy = `${me.name}~${o.name} ${Math.round(m / 1000)} km by rail, ${Math.round(dist(me, o) / 1000)} km straight`;
          return false;
        }
      }
    }
    return true;
  };
  let neighboursWhy = '';
  /** Shortest ring, metres of track, that laying `path` would close (Infinity when it closes none). */
  const ringClosedBy = (path: ReadonlyArray<number>): number => {
    const stops = path.filter((c) => settlementCells.has(c)).map((c) => settlementByCell.get(c)!.id);
    const onNet = stops.filter((id) => stations.has(id));
    if (onNet.length < 2) return Infinity;
    const links = railLinks();
    let best = Infinity;
    // Track along the path between two of its stations already on the network, plus the way back by rail.
    const along: number[] = [0];
    for (let i = 0; i + 1 < path.length; i++) along.push(along[i]! + cellMeters(path[i]!, path[i + 1]!));
    const indexOf = new Map<number, number>();
    path.forEach((c, i) => {
      const s = settlementByCell.get(c);
      if (s) indexOf.set(s.id, i);
    });
    for (let i = 0; i < onNet.length; i++) {
      const back = railMetersOver(links, onNet[i]!).meters;
      for (let j = i + 1; j < onNet.length; j++) {
        const m = back.get(onNet[j]!);
        if (m === undefined) continue;
        best = Math.min(best, m + Math.abs(along[indexOf.get(onNet[j]!)!]! - along[indexOf.get(onNet[i]!)!]!));
      }
    }
    return best;
  };

  interface PlannedLine {
    kind: RailLineKind;
    path: number[];
  }
  const planned: PlannedLine[] = [];
  const onLandStations = (land: number): Settlement[] => (settlementsOnLand.get(land) ?? []).filter((s) => stations.has(s.id));
  const kmOnLand = new Map<number, number>();
  const layPlanned = (path: number[], kind: RailLineKind): void => {
    const land = landComp[path[0]!]!;
    kmOnLand.set(land, (kmOnLand.get(land) ?? 0) + pathMeters(path) / 1000);
    planned.push({ kind, path });
    report.planned.push({ kind, stationIds: path.filter((c) => settlementCells.has(c)).map((c) => settlementByCell.get(c)!.id), km: pathMeters(path) / 1000 });
    commit(path);
  };

  const lands = [...pavedOnLand.keys()].filter((l) => l >= 0 && pavedOnLand.get(l)! > 0).sort((x, y) => x - y);
  // Head-on termini the world may have: one capital in six (of those with paved road), rounded up.
  let headOnLeft = Math.ceil(capitals.filter((c) => hasPaved(c.polityId, landComp[c.cellId]!)).length / 6);
  // Distances of the plain search, reused for every landmass.
  const plainDist = new Float64Array(mesh.cellCount);
  const plainSrc = new Int32Array(mesh.cellCount);
  const plainPrev = new Int32Array(mesh.cellCount);
  const tonnesBetween = (a: Settlement, b: Settlement): number => {
    let t = 0;
    for (const i of economy.pairsOf.get(a.id) ?? []) {
      const p = economy.pairs[i]!;
      if (p.a === b.id || p.b === b.id) t += p.tonnes;
    }
    return t;
  };

  for (const land of lands) {
    // ---- 1. Trunk graph over the major places: every capital whose polity has paved road on this
    // landmass, and the provincial seats and port towns of majorPopulation or more of such polities.
    const majors = (settlementsOnLand.get(land) ?? []).filter(
      (s) =>
        s.polityId > 0 &&
        hasPaved(s.polityId, land) &&
        (s.administrativeTier === 'capital' ||
          ((s.administrativeTier === 'provincial' || (waterPortIds.has(s.id) && s.administrativeTier !== 'none')) && s.population >= RULES.majorPopulation)),
    );
    if (majors.length >= 2) {
      // One search from all major places at once over the land: each cell is claimed by the nearest
      // place by build cost; two places whose claims meet are neighbours, joined at the cost of the
      // cheapest way across the meeting line.
      plainDist.fill(Infinity);
      plainSrc.fill(-1);
      plainPrev.fill(-1);
      const heap = new MinHeap();
      majors.forEach((m, i) => {
        plainDist[m.cellId] = 0;
        plainSrc[m.cellId] = i;
        heap.push(m.cellId, 0);
      });
      while (heap.size > 0) {
        const top = heap.pop()!;
        const u = top.id;
        if (top.key > plainDist[u]!) continue;
        const e = mesh.cellNeighborOffsets[u + 1]!;
        for (let he = mesh.cellNeighborOffsets[u]!; he < e; he++) {
          const v = mesh.cellNeighborIds[he]!;
          if (landComp[v] !== land) continue;
          const c = plainStepCost(he, v);
          if (!Number.isFinite(c)) continue;
          const nd = top.key + c;
          if (nd < plainDist[v]!) {
            plainDist[v] = nd;
            plainSrc[v] = plainSrc[u]!;
            plainPrev[v] = u;
            heap.push(v, nd);
          }
        }
      }
      const meet = new Map<string, { cost: number; u: number; v: number }>();
      for (let u = 0; u < mesh.cellCount; u++) {
        if (plainSrc[u]! < 0 || landComp[u] !== land) continue;
        const e = mesh.cellNeighborOffsets[u + 1]!;
        for (let he = mesh.cellNeighborOffsets[u]!; he < e; he++) {
          const v = mesh.cellNeighborIds[he]!;
          if (plainSrc[v]! < 0 || plainSrc[v] === plainSrc[u]) continue;
          const c = plainStepCost(he, v);
          if (!Number.isFinite(c)) continue;
          const cost = plainDist[u]! + c + plainDist[v]!;
          const i = plainSrc[u]!;
          const j = plainSrc[v]!;
          const key = i < j ? `${i}:${j}` : `${j}:${i}`;
          const old = meet.get(key);
          if (!old || cost < old.cost) meet.set(key, i < j ? { cost, u, v } : { cost, u: v, v: u });
        }
      }
      const trace = (c: number): number[] => {
        const out: number[] = [];
        for (let x = c; x >= 0; x = plainPrev[x]!) out.push(x);
        return out;
      };
      interface TrunkEdge {
        i: number;
        j: number;
        cost: number;
        cheap: number[];
        rng: boolean;
        value: number;
      }
      const edges: TrunkEdge[] = [];
      // Capitals are on trunks: a way to or from a capital counts for less in choosing the trunks.
      const capitalFactor = (i: number): number => (majors[i]!.administrativeTier === 'capital' ? RULES.capitalTrunkFactor : 1);
      const costOf = (i: number, j: number): number => (meet.get(i < j ? `${i}:${j}` : `${j}:${i}`)?.cost ?? Infinity) * capitalFactor(i) * capitalFactor(j);
      for (const [key, m] of [...meet.entries()].sort((p, q) => (p[0] < q[0] ? -1 : 1))) {
        const [i, j] = key.split(':').map(Number) as [number, number];
        // Relative neighbourhood: no third place is nearer, by build cost, to both of them than they are to each other.
        let rng = true;
        for (let k = 0; k < majors.length && rng; k++) {
          if (k === i || k === j) continue;
          if (Math.max(costOf(i, k), costOf(k, j)) < costOf(i, j)) rng = false;
        }
        const cheap = [...trace(m.u).reverse(), ...trace(m.v)];
        const value = (tonnesBetween(majors[i]!, majors[j]!) + 1) / Math.max(1, m.cost / 1000);
        edges.push({ i, j, cost: costOf(i, j), cheap, rng, value });
      }
      // ---- Station layout at each major place: along the neighbour direction that best fits the
      // bearings of its trunks (weighted by their value), so its trunks leave from the two ends.
      for (let k = 0; k < majors.length; k++) {
        const c = majors[k]!.cellId;
        if ((railGraph.nodeNeighbors.get(c)?.size ?? 0) > 0) continue;
        const mine = edges.filter((e) => e.rng && (e.i === k || e.j === k));
        // A capital is laid out as a through station even when it has one trunk to start with.
        if (mine.length < (majors[k]!.administrativeTier === 'capital' ? 1 : 2)) continue;
        const bearings = mine.map((e) => {
          const path = e.i === k ? e.cheap : e.cheap.slice().reverse();
          const far = path[Math.min(path.length - 1, Math.max(1, Math.round(RULES.axisSightKm / cellKm)))]!;
          return { d: unitVec(nodeNx[far]! - nodeNx[c]!, nodeNy[far]! - nodeNy[c]!), w: e.value };
        });
        const dirs: Array<[number, number]> = [];
        const e = mesh.cellNeighborOffsets[c + 1]!;
        for (let he = mesh.cellNeighborOffsets[c]!; he < e; he++) {
          if (heMetrics.validDry[he] !== 1) continue;
          const nb = mesh.cellNeighborIds[he]!;
          dirs.push(unitVec(nodeNx[nb]! - nodeNx[c]!, nodeNy[nb]! - nodeNy[c]!));
        }
        // The station's two ends are a pair of neighbour directions near opposite each other: the
        // straightest pairs first (within the station limit, else the loosest start limit), and
        // among them the pair whose two directions best serve the trunks' bearings.
        let best = null as [[number, number], [number, number]] | null;
        for (const limit of STATION_START_COS_TIERS) {
          let bestScore = -Infinity;
          for (let x = 0; x < dirs.length; x++) {
            for (let y = 0; y < dirs.length; y++) {
              if (x === y) continue;
              const d = dirs[x]!;
              const o = dirs[y]!;
              if (-(o[0] * d[0] + o[1] * d[1]) < limit) continue;
              let score = 0;
              for (const b of bearings) score += b.w * Math.max(b.d[0] * d[0] + b.d[1] * d[1], b.d[0] * o[0] + b.d[1] * o[1]);
              if (score > bestScore + 1e-12) (bestScore = score), (best = [d, o]);
            }
          }
          if (best) break;
        }
        if (best) {
          railGraph.plannedAxis.set(c, best[0]);
          railGraph.plannedPartner.set(c, best[1]);
        }
      }
      // ---- 2. Each trunk edge as one corridor, the most valuable first. A trunk that cannot be
      // laid is replaced by the cheapest other neighbour edge that joins the places it left apart.
      const comp = majors.map((_, k) => k);
      const findC = (x: number): number => (comp[x] === x ? x : (comp[x] = findC(comp[x]!)));
      /** A trunk from `b` to a station of `a`'s network between the two, near `a`. */
      const attachTowards = (a: Settlement, b: Settlement, band: Uint8Array): number[] | null => {
        if (!stations.has(a.id)) return null;
        const dAB = dist(a, b);
        const goals = new Map<number, number>();
        for (const s of onLandStations(land)) {
          if (s.id === b.id || find(s.id) !== find(a.id) || (stations.has(b.id) && find(s.id) === find(b.id))) continue;
          if (dist(s, a) > RULES.attachNearShare * dAB || dist(s, b) >= dAB) continue;
          goals.set(s.cellId, RULES.attachDetourWeight * Math.max(0, dist(a, s) + dist(s, b) - dAB));
        }
        if (goals.size === 0) return null;
        const area = new Uint8Array(mesh.cellCount);
        const around = areaAround(b, goals);
        for (let c = 0; c < mesh.cellCount; c++) area[c] = band[c] === 1 || around?.[c] === 1 ? 1 : 0;
        for (const startCos of STATION_START_COS_TIERS) {
          railGraph.startCos = startCos;
          const out = routeLeg(b.cellId, -1, false, { goals, area, maxSettled: RULES.maxAttachStates });
          railGraph.startCos = STATION_START_COS_TIERS[0];
          if (!out) continue;
          const from = settlementByCell.get(out.path[out.path.length - 1]!)!;
          const path = planCorridor(from, b, corridorAround(out.path, 4), callsAlong(out.path, from, b));
          if (path) return path;
        }
        return null;
      };
      const routeTrunk = (e: TrunkEdge): boolean => {
        const a = majors[e.i]!;
        const b = majors[e.j]!;
        const width = Math.max(3, Math.min(RULES.maxBandCells, 3 + Math.ceil(e.cheap.length * 0.12)));
        const band = corridorAround(e.cheap, width);
        const seeded = callsAlong(e.cheap, a, b);
        let path = planCorridor(a, b, band, seeded) ?? planCorridor(b, a, band, seeded.slice().reverse());
        // A capital whose station cannot take the trunk as a through line takes it head-on: both
        // lines end there (owner ruling, 2026-11-18), at most one capital in six, rounded up.
        if (!path) {
          for (const cap of [a, b]) {
            if (path || cap.administrativeTier !== 'capital' || headOnLeft <= 0 || (railGraph.nodeNeighbors.get(cap.cellId)?.size ?? 0) !== 1) continue;
            railGraph.headOn.add(cap.cellId);
            path = planCorridor(a, b, band, seeded) ?? planCorridor(b, a, band, seeded.slice().reverse());
            if (path) headOnLeft--;
            else railGraph.headOn.delete(cap.cellId);
          }
        }
        // Where one end's station cannot take the trunk (two lines leaving it the same way, or a
        // town at the water's edge), the trunk joins the line that leaves that place towards it, at
        // a station on the way.
        const direct = corridorWhy;
        path ??= attachTowards(a, b, band) ?? attachTowards(b, a, band);
        if (!path) {
          report.skipped.push({ targetId: -1, why: `trunk ${a.name}–${b.name}: ${direct}`, score: e.value });
          return false;
        }
        layPlanned(path, 'main');
        const ra = findC(e.i);
        const rb = findC(e.j);
        if (ra !== rb) comp[ra] = rb;
        return true;
      };
      // First the trunks that join every major place at least cost (a minimum spanning tree of the
      // neighbour graph), most valuable first; then a second trunk for each capital that would
      // otherwise be the end of a line; then the other relative-neighbourhood trunks, most valuable
      // first, while the landmass's mature share of rail allows.
      const byCost = edges.slice().sort((p, q) => p.cost - q.cost || p.i - q.i || p.j - q.j);
      const kr = majors.map((_, k) => k);
      const findK = (x: number): number => (kr[x] === x ? x : (kr[x] = findK(kr[x]!)));
      const tree = new Set<TrunkEdge>();
      for (const e of byCost) {
        const ra = findK(e.i);
        const rb = findK(e.j);
        if (ra === rb) continue;
        kr[ra] = rb;
        tree.add(e);
      }
      const routed = new Set<TrunkEdge>();
      const tryEdge = (e: TrunkEdge): void => {
        if (routed.has(e)) return;
        routed.add(e);
        if (routeTrunk(e)) laidEdges.add(e);
      };
      const laidEdges = new Set<TrunkEdge>();
      const byValue = (p: TrunkEdge, q: TrunkEdge): number => q.value - p.value || p.i - q.i || p.j - q.j;
      for (const e of [...tree].sort(byValue)) tryEdge(e);
      const capKm = RULES.matureShare * (pavedOnLand.get(land) ?? 0);
      const cheapKm = (e: TrunkEdge): number => pathMeters(e.cheap) / 1000;
      const degree = (k: number): number => [...laidEdges].filter((e) => e.i === k || e.j === k).length;
      // A capital whose neighbour edges give it no second trunk: the next places by build cost from it.
      const secondTrunk = (k: number): void => {
        const from = majors[k]!.cellId;
        const d = new Float64Array(mesh.cellCount).fill(Infinity);
        const prev = new Int32Array(mesh.cellCount).fill(-1);
        const heap = new MinHeap();
        d[from] = 0;
        heap.push(from, 0);
        while (heap.size > 0) {
          const top = heap.pop()!;
          const u = top.id;
          if (top.key > d[u]!) continue;
          const e = mesh.cellNeighborOffsets[u + 1]!;
          for (let he = mesh.cellNeighborOffsets[u]!; he < e; he++) {
            const v = mesh.cellNeighborIds[he]!;
            if (landComp[v] !== land) continue;
            const c = plainStepCost(he, v);
            if (!Number.isFinite(c) || top.key + c >= d[v]!) continue;
            d[v] = top.key + c;
            prev[v] = u;
            heap.push(v, d[v]!);
          }
        }
        const joined = new Set<number>();
        for (const e of laidEdges) if (e.i === k || e.j === k) joined.add(e.i === k ? e.j : e.i);
        const others = majors
          .map((m, j) => ({ j, cost: d[m.cellId]! }))
          .filter((x) => x.j !== k && !joined.has(x.j) && Number.isFinite(x.cost))
          .sort((p, q) => p.cost - q.cost || p.j - q.j)
          .slice(0, RULES.secondTrunkTries);
        for (const { j, cost } of others) {
          const cheap: number[] = [];
          for (let x = majors[j]!.cellId; x >= 0; x = prev[x]!) cheap.push(x);
          cheap.reverse();
          const e: TrunkEdge = { i: k, j, cost, cheap, rng: false, value: 0 };
          routed.add(e);
          if (routeTrunk(e)) {
            laidEdges.add(e);
            return;
          }
        }
      };
      for (let k = 0; k < majors.length; k++) {
        if (majors[k]!.administrativeTier !== 'capital' || majors.length < 3 || degree(k) >= 2) continue;
        for (const e of edges.filter((x) => (x.i === k || x.j === k) && !routed.has(x)).sort((p, q) => Number(q.rng) - Number(p.rng) || p.cost - q.cost || p.i - q.i || p.j - q.j)) {
          tryEdge(e);
          if (degree(k) >= 2) break;
        }
        if (degree(k) < 2) secondTrunk(k);
      }
      for (const e of edges.filter((x) => x.rng).sort(byValue)) {
        // A trunk runs longer than the cheapest way it was chosen by; room is left for the joins.
        if ((kmOnLand.get(land) ?? 0) + RULES.estimateDetour * cheapKm(e) > RULES.optionalTrunkShare * capKm) continue;
        // An extra trunk earns its place only where the way by rail between its two places is much
        // longer than the trunk would be: it is not laid to add a second way round.
        const pa = majors[e.i]!;
        const pb = majors[e.j]!;
        const byRail = stations.has(pa.id) && stations.has(pb.id) ? railMetersFrom(pa.id).get(pb.id) : undefined;
        if (byRail !== undefined && byRail <= RULES.extraTrunkDetour * RULES.estimateDetour * pathMeters(e.cheap)) continue;
        tryEdge(e);
      }
      // Places still apart (a trunk of the tree could not be laid): the cheapest other edge between them.
      for (const e of byCost) if (findC(e.i) !== findC(e.j)) tryEdge(e);
    } else if (majors.length === 1) {
      // A lone capital: its line is a branch to the best place for one (below).
    }
  }

  // ---- 2b. Pieces holding the capitals of bordering polities are joined, before any branch: the
  // nearest pairs of their stations first, each a corridor of its own within the usual rules.
  const bordering = new Set<string>();
  for (let u = 0; u < mesh.cellCount; u++) {
    const pu = cells.polityId[u]!;
    if (pu <= 0 || landComp[u]! < 0) continue;
    const e = mesh.cellNeighborOffsets[u + 1]!;
    for (let k = mesh.cellNeighborOffsets[u]!; k < e; k++) {
      const pv = cells.polityId[mesh.cellNeighborIds[k]!]!;
      if (pv > pu && landComp[mesh.cellNeighborIds[k]!] === landComp[u]) bordering.add(`${pu}:${pv}`);
    }
  }
  const borders = (p: number, q: number): boolean => bordering.has(`${Math.min(p, q)}:${Math.max(p, q)}`);
  const joinTried = new Set<string>();
  const joinBorderingPieces = (): void => {
    for (const land of lands) {
      for (let guard = 0; guard < 20; guard++) {
        const pieceOf = new Map<number, Settlement[]>();
        for (const s of onLandStations(land)) (pieceOf.get(find(s.id)) ?? pieceOf.set(find(s.id), []).get(find(s.id))!).push(s);
        const pieces = [...pieceOf.values()];
        const caps = (pc: Settlement[]): Settlement[] => pc.filter((s) => s.administrativeTier === 'capital');
        let joined = false;
        for (let i = 0; i < pieces.length && !joined; i++) {
          for (let j = i + 1; j < pieces.length && !joined; j++) {
            if (!caps(pieces[i]!).some((x) => caps(pieces[j]!).some((y) => borders(x.polityId, y.polityId)))) continue;
            const pairs: Array<[Settlement, Settlement]> = [];
            for (const x of pieces[i]!) for (const y of pieces[j]!) pairs.push([x, y]);
            pairs.sort((p, q) => dist(p[0], p[1]) - dist(q[0], q[1]) || p[0].id - q[0].id || p[1].id - q[1].id);
            for (const [x, y] of pairs.slice(0, RULES.joinTries)) {
              const key = `${x.id}:${y.id}`;
              if (joinTried.has(key)) continue;
              joinTried.add(key);
              const path = planCorridor(x, y, gapCorridor(x, y)) ?? planCorridor(y, x, gapCorridor(y, x));
              if (!path) {
                report.skipped.push({ targetId: -1, why: `join ${x.name}–${y.name}: ${corridorWhy}`, score: 0 });
                continue;
              }
              layPlanned(path, 'main');
              joined = true;
              break;
            }
          }
        }
        if (!joined) break;
      }
    }
  };
  joinBorderingPieces();

  const trunkCount = planned.length;

  // ---- 3. Branches and secondary lines, ranked by tonnes a year per kilometre of cost, until each
  // landmass has its mature share (matureShare of its paved road). A branch starts at a station of
  // the network and runs to a place that is a reason for a line; a bulk exporter's line may stand
  // alone if it is short; a link joins two stations near each other and far apart by rail.
  const tried = new Set<string>();
  for (const land of lands) {
    const capKm = RULES.matureShare * pavedOnLand.get(land)!;
    const roomFor = (km: number): boolean => (kmOnLand.get(land) ?? 0) + km <= capKm * (1 + RULES.capOvershoot) + 1e-6;
    const onLand = settlementsOnLand.get(land) ?? [];
    // A lone capital on its landmass has no trunk: its first line is a branch from it.
    const lone = onLand.filter((s) => s.administrativeTier === 'capital' && hasPaved(s.polityId, land) && !stations.has(s.id));
    for (let guard = 0; guard < 400; guard++) {
      if ((kmOnLand.get(land) ?? 0) >= capKm) break;
      const net = onLand.filter((s) => stations.has(s.id));
      const seatsWaiting = new Set<number>();
      for (const s of onLand) if (isSeat(s) && !stations.has(s.id)) seatsWaiting.add(s.polityId);
      interface Cand {
        key: string;
        est: number;
        plan: () => { path: number[]; kind: RailLineKind } | null;
      }
      const cands: Cand[] = [];
      for (const t of onLand) {
        if (stations.has(t.id) || !isLineEnd(t) || !hasPaved(t.polityId, land)) continue;
        if (t.population < RULES.callPopulation && seatsWaiting.has(t.polityId)) continue;
        const pool = net.length > 0 ? net : lone.filter((c) => c.id !== t.id);
        if (pool.length === 0) continue;
        let s0 = pool[0]!;
        for (const s of pool) if (dist(s, t) < dist(s0, t)) s0 = s;
        const meters = RULES.estimateDetour * dist(s0, t);
        const onward = stations.has(s0.id) ? railMetersFrom(s0.id) : null;
        const tonnes = tonnesWith(t, (o) => (o === s0.id ? meters : onward?.get(o) === undefined ? undefined : meters + onward.get(o)!));
        const key = `branch ${t.id}`;
        if (!tried.has(key)) {
          cands.push({
            key,
            est: lineScore(tonnes, meters / 1000),
            plan: () => {
              const goals = new Map<number, number>();
              for (const s of pool.slice().sort((p, q) => dist(p, t) - dist(q, t) || p.id - q.id).slice(0, RULES.attachStations)) goals.set(s.cellId, 0);
              const area = areaAround(t, goals);
              if (!area) return null;
              for (const startCos of STATION_START_COS_TIERS) {
                railGraph.startCos = startCos;
                const out = routeLeg(t.cellId, -1, false, { goals, area, maxSettled: RULES.maxAttachStates });
                railGraph.startCos = STATION_START_COS_TIERS[0];
                if (!out) continue;
                const from = settlementByCell.get(out.path[out.path.length - 1]!)!;
                const path = planCorridor(from, t, corridorAround(out.path, 4), callsAlong(out.path, from, t));
                if (path) return { path, kind: 'main' };
              }
              return null;
            },
          });
        }
        // A bulk exporter's own short line to the water.
        if (bulkIds.has(t.id) && !waterPortIds.has(t.id)) {
          for (const p of onLand) {
            if (!waterPortIds.has(p.id) || stations.has(p.id) || dist(p, t) > RULES.maxLoneBulkKm * 1000) continue;
            const bkey = `bulk ${t.id}:${p.id}`;
            if (tried.has(bkey)) continue;
            const bm = RULES.estimateDetour * dist(t, p);
            cands.push({
              key: bkey,
              est: lineScore(tonnesWith(t, (o) => (o === p.id ? bm : undefined)), bm / 1000),
              plan: () => {
                const path = planCorridor(t, p, gapCorridor(t, p));
                return path && pathMeters(path) <= RULES.maxLoneBulkKm * 1000 ? { path, kind: 'bulk' } : null;
              },
            });
          }
        }
      }
      // Links: two stations near each other and far apart by rail.
      if (net.length > 1) {
        const links = railLinks();
        for (const a of net) {
          const by = railMetersOver(links, a.id).meters;
          for (const b of net) {
            if (b.id <= a.id || dist(a, b) >= RULES.farKm * 1000) continue;
            const m = by.get(b.id);
            if (m === undefined) continue;
            const near = dist(a, b) < RULES.neighbourKm * 1000 && m > RULES.neighbourDetour * dist(a, b);
            if (!near && m <= RULES.farDetour * dist(a, b)) continue;
            const key = `link ${a.id}:${b.id}`;
            if (tried.has(key)) continue;
            cands.push({
              key,
              // Closing a neighbour gap comes before any branch: the rule is that neighbours are near
              // by rail. A gap only far round (a lattice) is ranked with the branches, by its traffic.
              est: near ? Infinity : lineScore(tonnesWith(a, (o) => (o === b.id ? RULES.estimateDetour * dist(a, b) : undefined)), (RULES.estimateDetour * dist(a, b)) / 1000),
              plan: () => {
                const path = planCorridor(a, b, gapCorridor(a, b));
                return path ? { path, kind: 'link' } : null;
              },
            });
          }
        }
      }
      if (cands.length === 0) break;
      cands.sort((p, q) => q.est - p.est || (p.key < q.key ? -1 : p.key > q.key ? 1 : 0));
      let laid = false;
      for (const c of cands.slice(0, RULES.plansPerRound)) {
        tried.add(c.key);
        const got = c.plan();
        if (!got) {
          report.skipped.push({ targetId: -1, why: `${c.key}: no line within the rules`, score: c.est });
          continue;
        }
        const km = pathMeters(got.path) / 1000;
        if (!roomFor(km)) {
          report.skipped.push({ targetId: -1, why: `${c.key}: over the landmass's mature share`, score: c.est });
          continue;
        }
        if (ringClosedBy(got.path) < RULES.minRingKm * 1000) {
          report.skipped.push({ targetId: -1, why: `${c.key}: closes a short ring`, score: c.est });
          continue;
        }
        if (!keepsNeighboursNear(got.path, railLinks(splitAtStations(got.path)))) {
          report.skipped.push({ targetId: -1, why: `${c.key}: leaves near stations far apart by rail`, score: c.est });
          continue;
        }
        const a = assess(got.path);
        if (got.kind !== 'link' && !(a.score > 0)) {
          report.skipped.push({ targetId: -1, why: `${c.key}: nothing to carry`, score: 0 });
          continue;
        }
        layPlanned(got.path, got.kind);
        laid = true;
        break;
      }
      if (!laid && cands.every((c) => tried.has(c.key))) break;
    }
  }

  // Capitals that branches made stations (a branch's calls) may stand on pieces of their own.
  joinBorderingPieces();

  // ---- 4. The build list. Each line is cut at the stations where a line may end; each piece is
  // one item. Items are taken in order: an item gives a capital its first rail, or else is a trunk
  // item, or else any other, each group best first by the traffic the mature network gives it per
  // unit of cost; an item is taken only when it joins track already built (or starts at a capital,
  // or is a short bulk line), and when every station it touches still has a line through it, no
  // place under callPopulation becomes the end of a line while a seat of its polity has none, and
  // near stations stay near by rail. A lower maturity's rail is then a first part of the list.
  const matureLinks = railLinks();
  const matureTraffic = trafficOver(matureLinks);
  interface Item {
    land: number;
    /** Index of the planned line it is part of. */
    line: number;
    path: number[];
    ids: number[];
    km: number;
    costKm: number;
    trunk: boolean;
    kind: RailLineKind;
    score: number;
    /** Least maturity whose tunnel cap admits every tunnel on the item. */
    needs: number;
  }
  const items: Item[] = [];
  const stepCost = (u: number, v: number): number => {
    const meters = cellMeters(u, v);
    const rise = Math.abs(cells.elevationMeters[v]! - cells.elevationMeters[u]!);
    const under = tunnelMetersOfHalfEdge(u, v);
    return ((meters - under) / 1000) * terrainCostFactor(Math.min(rise / meters, tunnelGrade)) + (under / 1000) * tunnelCostOfStep(u, v);
  };
  const maturityFor = (path: ReadonlyArray<number>): number => {
    let needs = 0;
    for (let i = 0; i + 1 < path.length; i++) {
      const he = halfEdgeOf(path[i]!, path[i + 1]!);
      if (he < 0 || !tunnelRules || heMetrics.steep[he] !== 1) continue;
      let meters = tunnelRules.meters[he]!;
      let tunneller = tunnellerHalfEdge[he] === 1;
      const heBefore = i > 0 ? halfEdgeOf(path[i - 1]!, path[i]!) : -1;
      if (heBefore >= 0 && heMetrics.steep[heBefore] === 1) {
        meters += tunnelRules.meters[heBefore]!;
        tunneller &&= tunnellerHalfEdge[heBefore] === 1;
      }
      needs = Math.max(needs, maturityForTunnel(meters, tunneller));
    }
    return needs;
  };
  // Two planned lines that meet end to end at a station no other line touches, other than a capital
  // (where a line starts), are one line: built as one, so a capital's line runs on to a place it
  // may end at.
  const buildLines = planned.map((l, i) => ({ kind: l.kind, path: l.path.slice(), trunk: i < trunkCount }));
  {
    const touches = new Map<number, number>();
    for (const l of buildLines) {
      l.path.forEach((c, i) => {
        if (settlementCells.has(c)) touches.set(c, (touches.get(c) ?? 0) + (i === 0 || i === l.path.length - 1 ? 1 : 2));
      });
    }
    for (let merged = true; merged; ) {
      merged = false;
      for (let i = 0; i < buildLines.length && !merged; i++) {
        for (let j = i + 1; j < buildLines.length && !merged; j++) {
          const p = buildLines[i]!;
          const q = buildLines[j]!;
          if (p.kind === 'bulk' || q.kind === 'bulk') continue;
          for (const [pp, qq] of [
            [p.path, q.path],
            [p.path, q.path.slice().reverse()],
            [p.path.slice().reverse(), q.path],
            [p.path.slice().reverse(), q.path.slice().reverse()],
          ] as const) {
            const c = pp[pp.length - 1]!;
            if (c !== qq[0] || touches.get(c) !== 2 || capitalCells.has(c)) continue;
            p.path = [...pp, ...qq.slice(1)];
            p.kind = p.kind === 'link' && q.kind === 'link' ? 'link' : 'main';
            p.trunk ||= q.trunk;
            buildLines.splice(j, 1);
            merged = true;
            break;
          }
        }
      }
    }
  }
  buildLines.forEach((line, lineIndex) => {
    const land = landComp[line.path[0]!]!;
    const cut: number[] = [0];
    for (let i = 1; i + 1 < line.path.length; i++) {
      const s = settlementByCell.get(line.path[i]!);
      // An item ends where a line may end, at a place large enough to be the end of one.
      if (s && isLineEnd(s) && (isSeat(s) || s.population >= RULES.callPopulation)) cut.push(i);
    }
    cut.push(line.path.length - 1);
    for (let k = 0; k + 1 < cut.length; k++) {
      const path = line.path.slice(cut[k]!, cut[k + 1]! + 1);
      const ids = path.filter((c) => settlementCells.has(c)).map((c) => settlementByCell.get(c)!.id);
      let km = 0;
      let costKm = 0;
      for (let i = 0; i + 1 < path.length; i++) {
        km += cellMeters(path[i]!, path[i + 1]!) / 1000;
        costKm += stepCost(path[i]!, path[i + 1]!);
      }
      let flowKm = 0;
      for (const seg of splitAtStations(path)) {
        const a = settlementByCell.get(seg[0]!)!;
        const b = settlementByCell.get(seg[seg.length - 1]!)!;
        const t = matureTraffic.get(pairKeyOf(a.id, b.id));
        flowKm += (t ? t.market + t.goods + t.state : 0) * (pathMeters(seg) / 1000);
      }
      items.push({ land, line: lineIndex, path, ids, km, costKm, trunk: line.trunk, kind: line.kind, score: costKm > 0 ? flowKm / costKm : 0, needs: maturityFor(path) });
    }
  });

  // Lines on the way by rail between two bordering capitals: the trunks that join capitals.
  const borderPairs = new Set<string>();
  for (let u = 0; u < mesh.cellCount; u++) {
    const pu = cells.polityId[u]!;
    if (pu <= 0 || landComp[u]! < 0) continue;
    const e = mesh.cellNeighborOffsets[u + 1]!;
    for (let k = mesh.cellNeighborOffsets[u]!; k < e; k++) {
      const v = mesh.cellNeighborIds[k]!;
      const pv = cells.polityId[v]!;
      if (pv > pu && landComp[v] === landComp[u]) borderPairs.add(`${pu}:${pv}`);
    }
  }
  const lineOfStretch = new Map<string, number>();
  for (const it of items) {
    for (const seg of splitAtStations(it.path)) {
      lineOfStretch.set(pairKeyOf(settlementByCell.get(seg[0]!)!.id, settlementByCell.get(seg[seg.length - 1]!)!.id), it.line);
    }
  }
  // The lines that join bordering capitals: on the way between them over the network's minimum
  // spanning tree (the least track that keeps every capital joined), so the joins come first.
  const joinsCapitals = new Set<number>();
  {
    const mstEdges: Array<[number, number, number]> = [];
    for (const [a, list] of matureLinks) for (const [b, m] of list) if (a < b) mstEdges.push([a, b, m]);
    mstEdges.sort((p, q) => p[2] - q[2] || p[0] - q[0] || p[1] - q[1]);
    const up = new Map<number, number>();
    const root = (x: number): number => {
      while ((up.get(x) ?? x) !== x) x = up.get(x)!;
      return x;
    };
    const tree = new Map<number, number[]>();
    for (const [a, b] of mstEdges) {
      const ra = root(a);
      const rb = root(b);
      if (ra === rb) continue;
      up.set(ra, rb);
      (tree.get(a) ?? tree.set(a, []).get(a)!).push(b);
      (tree.get(b) ?? tree.set(b, []).get(b)!).push(a);
    }
    const railCapitals = capitals.filter((c) => tree.has(c.id)).sort((x, y) => x.id - y.id);
    for (const ca of railCapitals) {
      const via = new Map<number, number>([[ca.id, ca.id]]);
      const queue = [ca.id];
      for (let i = 0; i < queue.length; i++) for (const n of tree.get(queue[i]!) ?? []) if (!via.has(n)) (via.set(n, queue[i]!), queue.push(n));
      for (const cb of railCapitals) {
        if (cb.id <= ca.id || !via.has(cb.id) || !borderPairs.has(`${Math.min(ca.polityId, cb.polityId)}:${Math.max(ca.polityId, cb.polityId)}`)) continue;
        for (let at = cb.id; at !== ca.id; ) {
          const before = via.get(at)!;
          const line = lineOfStretch.get(pairKeyOf(before, at));
          if (line !== undefined) joinsCapitals.add(line);
          at = before;
        }
      }
    }
  }

  // Station axes of the mature plan: a track's end of its station.
  const sideAt = (cell: number, nb: number): number => railGraph.sideOf(cell, nb);
  /** The build list: units of items, each unit built whole (a new piece of network is not left with two stations). */
  const order: Item[][] = [];
  for (const land of lands) {
    const left = items.filter((it) => it.land === land);
    const built = new Set<number>();
    const tracks = new Map<number, number[]>(); // station cell -> sides of its built tracks
    for (const r of existingPinnedRailRoutes) {
      const p = r.cellPath;
      for (const [cell, nb] of [[p[0]!, p[1]!], [p[p.length - 1]!, p[p.length - 2]!]] as const) {
        if (landComp[cell] !== land || !settlementCells.has(cell)) continue;
        built.add(settlementByCell.get(cell)!.id);
        (tracks.get(cell) ?? tracks.set(cell, []).get(cell)!).push(sideAt(cell, nb));
      }
    }
    const builtLinks = new Map<number, Array<[number, number]>>();
    const addLinks = (links: Map<number, Array<[number, number]>>, path: ReadonlyArray<number>): void => {
      for (const seg of splitAtStations(path)) {
        const a = settlementByCell.get(seg[0]!)!.id;
        const b = settlementByCell.get(seg[seg.length - 1]!)!.id;
        const m = pathMeters(seg);
        (links.get(a) ?? links.set(a, []).get(a)!).push([b, m]);
        (links.get(b) ?? links.set(b, []).get(b)!).push([a, m]);
      }
    };
    const pieceOfBuilt = (id: number): Set<number> => {
      const seen = new Set<number>([id]);
      const queue = [id];
      for (let i = 0; i < queue.length; i++) for (const [o] of builtLinks.get(queue[i]!) ?? []) if (!seen.has(o)) (seen.add(o), queue.push(o));
      return seen;
    };
    const why = (r: string): boolean => {
      lastWhy = r;
      return false;
    };
    let lastWhy = '';
    const available = (itemOrGroup: Item | Item[]): boolean => {
      const group = Array.isArray(itemOrGroup) ? itemOrGroup : [itemOrGroup];
      const it = group[0]!;
      const groupIds = group.flatMap((g) => g.ids);
      const touches = it.ids.some((id) => built.has(id));
      const capital = groupIds.some((id) => settlementById.get(id)!.administrativeTier === 'capital');
      const loneBulk = group.length === 1 && it.kind === 'bulk' && it.ids.length === 2 && it.km <= RULES.maxLoneBulkKm;
      if (!touches && !capital && !loneBulk) return why('unjoined');
      // Track at each station: never two or more tracks all at one end of the station.
      const after = new Map<number, number[]>();
      const addSide = (cell: number, nb: number): void => {
        const list = after.get(cell) ?? (tracks.get(cell) ?? []).slice();
        list.push(sideAt(cell, nb));
        after.set(cell, list);
      };
      for (const g of group) {
        const p = g.path;
        for (let i = 0; i < p.length; i++) {
          if (!settlementCells.has(p[i]!)) continue;
          if (i > 0) addSide(p[i]!, p[i - 1]!);
          if (i + 1 < p.length) addSide(p[i]!, p[i + 1]!);
        }
      }
      for (const list of after.values()) {
        if (list.length >= 2 && (list.every((s) => s > 0) || list.every((s) => s < 0))) return why('one end');
      }
      // Largest first.
      const ids = new Set([...built, ...groupIds]);
      for (const [cell, list] of after) {
        if (list.length !== 1) continue;
        const s = settlementByCell.get(cell)!;
        if (s.population >= RULES.callPopulation || loneBulk) continue;
        if ((settlementsOnLand.get(land) ?? []).some((o) => o.polityId === s.polityId && isSeat(o) && !ids.has(o.id))) return why('largest first');
      }
      // Near stations stay near by rail.
      const links = new Map<number, Array<[number, number]>>();
      for (const [k, v] of builtLinks) links.set(k, v.slice());
      for (const g of group) addLinks(links, g.path);
      // Stations whose distances by rail the item changes: its own, and, when it joins two pieces, all of both.
      const pieces: Array<Set<number>> = [];
      for (const id of groupIds) if (built.has(id) && !pieces.some((pc) => pc.has(id))) pieces.push(pieceOfBuilt(id));
      const check = pieces.length >= 2 ? [...pieces.flatMap((pc) => [...pc]), ...groupIds] : groupIds;
      const all = [...links.keys()];
      for (const id of new Set(check)) {
        const me = settlementById.get(id)!;
        const near = stationsNear(me, RULES.neighbourKm, all);
        if (near.length === 0) continue;
        const by = railMetersOver(links, id).meters;
        for (const o of near) {
          const m = by.get(o.id);
          if (m !== undefined && m > RULES.neighbourDetour * dist(me, o)) return why(`neighbours ${me.name}~${o.name}`);
        }
      }
      return true;
    };
    /** The fewest first items of `seq` (at most groupItems) that can be built together; null when none. */
    const firstGroup = (seq: Item[]): Item[] | null => {
      for (let k = 1; k <= Math.min(RULES.groupItems, seq.length); k++) {
        const g = seq.slice(0, k);
        if (g.some((x) => x.needs > seq[0]!.needs)) return null;
        if (available(g)) return g;
        if (!lastWhy.startsWith('neighbours')) return null;
      }
      return null;
    };
    let unit: Item[] = [];
    const take = (it: Item): void => {
      left.splice(left.indexOf(it), 1);
      unit.push(it);
      for (const id of it.ids) built.add(id);
      const p = it.path;
      for (let i = 0; i < p.length; i++) {
        if (!settlementCells.has(p[i]!)) continue;
        const list = tracks.get(p[i]!) ?? tracks.set(p[i]!, []).get(p[i]!)!;
        if (i > 0) list.push(sideAt(p[i]!, p[i - 1]!));
        if (i + 1 < p.length) list.push(sideAt(p[i]!, p[i + 1]!));
      }
      addLinks(builtLinks, it.path);
    };
    // Lines are built whole where they can be, from the end that joins what is built: the line
    // that gives a capital its first rail first, then trunks, then the rest, each group by the
    // traffic its items carry per unit of cost; a line whose next item cannot be taken yet waits.
    const lineItems = new Map<number, Item[]>();
    for (const it of left) (lineItems.get(it.line) ?? lineItems.set(it.line, []).get(it.line)!).push(it);
    let saved: { built: Set<number>; tracks: Map<number, number[]>; links: Map<number, Array<[number, number]>> } | null = null;
    const snapshot = (): void => {
      saved = {
        built: new Set(built),
        tracks: new Map([...tracks].map(([k, v]) => [k, v.slice()])),
        links: new Map([...builtLinks].map(([k, v]) => [k, v.slice()])),
      };
    };
    const restore = (): void => {
      if (!saved) return;
      built.clear();
      for (const id of saved.built) built.add(id);
      tracks.clear();
      for (const [k, v] of saved.tracks) tracks.set(k, v);
      builtLinks.clear();
      for (const [k, v] of saved.links) builtLinks.set(k, v);
    };
    /** Stations of a new piece that has fewer than three: its next line is part of the same unit. */
    let growing: Set<number> | null = null;
    const groupOf = new Map<Item[], Item[]>();
    for (;;) {
      groupOf.clear();
      let best: { items: Item[]; key: [number, number, number, number]; upTo: number } | null = null;
      for (const [line, all] of [...lineItems.entries()].sort((x, y) => x[0] - y[0])) {
        const rest = all.filter((it) => left.includes(it));
        if (rest.length === 0) continue;
        for (const seq of [rest, rest.slice().reverse()]) {
          const group = firstGroup(seq);
          if (!group) continue;
          if (growing && !seq[0]!.ids.some((id) => growing!.has(id))) continue;
          groupOf.set(seq, group);
          const needs = seq[0]!.needs;
          const givesCapital = rest.some((it) => it.ids.some((id) => settlementById.get(id)!.administrativeTier === 'capital' && !built.has(id)));
          let flow = 0;
          let cost = 0;
          for (const it of rest) (flow += it.score * it.costKm), (cost += it.costKm);
          // A line whose two ends are on two pieces already built joins them: first among the joins.
          const endA = rest[0]!.ids[0]!;
          const lastIds = rest[rest.length - 1]!.ids;
          const endB = lastIds[lastIds.length - 1]!;
          const merges = built.has(endA) && built.has(endB) && !pieceOfBuilt(endA).has(endB);
          // The first line on a landmass is its shortest first item out of a capital, so even a young
          // railway age has something to build.
          const firstOnLand = built.size === 0;
          // A line that gives a capital its first rail is built only as far as that capital (and at
          // least three stations), shortest first, so every capital has rail as early as the share
          // allows; the rest of the line waits its turn.
          let upTo = seq.length;
          let upToKm = 0;
          if (givesCapital) {
            const ids = new Set<number>();
            let touches = false;
            for (let k = 0; k < seq.length; k++) {
              upToKm += seq[k]!.km;
              for (const id of seq[k]!.ids) (ids.add(id), (touches ||= built.has(id)));
              const hasCap = [...ids].some((id) => settlementById.get(id)!.administrativeTier === 'capital' && !built.has(id));
              if (k + 1 >= group.length && hasCap && (touches || ids.size >= 3)) {
                upTo = k + 1;
                break;
              }
            }
          }
          const key: [number, number, number, number] = [
            needs,
            givesCapital ? 0 : joinsCapitals.has(line) ? (merges ? 1 : 2) : rest[0]!.trunk ? 3 : 4,
            firstOnLand ? group.reduce((t, g) => t + g.km, 0) : givesCapital ? upToKm : cost > 0 ? -flow / cost : 0,
            line,
          ];
          const better =
            !best ||
            key[0] < best.key[0] ||
            (key[0] === best.key[0] && (key[1] < best.key[1] || (key[1] === best.key[1] && (key[2] < best.key[2] || (key[2] === best.key[2] && key[3] < best.key[3])))));
          if (better) best = { items: seq, key, upTo };
          // A capital's first rail may come from either end of its line, whichever is shorter.
          if (!givesCapital) break;
        }
      }
      if (!best) {
        if (growing) {
          // A new piece that cannot grow past two stations is not built (no lone two-station line),
          // unless it is a short bulk line; its items are put back as never built.
          const loneBulk = unit.length === 1 && unit[0]!.kind === 'bulk' && unit[0]!.km <= RULES.maxLoneBulkKm;
          if (loneBulk) order.push(unit);
          else {
            for (const it of unit) report.skipped.push({ targetId: it.ids[it.ids.length - 1]!, why: 'a lone line of two stations', score: it.score });
            restore();
          }
          unit = [];
          growing = null;
          continue;
        }
        break;
      }
      const wasBuilt = best.items[0]!.ids.some((id) => built.has(id));
      if (!wasBuilt && !growing) snapshot();
      const first = groupOf.get(best.items)!;
      for (const it of best.items.slice(0, best.upTo)) {
        if (!first.includes(it) && (it.needs > best.items[0]!.needs || !available(it))) break;
        take(it);
        if (first.includes(it) && it !== first[first.length - 1]) continue;
        // Each item is a unit of its own, except that a new piece is built at least to three stations.
        if (pieceOfBuilt(it.ids[0]!).size >= 3) {
          order.push(unit);
          unit = [];
        }
      }
      growing = unit.length > 0 ? pieceOfBuilt(unit[0]!.ids[0]!) : null;
    }
    if (unit.length > 0) order.push(unit);
    for (const it of left) {
      available(it);
      report.skipped.push({ targetId: it.ids[it.ids.length - 1]!, why: `never joins the built network in order (${lastWhy})`, score: it.score });
    }
  }

  // ---- 5. What this maturity has built: on each landmass the list in order, while the next item
  // fits its share of the paved road there (a tenth over at most) and its tunnels fit the cap.
  for (const [land, km] of pavedOnLand) report.capKm[String(land)] = share * km;
  const usedOnLand = new Map<number, number>();
  const stopped = new Set<number>();
  const builtItems: Item[] = [];
  for (const u of order) {
    const land = u[0]!.land;
    if (stopped.has(land)) continue;
    const used = usedOnLand.get(land) ?? 0;
    const cap = share * (pavedOnLand.get(land) ?? 0);
    const km = u.reduce((t, it) => t + it.km, 0);
    if (u.some((it) => it.needs > tech.railMaturity + 1e-9) || used + km > cap * (1 + RULES.capOvershoot) + 1e-6) {
      stopped.add(land);
      continue;
    }
    usedOnLand.set(land, used + km);
    report.chargedKm[String(land)] = used + km;
    for (const it of u) {
      builtItems.push(it);
      report.lines.push({ kind: it.kind, stationIds: it.ids, km: it.km, costKm: it.costKm, tonnes: it.score * it.costKm, score: it.score });
      if (it.kind === 'bulk') report.bulkStationIds.push(it.ids[0]!, it.ids[it.ids.length - 1]!);
    }
  }

  // The built network: its own graph, with the station layouts of the mature plan.
  const builtGraph = new PlanarRailGraphState(state, nodeNx, nodeNy, capitalCells);
  chainByPair.clear();
  for (const r of existingPinnedRailRoutes) {
    const path = Array.from(r.cellPath);
    builtGraph.addPath(path);
    registerPath(path);
  }
  for (const it of builtItems) {
    builtGraph.addPath(it.path);
    registerPath(it.path);
  }
  for (const [cell, tangent] of railGraph.pinnedTangent) builtGraph.pinnedTangent.set(cell, tangent);
  for (const [cell, nbs] of builtGraph.nodeNeighbors) {
    // A head-on terminus has no axis: each line ends there in its own direction.
    if (!settlementCells.has(cell) || nbs.size < 2 || railGraph.headOn.has(cell)) continue;
    const axis = railGraph.stationAxis.get(cell);
    if (axis) builtGraph.stationAxis.set(cell, axis);
    else builtGraph.settleAxis(cell);
  }

  const builtLinks = railLinks();
  const chainTraffic = trafficOver(builtLinks);
  {
    const fromStation = new Map<number, Map<number, number>>();
    railFeederTonnes.set(state, (stationId, settlementId, legCost) => {
      if (!builtLinks.has(stationId)) return 0;
      let by = fromStation.get(stationId);
      if (!by) fromStation.set(stationId, (by = railMetersOver(builtLinks, stationId).meters));
      let tonnes = 0;
      for (const i of economy.pairsOf.get(settlementId) ?? []) {
        const p = economy.pairs[i]!;
        const other = p.a === settlementId ? p.b : p.a;
        const m = other === stationId ? undefined : by.get(other);
        if (m === undefined) continue;
        // Goods whose way today already runs through the station town are on this road already:
        // only those the railway brings onto it count.
        if (legCost + economy.presentCost(stationId, other) <= p.presentCost * 1.02) continue;
        tonnes += p.tonnes * shareByRail(legCost + railJourneyCost(m / 1000), p.presentCost);
      }
      return tonnes;
    });
  }

  if (builtGraph.edges.size === 0) return [];
  return emitStationToStationRoutes(
    state,
    builtGraph,
    settlementByCell,
    nodeNx,
    nodeNy,
    pinnedEdges,
    existingPinnedRailRoutes,
    startRouteId,
    chainTraffic,
    economy.busiestTonnes,
    tunnelMetersOfHalfEdge,
  );
}

/**
 * Marks the tunnels of a route on its drawn geometry. A tunnelled step runs underground for its
 * tunnel length up to the higher of its two cells; tunnels on steps either side of a summit are one
 * tunnel. Each tunnel is placed by distance along the drawn line, ending at the point of the line
 * nearest that cell, and a vertex is put at each portal, so a span is exactly its tunnel's length.
 */
function withTunnelSpans(
  state: WorldState,
  drawn: Float32Array,
  cellChain: ReadonlyArray<number>,
  tunnelMetersOfHalfEdge: (u: number, v: number) => number,
): { coords: Float32Array; spans: Array<[number, number]> } {
  const { mesh, cells, meta } = state;
  const steps: Array<{ high: number; meters: number; before: boolean }> = [];
  for (let i = 0; i + 1 < cellChain.length; i++) {
    const u = cellChain[i]!;
    const v = cellChain[i + 1]!;
    const meters = tunnelMetersOfHalfEdge(u, v);
    if (!(meters > 0)) continue;
    const upward = cells.elevationMeters[v]! >= cells.elevationMeters[u]!;
    // Climbing: the tunnel ends at the far (higher) cell; descending: it starts at the near one.
    steps.push({ high: upward ? v : u, meters, before: upward });
  }
  if (steps.length === 0) return { coords: drawn, spans: [] };
  const n = drawn.length / 2;
  const along = new Float64Array(n);
  for (let k = 1; k < n; k++) {
    along[k] =
      along[k - 1]! +
      haversineMeters(drawn[2 * k - 2]!, drawn[2 * k - 1]!, drawn[2 * k]!, drawn[2 * k + 1]!, meta.planetRadiusMeters);
  }
  const total = along[n - 1]!;
  const nearestAlong = (cell: number): number => {
    let best = 0;
    let bestD = Infinity;
    for (let k = 0; k < n; k++) {
      const d = haversineMeters(drawn[2 * k]!, drawn[2 * k + 1]!, mesh.cellLon[cell]!, mesh.cellLat[cell]!, meta.planetRadiusMeters);
      if (d < bestD) {
        bestD = d;
        best = k;
      }
    }
    return along[best]!;
  };
  const intervals: Array<[number, number]> = [];
  for (const step of steps) {
    const at = nearestAlong(step.high);
    const from = Math.max(0, step.before ? at - step.meters : at);
    const to = Math.min(total, step.before ? at : at + step.meters);
    if (to - from < 1) continue;
    const last = intervals[intervals.length - 1];
    if (last && from <= last[1] + 1) last[1] = Math.max(last[1], to);
    else intervals.push([from, to]);
  }
  if (intervals.length === 0) return { coords: drawn, spans: [] };
  // Rebuild the line with a vertex at every portal.
  const cuts = intervals.flat();
  const out: number[] = [];
  const indexOfCut: number[] = [];
  let c = 0;
  for (let k = 0; k < n; k++) {
    while (c < cuts.length && cuts[c]! <= along[k]! + 1e-6) {
      if (Math.abs(cuts[c]! - along[k]!) <= 1e-6 || k === 0) {
        indexOfCut.push(out.length / 2);
      } else {
        const t = (cuts[c]! - along[k - 1]!) / (along[k]! - along[k - 1]!);
        indexOfCut.push(out.length / 2);
        out.push(
          Math.fround(drawn[2 * k - 2]! + (drawn[2 * k]! - drawn[2 * k - 2]!) * t),
          Math.fround(drawn[2 * k - 1]! + (drawn[2 * k + 1]! - drawn[2 * k - 1]!) * t),
        );
      }
      c++;
    }
    out.push(drawn[2 * k]!, drawn[2 * k + 1]!);
  }
  while (c < cuts.length) {
    indexOfCut.push(out.length / 2 - 1);
    c++;
  }
  const spans: Array<[number, number]> = [];
  for (let i = 0; i + 1 < indexOfCut.length; i += 2) {
    if (indexOfCut[i + 1]! > indexOfCut[i]!) spans.push([indexOfCut[i]!, indexOfCut[i + 1]!]);
  }
  return { coords: Float32Array.from(out), spans };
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
  chainTraffic: ReadonlyMap<string, TrafficByClass>,
  busiestTonnes: number,
  tunnelMetersOfHalfEdge: (u: number, v: number) => number,
): Route[] {
  interface Chain {
    u: number;
    v: number;
    cells: number[];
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
      chains.push({
        u: start,
        v: end,
        cells: cellsOut,
      });
    }
  }

  // Every track at a station leaves along the station's axis, so tracks that continue each other
  // share a tangent there. Tracks leaving the same end run together for one handle length, then part.
  const tangentAt = (station: number, first: number): [number, number] | null => {
    const axis = railGraph.stationAxis.get(station);
    if (!axis) return null;
    const side = railGraph.sideOf(station, first);
    return [axis[0] * side, axis[1] * side];
  };
  const throatSpan = new Map<string, number>();
  const throatKey = (station: number, first: number): string => `${station}:${railGraph.sideOf(station, first)}`;
  for (const [station, nbs] of railGraph.nodeNeighbors) {
    if (!railGraph.stationAxis.has(station)) continue;
    for (const nb of nbs) {
      const span = Math.hypot(nodeNx[nb]! - nodeNx[station]!, nodeNy[nb]! - nodeNy[station]!);
      const key = throatKey(station, nb);
      throatSpan.set(key, Math.min(throatSpan.get(key) ?? Infinity, span));
    }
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
    const firstU = ch.cells[1]!;
    const firstV = ch.cells[ch.cells.length - 2]!;
    const atU = tangentAt(ch.u, firstU);
    const atV = tangentAt(ch.v, firstV);
    const endInto: [number, number] | null = atV ? [-atV[0], -atV[1]] : null;
    const pts = buildSmoothChainMercator(
      state,
      ch.cells,
      nodeNx,
      nodeNy,
      atU,
      endInto,
      builtCurveSegs,
      throatSpan.get(throatKey(ch.u, firstU)) ?? Infinity,
      throatSpan.get(throatKey(ch.v, firstV)) ?? Infinity,
    );
    appendCurveSegs(pts, builtCurveSegs);
    const drawn = mercPointsToLonLatFloat32(pts, [sU.lon, sU.lat], [sV.lon, sV.lat], settlementByCell, nodeNx, nodeNy);
    const { coords, spans } = withTunnelSpans(state, drawn, ch.cells, tunnelMetersOfHalfEdge);
    const carried = chainTraffic.get(`${Math.min(sU.id, sV.id)}:${Math.max(sU.id, sV.id)}`);
    out.push({
      id: nextId++,
      medium: 'rail',
      surface: null,
      cellPath: Uint32Array.from(ch.cells),
      coordinates: coords,
      ...(spans.length > 0 ? { tunnelSpans: spans } : {}),
      fromSettlementId: sU.id,
      toSettlementId: sV.id,
      // Trade and state tonnage on the scale of land routes; the other two are set by the ontology.
      traffic: {
        trade: scaleTraffic((carried?.market ?? 0) + (carried?.goods ?? 0), busiestTonnes),
        administrative: scaleTraffic(carried?.state ?? 0, busiestTonnes),
        pilgrimage: 0.25,
        military: 0.65,
      },
      pinned: false,
    });
  }
  return out;
}
