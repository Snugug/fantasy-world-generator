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
  /** The mature plan's build order: units of lines by landmass, laid whole or not at all. */
  order: Array<{ land: number; lines: Array<{ kind: RailLineKind; stationIds: number[]; km: number }> }>;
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
  const report: RailPlanReport = { capKm: {}, chargedKm: {}, planned: [], lines: [], skipped: [], bulkStationIds: [], gapsLeft: [], order: [] };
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

  // ---- Rail round 6 planner (clean room). The mature network is planned as lines: trunks are
  // chains of the major places along corridors (capitals mid-chain wherever the ground lets a line
  // run straight through), each searched leg by leg as one alignment with a turn limit, calling at
  // every place it passes; then joins between pieces holding bordering capitals; then branches by
  // traffic per unit of cost. The plan is cut into an ordered build list; `railMaturity` takes the
  // first part of that list that fits the landmass's share of its paved road.
  const MAX_TURN_COS = COS_MAX_RUNNING;
  const MAX_STATION_TURN_COS = COS_MAX_STATION;
  const TURN_COST_PER_RAD2 = 0.9;
  const PARALLEL_COST = 2.5;
  const legScratchG = new Float64Array(mesh.cellNeighborIds.length);
  const legScratchPrev = new Int32Array(mesh.cellNeighborIds.length);
  const legScratchStamp = new Uint32Array(mesh.cellNeighborIds.length);
  let legGen = 0;
  let legStats = '';
  const dirOf = (a: number, b: number): [number, number] => unitVec(nodeNx[b]! - nodeNx[a]!, nodeNy[b]! - nodeNy[a]!);
  const dot = (p: readonly [number, number], q: readonly [number, number]): number => p[0] * q[0] + p[1] * q[1];
  interface LegQuery {
    from: number;
    /** Heading the leg must carry on from at `from` (unit, mercator), or null. */
    inDir: [number, number] | null;
    /** Goal cells and an extra cost for ending there. */
    goals: ReadonlyMap<number, number>;
    /** Where the line goes after the goal (to keep the arrival heading useful), or -1. */
    after: number;
    band: Uint8Array | null;
    forbid: Uint8Array | null;
    land: number;
    maxStates?: number;
  }
  // A new track at a station must take a cell of its own and carry straight on from a track at the
  // other end of the station (a tangent junction: it may leave beside a track it then parts from).
  const COS_OWN_CELL = detCos(22 * DEG_TO_RAD);
  const admit = (station: number, nb: number): number => {
    const existing = railGraph.nodeNeighbors.get(station);
    if (!existing || existing.size === 0) return 1;
    if (existing.has(nb)) return REFUSED;
    const d = dirOf(station, nb);
    if (railGraph.headOn.has(station)) {
      if (existing.size >= 2) return REFUSED;
      for (const t of existing) if (dot(d, dirOf(station, t)) > COS_OWN_CELL) return REFUSED;
      return 1;
    }
    const side = railGraph.sideOf(station, nb);
    let best = REFUSED;
    for (const t of existing) {
      const cos = dot(d, dirOf(station, t));
      if (cos > COS_OWN_CELL) return REFUSED;
      if (side !== 0 && railGraph.sideOf(station, t) === side) continue;
      if (-cos >= railGraph.startCos && -cos > best) best = -cos;
    }
    return best;
  };
  /** Cheapest leg within the rules: no fork off track, no crossing, a turn limit, the ruling gradient. */
  const searchLeg = (q: LegQuery): number[] | null => {
    const startTracks = railGraph.nodeNeighbors.get(q.from);
    legGen++;
    if (legGen === 0xffffffff) {
      legScratchStamp.fill(0);
      legGen = 1;
    }
    const heap = new MinHeap();
    let legStarts = 0;
    let legClosest = Infinity;
    let arrivalsRefused = 0;
    const goalCells = [...q.goals.keys()];
    const cosLat = detCos(mesh.cellLat[q.from]! * DEG_TO_RAD);
    const heur = (c: number): number => {
      let best = Infinity;
      for (const g of goalCells) {
        const dx = (mesh.cellLon[c]! - mesh.cellLon[g]!) * cosLat;
        const dy = mesh.cellLat[c]! - mesh.cellLat[g]!;
        const d = dx * dx + dy * dy;
        if (d < best) best = d;
      }
      return Math.sqrt(best) * KM_PER_DEG * 1000 * 0.75;
    };
    // Near the leg's own ends a line may run beside the track it leaves or joins (the throat).
    const endZone = new Set<number>();
    for (const c0 of [q.from, ...goalCells]) {
      let front = [c0];
      endZone.add(c0);
      for (let ring = 0; ring < 3; ring++) {
        const next: number[] = [];
        for (const c of front) {
          for (let k = mesh.cellNeighborOffsets[c]!; k < mesh.cellNeighborOffsets[c + 1]!; k++) {
            const nb = mesh.cellNeighborIds[k]!;
            if (!endZone.has(nb)) (endZone.add(nb), next.push(nb));
          }
        }
        front = next;
      }
    }
    const cellOk = (w: number): boolean =>
      landComp[w] === q.land && (q.band === null || q.band[w] === 1) && (q.forbid === null || q.forbid[w] !== 1 || q.goals.has(w));
    const e0 = mesh.cellNeighborOffsets[q.from + 1]!;
    for (let he = mesh.cellNeighborOffsets[q.from]!; he < e0; he++) {
      const w = mesh.cellNeighborIds[he]!;
      if (!cellOk(w)) continue;
      if (railGraph.nodes.has(w) && !q.goals.has(w)) continue;
      if (railGraph.edges.has(edgeKey(q.from, w))) continue;
      const c0 = plainStepCost(he, w);
      if (!Number.isFinite(c0) || railGraph.wouldCrossExisting(he, q.from, w)) continue;
      const d = dirOf(q.from, w);
      if (q.inDir && dot(q.inDir, d) < MAX_STATION_TURN_COS) continue;
      let startExtra = 0;
      if (startTracks && startTracks.size > 0) {
        const a = admit(q.from, w);
        if (a === REFUSED) continue;
        // Past the station limit, only where nothing straighter fits; the drawn line still leaves
        // along the station's axis and parts from the other track after one handle length.
        if (a < COS_MAX_STATION) startExtra = 30_000;
      }
      legScratchStamp[he] = legGen;
      legStarts++;
      legScratchG[he] = c0 + startExtra;
      legScratchPrev[he] = -1;
      heap.push(he, c0 + heur(w));
    }
    const maxStates = q.maxStates ?? 120_000;
    let settled = 0;
    let bestEnd = -1;
    let bestEndCost = Infinity;
    while (heap.size > 0) {
      const top = heap.pop()!;
      const he = top.id;
      const g = legScratchG[he]!;
      if (top.key - heur(mesh.cellNeighborIds[he]!) > g + 1e-6) continue;
      if (g >= bestEndCost) break;
      if (++settled > maxStates) break;
      const u = heMetrics.origin[he]!;
      const v = mesh.cellNeighborIds[he]!;
      {
        const hv = heur(v);
        if (hv < legClosest) legClosest = hv;
      }
      if (q.goals.has(v)) {
        // Arrival: it must fit the tracks already at the goal, and is charged for a heading that
        // does not suit where the line goes next.
        const tracks = railGraph.nodeNeighbors.get(v);
        const ok = !tracks || tracks.size === 0 ? 1 : admit(v, u);
        if (ok === REFUSED) arrivalsRefused++;
        if (ok !== REFUSED) {
          let extra = q.goals.get(v)! + (ok < COS_MAX_STATION ? 30_000 : 0);
          if (q.after >= 0 && q.after !== v) {
            const turn = detAcos(Math.max(-1, Math.min(1, dot(dirOf(u, v), dirOf(v, q.after)))));
            extra += turn * turn * 20_000;
          }
          if (g + extra < bestEndCost) {
            bestEndCost = g + extra;
            bestEnd = he;
          }
        }
        continue;
      }
      if (railGraph.nodes.has(v)) continue;
      const inD = dirOf(u, v);
      const atSettlement = settlementCells.has(v);
      const limit = atSettlement ? MAX_STATION_TURN_COS : MAX_TURN_COS;
      const e = mesh.cellNeighborOffsets[v + 1]!;
      for (let he2 = mesh.cellNeighborOffsets[v]!; he2 < e; he2++) {
        const w = mesh.cellNeighborIds[he2]!;
        if (w === u || !cellOk(w)) continue;
        if (railGraph.nodes.has(w) && !q.goals.has(w)) continue;
        // No running beside other track away from stations.
        if (railGraph.railRingDist[w] === 1 && railGraph.stationRing[w] !== 1 && !endZone.has(w)) continue;
        const outD = dirOf(v, w);
        const cos = dot(inD, outD);
        if (cos < limit) continue;
        let c = plainStepCost(he2, w);
        if (!Number.isFinite(c) || railGraph.wouldCrossExisting(he2, v, w)) continue;
        const turn = detAcos(Math.max(-1, Math.min(1, cos)));
        c += turn * turn * TURN_COST_PER_RAD2 * heMetrics.distMeters[he2]!;
        if (railGraph.railRingDist[w]! <= 2 && railGraph.stationRing[w] !== 1 && !q.goals.has(w)) c *= PARALLEL_COST;
        const ng = g + c;
        if (legScratchStamp[he2] === legGen && legScratchG[he2]! <= ng) continue;
        legScratchStamp[he2] = legGen;
        legScratchG[he2] = ng;
        legScratchPrev[he2] = he;
        heap.push(he2, ng + heur(w));
      }
    }
    legStats = `settled ${settled}${settled > maxStates ? ' (cap)' : ''}, starts ${legStarts}, arrivals refused ${arrivalsRefused}, closest ${Math.round(legClosest / 750)} km`;
    if (bestEnd < 0) return null;
    const out: number[] = [];
    for (let he = bestEnd; he >= 0; he = legScratchPrev[he]!) out.push(mesh.cellNeighborIds[he]!);
    out.push(q.from);
    out.reverse();
    // A leg visits no cell twice.
    if (new Set(out).size !== out.length) return null;
    return out;
  };

  /** Settlements a path passes through (its stations), in order. */
  const stopsOn = (path: ReadonlyArray<number>): Settlement[] => path.filter((c) => settlementCells.has(c)).map((c) => settlementByCell.get(c)!);

  /**
   * A line through `stops` (settlements in order), leg by leg as one alignment: each leg carries
   * on from the heading the last one arrived with. Every place the line passes becomes a call and
   * the line is searched again; a call that cannot be made is dropped and kept clear of.
   * `endGoals`, when given, replaces the last stop: the line may end at any of those cells.
   */
  const routeLine = (
    stopsIn: ReadonlyArray<Settlement>,
    band: Uint8Array | null,
    opts: { endGoals?: ReadonlyMap<number, number>; fixed?: ReadonlySet<number> } = {},
  ): { path: number[]; why: string } | { path: null; why: string } => {
    const land = landComp[stopsIn[0]!.cellId]!;
    let stops = stopsIn.slice();
    const fixed = new Set<number>(opts.fixed ?? []);
    fixed.add(stops[0]!.id);
    if (!opts.endGoals) fixed.add(stops[stops.length - 1]!.id);
    const forbid = new Uint8Array(mesh.cellCount);
    const cleared = new Set<number>();
    /** Legs found winding, by station pair: searched again kept to the ellipse a straight-enough stretch fits in. */
    const ellipse = new Map<string, Uint8Array>();
    let why = '';
    for (let attempt = 0; attempt < 14; attempt++) {
      const path: number[] = [stops[0]!.cellId];
      let inDir: [number, number] | null = null;
      let failedAt = -1;
      for (let i = 1; i < stops.length; i++) {
        const last = i === stops.length - 1;
        const goals = last && opts.endGoals ? opts.endGoals : new Map([[stops[i]!.cellId, 0]]);
        const ell = ellipse.get(pairKeyOf(stops[i - 1]!.id, stops[i]!.id));
        let legBand = band;
        if (ell && ell.length > 0) {
          legBand = new Uint8Array(mesh.cellCount);
          for (let c = 0; c < mesh.cellCount; c++) legBand[c] = ell[c] === 1 && (band === null || band[c] === 1) ? 1 : 0;
        }
        const leg = searchLeg({
          from: path[path.length - 1]!,
          inDir,
          goals,
          after: last ? -1 : stops[i + 1]!.cellId,
          band: legBand,
          forbid,
          land,
        });
        if (!leg) {
          failedAt = i;
          break;
        }
        // Track laid so far by this line is off limits to its own later legs.
        for (const c of leg) forbid[c] = 1;
        path.push(...leg.slice(1));
        inDir = dirOf(leg[leg.length - 2]!, leg[leg.length - 1]!);
      }
      if (failedAt >= 0 && ellipse.get(pairKeyOf(stops[failedAt - 1]!.id, stops[failedAt]!.id))?.length) {
        // The leg cannot be straightened within its ellipse: keep it as the ground allows.
        ellipse.set(pairKeyOf(stops[failedAt - 1]!.id, stops[failedAt]!.id), new Uint8Array(0));
        continue;
      }
      if (failedAt >= 0) {
        // Drop the call nearest the failure that is not fixed; with none left the line fails.
        const victim = [failedAt, failedAt - 1]
          .filter((i) => !(opts.endGoals && i === stops.length - 1))
          .map((i) => stops[i]!)
          .find((s) => s && !fixed.has(s.id));
        if (!victim) return { path: null, why: why || `no leg ${stops[failedAt - 1]!.name}–${stops[failedAt]!.name} (${legStats})` };
        why = `could not call at ${victim.name}`;
        stops = stops.filter((s) => s !== victim);
        cleared.add(victim.id);
        forbid.fill(0);
        for (const id of cleared) for (const c of clearanceOf(settlementById.get(id)!)) forbid[c] = 1;
        continue;
      }
      if (path.length < 2) return { path: null, why: 'no line' };
      const passed = placesPassed(path).filter((n) => !cleared.has(n.s.id));
      if (passed.length === 0) {
        // No stretch between two stations winds: a winding one is searched again within its ellipse.
        let winding = false;
        for (const seg of splitAtStations(path)) {
          const a = settlementByCell.get(seg[0]!)!;
          const b = settlementByCell.get(seg[seg.length - 1]!)!;
          if (pathMeters(seg) <= 1.33 * dist(a, b)) continue;
          const key = pairKeyOf(a.id, b.id);
          if (ellipse.has(key)) continue;
          const mask = new Uint8Array(mesh.cellCount);
          const reach = 1.3 * dist(a, b);
          for (let c = 0; c < mesh.cellCount; c++) {
            const lon = mesh.cellLon[c]!;
            const lat = mesh.cellLat[c]!;
            if (haversineMeters(a.lon, a.lat, lon, lat, R) + haversineMeters(lon, lat, b.lon, b.lat, R) <= reach) mask[c] = 1;
          }
          mask[a.cellId] = 1;
          mask[b.cellId] = 1;
          ellipse.set(key, mask);
          winding = true;
        }
        if (!winding) return { path, why: '' };
        stops = stopsOn(path);
        if (opts.endGoals) {
          stops.pop();
          stops.push(settlementByCell.get(path[path.length - 1]!)!);
        }
        forbid.fill(0);
        for (const id of cleared) for (const c of clearanceOf(settlementById.get(id)!)) forbid[c] = 1;
        continue;
      }
      // Insert each passed place between the stops either side of where it is passed.
      const indexOfStop = new Map<number, number>();
      path.forEach((c, i) => {
        const s = settlementByCell.get(c);
        if (s && !indexOfStop.has(s.id)) indexOfStop.set(s.id, i);
      });
      const seq: Array<{ s: Settlement; at: number }> = stopsOn(path).map((s) => ({ s, at: indexOfStop.get(s.id)! }));
      // Keep only the planned stops (and calls made on the way) and add the new ones.
      for (const n of passed) seq.push({ s: n.s, at: n.at + 0.5 });
      seq.sort((p, q) => p.at - q.at || p.s.id - q.s.id);
      const seen = new Set<number>();
      stops = seq.filter((x) => (seen.has(x.s.id) ? false : (seen.add(x.s.id), true))).map((x) => x.s);
      if (opts.endGoals) {
        // The end is wherever the line reached; keep searching to the same goal set.
        stops.pop();
        stops.push(settlementByCell.get(path[path.length - 1]!)!);
      }
      forbid.fill(0);
      for (const id of cleared) for (const c of clearanceOf(settlementById.get(id)!)) forbid[c] = 1;
    }
    return { path: null, why: why || 'calls did not settle' };
  };

  // New track may carry on from a station's track at up to the open-country limit, at a cost.
  railGraph.startCos = STATION_START_COS_TIERS[1];
  const report2 = report;
  const linePaths: Array<{ path: number[]; kind: RailLineKind; trunk: boolean; land: number }> = [];
  const lay = (path: number[], kind: RailLineKind, trunk: boolean): void => {
    layPlanned(path, kind);
    linePaths.push({ path, kind, trunk, land: landComp[path[0]!]! });
  };
  const placesCovered = (land: number): Set<number> => new Set(onLandStations(land).map((s) => s.id));

  /** A line from settlement `t` to the nearest stations in `pool` (cells), ending tangent to what is there. */
  const lineTo = (t: Settlement, pool: ReadonlyArray<Settlement>, maxKm: number, exclude: ReadonlySet<number> = new Set(), wholeLand = false): { path: number[] | null; why: string } => {
    const goals = new Map<number, number>();
    for (const s of pool.filter((x) => !exclude.has(x.id)).sort((a, b) => dist(a, t) - dist(b, t) || a.id - b.id).slice(0, RULES.attachStations)) {
      if (s.id !== t.id && dist(s, t) <= maxKm * 1000) goals.set(s.cellId, 0);
    }
    if (goals.size === 0) return { path: null, why: 'no station in reach' };
    const byNear = [...goals.keys()].map((c) => settlementByCell.get(c)!).sort((a, b) => dist(a, t) - dist(b, t) || a.id - b.id);
    const area = wholeLand ? null : gapCorridor(t, byNear[byNear.length - 1]!);
    return routeLine([t, byNear[0]!], area, { endGoals: goals });
  };
  /** Laying `path` leaves every two stations of one piece within the near (150 km, 2x) and far (220 km, 3x) limits by rail. */
  const keepsNearAndFar = (path: ReadonlyArray<number>): boolean => {
    const links = railLinks(splitAtStations(path));
    const all = [...links.keys()];
    // No two stretches out of one station run to places within sideBySideDeg of each other.
    for (const me of stopsOn(path)) {
      const cosLat = Math.cos((me.lat * Math.PI) / 180);
      const degs = (links.get(me.id) ?? []).map(([o]) => {
        const t = settlementById.get(o)!;
        return (Math.atan2(t.lat - me.lat, (t.lon - me.lon) * cosLat) * 180) / Math.PI;
      });
      for (let i = 0; i < degs.length; i++) {
        for (let j = i + 1; j < degs.length; j++) {
          let d = Math.abs(degs[i]! - degs[j]!) % 360;
          if (d > 180) d = 360 - d;
          if (d < RAILWAY_ENGINEERING_RULES.sideBySideDeg) {
            neighboursWhy = `two stretches out of ${me.name} ${d.toFixed(0)}° apart`;
            return false;
          }
        }
      }
    }
    for (const me of stopsOn(path)) {
      const by = railMetersOver(links, me.id).meters;
      for (const o of stationsNear(me, RULES.farKm, all)) {
        const m = by.get(o.id);
        if (m === undefined) continue;
        const d = dist(me, o);
        if ((d <= RULES.neighbourKm * 1000 && m > RULES.neighbourDetour * d) || m > RULES.farDetour * d) {
          neighboursWhy = `${me.name}~${o.name} ${Math.round(m / 1000)} km by rail, ${Math.round(d / 1000)} km straight`;
          return false;
        }
      }
    }
    return true;
  };
  /** lineTo, retried away from a junction that would leave near stations far apart by rail. */
  const lineToKeepingNear = (t: Settlement, pool: ReadonlyArray<Settlement>, maxKm: number): { path: number[] | null; why: string } => {
    const exclude = new Set<number>();
    let why = '';
    for (let k = 0; k < 4; k++) {
      const r = lineTo(t, pool, maxKm, exclude);
      if (!r.path) return { path: null, why: why || r.why };
      if (keepsNearAndFar(r.path)) return r;
      why = `leaves near stations far apart (${neighboursWhy})`;
      exclude.add(settlementByCell.get(r.path[r.path.length - 1]!)!.id);
    }
    return { path: null, why };
  };
  /** Extra trunks, laid after the joins between capitals while the share allows. */
  const laterTrunks = new Map<number, Array<() => void>>();
  for (const land of lands) {
    const capKm = RULES.matureShare * (pavedOnLand.get(land) ?? 0) * (1 + RULES.capOvershoot);
    const used = (): number => kmOnLand.get(land) ?? 0;
    const majors = (settlementsOnLand.get(land) ?? []).filter(
      (s) =>
        s.polityId > 0 &&
        hasPaved(s.polityId, land) &&
        (s.administrativeTier === 'capital' ||
          ((s.administrativeTier === 'provincial' || (waterPortIds.has(s.id) && s.administrativeTier !== 'none')) && s.population >= RULES.majorPopulation)),
    );
    if (majors.length >= 2) {
      // ---- 1. Neighbour graph of the major places by build cost (each cell to its cheapest place).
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
      interface SkEdge {
        i: number;
        j: number;
        cost: number;
        cheap: number[];
        value: number;
      }
      const capF = (i: number): number => (majors[i]!.administrativeTier === 'capital' ? RULES.capitalTrunkFactor : 1);
      const all: SkEdge[] = [];
      for (const [key, m] of [...meet.entries()].sort((p, q) => (p[0] < q[0] ? -1 : 1))) {
        const [i, j] = key.split(':').map(Number) as [number, number];
        const cheap = [...trace(m.u).reverse(), ...trace(m.v)];
        all.push({ i, j, cost: m.cost, cheap, value: (tonnesBetween(majors[i]!, majors[j]!) + 1) / Math.max(1, m.cost / 1000) });
      }
      // Relative neighbourhood edges only: no third place nearer to both.
      const costOf = new Map(all.map((e) => [`${e.i}:${e.j}`, e.cost]));
      const cij = (i: number, j: number): number => costOf.get(i < j ? `${i}:${j}` : `${j}:${i}`) ?? Infinity;
      const rng = all.filter((e) => !majors.some((_, k) => k !== e.i && k !== e.j && Math.max(cij(e.i, k), cij(k, e.j)) < e.cost));
      // ---- 2. Skeleton: the spanning tree of least cost, then other neighbour edges by value
      // while they close no short ring and the trunks keep within their share of the mature rail.
      const kr = majors.map((_, k) => k);
      const findK = (x: number): number => (kr[x] === x ? x : (kr[x] = findK(kr[x]!)));
      const skeleton: SkEdge[] = [];
      const extraEdges: SkEdge[] = [];
      const treeCost = (e: SkEdge): number => e.cost * capF(e.i) * capF(e.j);
      for (const e of rng.slice().sort((p, q) => treeCost(p) - treeCost(q) || p.i - q.i || p.j - q.j)) {
        const a = findK(e.i);
        const b = findK(e.j);
        if (a === b) continue;
        kr[a] = b;
        skeleton.push(e);
      }
      const estKm = (e: SkEdge): number => (RULES.estimateDetour * pathMeters(e.cheap)) / 1000;
      let skKm = skeleton.reduce((t, e) => t + estKm(e), 0);
      // Way between two majors over the skeleton so far, in estimated km.
      const overSkeleton = (from: number, to: number): number => {
        const d = new Map<number, number>([[from, 0]]);
        const h = new MinHeap();
        h.push(from, 0);
        while (h.size > 0) {
          const { id, key } = h.pop()!;
          if (key > d.get(id)!) continue;
          if (id === to) return key;
          for (const e of skeleton) {
            if (e.i !== id && e.j !== id) continue;
            const o = e.i === id ? e.j : e.i;
            const nk = key + estKm(e);
            if (nk < (d.get(o) ?? Infinity)) {
              d.set(o, nk);
              h.push(o, nk);
            }
          }
        }
        return Infinity;
      };
      for (const e of rng.filter((x) => !skeleton.includes(x)).sort((p, q) => q.value - p.value || p.i - q.i || p.j - q.j)) {
        const km = estKm(e);
        if (skKm + km > RULES.optionalTrunkShare * capKm) continue;
        const round = overSkeleton(e.i, e.j);
        // Worth a second way only where the way round is long, and the ring it closes is not short.
        if (round <= RULES.extraTrunkDetour * km || round + km < RULES.minRingKm) continue;
        // Laid later, after the joins between capitals, while the share allows.
        extraEdges.push(e);
        skKm += km;
      }
      const extraEdges0 = extraEdges;
      void extraEdges0;
      // ---- 3. Lines: at each major place pair its skeleton edges into through runs, straightest
      // first, where the two leave at least 120 degrees apart; chains of pairs are lines.
      const bearing = (e: SkEdge, k: number): [number, number] => {
        const path = e.i === k ? e.cheap : e.cheap.slice().reverse();
        const far = path[Math.min(path.length - 1, Math.max(1, Math.round(RULES.axisSightKm / cellKm)))]!;
        // The way the edge leaves, and where it goes: both count.
        const near = dirOf(majors[k]!.cellId, far);
        const whole = dirOf(majors[k]!.cellId, path[path.length - 1]!);
        return unitVec(near[0] + whole[0], near[1] + whole[1]);
      };
      const pairAt = new Map<string, SkEdge>(); // `${k}:${edgeIndex}` -> partner edge
      skeleton.forEach((_, idx) => idx);
      for (let k = 0; k < majors.length; k++) {
        const mine = skeleton.filter((e) => e.i === k || e.j === k);
        const cand: Array<{ a: SkEdge; b: SkEdge; cos: number }> = [];
        for (let x = 0; x < mine.length; x++) for (let y = x + 1; y < mine.length; y++) cand.push({ a: mine[x]!, b: mine[y]!, cos: dot(bearing(mine[x]!, k), bearing(mine[y]!, k)) });
        // Through runs that carry the most first (tonnes between the places at their far ends), so the
        // main line runs straight through and the lesser one joins it.
        const tonnesOf = (e: SkEdge): number => tonnesBetween(majors[e.i]!, majors[e.j]!) + 1;
        cand.sort((p, q) => tonnesOf(q.a) + tonnesOf(q.b) - (tonnesOf(p.a) + tonnesOf(p.b)) || p.cos - q.cos);
        const used = new Set<SkEdge>();
        for (const c of cand) {
          if (c.cos > -0.5 || used.has(c.a) || used.has(c.b)) continue;
          used.add(c.a);
          used.add(c.b);
          pairAt.set(`${k}:${skeleton.indexOf(c.a)}`, c.b);
          pairAt.set(`${k}:${skeleton.indexOf(c.b)}`, c.a);
        }
      }
      const doneEdge = new Set<SkEdge>();
      const chains: number[][] = [];
      const walk = (e: SkEdge, from: number): number[] => {
        const seq = [from];
        let cur = e;
        let at = from;
        for (;;) {
          doneEdge.add(cur);
          const next = cur.i === at ? cur.j : cur.i;
          seq.push(next);
          const partner = pairAt.get(`${next}:${skeleton.indexOf(cur)}`);
          if (!partner || doneEdge.has(partner)) break;
          at = next;
          cur = partner;
        }
        return seq;
      };
      // Start chains at places where an edge is unpaired, then any rings left.
      for (let k = 0; k < majors.length; k++) {
        for (const e of skeleton) {
          if (doneEdge.has(e) || (e.i !== k && e.j !== k) || pairAt.has(`${k}:${skeleton.indexOf(e)}`)) continue;
          chains.push(walk(e, k));
        }
      }
      for (const e of skeleton) if (!doneEdge.has(e)) chains.push(walk(e, e.i));
      // Most valuable chains first (tonnes between consecutive places per km).
      const chainValue = (ch: number[]): number => {
        let v = 0;
        for (let x = 0; x + 1 < ch.length; x++) {
          const e = skeleton.find((s) => (s.i === ch[x] && s.j === ch[x + 1]) || (s.j === ch[x] && s.i === ch[x + 1]));
          if (e) v += e.value;
        }
        return v;
      };
      chains.sort((p, q) => chainValue(q) - chainValue(p) || p[0]! - q[0]!);
      const edgeOf = (a: number, b: number): SkEdge | undefined => skeleton.find((s) => (s.i === a && s.j === b) || (s.j === a && s.i === b));
      // ---- 4. Each chain as a line: calls seeded along the cheap ways; where the line cannot run
      // straight through a major place it is split there (a capital so split is a head-on terminus).
      const routeChain = (ch: number[]): void => {
        if (ch.length < 2) return;
        const cheapAll: number[] = [];
        for (let x = 0; x + 1 < ch.length; x++) {
          const e = edgeOf(ch[x]!, ch[x + 1]!)!;
          const p = e.i === ch[x] ? e.cheap : e.cheap.slice().reverse();
          cheapAll.push(...(cheapAll.length ? p.slice(1) : p));
        }
        const width = Math.max(3, Math.min(RULES.maxBandCells, 3 + Math.ceil(cheapAll.length * 0.12)));
        const band = corridorAround(cheapAll, width);
        const stops = ch.map((k) => majors[k]!);
        // Majors already on track may not be passed through by a second line; a line ends there.
        // Every line laid keeps near stations near by rail (near 150 km 2x, far 220 km 3x).
        const fits = (r: { path: number[] | null; why: string }): { path: number[] | null; why: string } =>
          !r.path || keepsNearAndFar(r.path) ? r : { path: null, why: `leaves near stations far apart (${neighboursWhy})` };
        let res = fits(routeLine(stops, band, { fixed: new Set(stops.map((s) => s.id)) }));
        if (!res.path) {
          const back = fits(routeLine(stops.slice().reverse(), band, { fixed: new Set(stops.map((s) => s.id)) }));
          if (back.path) res = back;
        }
        if (res.path) {
          lay(res.path, 'main', true);
          return;
        }
        // Split: route the parts on either side of the hardest place, recursively.
        if (ch.length >= 3) {
          // Split at the interior place whose through-turn is sharpest.
          let worst = 1;
          let worstCos = Infinity;
          for (let x = 1; x + 1 < ch.length; x++) {
            const k = ch[x]!;
            const a = edgeOf(ch[x - 1]!, k)!;
            const b = edgeOf(k, ch[x + 1]!)!;
            const cos = -dot(bearing(a, k), bearing(b, k));
            if (cos < worstCos) (worstCos = cos), (worst = x);
          }
          const k = ch[worst]!;
          if (majors[k]!.administrativeTier === 'capital' && headOnLeft > 0) {
            railGraph.headOn.add(majors[k]!.cellId);
            headOnLeft--;
          }
          routeChain(ch.slice(0, worst + 1));
          routeChain(ch.slice(worst));
          return;
        }
        // A single edge: retry wider, without seeded calls.
        const wide = corridorAround(cheapAll, RULES.maxBandCells + 4);
        res = fits(routeLine(stops, wide));
        if (!res.path) {
          const back = fits(routeLine(stops.slice().reverse(), wide));
          if (back.path) res = back;
        }
        if (res.path) {
          lay(res.path, 'main', true);
          return;
        }
        // Joined instead to the other place's line, at a station near it on the way.
        const [A, B] = [stops[0]!, stops[1]!];
        const dAB = dist(A, B);
        for (const [x, y] of [[B, A], [A, B]] as const) {
          const pool = onLandStations(land).filter((s) => find(s.id) === find(y.id) && s.id !== x.id && dist(s, y) <= 0.5 * dAB && dist(s, x) < dAB);
          if (!stations.has(y.id) || pool.length === 0) continue;
          const r = lineToKeepingNear(x, pool, dAB / 1000);
          if (r.path) {
            lay(r.path, 'main', true);
            return;
          }
        }
        report2.skipped.push({ targetId: -1, why: `trunk ${stops[0]!.name}–${stops[1]!.name}: ${res.why}`, score: 0 });
      };
      for (const ch of chains) routeChain(ch);
      for (const e of extraEdges) {
        (laterTrunks.get(land) ?? laterTrunks.set(land, []).get(land)!).push(() => {
          if ((kmOnLand.get(land) ?? 0) + estKm(e) > capKm) return;
          skeleton.push(e);
          routeChain([e.i, e.j]);
        });
      }
    }
  }

  // ---- 5. Joins, branches and bulk lines, ranked by tonnes per km of cost, until each landmass
  // has its mature share. Joins between pieces holding the capitals of bordering polities first.
  const bordering = new Set<string>();
  for (let u = 0; u < mesh.cellCount; u++) {
    const pu = cells.polityId[u]!;
    if (pu <= 0) continue;
    const e = mesh.cellNeighborOffsets[u + 1]!;
    for (let he = mesh.cellNeighborOffsets[u]!; he < e; he++) {
      const pv = cells.polityId[mesh.cellNeighborIds[he]!]!;
      if (pv > 0 && pv !== pu) bordering.add(`${Math.min(pu, pv)}:${Math.max(pu, pv)}`);
    }
  }
  const borders = (p: number, q: number): boolean => bordering.has(`${Math.min(p, q)}:${Math.max(p, q)}`);
  const capOf = (land: number): number => RULES.matureShare * (pavedOnLand.get(land) ?? 0) * (1 + RULES.capOvershoot);
  /** Pairs of stations on one piece under neighbourKm apart that are more than neighbourDetour times that by rail, nearest first. */
  const gapsOn = (land: number): Array<[Settlement, Settlement]> => {
    const net = onLandStations(land);
    const out: Array<[Settlement, Settlement, number]> = [];
    for (const a of net) {
      const by = railMetersFrom(a.id);
      for (const b of net) {
        if (b.id <= a.id) continue;
        const d = dist(a, b);
        if (d > RULES.farKm * 1000) continue;
        const m = by.get(b.id);
        if (m === undefined) continue;
        if ((d <= RULES.neighbourKm * 1000 && m > RULES.neighbourDetour * d) || m > RULES.farDetour * d) out.push([a, b, d]);
      }
    }
    return out.sort((p, q) => p[2] - q[2] || p[0].id - q[0].id || p[1].id - q[1].id).map(([a, b]) => [a, b]);
  };
  const linkGaps = (land: number): void => {
  // Gaps: near stations far apart by rail are linked, where the link closes no short ring.
  const triedGap = new Set<string>();
  for (let n = 0; n < 40; n++) {
    const gap = gapsOn(land).find(([a, b]) => !triedGap.has(`${a.id}:${b.id}`));
    if (!gap) break;
    const [a, b] = gap;
    triedGap.add(`${a.id}:${b.id}`);
    let done = false;
    const d = dist(a, b);
    const limit = (d <= RULES.neighbourKm * 1000 ? RULES.neighbourDetour : RULES.farDetour) * d;
    for (const [x, y] of [[a, b], [b, a]] as const) {
      // To y, or to a station near y on its way, so long as the pair then comes within the limit.
      const pool = onLandStations(land).filter((s) => s.id === y.id || dist(s, y) <= Math.max(40_000, 0.4 * d));
      const r = lineTo(x, pool, RULES.farKm);
      if (!r.path || ringClosedBy(r.path) < RULES.minRingKm * 1000) continue;
      const after = railMetersOver(railLinks(splitAtStations(r.path)), a.id).meters.get(b.id);
      if (after === undefined || after > limit || !keepsNearAndFar(r.path)) continue;
      lay(r.path, 'link', false);
      done = true;
      break;
    }
    if (!done) report2.skipped.push({ targetId: a.id, why: `gap ${a.name}~${b.name}: no link within the rules`, score: 0 });
  }
  };
  for (const land of lands) {
    const cap = capOf(land);
    // Joins.
    for (let round = 0; round < 6; round++) {
      const pieces = new Map<number, Settlement[]>();
      for (const s of onLandStations(land)) (pieces.get(find(s.id)) ?? pieces.set(find(s.id), []).get(find(s.id))!).push(s);
      const capsIn = (p: Settlement[]): Settlement[] => p.filter((s) => s.administrativeTier === 'capital');
      const list = [...pieces.values()];
      let best: { a: Settlement; pool: Settlement[]; d: number } | null = null;
      for (let x = 0; x < list.length; x++) {
        for (let y = 0; y < list.length; y++) {
          if (x === y) continue;
          const P = list[x]!;
          const Q = list[y]!;
          if (!capsIn(P).some((c) => capsIn(Q).some((o) => borders(c.polityId, o.polityId)))) continue;
          for (const a of P) {
            const d = Math.min(...Q.map((b) => dist(a, b)));
            if (!best || d < best.d) best = { a, pool: Q, d };
          }
        }
      }
      if (!best) break;
      // Try the nearest few starting stations of P.
      const P = list.find((p) => p.includes(best!.a))!;
      const starts = P.slice().sort((p, q) => Math.min(...best!.pool.map((b) => dist(p, b))) - Math.min(...best!.pool.map((b) => dist(q, b))) || p.id - q.id).slice(0, RULES.joinTries);
      let joined = false;
      for (const a of starts) {
        const r = lineTo(a, best.pool, 2000, new Set(), true);
        if (r.path && keepsNearAndFar(r.path)) {
          lay(r.path, 'link', true);
          joined = true;
          break;
        }
      }
      if (!joined) {
        report2.skipped.push({ targetId: best.a.id, why: `join from ${best.a.name}: no line within the rules`, score: 0 });
        break;
      }
    }
    linkGaps(land);
    // Capitals at the end of a line run on through: a line carrying straight on from the capital
    // to the best place beyond it (a capital is a through station, not the end of a spur).
    for (const c of capitals) {
      if (landComp[c.cellId] !== land) continue;
      const nbs = railGraph.nodeNeighbors.get(c.cellId);
      if (!nbs || nbs.size !== 1) continue;
      const back = dirOf(c.cellId, [...nbs][0]!);
      const goals = new Map<number, number>();
      for (const t of settlementsOnLand.get(land) ?? []) {
        if (t.id === c.id || !(isLineEnd(t) || stations.has(t.id))) continue;
        const d = dist(c, t);
        if (d < 40_000 || d > 300_000 || dot(dirOf(c.cellId, t.cellId), back) > -0.2) continue;
        goals.set(t.cellId, d * 0.3);
      }
      if (goals.size === 0) continue;
      const byNear = [...goals.keys()].map((x) => settlementByCell.get(x)!).sort((x, y) => dist(x, c) - dist(y, c) || x.id - y.id);
      let r = routeLine([c, byNear[0]!], gapCorridor(c, byNear[byNear.length - 1]!), { endGoals: goals });
      if ((!r.path || ringClosedBy(r.path) < RULES.minRingKm * 1000 || !keepsNearAndFar(r.path)) && headOnLeft > 0) {
        // No line runs straight on: the capital is a head-on terminus, a second line ending there
        // from another side (owner ruling, 2026-11-18).
        railGraph.headOn.add(c.cellId);
        const wide = new Map<number, number>();
        for (const t of settlementsOnLand.get(land) ?? []) {
          if (t.id === c.id || !(isLineEnd(t) || stations.has(t.id))) continue;
          const d = dist(c, t);
          if (d < 40_000 || d > 300_000 || dot(dirOf(c.cellId, t.cellId), back) > 0.5) continue;
          wide.set(t.cellId, d * 0.3);
        }
        const near2 = [...wide.keys()].map((x) => settlementByCell.get(x)!).sort((x, y) => dist(x, c) - dist(y, c) || x.id - y.id);
        r = near2.length ? routeLine([c, near2[0]!], gapCorridor(c, near2[near2.length - 1]!), { endGoals: wide }) : { path: null, why: 'nowhere' };
        if (r.path && ringClosedBy(r.path) >= RULES.minRingKm * 1000 && keepsNearAndFar(r.path)) headOnLeft--;
        else {
          railGraph.headOn.delete(c.cellId);
          r = { path: null, why: r.why || 'not within the rules' };
        }
      }
      if (!r.path || ringClosedBy(r.path) < RULES.minRingKm * 1000 || !keepsNearAndFar(r.path)) {
        report2.skipped.push({ targetId: c.id, why: `capital ${c.name} runs on: ${r.why || 'not within the rules'}`, score: 0 });
        continue;
      }
      lay(r.path, 'main', true);
    }
    // Extra trunks of this landmass.
    for (const t of laterTrunks.get(land) ?? []) t();
    // Branches: seats, ports and bulk exporters off the network, best first.
    const tried = new Set<number>();
    for (let n = 0; n < 200; n++) {
      if ((kmOnLand.get(land) ?? 0) >= cap) break;
      const covered = placesCovered(land);
      const net = onLandStations(land);
      if (net.length === 0) break;
      let best: { t: Settlement; score: number } | null = null;
      for (const t of settlementsOnLand.get(land) ?? []) {
        if (covered.has(t.id) || tried.has(t.id) || !isLineEnd(t)) continue;
        if (t.polityId <= 0 || !hasPaved(t.polityId, land)) continue;
        const near = net.reduce((m, s) => Math.min(m, dist(s, t)), Infinity);
        if (near > 250_000) continue;
        const score = (tonnesBetween(t, t) + t.population / 1000 + (bulkIds.has(t.id) ? 50 : 0)) / Math.max(1, near / 1000);
        if (!best || score > best.score) best = { t, score };
      }
      if (!best) break;
      tried.add(best.t.id);
      const r = lineToKeepingNear(best.t, net, 250);
      if (!r.path) {
        report2.skipped.push({ targetId: best.t.id, why: `branch to ${best.t.name}: ${r.why}`, score: best.score });
        continue;
      }
      if ((kmOnLand.get(land) ?? 0) + pathMeters(r.path) / 1000 > cap) {
        report2.skipped.push({ targetId: best.t.id, why: `branch to ${best.t.name}: over the share`, score: best.score });
        continue;
      }
      lay(r.path, bulkIds.has(best.t.id) ? 'bulk' : 'main', false);
    }
    linkGaps(land);
  }

  // ---- 6. The build list. Lines are cut into items at the places a line may end. A capital's
  // first rail comes first (built out to three stations at least), then joins between pieces that
  // hold capitals, then trunk items, then the rest, each best first by mature traffic per km;
  // an item is taken only when it touches built track or holds a capital.
  const matureLinks = railLinks();
  const matureTraffic = trafficOver(matureLinks);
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
  interface Item {
    land: number;
    path: number[];
    ids: number[];
    km: number;
    costKm: number;
    kind: RailLineKind;
    trunk: boolean;
    score: number;
    needs: number;
  }
  const items: Item[] = [];
  for (const l of linePaths) {
    let start = 0;
    for (let i = 1; i < l.path.length; i++) {
      const s = settlementByCell.get(l.path[i]!);
      if (!(s && (isLineEnd(s) || i === l.path.length - 1))) continue;
      const path = l.path.slice(start, i + 1);
      const ids = stopsOn(path).map((x) => x.id);
      let km = 0;
      let costKm = 0;
      for (let k = 0; k + 1 < path.length; k++) {
        km += cellMeters(path[k]!, path[k + 1]!) / 1000;
        costKm += stepCost(path[k]!, path[k + 1]!);
      }
      let tonnes = 0;
      for (let k = 0; k + 1 < ids.length; k++) {
        const t = matureTraffic.get(pairKeyOf(ids[k]!, ids[k + 1]!));
        if (t) tonnes += t.market + t.goods + t.state;
      }
      items.push({ land: l.land, path, ids, km, costKm, kind: l.kind, trunk: l.trunk, score: lineScore(tonnes, costKm), needs: maturityFor(path) });
      start = i;
    }
  }
  // Order.
  const builtIds = new Set<number>();
  const pieceOfB = new Map<number, number>();
  const findB = (x: number): number => {
    let r = x;
    while ((pieceOfB.get(r) ?? r) !== r) r = pieceOfB.get(r)!;
    return r;
  };
  /** Built track neighbours of each station cell (first cells of its tracks). */
  const builtNbr = new Map<number, Set<number>>();
  const order: Item[][] = [];
  const left = new Set(items);
  const isCap = (id: number): boolean => settlementById.get(id)!.administrativeTier === 'capital';
  const touchesBuilt = (it: Item): boolean => it.ids.some((id) => builtIds.has(id));
  const nbrDelta = (unit: ReadonlyArray<Item>): Map<number, Set<number>> => {
    const out = new Map<number, Set<number>>();
    for (const it of unit) {
      const p = it.path;
      for (const [c, n] of [
        [p[0]!, p[1]!],
        [p[p.length - 1]!, p[p.length - 2]!],
      ] as const) {
        (out.get(c) ?? out.set(c, new Set(builtNbr.get(c) ?? [])).get(c)!).add(n);
      }
      for (let k = 1; k + 1 < p.length; k++) {
        if (!settlementCells.has(p[k]!)) continue;
        const set = out.get(p[k]!) ?? out.set(p[k]!, new Set(builtNbr.get(p[k]!) ?? [])).get(p[k]!)!;
        set.add(p[k - 1]!);
        set.add(p[k + 1]!);
      }
    }
    return out;
  };
  /** A unit leaves no station with two tracks that do not carry on from each other (a head-on capital excepted). */
  const unitKeepsThroughRunning = (unit: ReadonlyArray<Item>): boolean => {
    for (const [c, nbs] of nbrDelta(unit)) {
      if (nbs.size !== 2 || railGraph.headOn.has(c)) continue;
      const [x, y] = [...nbs] as [number, number];
      if (railGraph.sideOf(c, x) === railGraph.sideOf(c, y)) return false;
    }
    return true;
  };
  /** Built stretches, station id to [station id, metres]. */
  const builtLinkMap = new Map<number, Array<[number, number]>>();
  const linksWith = (unit: ReadonlyArray<Item>): Map<number, Array<[number, number]>> => {
    const out = new Map<number, Array<[number, number]>>();
    for (const [k, v] of builtLinkMap) out.set(k, v.slice());
    for (const it of unit) {
      for (const seg of splitAtStations(it.path)) {
        const x = settlementByCell.get(seg[0]!)!.id;
        const y = settlementByCell.get(seg[seg.length - 1]!)!.id;
        const m = pathMeters(seg);
        (out.get(x) ?? out.set(x, []).get(x)!).push([y, m]);
        (out.get(y) ?? out.set(y, []).get(y)!).push([x, m]);
      }
    }
    return out;
  };
  /** A unit leaves no two stations of a piece beyond the near and far detour limits. */
  const unitKeepsNear = (unit: ReadonlyArray<Item>): boolean => {
    const links = linksWith(unit);
    const all = [...links.keys()];
    for (const id of new Set(unit.flatMap((it) => it.ids))) {
      const me = settlementById.get(id)!;
      const by = railMetersOver(links, id).meters;
      for (const o of stationsNear(me, RULES.farKm, all)) {
        const m = by.get(o.id);
        if (m === undefined) continue;
        const d = dist(me, o);
        if ((d <= RULES.neighbourKm * 1000 && m > RULES.neighbourDetour * d) || m > RULES.farDetour * d) return false;
      }
    }
    return true;
  };
  const takeItem = (it: Item): void => {
    for (const seg of splitAtStations(it.path)) {
      const x = settlementByCell.get(seg[0]!)!.id;
      const y = settlementByCell.get(seg[seg.length - 1]!)!.id;
      const m = pathMeters(seg);
      (builtLinkMap.get(x) ?? builtLinkMap.set(x, []).get(x)!).push([y, m]);
      (builtLinkMap.get(y) ?? builtLinkMap.set(y, []).get(y)!).push([x, m]);
    }
    left.delete(it);
    for (const id of it.ids) builtIds.add(id);
    for (const [c, nbs] of nbrDelta([it])) builtNbr.set(c, nbs);
    for (let k = 0; k + 1 < it.ids.length; k++) {
      const x = findB(it.ids[k]!);
      const y = findB(it.ids[k + 1]!);
      if (x !== y) pieceOfB.set(x, y);
    }
  };
  const takeUnit = (unit: Item[]): void => {
    for (const it of unit) takeItem(it);
    order.push(unit);
  };
  /** `first` alone, or with one more available item that puts right what it leaves wrong; null if neither. */
  /**
   * A unit leaves no capital with one track while a station of its polity on its piece is a
   * junction, nor at the end of a spur off a smaller town's junction.
   */
  const unitKeepsCapitals = (unit: ReadonlyArray<Item>): boolean => {
    const delta = nbrDelta(unit);
    const count = (cell: number): number => (delta.get(cell) ?? builtNbr.get(cell))?.size ?? 0;
    const links = linksWith(unit);
    for (const c of capitals) {
      if (count(c.cellId) !== 1) continue;
      const piece = new Set<number>([c.id]);
      const queue = [c.id];
      for (let i = 0; i < queue.length; i++) for (const [o] of links.get(queue[i]!) ?? []) if (!piece.has(o)) (piece.add(o), queue.push(o));
      for (const id of piece) {
        const s = settlementById.get(id)!;
        if (s.polityId === c.polityId && landComp[s.cellId] === landComp[c.cellId] && count(s.cellId) >= 3) return false;
      }
      const next = links.get(c.id)?.[0]?.[0];
      if (next !== undefined) {
        const hub = settlementById.get(next)!;
        if (count(hub.cellId) >= 3 && hub.administrativeTier !== 'capital' && hub.population < c.population) return false;
      }
    }
    return true;
  };
  const plannedStationIds = new Set(items.flatMap((it) => it.ids));
  /**
   * A unit leaves every station at the end of a line a place a line may end at, and no place under
   * callPopulation at a line's end while a planned seat of its polity on that landmass has no station.
   */
  const unitKeepsLineEnds = (unit: ReadonlyArray<Item>): boolean => {
    const delta = nbrDelta(unit);
    const ids = new Set([...builtIds, ...unit.flatMap((it) => it.ids)]);
    for (const [cell, nbs] of delta) {
      if (nbs.size !== 1) continue;
      const s = settlementByCell.get(cell)!;
      if (!isLineEnd(s)) return false;
      if (s.population < RULES.callPopulation) {
        for (const o of settlementsOnLand.get(landComp[cell]!) ?? []) {
          if (o.polityId === s.polityId && isSeat(o) && plannedStationIds.has(o.id) && !ids.has(o.id)) return false;
        }
      }
    }
    return true;
  };
  const unitOk = (unit: ReadonlyArray<Item>): boolean =>
    unitKeepsThroughRunning(unit) && unitKeepsLineEnds(unit) && unitKeepsNear(unit) && unitKeepsCapitals(unit);
  const unitFor = (first: Item, pool: ReadonlyArray<Item>): Item[] | null => {
    if (unitOk([first])) return [first];
    const others = [...left].filter((o) => o !== first && o.ids.some((id) => first.ids.includes(id) || builtIds.has(id)));
    for (const other of others) if (unitOk([first, other])) return [first, other];
    void pool;
    return null;
  };
  const byScore = (p: Item, q: Item): number => q.score - p.score || p.ids[0]! - q.ids[0]!;
  // (a) Each capital's first rail: the shortest item at it, then on from it until the piece has
  // three stations.
  const capitalsByPop = capitals.slice().sort((x, y) => y.population - x.population || x.id - y.id);
  for (const c of capitalsByPop) {
    if (builtIds.has(c.id)) continue;
    const firsts = [...left].filter((it) => it.ids.includes(c.id)).sort((p, q) => p.km - q.km || byScore(p, q));
    // A through station from the start where the plan has it so: both its items together.
    let unit: Item[] | null = firsts.length >= 2 && unitOk(firsts.slice(0, 2)) ? firsts.slice(0, 2) : null;
    for (const f of unit ? [] : firsts) {
      unit = unitFor(f, [...left]);
      if (unit) break;
    }
    if (!unit) continue;
    let ids = new Set(unit.flatMap((it) => it.ids));
    for (let guard = 0; ids.size < 3 && guard < 20; guard++) {
      const next = [...left]
        .filter((it) => !unit!.includes(it) && it.ids.some((id) => ids.has(id)))
        .sort((p, q) => p.km - q.km || byScore(p, q))
        .find((it) => unitOk([...unit!, it]));
      if (!next) break;
      unit.push(next);
      ids = new Set([...ids, ...next.ids]);
    }
    takeUnit(unit);
  }
  // (b) Then items that join pieces holding capitals, (c) trunk items, (d) the rest, while they
  // touch built track.
  const capPieces = (): Set<number> => new Set([...builtIds].filter(isCap).map(findB));
  for (let guard = 0; guard < 100_000 && left.size > 0; guard++) {
    const avail = [...left].filter(touchesBuilt);
    if (avail.length === 0) break;
    const cp = capPieces();
    const joins = avail.filter((it) => {
      const roots = new Set(it.ids.filter((id) => builtIds.has(id)).map(findB));
      return [...roots].filter((r) => cp.has(r)).length >= 2;
    });
    const trunks = avail.filter((it) => it.trunk);
    // Links that close a gap between near stations come straight after joins: both their ends are built.
    const gapLinks = avail.filter((it) => it.kind === 'link' && builtIds.has(it.ids[0]!) && builtIds.has(it.ids[it.ids.length - 1]!));
    const tiers = [joins, gapLinks, trunks, avail].map((t) => t.slice().sort(byScore));
    let unit: Item[] | null = null;
    for (const tier of tiers) {
      for (const it of tier) {
        unit = unitFor(it, avail);
        if (unit) break;
      }
      if (unit) break;
    }
    if (!unit) break;
    takeUnit(unit);
  }
  // Bulk lines on their own.
  for (const it of [...left].sort(byScore)) {
    if (it.kind === 'bulk' && it.km <= RULES.maxLoneBulkKm && !touchesBuilt(it)) takeUnit([it]);
  }
  // What no smaller unit could take in order is the last unit: the mature plan is built whole.
  for (const land of [...new Set([...left].map((it) => it.land))].sort((x, y) => x - y)) {
    const rest = [...left].filter((it) => it.land === land);
    const capKm = RULES.matureShare * (pavedOnLand.get(land) ?? 0) * (1 + RULES.capOvershoot);
    const builtKm = items.filter((it) => it.land === land && !left.has(it)).reduce((t, it) => t + it.km, 0);
    if (builtKm + rest.reduce((t, it) => t + it.km, 0) <= capKm) {
      takeUnit(rest.sort(byScore));
      continue;
    }
    // Over the share: one at a time, joined to what is built first.
    for (let guard = 0; guard < 10_000 && rest.some((it) => left.has(it)); guard++) {
      const avail = rest.filter((it) => left.has(it));
      takeUnit([(avail.filter(touchesBuilt).sort(byScore)[0] ?? avail.sort(byScore)[0])!]);
    }
  }

  // ---- 7. What this maturity builds: on each landmass the list in order, while the next unit
  // fits its share of the paved road there (a tenth over at most) and its tunnels fit the cap.
  for (const [land, km] of pavedOnLand) report.capKm[String(land)] = share * km;
  const usedOnLand = new Map<number, number>();
  const stopped = new Set<number>();
  const builtItems: Item[] = [];
  for (const u of order) report.order.push({ land: u[0]!.land, lines: u.map((it) => ({ kind: it.kind, stationIds: it.ids, km: it.km })) });
  for (const u of order) {
    const land = u[0]!.land;
    if (stopped.has(land)) continue;
    const usedKm = usedOnLand.get(land) ?? 0;
    const capKm = share * (pavedOnLand.get(land) ?? 0);
    const km = u.reduce((t, it) => t + it.km, 0);
    if (u.some((it) => it.needs > tech.railMaturity + 1e-9) || usedKm + km > capKm * (1 + RULES.capOvershoot) + 1e-6) {
      stopped.add(land);
      continue;
    }
    usedOnLand.set(land, usedKm + km);
    report.chargedKm[String(land)] = usedKm + km;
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
