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
  /** Tangent a pinned route's geometry has at a station; it is that station's axis. */
  readonly pinnedTangent = new Map<number, [number, number]>();
  /** Cosine of the most new track may turn from the station track it carries on from (one of STATION_START_COS_TIERS). */
  startCos: number = STATION_START_COS_TIERS[0];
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
      return !planned || Math.abs(d[0] * planned[0] + d[1] * planned[1]) >= this.startCos ? 1 : REFUSED;
    }
    const minSeparationCos = this.capitalCells.has(station) ? COS_MIN_CAPITAL_SECTOR : COS_MIN_STATION_SECTOR;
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
  const heuristicScale = corridor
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
      if (goals) continue;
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
      if (goals && outShared) continue;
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
  if (!relaxedTurnPass) {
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
  /** A new line may join the network at a station off the straight way from its origin at this cost per metre of detour (new track on the level costs about 1). */
  attachDetourWeight: 0.25,
  /** No join is searched beyond this many times the cheapest line the network could send to the target. */
  attachSearchBudget: 2.5,
  /** A stretch of new track between two consecutive stations is at most this many times the straight distance between them. */
  maxStretchDetour: 1.4,
  /** New track does not run within two cells of other track that is more than this many cells away along the track, away from stations. */
  parallelApartCells: 6,
  /** A line with calls is preferred to the same line without while it scores at least this share of it. */
  callScoreShare: 0.85,
  /** A new line may start from one of this many stations nearest its destination. */
  maxAttachStations: 12,
  /** Lines are laid until a landmass has its share of rail; one that would take it more than this share past it is left out. */
  capOvershoot: 0.1,
  /** A place smaller than this is not the end of a line while a seat of its polity on the landmass has no station. */
  minLineEndPopulation: 5_000,
  /** A line not yet planned is ranked as if it ran this many times the straight distance over level ground. */
  estimateDetour: 1.15,
  /** A candidate line that could not be laid is planned this many times in all (it is not looked at again as the network grows). */
  maxLineAttempts: 1,
  /** Two stations nearer than this, straight-line metres... */
  gapCloseMeters: 150_000,
  /** ...are candidates for a link when the journey between them by rail is more than this many times the straight line... */
  gapDetourRatio: 2,
  /** ...by new track no longer than this many times the straight line. */
  maxGapLineDetour: 1.6,
  /** A line's calls and second attempts keep within this many cells of its direct course at most. */
  maxCorridorCells: 12,
  /** Most stations of a piece of network tried as the start of the line that joins it to another, nearest first. */
  maxJoinCandidates: 3,
  /** A join is run to a capital that has fewer than two tracks when that line is at most this many times the shortest join. */
  capitalJoinDetour: 1.35,
  /** Room kept for a capital's first line, as a multiple of the straight distance to the nearest place it could run to (track is longer than the straight line, and the nearest place is not always the one reached). */
  firstLineReserve: 1.5,
  /** Search cost, per metre of a capital's distance, charged to a join for starting at another station than a capital that has fewer than two tracks. */
  capitalPull: 0.7,
  /** Searches for where a line could start, per line, at most. */
  maxAttachSearches: 5,
  /** A polity's line to a place starts at a station from which capital-to-place by rail is at most this many times the straight distance. */
  maxBranchDetour: 1.6,
  /** A link between two stations already joined by rail is laid only if it would win at least this many tonnes a year per kilometre of its cost. */
  linkScoreFloor: 5,
  /** Two capitals are not joined directly while a third, not yet joined to either, lies within this many times their distance by way of it. */
  viaCapitalDetour: 1.3,
  /** A line to a place is searched for within this many times the steps over land to the nearest station it could start from, */
  attachAreaFactor: 1.6,
  /** and never within fewer steps than this of the place. */
  minAttachAreaSteps: 10,
  /** A search for where a line could start is given up after settling this many states (several times what any search that found a line has needed). */
  maxAttachSearchStates: 150_000,
  /** Most stations set aside, one after another, because joining there would make a hook. */
  maxJoinRetries: 3,
  /** Times a join between two polities' networks is planned before it is given up. */
  maxJoinAttempts: 2,
  /** No hook near a station: within this many cells of a station on new track ... */
  stationApproachCells: 5,
  /** ... the straight distance between two cells of the line is at least this share of the track between them. */
  minApproachChordToArc: 0.62,
  /** Most towns a line adds as calls between its two destinations. */
  maxCallsPerLine: 3,
} as const;

export type RailLineKind = 'bulk' | 'main' | 'link';

/** What the last rail plan for a world built and what it left out, for reports and tests. */
export interface RailPlanReport {
  /** The rail a landmass is to have, km, by landmass: its share of the paved road there. */
  capKm: Record<string, number>;
  /** Rail laid on each landmass, km, by the same key. */
  chargedKm: Record<string, number>;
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
  const report: RailPlanReport = { capKm: {}, chargedKm: {}, lines: [], skipped: [], bulkStationIds: [], gapsLeft: [] };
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
  if (tech.railTunnels) {
    const total = mesh.cellNeighborIds.length;
    tunnelRules = { meters: new Float32Array(total), capMeters: new Float32Array(total), costPerMeter: new Float32Array(total), grade: tunnelGrade };
    for (let he = 0; he < total; he++) {
      if (heMetrics.steep[he] !== 1) continue;
      const u = heMetrics.origin[he]!;
      const v = mesh.cellNeighborIds[he]!;
      const tunneller = tunnellerPolities.has(cells.polityId[u]!) || tunnellerPolities.has(cells.polityId[v]!);
      tunnelRules.meters[he] = tunnelMetersOfStep(cells.elevationMeters[v]! - cells.elevationMeters[u]!, heMetrics.distMeters[he]!, tunnelGrade);
      tunnelRules.capMeters[he] = tunnelCapMeters(tech.railMaturity, tunneller);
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

  /**
   * A line never runs in the cell next to a town without calling there: route it through the town
   * when that keeps the line within every limit. Returns the settlement it could not fit, if any.
   */
  const callAtAdjacentTowns = (pathIn: ReadonlyArray<number>, emergency: boolean): { path: number[]; failed: Settlement | null } => {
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
      const options: number[][] = [];
      if (hi > lo && !removedHasStation(lo + 1, hi - 1)) {
        options.push([...path.slice(0, lo + 1), x, ...path.slice(hi)]);
      } else if (hi === lo) {
        const c = path[lo]!;
        const prev = lo > 0 ? path[lo - 1]! : -1;
        const nxt = lo + 1 < path.length ? path[lo + 1]! : -1;
        if (!settlementCells.has(c) && prev >= 0 && nxt >= 0 && isNeighbour(prev, x) && isNeighbour(x, nxt)) {
          options.push([...path.slice(0, lo), x, ...path.slice(lo + 1)]);
        }
        if (nxt >= 0 && isNeighbour(x, nxt)) options.push([...path.slice(0, lo + 1), x, ...path.slice(lo + 1)]);
        if (prev >= 0 && isNeighbour(prev, x)) options.push([...path.slice(0, lo), x, ...path.slice(lo)]);
      }
      let next: number[] | null = null;
      for (const option of options) {
        const cleaned = removeLoops(option);
        if (lineDefect(cleaned, emergency)) continue;
        next = cleaned;
        break;
      }
      if (!next) return { path, failed: fix };
      path = next;
    }
    return { path, failed: null };
  };

  const allowanceOf = (s: Settlement): number => RAIL_NETWORK_RULES.detourAllowance[s.administrativeTier];

  interface Call {
    s: Settlement;
    at: number;
    /** 0 is the call most worth making. */
    rank: number;
    /** Metres from the town to the nearest point of the direct course. */
    offMeters: number;
  }

  /** Whether `s` has traffic with either end of a line of `lineMeters` that rail would carry for less than it pays today. */
  const wouldShipByRail = (s: Settlement, a: Settlement, b: Settlement, lineMeters: number): boolean => {
    for (const i of economy.pairsOf.get(s.id) ?? []) {
      const p = economy.pairs[i]!;
      const other = p.a === s.id ? p.b : p.a;
      if (other !== a.id && other !== b.id) continue;
      const end = other === a.id ? a : b;
      if (railJourneyCost(Math.min(lineMeters, RAIL_NETWORK_RULES.estimateDetour * dist(s, end)) / 1000) < p.presentCost) return true;
    }
    return false;
  };

  /**
   * Towns near the direct path from `a` to `b` worth a call, in order along it (D). A call adds
   * about twice the town's distance from the path; it is worth it while that stays within the
   * town's allowance (a share of the path length, larger for larger towns) and all calls together
   * stay within maxTotalDetour.
   */
  const chooseCalls = (
    a: Settlement,
    b: Settlement,
    path: ReadonlyArray<number>,
    corridor: Uint8Array,
    mustCall: ReadonlySet<number>,
  ): Call[] => {
    let L = 0;
    for (let i = 0; i + 1 < path.length; i++) {
      L += haversineMeters(mesh.cellLon[path[i]!]!, mesh.cellLat[path[i]!]!, mesh.cellLon[path[i + 1]!]!, mesh.cellLat[path[i + 1]!]!, R);
    }
    if (L < 1 || path.length < 3) return [];
    const land = landComp[a.cellId];
    const onPath = new Set(path);
    const cands: Array<{ s: Settlement; at: number; extra: number; near: boolean; off: number }> = [];
    for (const s of stationable) {
      if (s.id === a.id || s.id === b.id || landComp[s.cellId] !== land || railGraph.nodes.has(s.cellId)) continue;
      if (onPath.has(s.cellId) || corridor[s.cellId] !== 1) continue;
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
      const near = mustCall.has(s.id) || railGraph.ringOf(s.cellId).some((c) => onPath.has(c));
      if (at < 0 || (!near && extra > maxExtra)) continue;
      // A call must have something to send by rail to an end of the line (a town the line passes
      // in the next cell is a station whatever it sends: see callAtAdjacentTowns).
      const seatOnTheWay = near && (s.administrativeTier === 'provincial' || s.administrativeTier === 'capital');
      if (!mustCall.has(s.id) && !seatOnTheWay && !wouldShipByRail(s, a, b, L)) continue;
      cands.push({ s, at, extra: near ? 0 : extra, near, off: best });
    }
    cands.sort(
      (p, q) =>
        Number(mustCall.has(q.s.id)) - Number(mustCall.has(p.s.id)) ||
        Number(q.near) - Number(p.near) ||
        allowanceOf(q.s) - allowanceOf(p.s) ||
        q.s.population - p.s.population ||
        p.s.id - q.s.id,
    );
    const chosen: Call[] = [];
    let extraTotal = 0;
    for (const c of cands) {
      if (chosen.length >= RAIL_NETWORK_RULES.maxCallsPerLine) break;
      if (extraTotal + c.extra > RAIL_NETWORK_RULES.maxTotalDetour * L) continue;
      extraTotal += c.extra;
      chosen.push({ s: c.s, at: c.at, rank: chosen.length, offMeters: c.off });
    }
    chosen.sort((p, q) => p.at - q.at || p.s.id - q.s.id);
    return chosen;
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
   * One line through `way` in order, searched as a single alignment. Returns the path, or the index
   * in `way` of the stop the search could not get to.
   */
  const routeThrough = (
    way: ReadonlyArray<Settlement>,
    emergency: boolean,
    partnersAt: ReadonlyMap<number, ReadonlySet<number>> | undefined,
    maxCost: number,
    corridor: Uint8Array | undefined,
  ): EngineeredPathResult | { stalledAt: number } => {
    const how: RailSearchOptions = { partnersAt, maxCost, corridor, via: way.slice(1, -1).map((s) => s.cellId) };
    const res = routeLeg(way[0]!.cellId, way[way.length - 1]!.cellId, emergency, how);
    return res ?? { stalledAt: Math.min((how.reached ?? 0) + 1, way.length - 1) };
  };

  /**
   * The town, other than the line's two ends and stations already on the network, at which `path`
   * makes a hook; null when the path is sound or is at fault some other way.
   */
  const townHookedAt = (path: ReadonlyArray<number>, emergency: boolean): Settlement | null => {
    const defect = lineDefect(path, emergency);
    if (!defect || defect.why !== HOOK || defect.at === 0 || defect.at === path.length - 1) return null;
    const town = settlementByCell.get(path[defect.at]!);
    return town && !railGraph.nodes.has(town.cellId) ? town : null;
  };
  const withinTwoCells = (cell: number): number[] => railGraph.ringOf(cell).filter((c) => c !== cell);
  /** A capital or provincial seat that is not a station and lies within two cells of new track on `path`. */
  const seatPassedBy = (path: ReadonlyArray<number>): Settlement | null => {
    const onPath = new Set(path);
    for (const c of path) {
      if (railGraph.nodes.has(c)) continue;
      for (const n of withinTwoCells(c)) {
        const s = settlementByCell.get(n);
        if (!s || onPath.has(n) || railGraph.nodes.has(n)) continue;
        if (s.administrativeTier === 'capital' || s.administrativeTier === 'provincial') return s;
      }
    }
    return null;
  };
  /** Whether `path` is sound, or at fault only in a way planLine can plan round. */
  const worthPlanning = (path: ReadonlyArray<number>, emergency: boolean): boolean =>
    !lineDefect(path, emergency) || townHookedAt(path, emergency) !== null;

  /** Set by planLine: the same line without its optional calls, when that is a sound line too. */
  let plainOfLastPlan: number[] | null = null;
  const avoidPersistent: number[] = [];
  const clearAvoid = (): void => {
    for (const c of avoidPersistent) avoid[c] = 0;
    avoidPersistent.length = 0;
  };

  /**
   * Plans a line from station `a` to `b`, calling at towns on the way. A town is a call only if the
   * line can run through it within the station limit and the detour allowance; a call that would
   * bend the line is dropped. Returns the cell path, or null when no line within the rules exists.
   * `directIn` may carry an already computed direct path from `a` to `b`.
   */
  const planLine = (
    a: Settlement,
    b: Settlement,
    opts: { calls: boolean; emergency: boolean; partnersAt?: ReadonlyMap<number, ReadonlySet<number>> },
    directIn?: EngineeredPathResult | null,
  ): number[] | null => {
    plainOfLastPlan = null;
    let corridor: Uint8Array | undefined;
    let withoutCalls: number[] | null = null;
    // Towns the line came to pass in the next cell: made calls first, kept clear of if that fails.
    const mustCall = new Set<number>();
    const keptClear: Settlement[] = [];
    const bentHere: number[] = [];
    const seatsAsked = new Set<number>();
    const seatsCleared = new Set<number>();
    const keepClearOf = (town: Settlement, rings = 1): void => {
      mustCall.delete(town.id);
      keptClear.push(town);
      const around: number[] = [];
      if (rings === 1) {
        const e = mesh.cellNeighborOffsets[town.cellId + 1]!;
        for (let k = mesh.cellNeighborOffsets[town.cellId]!; k < e; k++) around.push(mesh.cellNeighborIds[k]!);
      } else {
        around.push(...withinTwoCells(town.cellId));
      }
      for (const nb of around) {
        if (settlementCells.has(nb) || avoid[nb] === 1 || (rings > 1 && railGraph.nodes.has(nb))) continue;
        avoidPersistent.push(nb);
        avoid[nb] = 1;
      }
    };
    for (let attempt = 0; attempt < 8; attempt++) {
      const direct =
        attempt === 0 && directIn !== undefined
          ? directIn
          : routeLeg(a.cellId, b.cellId, opts.emergency, { partnersAt: opts.partnersAt, corridor });
      if (!direct) {
        // No way clear of a town the line could not run straight through: rather than lose the
        // line, let it bend through that town as it may in open country.
        const town = keptClear.pop();
        if (!town || bentThrough.has(town.cellId)) break;
        for (let k = avoidPersistent.length - 1; k >= 0; k--) avoid[avoidPersistent[k]!] = 0;
        avoidPersistent.length = 0;
        for (const other of keptClear.splice(0)) keepClearOf(other);
        bentThrough.add(town.cellId);
        bentHere.push(town.cellId);
        mustCall.add(town.id);
        continue;
      }
      // Whatever else is tried for this line keeps near its direct course.
      corridor ??= corridorAround(
        direct.path,
        Math.max(4, Math.min(RAIL_NETWORK_RULES.maxCorridorCells, Math.ceil(direct.path.length * 0.175) + 2)),
      );
      let withCalls: number[] | null = null;
      let calls = opts.calls || mustCall.size > 0 ? chooseCalls(a, b, direct.path, corridor, mustCall) : [];
      if (!opts.calls) calls = calls.filter((c) => mustCall.has(c.s.id));
      const tried = new Set(mustCall);
      const budgetFor = (allow: number): number =>
        direct.cost * (1 + Math.min(allow, RAIL_NETWORK_RULES.maxTotalDetour) + 0.15);
      // When there are several, each optional call must be possible on its own before the line is
      // searched through all of them.
      if (calls.length > 2) {
        const stepMeters = pathMeters(direct.path) / Math.max(1, direct.path.length - 1);
        calls = calls.filter((c) => {
          if (mustCall.has(c.s.id)) return true;
          // The search for one call keeps as near the direct course as the call lies.
          const near = corridorAround(direct.path, Math.min(RAIL_NETWORK_RULES.maxCorridorCells, Math.ceil(c.offMeters / stepMeters) + 2));
          return !('stalledAt' in routeThrough([a, c.s, b], opts.emergency, opts.partnersAt, budgetFor(allowanceOf(c.s)), near));
        });
      }
      for (let guard = 0; calls.length > 0 && guard < 12; guard++) {
        let allow = 0;
        for (const c of calls) allow += allowanceOf(c.s);
        const budget = calls.some((c) => mustCall.has(c.s.id)) ? Infinity : budgetFor(allow);
        // The search keeps as near the direct course as the farthest call lies.
        const stepLength = pathMeters(direct.path) / Math.max(1, direct.path.length - 1);
        const reach = calls.reduce((m, c) => Math.max(m, Math.ceil(c.offMeters / stepLength) + 2), 3);
        const band = reach >= RAIL_NETWORK_RULES.maxCorridorCells ? corridor : corridorAround(direct.path, reach);
        const through = routeThrough([a, ...calls.map((c) => c.s), b], opts.emergency, opts.partnersAt, budget, band);
        let drop = -1;
        if ('stalledAt' in through) {
          // Drop the call the line could not get to within the budget; if it was the far end, the call before it.
          drop = Math.min(through.stalledAt - 1, calls.length - 1);
        } else {
          const cleaned = reuseStationPairs(removeLoops(through.path));
          const defect = lineDefect(cleaned, opts.emergency);
          if (!defect) {
            withCalls = through.path;
            break;
          }
          // Drop the call nearest the fault.
          drop = calls.reduce((best, c, i) => (c.rank > calls[best]!.rank ? i : best), 0);
          let nearest = Infinity;
          calls.forEach((c, i) => {
            const k = cleaned.indexOf(c.s.cellId);
            if (k >= 0 && Math.abs(k - defect.at) < nearest) {
              nearest = Math.abs(k - defect.at);
              drop = i;
            }
          });
        }
        // A town the line was to call at instead of passing: it cannot, so the line keeps clear of it.
        if (mustCall.has(calls[drop]!.s.id)) keepClearOf(calls[drop]!.s);
        calls = calls.filter((_, i) => i !== drop);
      }
      let unfitted: Settlement | null = null;
      let plain: number[] | null = null;
      let calling: number[] | null = null;
      for (const option of [direct.path, withCalls]) {
        if (!option) continue;
        const called = callAtAdjacentTowns(reuseStationPairs(removeLoops(option)), opts.emergency);
        if (called.failed) {
          unfitted ??= called.failed;
          continue;
        }
        const path = reuseStationPairs(removeLoops(called.path));
        if (lineDefect(path, opts.emergency)) continue;
        if (option === withCalls) calling = path;
        else plain = path;
      }
      if (calling || (plain && !unfitted)) {
        // A capital or provincial seat within two cells of the line is a call, or the line stays clear of it.
        const seat = seatPassedBy((calling ?? plain)!);
        if (seat) {
          if (seatsAsked.has(seat.id)) {
            if (seatsCleared.has(seat.id)) break;
            seatsCleared.add(seat.id);
            mustCall.delete(seat.id);
            keepClearOf(seat, 2);
          } else {
            seatsAsked.add(seat.id);
            if (corridor && corridor[seat.cellId] === 1) mustCall.add(seat.id);
            else {
              seatsCleared.add(seat.id);
              keepClearOf(seat, 2);
            }
          }
          continue;
        }
        plainOfLastPlan = plain && !seatPassedBy(plain) ? plain : null;
        return calling ?? plain;
      }
      // The line with its calls passed a town it could not fit. Keep the plain line as the fallback
      // and plan again with that town before giving the calls up.
      if (plain) withoutCalls ??= plain;
      if (!unfitted) {
        if (mustCall.size < tried.size) continue; // a town was given up as a call: plan again clear of it
        // The line winds past a town on its way: plan again clear of that town.
        const town = townHookedAt(reuseStationPairs(removeLoops(direct.path)), opts.emergency);
        if (!town) break;
        keepClearOf(town);
        if (avoid[town.cellId] === 0) {
          avoid[town.cellId] = 1;
          avoidPersistent.push(town.cellId);
        }
        continue;
      }
      // The line passes a town it could not be bent through. Plan again with the town as a call,
      // so the search runs the line straight through it; if that was tried, keep clear of the town.
      if (tried.has(unfitted.id) || !corridor || corridor[unfitted.cellId] !== 1) keepClearOf(unfitted);
      else mustCall.add(unfitted.id);
    }
    // A town the line was allowed to bend through but does not call at keeps the usual limit.
    if (!withoutCalls) for (const c of bentHere) bentThrough.delete(c);
    plainOfLastPlan = withoutCalls;
    return withoutCalls;
  };

  const commit = (path: ReadonlyArray<number>): void => {
    railGraph.addPath(path);
    registerPath(path);
    for (const c of path) if (settlementCells.has(c)) railGraph.settleAxis(c);
  };

  /** Target id → the amount of track laid when no line to it could be found. */
  const unreachedAt = new Map<number, number>();
  /** Straightest start first; within each limit, first as the continuation of a track towards the origin. */
  const START_ATTEMPTS: Array<[number, boolean]> = STATION_START_COS_TIERS.flatMap((c) => [[c, true], [c, false]] as Array<[number, boolean]>);
  const LOOSEST_START_COS = STATION_START_COS_TIERS[STATION_START_COS_TIERS.length - 1]!;

  /** Hops along the network from `origin` to every station joined to it. */
  const hopsFrom = (origin: Settlement): Map<number, number> => {
    const links = new Map<number, number[]>();
    for (const key of chainByPair.keys()) {
      const [lo, hi] = key.split(':').map(Number) as [number, number];
      (links.get(lo) ?? links.set(lo, []).get(lo)!).push(hi);
      (links.get(hi) ?? links.set(hi, []).get(hi)!).push(lo);
    }
    const hops = new Map<number, number>([[origin.id, 0]]);
    const queue = [origin.id];
    for (let i = 0; i < queue.length; i++) {
      const id = queue[i]!;
      for (const next of links.get(id) ?? []) {
        if (hops.has(next)) continue;
        hops.set(next, hops.get(id)! + 1);
        queue.push(next);
      }
    }
    return hops;
  };

  /**
   * By through station, the tracks that lead towards the origin (cells next to the station). A
   * branch that carries on from one of them lets a train from the origin run onto it without
   * reversing. The origin, ends of lines, and stations no track leads nearer from are not listed.
   */
  const tracksTowardOrigin = (hops: ReadonlyMap<number, number>): Map<number, Set<number>> => {
    const out = new Map<number, Set<number>>();
    for (const [key, chain] of chainByPair) {
      const [lo, hi] = key.split(':').map(Number) as [number, number];
      const hLo = hops.get(lo);
      const hHi = hops.get(hi);
      if (hLo === undefined || hHi === undefined || hLo === hHi) continue;
      // The farther station's track along this chain leads towards the origin.
      const far = hLo > hHi ? lo : hi;
      const farCell = far === lo ? chain[0]! : chain[chain.length - 1]!;
      if ((railGraph.nodeNeighbors.get(farCell)?.size ?? 0) < 2) continue;
      const first = far === lo ? chain[1]! : chain[chain.length - 2]!;
      (out.get(farCell) ?? out.set(farCell, new Set()).get(farCell)!).add(first);
    }
    return out;
  };

  /**
   * Plans a line from one of `pool` (stations of the network) to `target`, without laying it. New
   * track is searched outwards from the target until it reaches a station of the pool it can run
   * into along the track already there: carrying on from the end of a line, or joining a through
   * station as the continuation of a track that leads towards `origin`. A station costs a quarter
   * of the detour it makes from `origin`. The straightest joins are tried first; when none
   * exists, a track that leads away from the origin may be continued, then the start limit is
   * loosened. A join that would make a hook is set aside and the next best tried.
   */
  const seedCapitalOf = new Map<string, Settlement>();
  /** The stations one stretch of track away from `s`. */
  const nextStations = (s: Settlement): Settlement[] => {
    const out: Settlement[] = [];
    for (const key of chainByPair.keys()) {
      const [lo, hi] = key.split(':').map(Number) as [number, number];
      if (lo === s.id) out.push(settlementById.get(hi)!);
      else if (hi === s.id) out.push(settlementById.get(lo)!);
    }
    return out;
  };
  /**
   * Whether new track may start or end at `s`: not where it would make a junction (a third track)
   * at a town whose polity's capital, on the same landmass, has fewer than two tracks.
   */
  const mayTakeTrack = (s: Settlement): boolean => {
    if ((railGraph.nodeNeighbors.get(s.cellId)?.size ?? 0) < 2 || s.administrativeTier === 'capital') return true;
    const tracks = (c: Settlement): number => railGraph.nodeNeighbors.get(c.cellId)?.size ?? 0;
    const capital = seedCapitalOf.get(`${s.polityId}:${landComp[s.cellId]}`);
    if (capital && tracks(capital) < 2) return false;
    // Nor one stretch away from a capital that is the end of its line, whoever's town it is.
    for (const other of nextStations(s)) {
      if (other.administrativeTier === 'capital' && tracks(other) < 2) return false;
    }
    return true;
  };
  /** Whether laying `path` would give a third track to a station that may not take one. */
  const makesForbiddenJunction = (path: ReadonlyArray<number>): boolean => {
    for (let i = 0; i < path.length; i++) {
      const s = settlementByCell.get(path[i]!);
      if (!s || !stations.has(s.id)) continue;
      const before = i > 0 && !railGraph.edges.has(edgeKey(path[i - 1]!, path[i]!));
      const after = i + 1 < path.length && !railGraph.edges.has(edgeKey(path[i]!, path[i + 1]!));
      if ((before || after) && !mayTakeTrack(s)) return true;
    }
    // A capital that gets its first track here is not left one stretch off a smaller town's junction.
    const stops = path.map((c, i) => ({ s: settlementByCell.get(c), i })).filter((x) => x.s !== undefined);
    for (const [end, next] of [[stops[0], stops[1]], [stops[stops.length - 1], stops[stops.length - 2]]]) {
      if (!end?.s || !next?.s || end.s.administrativeTier !== 'capital' || next.s.administrativeTier === 'capital') continue;
      if ((railGraph.nodeNeighbors.get(end.s.cellId)?.size ?? 0) > 0) continue;
      const i = next.i;
      const added =
        Number(i > 0 && !railGraph.edges.has(edgeKey(path[i - 1]!, path[i]!))) +
        Number(i + 1 < path.length && !railGraph.edges.has(edgeKey(path[i]!, path[i + 1]!)));
      if ((railGraph.nodeNeighbors.get(next.s.cellId)?.size ?? 0) + added >= 3) return true;
    }
    return false;
  };
  /**
   * Dry cells within reach of `centre` over land: attachAreaFactor times as many steps as the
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
            limit = Math.max(RAIL_NETWORK_RULES.minAttachAreaSteps, Math.ceil(RAIL_NETWORK_RULES.attachAreaFactor * depth));
          }
        }
      }
      frontier = nextFrontier;
    }
    return limit === Infinity ? null : mask;
  };
  const attachLine = (poolIn: ReadonlyArray<Settlement>, origin: Settlement, target: Settlement, prefer?: Settlement): number[] | null => {
    // No junction at a smaller town while its polity's capital is the end of a line or has none.
    const pool = poolIn.filter(mayTakeTrack);
    if (pool.length === 0 || !mayTakeTrack(target)) return null;
    const dOT = dist(origin, target);
    // The stations a line to the target could sensibly start from: the nearest dozen.
    const goals = new Map<number, number>();
    const nearest = pool
      .filter((s) => s.id !== target.id)
      .map((s) => ({ s, d: dist(s, target) }))
      .sort((p, q) => p.d - q.d || p.s.id - q.s.id)
      .slice(0, RAIL_NETWORK_RULES.maxAttachStations);
    // A capital that is to be where its polity's lines meet draws the line: starting anywhere else
    // is priced as capitalPull of the capital's distance in extra line.
    const pull = prefer && nearest.some((n) => n.s.id === prefer.id) ? RAIL_NETWORK_RULES.capitalPull * dist(prefer, target) : 0;
    for (const { s, d } of nearest) {
      goals.set(s.cellId, RAIL_NETWORK_RULES.attachDetourWeight * Math.max(0, dist(origin, s) + d - dOT) + (s.id === prefer?.id ? 0 : pull));
    }
    if (goals.size === 0) return null;
    // A line to the target starts from a station not much farther off than the nearest: the search
    // keeps within attachAreaFactor times the nearest station's distance over land (and a failing one ends there).
    const area = areaAround(target, goals);
    if (!area) return null;
    const toward = tracksTowardOrigin(hopsFrom(origin));
    const reset = (): null => {
      railGraph.startCos = STATION_START_COS_TIERS[0];
      return null;
    };
    // The first search that finds a way prices the line; no later, looser join is worth searching
    // beyond a multiple of that price.
    let budget = Infinity;
    let plannedWithCalls = false;
    let searches = 0;
    for (const [startCos, towardOrigin] of START_ATTEMPTS) {
      if (!towardOrigin && toward.size === 0) continue; // the same search as the one before
      railGraph.startCos = startCos;
      const partnersAt = towardOrigin ? toward : undefined;
      const open = new Map(goals);
      for (let retry = 0; retry < RAIL_NETWORK_RULES.maxJoinRetries && open.size > 0 && searches < RAIL_NETWORK_RULES.maxAttachSearches; retry++) {
        searches++;
        const how: RailSearchOptions = { goals: open, partnersAt, maxCost: budget, area, maxSettled: RAIL_NETWORK_RULES.maxAttachSearchStates };
        const out = routeLeg(target.cellId, -1, false, how);
        if (!out) break;
        if (budget === Infinity) {
          budget = (out.cost + goals.get(out.path[out.path.length - 1]!)!) * RAIL_NETWORK_RULES.attachSearchBudget;
        }
        // Run the line the right way round, from the station found, keeping to the course found.
        const from = settlementByCell.get(out.path[out.path.length - 1]!)!;
        open.delete(from.cellId);
        const res = routeLeg(from.cellId, target.cellId, false, { partnersAt, corridor: corridorAround(out.path, 3) });
        if (!res || !worthPlanning(reuseStationPairs(removeLoops(res.path)), false)) continue;
        // The line as it lies, and (for the best join only) with calls at towns near its course:
        // whichever would carry more per kilometre of its cost.
        const calling = planLine(from, target, { calls: !plannedWithCalls, emergency: false, partnersAt }, res);
        const plain = plainOfLastPlan;
        plannedWithCalls = true;
        clearAvoid();
        // The line with its calls is taken unless it scores clearly worse than the line without.
        const path =
          plain && calling && plain !== calling
            ? assess(calling).score >= RAIL_NETWORK_RULES.callScoreShare * assess(plain).score
              ? calling
              : plain
            : (calling ?? plain);
        if (!path || path.length < 2) continue;
        railGraph.startCos = STATION_START_COS_TIERS[0];
        return path;
      }
    }
    return reset();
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
  /**
   * Rail on a landmass is built up to its share of the paved road there: lines are laid best first
   * until the landmass has its share; a line that would take it more than capOvershoot past that is
   * left out (a shorter, lower-ranked one may still be taken).
   */
  const pavedOnLand = new Map<number, number>();
  for (const [key, km] of pavedKm) {
    const land = Number(key.split(':')[1]);
    pavedOnLand.set(land, (pavedOnLand.get(land) ?? 0) + km);
  }
  const usedOnLand = new Map<number, number>();
  for (const [land, km] of pavedOnLand) report.capKm[String(land)] = share * km;
  const capOf = (land: number): number => share * (pavedOnLand.get(land) ?? 0);
  const fits = (land: number, km: number): boolean =>
    (usedOnLand.get(land) ?? 0) + km <= capOf(land) * (1 + RAIL_NETWORK_RULES.capOvershoot) + 1e-6;
  const full = (land: number): boolean => (usedOnLand.get(land) ?? 0) >= capOf(land);
  const lay = (path: ReadonlyArray<number>, a: Assessment, kind: RailLineKind): void => {
    const land = landComp[path[0]!]!;
    usedOnLand.set(land, (usedOnLand.get(land) ?? 0) + a.km);
    report.chargedKm[String(land)] = usedOnLand.get(land)!;
    report.lines.push({
      kind,
      stationIds: path.filter((c) => settlementCells.has(c)).map((c) => settlementByCell.get(c)!.id),
      km: a.km,
      costKm: a.costKm,
      tonnes: a.tonnes,
      score: a.score,
    });
    commit(path);
  };

  const bulkIds = bulkExporterIds(state, landComp);
  const ports = stationable.filter((s) => waterPortIds.has(s.id));

  // ---- Seeds: the capital of every polity that has paved road on the capital's landmass. A
  // polity's lines start at its capital, or at a station already reached from it.
  interface PolitySeed {
    polityId: number;
    land: number;
    seed: Settlement;
    members: Settlement[];
  }
  const seeds: PolitySeed[] = [];
  for (const cap of stationable) {
    if (cap.administrativeTier !== 'capital' || cap.polityId <= 0) continue;
    const land = landComp[cap.cellId]!;
    if (land < 0 || !((pavedKm.get(`${cap.polityId}:${land}`) ?? 0) > 0)) continue;
    if (seeds.some((s) => s.polityId === cap.polityId)) continue;
    const members = stationable.filter((s) => s.polityId === cap.polityId && landComp[s.cellId] === land);
    seeds.push({ polityId: cap.polityId, land, seed: cap, members });
    seedCapitalOf.set(`${cap.polityId}:${land}`, cap);
  }
  seeds.sort((p, q) => q.seed.population - p.seed.population || p.seed.id - q.seed.id);

  /**
   * A seed's station is laid out before its first line: along the neighbour direction that best
   * fits the bearings of the places it trades with (each weighted by the tonnes between them),
   * provided track can also leave the other way. Its lines then leave from the two ends of that
   * axis instead of the first line fixing an axis the rest must bend into.
   */
  const planSeedAxis = (ps: PolitySeed): void => {
    const c = ps.seed.cellId;
    if ((railGraph.nodeNeighbors.get(c)?.size ?? 0) > 0) return;
    const dirs: Array<[number, number]> = [];
    const e = mesh.cellNeighborOffsets[c + 1]!;
    for (let he = mesh.cellNeighborOffsets[c]!; he < e; he++) {
      if (heMetrics.validDry[he] !== 1) continue;
      const nb = mesh.cellNeighborIds[he]!;
      dirs.push(unitVec(nodeNx[nb]! - nodeNx[c]!, nodeNy[nb]! - nodeNy[c]!));
    }
    let best: [number, number] | null = null;
    let bestScore = -1;
    for (const d of dirs) {
      if (!dirs.some((o) => -(o[0] * d[0] + o[1] * d[1]) >= COS_MAX_STATION)) continue;
      let score = 0;
      for (const i of economy.pairsOf.get(ps.seed.id) ?? []) {
        const p = economy.pairs[i]!;
        const other = settlementById.get(p.a === ps.seed.id ? p.b : p.a);
        if (!other || landComp[other.cellId] !== ps.land) continue;
        const u = unitVec(nodeNx[other.cellId]! - nodeNx[c]!, nodeNy[other.cellId]! - nodeNy[c]!);
        const along = u[0] * d[0] + u[1] * d[1];
        score += p.tonnes * along * along;
      }
      if (score > bestScore) {
        bestScore = score;
        best = d;
      }
    }
    if (best) railGraph.plannedAxis.set(c, best);
  };
  for (const ps of seeds) planSeedAxis(ps);

  // ---- Lines, best first, on each landmass until it has its share. Three kinds compete in one
  // ranking by tonnes a year per kilometre of cost:
  //  - a polity's line from its network (its capital, or any station joined to it) to a place that
  //    is a reason for a line: a provincial seat, a port town or a bulk exporter of that polity;
  //  - a join between the networks of two polities that share a border;
  //  - a bulk exporter's own line to the nearest port, standing alone.
  // Networks on one landmass start apart, one at each capital, and are joined as joins win.
  const isLineEnd = (s: Settlement): boolean =>
    s.administrativeTier === 'capital' ||
    s.administrativeTier === 'provincial' ||
    bulkIds.has(s.id) ||
    (waterPortIds.has(s.id) && s.administrativeTier !== 'none');
  const tracksAt = (s: Settlement): number => railGraph.nodeNeighbors.get(s.cellId)?.size ?? 0;
  const pieceOf = (s: Settlement): Settlement[] =>
    stations.has(s.id) ? stationable.filter((o) => stations.has(o.id) && find(o.id) === find(s.id)) : [s];
  const polityBorders = new Set<string>();
  for (let u = 0; u < mesh.cellCount; u++) {
    const pu = cells.polityId[u]!;
    if (pu <= 0 || landComp[u]! < 0) continue;
    const e = mesh.cellNeighborOffsets[u + 1]!;
    for (let k = mesh.cellNeighborOffsets[u]!; k < e; k++) {
      const pv = cells.polityId[mesh.cellNeighborIds[k]!]!;
      if (pv > pu && landComp[mesh.cellNeighborIds[k]!] === landComp[u]) polityBorders.add(`${pu}:${pv}:${landComp[u]}`);
    }
  }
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
  interface Candidate {
    kind: RailLineKind;
    key: string;
    est: number;
    /** Capitals this line would give rail to. */
    serves: number[];
    /** 0 for the first line of a capital that has no rail yet (every seed gets its first line before any gets more), else 1. */
    tier: number;
    plan: () => number[] | null;
    target: Settlement;
    joinOf?: string;
  }
  const lands = [...new Set(seeds.map((s) => s.land))].sort((x, y) => x - y);
  for (const land of lands) {
    const landSeeds = seeds.filter((s) => s.land === land);
    const attempts = new Map<string, number>();
    const joinTries = new Map<string, number>();
    const gaveUp = new Set<number>();
    /** Whether a join between two polities' networks may still be tried: they share a border and it has not failed too often. */
    const joinOpen = (p: PolitySeed, q: PolitySeed): boolean => {
      const [x, y] = seeds.indexOf(p) < seeds.indexOf(q) ? [p, q] : [q, p];
      return (
        polityBorders.has(`${Math.min(p.polityId, q.polityId)}:${Math.max(p.polityId, q.polityId)}:${land}`) &&
        (joinTries.get(`${x!.seed.id}:${y!.seed.id}`) ?? 0) < RAIL_NETWORK_RULES.maxJoinAttempts
      );
    };
    /** Kilometres kept back for the first line of a capital that has no rail yet: firstLineReserve times the straight distance to the nearest place it could run a line to. */
    const firstLineKm = new Map<number, number>();
    for (const ps of landSeeds) {
      let km = Infinity;
      for (const t of ps.members) if (t.id !== ps.seed.id && isLineEnd(t)) km = Math.min(km, dist(ps.seed, t) / 1000);
      firstLineKm.set(ps.seed.id, Number.isFinite(km) ? RAIL_NETWORK_RULES.firstLineReserve * km : 0);
    }
    for (let guard = 0; guard < 600; guard++) {
      // Every capital with paved road is to have rail: lines are ranked together, but a line is
      // laid only if it leaves room for the first line of each capital still without rail.
      const waiting = landSeeds.filter((ps) => !stations.has(ps.seed.id) && !gaveUp.has(ps.seed.id));
      if (full(land) && waiting.length === 0) break;
      let reserved = 0;
      for (const ps of waiting) reserved += firstLineKm.get(ps.seed.id)!;
      const room = (c: { serves: ReadonlyArray<number> }, km: number): boolean => {
        let keep = reserved;
        for (const id of c.serves) if (!stations.has(id) && !gaveUp.has(id)) keep -= firstLineKm.get(id) ?? 0;
        return fits(land, km + keep);
      };
      const cands: Candidate[] = [];
      const add = (c: Candidate): void => {
        if (full(land) && c.tier !== 0) return;
        if (attempts.get(c.key) === undefined && c.est > 0) cands.push(c);
      };
      for (const ps of landSeeds) {
        const pool = pieceOf(ps.seed);
        const inPiece = new Set(pool.map((s) => s.id));
        // Largest first: while a seat of the polity on this landmass has no station, a place under
        // minLineEndPopulation is not a line's end.
        const seatWaiting = ps.members.some(
          (t) => (t.administrativeTier === 'provincial' || t.administrativeTier === 'capital') && !stations.has(t.id),
        );
        for (const t of ps.members) {
          if (t.id === ps.seed.id || !isLineEnd(t) || inPiece.has(t.id)) continue;
          if (seatWaiting && t.population < RAIL_NETWORK_RULES.minLineEndPopulation) continue;
          let near = pool[0]!;
          for (const s of pool) if (dist(s, t) < dist(near, t)) near = s;
          const meters = RAIL_NETWORK_RULES.estimateDetour * dist(near, t);
          if (!room({ serves: [ps.seed.id] }, meters / 1000 / RAIL_NETWORK_RULES.estimateDetour)) continue;
          const onward = stations.has(near.id) ? railMetersFrom(near.id) : null;
          const tonnes = tonnesWith(t, (other) => (other === near.id ? meters : onward?.get(other) === undefined ? undefined : meters + onward.get(other)!));
          const seed = ps.seed;
          add({
            kind: 'main',
            tier: stations.has(seed.id) ? 1 : 0,
            serves: [seed.id],
            key: `${seed.id}>${t.id}`,
            est: lineScore(tonnes, meters / 1000),
            target: t,
            plan: () => {
              // A capital's lines radiate from it: while it has fewer than two tracks, its polity's
              // next line starts there or is not laid (no junction at a smaller town while the
              // capital is the end of a line).
              if (tracksAt(seed) < 2 && pool.length > 1) {
                const fromCapital = attachLine([seed], seed, t);
                return fromCapital;
              }
              // No doubling back: the line starts at a station from which the way from the capital
              // to the place is not much longer than the straight line between them.
              const fromSeed = stations.has(seed.id) ? railMetersFrom(seed.id) : null;
              const forward = pool.filter(
                (s) => s.id === seed.id || (fromSeed?.get(s.id) ?? Infinity) + dist(s, t) <= RAIL_NETWORK_RULES.maxBranchDetour * dist(seed, t),
              );
              return attachLine(forward, seed, t);
            },
          });
        }
      }
      // Joins between the networks of bordering polities.
      for (let i = 0; i < landSeeds.length; i++) {
        for (let j = i + 1; j < landSeeds.length; j++) {
          const p = landSeeds[i]!;
          const q = landSeeds[j]!;
          if (stations.has(p.seed.id) && stations.has(q.seed.id) && find(p.seed.id) === find(q.seed.id)) continue;
          if (!joinOpen(p, q)) continue;
          // Not straight past a third capital that has yet to be joined to either: the two are joined through it.
          const direct = dist(p.seed, q.seed);
          const between = landSeeds.some(
            (r) =>
              r !== p &&
              r !== q &&
              dist(p.seed, r.seed) + dist(r.seed, q.seed) <= RAIL_NETWORK_RULES.viaCapitalDetour * direct &&
              !(stations.has(r.seed.id) && stations.has(p.seed.id) && find(r.seed.id) === find(p.seed.id)) &&
              !(stations.has(r.seed.id) && stations.has(q.seed.id) && find(r.seed.id) === find(q.seed.id)) &&
              (joinOpen(p, r) || joinOpen(r, q)),
          );
          if (between) continue;
          const poolP = pieceOf(p.seed);
          const poolQ = pieceOf(q.seed);
          let best: { a: Settlement; b: Settlement; d: number } | null = null;
          for (const a of poolP) for (const b of poolQ) if (!best || dist(a, b) < best.d) best = { a, b, d: dist(a, b) };
          if (!best) continue;
          const meters = RAIL_NETWORK_RULES.estimateDetour * best.d;
          if (!room({ serves: [p.seed.id, q.seed.id] }, best.d / 1000)) continue;
          const fromA = stations.has(best.a.id) ? railMetersFrom(best.a.id) : new Map([[best.a.id, 0]]);
          const fromB = stations.has(best.b.id) ? railMetersFrom(best.b.id) : new Map([[best.b.id, 0]]);
          const inQ = new Set(poolQ.map((s) => s.id));
          let tonnes = 0;
          for (const s of poolP) {
            const toA = fromA.get(s.id);
            if (toA === undefined) continue;
            tonnes += tonnesWith(s, (other) => (inQ.has(other) && fromB.get(other) !== undefined ? toA + meters + fromB.get(other)! : undefined));
          }
          const { a, b } = best;
          add({
            kind: 'main',
            tier: stations.has(p.seed.id) && stations.has(q.seed.id) ? 1 : 0,
            serves: [p.seed.id, q.seed.id],
            key: `join ${p.seed.id}:${q.seed.id}:${poolP.length}:${poolQ.length}`,
            joinOf: `${p.seed.id}:${q.seed.id}`,
            est: lineScore(tonnes, meters / 1000),
            target: b,
            plan: () => {
              // New track from the other network's stations, nearest first, to any station of this one.
              // A capital with fewer than two tracks is where its polity's lines meet: the join
              // runs to the other network's capital first, and is drawn to this one's, unless
              // that makes it much the longer line.
              const sound = (path: number[] | null): path is number[] => !!path && !makesForbiddenJunction(path) && !seatPassedBy(path);
              for (const [from, to, start, capFrom, capTo] of [[poolP, poolQ, a, p.seed, q.seed]] as const) {
                const nearest = to.slice().sort((x, y) => dist(x, start) - dist(y, start) || x.id - y.id).slice(0, RAIL_NETWORK_RULES.maxJoinCandidates);
                const prefer = tracksAt(capFrom) < 2 ? capFrom : undefined;
                if (tracksAt(capTo) < 2 && nearest[0] !== capTo) {
                  const toCapital = attachLine(from, start, capTo, prefer);
                  if (sound(toCapital) && pathMeters(toCapital) <= RAIL_NETWORK_RULES.capitalJoinDetour * meters) return toCapital;
                }
                for (const t of nearest) {
                  const path = attachLine(from, start, t, prefer);
                  if (sound(path)) return path;
                }
              }
              return null;
            },
          });
        }
      }
      // Bulk exporters' own lines to the nearest port.
      for (const ex of stationable) {
        if (landComp[ex.cellId] !== land || !bulkIds.has(ex.id) || waterPortIds.has(ex.id) || stations.has(ex.id)) continue;
        // No line starts in a polity with no paved road.
        if (!((pavedKm.get(`${ex.polityId}:${land}`) ?? 0) > 0)) continue;
        let port: Settlement | null = null;
        let bestD: number = RAIL_NETWORK_RULES.maxBulkLineMeters;
        for (const p of ports) {
          if (landComp[p.cellId] !== land || stations.has(p.id)) continue;
          const d = dist(ex, p);
          if (d < bestD) {
            bestD = d;
            port = p;
          }
        }
        if (!port || !room({ serves: [] }, bestD / 1000)) continue;
        const meters = RAIL_NETWORK_RULES.estimateDetour * bestD;
        // Scored like any other line: by what would go by rail between its two stations.
        const to = port;
        const tonnes = tonnesWith(ex, (other) => (other === to.id ? meters : undefined));
        add({
          kind: 'bulk',
          tier: 1,
          serves: [],
          key: `bulk ${ex.id}`,
          est: lineScore(tonnes, meters / 1000),
          target: ex,
          plan: () => {
            const path = planLine(ex, to, { calls: false, emergency: false });
            clearAvoid();
            return path;
          },
        });
      }
      if (cands.length === 0) {
        // Nothing left that fits: a capital still waiting has no line it can have.
        if (waiting.length === 0) break;
        for (const ps of waiting) gaveUp.add(ps.seed.id);
        continue;
      }
      cands.sort((p, q) => q.est - p.est || (p.key < q.key ? -1 : p.key > q.key ? 1 : 0));
      const c = cands[0]!;
      attempts.set(c.key, railGraph.edges.size);
      const path = c.plan();
      if (!path || path.length < 2) {
        if (c.joinOf) joinTries.set(c.joinOf, (joinTries.get(c.joinOf) ?? 0) + 1);
        report.skipped.push({ targetId: c.target.id, why: 'no line within the rules', score: c.est });
        continue;
      }
      if (makesForbiddenJunction(path) || seatPassedBy(path)) {
        if (c.joinOf) joinTries.set(c.joinOf, (joinTries.get(c.joinOf) ?? 0) + 1);
        report.skipped.push({
          targetId: c.target.id,
          why: seatPassedBy(path) ? 'passes a seat without calling' : "would make a junction at a town while a capital beside it is the end of its line",
          score: c.est,
        });
        continue;
      }
      const a = assess(path);
      if (!(a.score > 0)) {
        report.skipped.push({ targetId: c.target.id, why: 'nothing to carry', score: a.score });
        continue;
      }
      if (!room(c, a.km)) {
        report.skipped.push({
          targetId: c.target.id,
          why: `over the landmass's share (${Math.round(a.km)} km; ${Math.round(capOf(land) - (usedOnLand.get(land) ?? 0))} km left)`,
          score: a.score,
        });
        continue;
      }
      lay(path, a, c.kind);
      if (c.kind === 'bulk') report.bulkStationIds.push(settlementByCell.get(path[0]!)!.id, settlementByCell.get(path[path.length - 1]!)!.id);
    }
  }

  // ---- Links between stations that are near each other but far apart by rail, ranked like any
  // other line: two stations nearer than gapCloseMeters whose journey by rail is more than
  // gapDetourRatio times the straight distance are joined by new track alone where the link scores
  // at least the floor, fits the cap, and is no roundabout itself.
  /** Cells no farther from `a` and `b` together than a line of the longest allowed detour could reach. */
  const gapCorridor = (a: Settlement, b: Settlement): Uint8Array => {
    const mask = new Uint8Array(mesh.cellCount);
    const reach = RAIL_NETWORK_RULES.maxGapLineDetour * dist(a, b);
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
  const gapTried = new Set<string>();
  for (let guard = 0; guard < 256; guard++) {
    const gaps: Array<{ a: Settlement; b: Settlement; d: number }> = [];
    const onRail = stationable.filter((s) => stations.has(s.id));
    for (const a of onRail) {
      let byRail: Map<number, number> | null = null;
      for (const b of onRail) {
        if (b.id <= a.id || landComp[b.cellId] !== landComp[a.cellId] || gapTried.has(`${a.id}:${b.id}`)) continue;
        if (find(a.id) !== find(b.id) || !mayTakeTrack(a) || !mayTakeTrack(b)) continue;
        const d = dist(a, b);
        if (d >= RAIL_NETWORK_RULES.gapCloseMeters) continue;
        byRail ??= railMetersFrom(a.id);
        if ((byRail.get(b.id) ?? Infinity) <= RAIL_NETWORK_RULES.gapDetourRatio * d) continue;
        gaps.push({ a, b, d });
      }
    }
    gaps.sort((p, q) => p.d - q.d || p.a.id - q.a.id || p.b.id - q.b.id);
    let laid = false;
    for (const { a, b, d } of gaps) {
      gapTried.add(`${a.id}:${b.id}`);
      const corridor = gapCorridor(a, b);
      let path: number[] | null = null;
      for (const startCos of STATION_START_COS_TIERS) {
        railGraph.startCos = startCos;
        // New track only, between the two stations, along the track already at each.
        const direct = routeLeg(a.cellId, -1, false, { goals: new Map([[b.cellId, 0]]), corridor });
        path = direct ? planLine(a, b, { calls: true, emergency: false }, direct) : null;
        clearAvoid();
        if (path) break;
      }
      railGraph.startCos = STATION_START_COS_TIERS[0];
      const gap = { aId: a.id, bId: b.id, straightKm: d / 1000, railKm: (railMetersFrom(a.id).get(b.id) ?? Infinity) / 1000 };
      if (!path || path.length < 2) {
        report.gapsLeft.push({ ...gap, why: 'no line within the rules', score: 0 });
        continue;
      }
      let ridesTrack = false;
      for (let i = 0; i + 1 < path.length && !ridesTrack; i++) ridesTrack = railGraph.edges.has(edgeKey(path[i]!, path[i + 1]!));
      if (ridesTrack || pathMeters(path) > RAIL_NETWORK_RULES.maxGapLineDetour * d) {
        report.gapsLeft.push({ ...gap, why: 'the link would be a roundabout itself', score: 0 });
        continue;
      }
      if (makesForbiddenJunction(path) || seatPassedBy(path)) {
        report.gapsLeft.push({ ...gap, why: 'no line within the rules', score: 0 });
        continue;
      }
      const assessed = assess(path);
      if (assessed.score < RAIL_NETWORK_RULES.linkScoreFloor) {
        report.gapsLeft.push({ ...gap, why: 'too little to carry', score: assessed.score });
        continue;
      }
      if (!fits(landComp[a.cellId]!, assessed.km)) {
        report.gapsLeft.push({ ...gap, why: "over the landmass's share", score: assessed.score });
        continue;
      }
      lay(path, assessed, 'link');
      laid = true;
      break;
    }
    if (!laid) break;
  }

  // ---- What each stretch carries: of every demand pair between two stations, the share that
  // rail's cost against what the pair pays today wins (`shareByRail`), over the shortest way by rail.
  const chainTraffic = new Map<string, TrafficByClass>();
  {
    const links = railLinks();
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
          const t = chainTraffic.get(key) ?? chainTraffic.set(key, { market: 0, goods: 0, state: 0 }).get(key)!;
          t[p.cls] += byRail;
          at = before;
        }
      }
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
