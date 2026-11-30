import {
  BIOMES,
  DEFAULT_TRAVEL_SPEEDS_KMH,
  type RailService,
  type Route,
  type Settlement,
  type TransportTechParams,
  type WorldState,
} from '@fantasy-maps/core';
import { haversineMeters, lonLatToMercatorNormalized, mercatorNormalizedToLonLat } from './det-geo.js';
import { detAcos, detAtan2, detCos, detSin } from './det-math.js';
import { MinHeap } from './min-heap.js';
import { deriveRailServices, THROUGH_RUNNING_MAX_TURN_DEG } from './rail-services.js';
import { withServiceLevels } from './rail-service-levels.js';
import { junctionTriangleChords } from './rail-triangles.js';
import { BULK_EXPORT_GOODS, bulkExporterIds } from './bulk-exporters.js';
import { MODE_COST_PER_TONNE_KM, type TrafficByClass } from './economy-trade.js';
import { scaleTraffic } from './land-routes.js';
import {
  buildRailEconomy,
  lineScore,
  pavedKmByPolityLand,
  RAIL_ECONOMICS,
  railJourneyCost,
  railShare,
  shareByRail,
  stage1GradePenalty,
  terrainCostFactor,
  tunnelCapMeters,
  tunnelCostFactor,
} from './rail-economics.js';
import { collectSettlementHinterland, computeDryLandComponents, riverThresholdFor } from './road-graph.js';
import { groundProfileOfPiece, type GroundProfile } from './rail-ground.js';
import { layStretch, type LaidStretch, type LayRules } from './rail-lay.js';
import { createDrawnReadings, drawnBadEnds, drawnCapitalsApart, drawnCrowded, drawnFarRoundPairs, drawnIdleRailStretches, drawnStopShortEnds, type FarRoundLimits } from './rail-drawn-journeys.js';
import { groundElevationAt } from './terrain-ground.js';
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
  /**
   * A line may bridge water where the straight span between the land either side crosses at most
   * this much of it, km (owner, 2026-11-19: a short bridge over a bay's corner, not a climb over
   * the hills behind it). The longest railway bridges of the age were about 3 km (Tay, 1878); the
   * owner keeps it there (2026-11-27).
   */
  bridgeMaxWaterKm: 3,
  /** A kilometre of bridge costs this many kilometres of level line. */
  bridgeCostFactor: 4,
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
/** Most a line may turn carrying straight on from another track at a station. */
const LINE_CARRY_ON_DEG = 45;
const COS_LINE_CARRY_ON = detCos(LINE_CARRY_ON_DEG * DEG_TO_RAD);
/** How much longer than the branch it replaces a branch laid again may be (see the jogging branches). */
const BRANCH_REATTACH_SHARE = 2;
/** Most a seat's rail journey to its capital over its own country's stations may be, times the straight line (see the home lines). */
const HOME_DETOUR = 1.5;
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

/** The edge between two cells as one number, whichever way round they are given (cell ids are far below 2^26). */
function edgeKey(u: number, v: number): number {
  return u < v ? u * 0x4000000 + v : v * 0x4000000 + u;
}

function unitVec(dx: number, dy: number): [number, number] {
  const len = Math.hypot(dx, dy);
  return len > 1e-12 ? [dx / len, dy / len] : [1, 0];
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
  let dry = false;
  if (deepDry[hintCell] === 1) {
    const cStart = mercPointDryCell(state, ax, ay, hintCell);
    if (cStart >= 0 && deepDry[cStart] === 1) {
      const cEnd = mercPointDryCell(state, bx, by, cStart);
      if (cEnd >= 0 && areCellsEqualOrNeighbors(state, cStart, cEnd)) dry = true;
    }
  }
  if (!dry) {
    let hint = hintCell;
    for (let s = 0; s <= samples; s++) {
      const t = s / samples;
      const [lon, lat] = mercatorNormalizedToLonLat(ax + (bx - ax) * t, ay + (by - ay) * t);
      hint = findNearestCell(state.mesh, Math.fround(lon), Math.fround(lat), hint);
      if (!isDryLandCell(state, hint)) return false;
    }
  }
  return segmentKeepsToGround(ax, ay, bx, by, state);
}

/**
 * Earthworks: a cutting or embankment evens track out over ground this far above or below it, m
 * (deep cuttings and high embankments of the age ran to about this).
 */
const EARTHWORKS_METERS = 30;

/** How the ground along a piece of line is read: the earthworks allowance and the grade a tunnel is driven at. */
export const GROUND_PROFILE_OPTS = {
  earthworksMeters: EARTHWORKS_METERS,
  tunnelGrade: RAIL_ECONOMICS.tunnelGradeShare * RAILWAY_ENGINEERING_RULES.rulingGradient,
};

/** Ground profiles of the straight pieces between two cell centres, by `from * cellCount + to`, kept for one planning. */
type PairProfiles = Map<number, GroundProfile>;

/**
 * Results kept from one plan of the network to the next (the network is planned several times over,
 * see generateEngineeredRailRoutes). Everything here is a function of the world and of what its key
 * holds alone, so a later plan reads what an earlier one worked out and lays the same network.
 */
interface RailPlanMemo {
  /** clearanceOf, by settlement id. */
  clearance: Map<number, number[]>;
  /** straightGroundCost, by `a * cellCount + b`. */
  straightCost: Map<number, number>;
  /** rasterLine, by `a * cellCount + b`. */
  raster: Map<number, number[] | null>;
  /** layStretch, by its arguments. */
  laid: Map<string, LaidStretch>;
  /** routeLine's ellipse of cells between two places, by `a>b` (settlement ids). */
  ellipse: Map<string, Uint8Array>;
  /** gapCorridor, by `a>b` (settlement ids). */
  corridor: Map<string, Uint8Array>;
  /** searchLeg, by what the search was asked; each entry holds for the track and ground it read (see LegMemoEntry). */
  legs: Map<string, LegMemoEntry[]>;
  /** How many plans have been made with this memo. */
  round: number;
  /** buildRailEconomy for the world and the routes rail is planned over. */
  economy?: ReturnType<typeof buildRailEconomy>;
  /** Hours between every two settlements by road and water, before any rail (the planner's H as first worked out). */
  roadHours?: Float64Array;
  /**
   * The turn (radians) from each half-edge onto each half-edge out of the cell it ends at, as the
   * leg search reads it: `turnOf[turnBase[he] + k]` for the k-th half-edge out of that cell (NaN: not
   * yet worked out). The same in every plan.
   */
  turnBase?: Uint32Array;
  turnOf?: Float64Array;
  /** Metres between the two cell centres of each half-edge (NaN: not yet worked out). The same in every plan. */
  stepMeters?: Float64Array;
  /** Metres between two settlements: `distOf[id]` is the settlement of that id, `distRows[id]` its row by the other id (NaN where not yet worked out). */
  distOf?: Array<Settlement | undefined>;
  distRows?: Array<Float64Array | undefined>;
  /** The cells within two cells of a cell (`ringOf`), by cell. The same in every plan. */
  rings?: Map<number, number[]>;
  /**
   * What each line taken into the hours between settlements changed there, in the order the last plan
   * took them: the line (its stops and the hours of its legs) and each cell of the hours it lowered,
   * with the new value. The same line after the same lines before it changes the same cells.
   */
  taken?: Array<{ stops: number[]; hours: number[]; cells: Int32Array; values: Float64Array }>;
  /**
   * Set by a caller that plans several times: a plan then leaves the world's rail services unset and
   * puts how to work them out in `servicesAsked`, for the caller to run after its last plan.
   */
  servicesOnAsk?: boolean;
  servicesAsked?: () => RailService[];
  /** Where track through each cell runs: Mercator x and y, and lon and lat (a settlement's place in its cell, else the cell's centre). */
  nodes?: { nx: Float64Array; ny: Float64Array; lon: Float64Array; lat: Float64Array };
  /** The corridors kept in `corridor`, and each ellipse of `ellipse` cut down to one of them (by ellipse, then corridor). */
  keptCorridors?: WeakSet<Uint8Array>;
  bandsWithin?: WeakMap<Uint8Array, WeakMap<Uint8Array, Uint8Array>>;
  /** What the plans have read of each step on the ground (see HalfEdgeGround). */
  ground?: HalfEdgeGround;
}

/**
 * A leg search kept from an earlier plan. A search reads the track, the barred steps and its band
 * only at the cells it looks at, and other track only for crossings in the squares of the track
 * grid it checks. `sigA`/`sigB` sum up everything it read there, so the same search asked again
 * finds the same leg wherever those cells and squares hold what they held.
 */
interface LegMemoEntry {
  cells: Int32Array;
  buckets: Int32Array;
  sigA: number;
  sigB: number;
  out: number[] | null;
  stats: string;
  round: number;
}

function createRailPlanMemo(): RailPlanMemo {
  return { clearance: new Map(), straightCost: new Map(), raster: new Map(), laid: new Map(), ellipse: new Map(), corridor: new Map(), legs: new Map(), round: 0 };
}

/**
 * Most searches kept for one question (the newest are tried first). Within one plan the same question
 * is asked again each time track is laid near it, and the next plan asks them all again in the same
 * order: with only a handful kept, a plan's early answers were gone before the next plan wanted them.
 */
const LEG_MEMO_PER_KEY = 400;

function mixBits(a: number, b: number): number {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul((b + 0x7f4a7c15) | 0, 0xc2b2ae35);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  h = Math.imul(h, 0x297a2d39);
  h ^= h >>> 15;
  return h | 0;
}
const floatBitsF64 = new Float64Array(1);
const floatBitsI32 = new Int32Array(floatBitsF64.buffer);
function mixFloat(h: number, x: number): number {
  floatBitsF64[0] = x;
  return mixBits(mixBits(h, floatBitsI32[0]!), floatBitsI32[1]!);
}

function groundProfileOfCellPair(state: WorldState, cache: PairProfiles, from: number, to: number): GroundProfile {
  const { mesh } = state;
  const key = from * mesh.cellCount + to;
  let p = cache.get(key);
  if (p === undefined) {
    p = groundProfileOfPiece(state, mesh.cellLon[from]!, mesh.cellLat[from]!, mesh.cellLon[to]!, mesh.cellLat[to]!, GROUND_PROFILE_OPTS);
    cache.set(key, p);
  }
  return p;
}

/**
 * Whether a drawn piece keeps to the ground between its ends: nowhere along it does the ground (the
 * relief the map shows) rise more than EARTHWORKS_METERS above both ends, or fall that far below
 * both. A curve that cut a corner over a hill the planned cells go round would climb it unplanned
 * (owner, 2026-11-20: Tiao–Aniquet's drawn line ran 604 m to 856 m and back within one cell).
 */
function segmentKeepsToGround(ax: number, ay: number, bx: number, by: number, state: WorldState): boolean {
  const [lon0, lat0] = mercatorNormalizedToLonLat(ax, ay);
  const [lon1, lat1] = mercatorNormalizedToLonLat(bx, by);
  const h0 = Math.max(0, groundElevationAt(state, lon0, lat0));
  const h1 = Math.max(0, groundElevationAt(state, lon1, lat1));
  const hi = Math.max(h0, h1) + EARTHWORKS_METERS;
  const lo = Math.min(h0, h1) - EARTHWORKS_METERS;
  const runAll = haversineMeters(lon0, lat0, lon1, lat1, state.meta.planetRadiusMeters);
  const steps = Math.max(2, Math.ceil(runAll / 1000));
  const h: number[] = [h0];
  for (let s = 1; s < steps; s++) {
    const t = s / steps;
    const [lon, lat] = mercatorNormalizedToLonLat(ax + (bx - ax) * t, ay + (by - ay) * t);
    const hs = Math.max(0, groundElevationAt(state, lon, lat));
    if (hs > hi || hs < lo) return false;
    h.push(hs);
  }
  h.push(h1);
  // Nor may it climb faster than track can: a straighter piece covers the plan's climb in less
  // distance (owner, 2026-11-20: grades are what the map shows).
  for (let i = 0; i < steps; i++) {
    for (let j = i + 1; j <= steps; j++) {
      const run = (runAll * (j - i)) / steps;
      if (run < 2000 && !(i === 0 && j === steps)) continue;
      if (Math.max(0, Math.abs(h[j]! - h[i]!) - 2 * EARTHWORKS_METERS) / Math.max(1, run) > RAILWAY_ENGINEERING_RULES.rulingGradient) return false;
    }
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

export interface HalfEdgeMetrics {
  origin: Int32Array;
  /**
   * Filled for a half-edge the first time `ensure` is asked for it (profiling every step of the world
   * on the ground up front costs more than the whole plan): read the other arrays only after `ensure`.
   */
  validDry: Uint8Array;
  /** Fills the half-edge's metrics if not yet done and returns its `validDry` code (0 = not buildable). */
  ensure: (he: number) => number;
  /** Called once for each buildable half-edge as it is filled (the planner's tunnel rules hang off it). */
  onFill: ((he: number) => void) | null;
  distMeters: Float32Array;
  staticMultiplier: Float32Array;
  /** The steepest sustained grade of the ground along the step (see `groundProfileOfPiece`). */
  rawSlope: Float32Array;
  /** 1 where the ground's sustained grade along the step is over the ruling gradient: buildable only as tunnel. */
  steep: Uint8Array;
  /** Metres of rise and fall of the ground along the straight piece between the two cell centres. */
  climbMeters: Float32Array;
  /** Highest ground along the step. */
  highestMeters: Float32Array;
  /** Metres of the step where the ground stands above what the approaches reach at the tunnel grade. */
  tunnelMeters: Float32Array;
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

/** No track is laid where the ground along a step rises above this, m. */
export const RAIL_HEIGHT_CUTOFF_METERS = 2800;

/** How much dearer track is where the highest ground along a step stands this high (tiers 500 / 1,150 / 1,650 / 2,200 m). */
export function elevationPenaltyOf(rawElev: number): number {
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
  return elevPenalty;
}

/**
 * The fixed multiplier of a step from cell `u` to cell `v`: the elevation penalty, alpine ground at
 * either end, a valley or a river crossing at `v`, and the border factor. With `u === v` it is the
 * multiplier of ground in that one cell.
 */
export function stepStaticMultiplier(state: WorldState, u: number, v: number, riverThreshold: number, elevPenalty: number): number {
  const { cells } = state;
  const alpineBiomeIdx = BIOMES.indexOf('alpine');
  const alpinePenalty =
    cells.biomeId[u] === alpineBiomeIdx || cells.biomeId[v] === alpineBiomeIdx ? 4.2 : 1.0;
  const valleyBonus =
    cells.runoffFlux[v]! > 3.0 && cells.runoffFlux[v]! <= riverThreshold ? 0.76 : 1.0;
  const bridgePenalty = cells.runoffFlux[v]! > riverThreshold ? 2.15 : 1.0;

  return (
    elevPenalty *
    alpinePenalty *
    valleyBonus *
    bridgePenalty *
    RAILWAY_ENGINEERING_RULES.politicalBorderPenalty
  );
}

/**
 * Ground profile of the way a line crosses from cell `u` into cell `v`, kept for the world (the ground
 * never changes while rail is planned). The line is laid freely through the cells (rail-lay.ts), so a
 * step is priced on the best way across the cells' shared edge: the straight piece between the centres,
 * or a piece from `u`'s centre to a point on the edge and on to `v`'s centre, whichever is cheapest on
 * the ground. A hill standing on the line between the centres does not make the step steep when the
 * line can pass beside it inside the same two cells.
 */
const halfEdgeProfiles = new WeakMap<WorldState, Map<number, GroundProfile>>();

/** Drops the ground profiles kept for `state`: its cells have moved (see `forgetGround`). */
export function forgetRailGround(state: WorldState): void {
  halfEdgeProfiles.delete(state);
}
/**
 * The planner's price on the ground of the line through `pts` (lon, lat pairs), metres of level line:
 * the line cut into pieces about `pieceMeters` long, each priced as straightening prices a piece
 * (length with the high-ground and grade penalties, and its climb; Infinity where a piece is too steep
 * to climb in the open). How "no dearer on the ground" is read (owner ruling 2026-11-20).
 */
export function railGroundCostOfLine(state: WorldState, pts: ArrayLike<number>, pieceMeters = 10_000): number {
  const R = state.meta.planetRadiusMeters;
  const n = pts.length / 2;
  const along = [0];
  for (let k = 1; k < n; k++) along.push(along[k - 1]! + haversineMeters(pts[2 * k - 2]!, pts[2 * k - 1]!, pts[2 * k]!, pts[2 * k + 1]!, R));
  const total = along[n - 1]!;
  const at = (d: number): [number, number] => {
    let k = 1;
    while (k < n - 1 && along[k]! < d) k++;
    const t = along[k]! > along[k - 1]! ? (d - along[k - 1]!) / (along[k]! - along[k - 1]!) : 0;
    return [pts[2 * k - 2]! + (pts[2 * k]! - pts[2 * k - 2]!) * t, pts[2 * k - 1]! + (pts[2 * k + 1]! - pts[2 * k - 1]!) * t];
  };
  const pieces = Math.max(1, Math.round(total / pieceMeters));
  let cost = 0;
  let prev = at(0);
  for (let i = 1; i <= pieces; i++) {
    const next = at((total * i) / pieces);
    const p = groundProfileOfPiece(state, prev[0], prev[1], next[0], next[1], GROUND_PROFILE_OPTS);
    if (p.sustainedGrade > RAILWAY_ENGINEERING_RULES.rulingGradient) return Infinity;
    cost +=
      p.lengthMeters * elevationPenaltyOf(p.highestMeters) * stage1GradePenalty(p.sustainedGrade, RAILWAY_ENGINEERING_RULES.steepGradeOnset) +
      p.climbMeters * RAILWAY_ENGINEERING_RULES.climbCostMetersPerMeter;
    prev = next;
  }
  return cost;
}

/** Points along the shared edge a step may cross at, as shares of the edge (the laying search's own points include them). */
const STEP_CROSSINGS = [0.22, 0.5, 0.78];
function stepRank(p: GroundProfile): number {
  const steep = p.sustainedGrade > RAILWAY_ENGINEERING_RULES.rulingGradient;
  const open = p.lengthMeters * elevationPenaltyOf(p.highestMeters) * stage1GradePenalty(Math.min(p.sustainedGrade, RAILWAY_ENGINEERING_RULES.rulingGradient), RAILWAY_ENGINEERING_RULES.steepGradeOnset) + p.climbMeters * RAILWAY_ENGINEERING_RULES.climbCostMetersPerMeter;
  return steep ? 1e15 + p.tunnelMeters * 1e6 + open : open;
}
function halfEdgeProfile(state: WorldState, _he: number, cu: number, cv: number): GroundProfile {
  let m = halfEdgeProfiles.get(state);
  if (!m) halfEdgeProfiles.set(state, (m = new Map()));
  // The same either way along the step: kept once per pair of cells, read from the lower cell.
  const u = Math.min(cu, cv);
  const v = Math.max(cu, cv);
  const key = u * state.mesh.cellCount + v;
  let p = m.get(key);
  if (p === undefined) {
    const { mesh } = state;
    const lu = mesh.cellLon[u]!;
    const au = mesh.cellLat[u]!;
    const lv = mesh.cellLon[v]!;
    const av = mesh.cellLat[v]!;
    p = groundProfileOfPiece(state, lu, au, lv, av, GROUND_PROFILE_OPTS);
    const rise = Math.abs(groundElevationAt(state, lv, av) - groundElevationAt(state, lu, au));
    const edge = p.sustainedGrade > RAILWAY_ENGINEERING_RULES.steepGradeOnset || p.climbMeters > 1.5 * rise + 2 * EARTHWORKS_METERS ? getSharedVoronoiEdge(mesh, u, v) : null;
    if (edge) {
      let best = stepRank(p);
      for (const t of STEP_CROSSINGS) {
        const gx = edge.v0[0] + (edge.v1[0] - edge.v0[0]) * t;
        const gy = edge.v0[1] + (edge.v1[1] - edge.v0[1]) * t;
        const a = groundProfileOfPiece(state, lu, au, gx, gy, GROUND_PROFILE_OPTS);
        const b = groundProfileOfPiece(state, gx, gy, lv, av, GROUND_PROFILE_OPTS);
        // A tunnel at the crossing is one tunnel through both halves.
        const both: GroundProfile = {
          lengthMeters: a.lengthMeters + b.lengthMeters,
          climbMeters: a.climbMeters + b.climbMeters,
          sustainedGrade: Math.max(a.sustainedGrade, b.sustainedGrade),
          highestMeters: Math.max(a.highestMeters, b.highestMeters),
          tunnelMeters: a.tunnelMeters + b.tunnelMeters,
        };
        const r = stepRank(both);
        if (r < best) (best = r), (p = both);
      }
    }
    m.set(key, p);
  }
  return p;
}

/**
 * What `HalfEdgeMetrics.ensure` reads of each step on the ground, kept from one plan to the next (the
 * world and the river threshold are the same in every plan; only the barred steps differ).
 */
interface HalfEdgeGround {
  /** 0 not yet read; 1 no step can be built (water, no shared edge, ice); 2 read, but too high; 3 read in full. */
  stage: Uint8Array;
  validDry: Uint8Array;
  distMeters: Float32Array;
  staticMultiplier: Float32Array;
  rawSlope: Float32Array;
  steep: Uint8Array;
  climbMeters: Float32Array;
  highestMeters: Float32Array;
  tunnelMeters: Float32Array;
}

function createHalfEdgeGround(total: number): HalfEdgeGround {
  return {
    stage: new Uint8Array(total),
    validDry: new Uint8Array(total),
    distMeters: new Float32Array(total),
    staticMultiplier: new Float32Array(total),
    rawSlope: new Float32Array(total),
    steep: new Uint8Array(total),
    climbMeters: new Float32Array(total),
    highestMeters: new Float32Array(total),
    tunnelMeters: new Float32Array(total),
  };
}

function precomputeHalfEdgeMetrics(state: WorldState, riverThreshold: number, barred: ReadonlySet<number> = new Set(), kept?: HalfEdgeGround): HalfEdgeMetrics {
  const { meta, mesh, cells } = state;
  const total = mesh.cellNeighborIds.length;
  const origin = new Int32Array(total);
  const validDry = new Uint8Array(total);
  const distMeters = new Float32Array(total);
  const staticMultiplier = new Float32Array(total);
  const rawSlope = new Float32Array(total);
  const steep = new Uint8Array(total);
  const climbMeters = new Float32Array(total);
  const highestMeters = new Float32Array(total);
  const tunnelMeters = new Float32Array(total);
  const iceBiomeIdx = BIOMES.indexOf('ice');

  const filled = new Uint8Array(total);
  for (let u = 0; u < mesh.cellCount; u++) {
    for (let he = mesh.cellNeighborOffsets[u]!; he < mesh.cellNeighborOffsets[u + 1]!; he++) origin[he] = u;
  }
  const metrics: HalfEdgeMetrics = { origin, validDry, distMeters, staticMultiplier, rawSlope, steep, climbMeters, highestMeters, tunnelMeters, ensure: () => 0, onFill: null };
  metrics.ensure = (he: number): number => {
    if (filled[he] === 1) return validDry[he]!;
    filled[he] = 1;
    // What an earlier plan read of this step on the ground, where one did: the same but for the barred steps.
    const known = kept ? kept.stage[he]! : 0;
    if (known !== 0) {
      if (known === 1) return 0;
      if (barred.has(he)) return 0;
      rawSlope[he] = kept!.rawSlope[he]!;
      climbMeters[he] = kept!.climbMeters[he]!;
      highestMeters[he] = kept!.highestMeters[he]!;
      tunnelMeters[he] = kept!.tunnelMeters[he]!;
      if (known === 2) return 0;
      validDry[he] = kept!.validDry[he]!;
      distMeters[he] = kept!.distMeters[he]!;
      steep[he] = kept!.steep[he]!;
      staticMultiplier[he] = kept!.staticMultiplier[he]!;
      metrics.onFill?.(he);
      return validDry[he]!;
    }
    const u = origin[he]!;
    const v = mesh.cellNeighborIds[he]!;
    if (!isDryLandCell(state, u) || !isDryLandCell(state, v) || !getSharedVoronoiEdge(mesh, u, v)) {
      if (kept) kept.stage[he] = 1;
      return 0;
    }
    // A step the drawn line could not keep within the ruling grade on the ground (see generateEngineeredRailRoutes).
    if (barred.has(he)) return 0;
    if (cells.biomeId[u] === iceBiomeIdx || cells.biomeId[v] === iceBiomeIdx) {
      if (kept) kept.stage[he] = 1;
      return 0;
    }
    const p: GroundProfile = halfEdgeProfile(state, he, u, v);
    rawSlope[he] = p.sustainedGrade;
    climbMeters[he] = p.climbMeters;
    highestMeters[he] = p.highestMeters;
    tunnelMeters[he] = p.tunnelMeters;
    if (kept) {
      kept.rawSlope[he] = rawSlope[he]!;
      kept.climbMeters[he] = climbMeters[he]!;
      kept.highestMeters[he] = highestMeters[he]!;
      kept.tunnelMeters[he] = tunnelMeters[he]!;
    }
    const rawElev = p.highestMeters;
    if (rawElev > RAIL_HEIGHT_CUTOFF_METERS) {
      if (kept) kept.stage[he] = 2;
      return 0;
    }
    // 1 = standard civil pass/base-tunnel envelope (<= 2200m); 2 = emergency continental-divide saddle only
    validDry[he] = rawElev <= RAILWAY_ENGINEERING_RULES.maxBaseTunnelElevMeters ? 1 : 2;
    const dist = haversineMeters(mesh.cellLon[u]!, mesh.cellLat[u]!, mesh.cellLon[v]!, mesh.cellLat[v]!, meta.planetRadiusMeters);
    // The step is as long as the way it crosses (never shorter than the straight piece).
    distMeters[he] = Math.max(dist, p.lengthMeters);
    if (p.sustainedGrade > RAILWAY_ENGINEERING_RULES.rulingGradient) steep[he] = 1;
    staticMultiplier[he] = stepStaticMultiplier(state, u, v, riverThreshold, elevationPenaltyOf(rawElev));
    if (kept) {
      kept.validDry[he] = validDry[he]!;
      kept.distMeters[he] = distMeters[he]!;
      kept.steep[he] = steep[he]!;
      kept.staticMultiplier[he] = staticMultiplier[he]!;
      kept.stage[he] = 3;
    }
    metrics.onFill?.(he);
    return validDry[he]!;
  };
  return metrics;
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
  readonly edges = new Set<number>();
  readonly nodes = new Set<number>();
  readonly nearRailCell: Uint8Array;
  readonly railRingDist: Uint8Array;
  readonly nearRailNodeCount: Uint8Array;
  /** 1 for every mesh half-edge (u → v) whose edge {u, v} is in `edges`. */
  readonly builtHalfEdge: Uint8Array;
  readonly segments: RailSegmentMerc[] = [];
  /** 1 within two cells of a station or a search's end station: lines converge there, so no parallel-corridor penalty. */
  readonly stationRing: Uint8Array;
  /** 1 once the cells round a cell have had their `railRingDist` brought down to 2 (see `addPath`). */
  private readonly ringSpread: Uint8Array;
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
  /** The segments in each square of the track grid (a square is given its list when its first segment comes). */
  private readonly segBuckets: Array<number[] | undefined>;
  private readonly minNx: number;
  private readonly minNy: number;
  private readonly invSpanNx: number;
  private readonly invSpanNy: number;
  private segSeenTick = new Int32Array(256);
  private checkTick = 0;
  /** For each half-edge asked about, `2 * (segments then + 1) + (1 if it crossed)`: good until more track is laid. */
  private crossKnown: Int32Array | null = null;
  /** For each square of the track grid, a sum over the segments it holds (whatever their order). */
  readonly bucketSig = new Int32Array(RAIL_GRID_SIZE * RAIL_GRID_SIZE);
  /** While set, every square `wouldCrossExisting` reads is added to it (once). */
  bucketsRead: number[] | null = null;
  private readonly bucketReadStamp = new Uint32Array(RAIL_GRID_SIZE * RAIL_GRID_SIZE);
  private bucketReadGen = 0;

  /** Starts recording the squares `wouldCrossExisting` reads into `into` (null stops it). */
  recordBuckets(into: number[] | null): void {
    this.bucketsRead = into;
    if (!into) return;
    this.bucketReadGen++;
    if (this.bucketReadGen === 0xffffffff) {
      this.bucketReadStamp.fill(0);
      this.bucketReadGen = 1;
    }
  }

  constructor(
    private readonly state: WorldState,
    readonly nodeNx: Float64Array,
    readonly nodeNy: Float64Array,
    private readonly capitalCells: ReadonlySet<number>,
    /** `ringOf` by cell, shared by the graphs of one planning (the mesh is the same for them all); the lists are only read. */
    private readonly ringCache: Map<number, number[]> = new Map(),
  ) {
    this.nearRailCell = new Uint8Array(state.mesh.cellCount);
    this.railRingDist = new Uint8Array(state.mesh.cellCount).fill(255);
    this.nearRailNodeCount = new Uint8Array(state.mesh.cellCount);
    this.builtHalfEdge = new Uint8Array(state.mesh.cellNeighborIds.length);
    this.stationRing = new Uint8Array(state.mesh.cellCount);
    this.ringSpread = new Uint8Array(state.mesh.cellCount);
    this.segBuckets = new Array<number[] | undefined>(RAIL_GRID_SIZE * RAIL_GRID_SIZE).fill(undefined);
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
      // A cell already on track marked everything round it when it was first laid.
      if (!isNewNode) continue;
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
        // The cells round `nb` are marked the first time it stands next to track (the marks only go down).
        if (this.ringSpread[nb] === 1) continue;
        this.ringSpread[nb] = 1;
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
          const bucket = this.segBuckets[rowOffset + bxCell];
          if (bucket) bucket.push(segIdx);
          else this.segBuckets[rowOffset + bxCell] = [segIdx];
          this.bucketSig[rowOffset + bxCell] = (this.bucketSig[rowOffset + bxCell]! + mixBits(u < v ? u : v, u < v ? v : u)) | 0;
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
    const kept = this.ringCache.get(cell);
    if (kept) return kept;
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
    this.ringCache.set(cell, out);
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
    const read = this.bucketsRead;
    const known = (this.crossKnown ??= new Int32Array(this.builtHalfEdge.length));
    const stampNow = (this.segments.length + 1) << 1;
    const had = known[he]!;
    const isKnown = had >> 1 === stampNow >> 1;
    if (!read && isKnown) return (had & 1) === 1;
    const ax = this.nodeNx[u]!;
    const ay = this.nodeNy[u]!;
    const bx = this.nodeNx[v]!;
    const by = this.nodeNy[v]!;
    const x0 = this.bucketX(ax < bx ? ax : bx);
    const x1 = this.bucketX(ax > bx ? ax : bx);
    const y0 = this.bucketY(ay < by ? ay : by);
    const y1 = this.bucketY(ay > by ? ay : by);
    if (read) {
      const gen = this.bucketReadGen;
      for (let byCell = y0; byCell <= y1; byCell++) {
        for (let bxCell = x0; bxCell <= x1; bxCell++) {
          const b = byCell * RAIL_GRID_SIZE + bxCell;
          if (this.bucketReadStamp[b] !== gen) {
            this.bucketReadStamp[b] = gen;
            read.push(b);
          }
        }
      }
      if (isKnown) return (had & 1) === 1;
    }
    const tick = ++this.checkTick;
    for (let byCell = y0; byCell <= y1; byCell++) {
      const rowOffset = byCell * RAIL_GRID_SIZE;
      for (let bxCell = x0; bxCell <= x1; bxCell++) {
        const bucket = this.segBuckets[rowOffset + bxCell];
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const segIdx = bucket[i]!;
          if (this.segSeenTick[segIdx] === tick) continue;
          this.segSeenTick[segIdx] = tick;
          const seg = this.segments[segIdx]!;
          if (seg.u === u || seg.u === v || seg.v === u || seg.v === v) continue;
          if (segmentsProperlyCross2D(ax, ay, bx, by, seg.ax, seg.ay, seg.bx, seg.by)) {
            known[he] = stampNow | 1;
            return true;
          }
        }
      }
    }
    known[he] = stampNow;
    return false;
  }

  dirFrom(station: number, nb: number): [number, number] {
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
  const { origin, distMeters, staticMultiplier, rawSlope } = heMetrics;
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
    const gradePenalty = stage1GradePenalty(compSlope, RAILWAY_ENGINEERING_RULES.steepGradeOnset);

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
      (tunnelled ? tunnel.grade * distMeters[he]! : heMetrics.climbMeters[he]!) *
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
    const vd = heMetrics.ensure(he);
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
      const vdOut = heMetrics.ensure(heOut);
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
  /**
   * A line also calls at a major place (a capital, or a provincial seat or port town of
   * majorPopulation) within this many km of it: such a place sends four times the traffic of the
   * smallest calling town or more, and a railway turns aside for it (Thal, 38 km off the coast line,
   * owner review 2026-11-19).
   */
  majorCallKm: 60,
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
  /** Villages a last-resort join of bordering capitals may pass without calling, and tries of each kind (see routeLine). */
  lastResortPassTries: 3,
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
  /** Within this, km, of a station the track is at most densityLimit times what the stations there need (rail-shapes measure). */
  densityKm: 80,
  densityLimit: 1.5,
  /** A line may not end heading within this many degrees of a station under farKm ahead that is farDetour times that by rail. */
  stopShortConeDeg: 30,
  /**
   * The same check on the drawn network, where a flagged end gets a second try run on to the
   * station it points at: within this many degrees (the end the owner rejected in round 5, Suvara,
   * points 38° off Ornaia; rail-shapes stopShortConeDeg).
   */
  drawnStopShortConeDeg: 40,
  /** Candidate lines join line ends no farther apart than this, km. */
  maxLineKm: 400,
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

/** `home`: a line joining a seat to its capital at home (see the home lines in planEngineeredRailRoutes). */
/** `late`: a line laid in the major places' second pass (rings left out of the detour limits). */
export type RailLineKind = 'bulk' | 'main' | 'link' | 'home' | 'late';

/** What the last rail plan for a world built and what it left out, for reports and tests. */
export interface RailPlanReport {
  /** The rail a landmass is to have, km, by landmass: its share of the paved road there. */
  capKm: Record<string, number>;
  /** Rail laid on each landmass, km, by the same key. */
  chargedKm: Record<string, number>;
  /** The mature plan's lines in the order they were planned, before the build list is cut (kind, stations, km). */
  planned: Array<{ kind: RailLineKind; stationIds: number[]; km: number }>;
  /** Lines in the order they were laid, with what each costs and would carry. */
  /** `seatId`: for a home or late line, the seat it was laid to join. */
  lines: Array<{ kind: RailLineKind; stationIds: number[]; km: number; costKm: number; tonnes: number; score: number; seatId?: number; originEnds?: string }>;
  /** Lines considered and not laid, with the reason and the score they had. */
  skipped: Array<{ targetId: number; why: string; score: number }>;
  /** Stations of bulk exporters' own lines to a port. */
  bulkStationIds: number[];
  /** Seats a stretch was re-laid to call at (the seat calls pass): the stretch's two stations and the seat between. */
  seatCalls?: Array<{ seatId: number; stationIds: number[] }>;
  /** `end>station` a line end points at that no line within the rules reaches from it (no stop-short). */
  unreachableAhead?: string[];
  /**
   * Line ends that stopped short on the drawn track run on to the station they pointed at, on a
   * second try (owner, 2026-11-22: a line ending pointed at a station runs on to it; laid for the
   * line's shape, whatever the trade): the end, the station and the run-on's stations.
   */
  runOns?: Array<{ endId: number; toId: number; stationIds: number[] }>;
  /** Joins of bordering capitals laid on a second try (held as a late line): the capital and the line's stations. */
  relaxedJoins?: Array<{ seatId: number; stationIds: number[] }>;
  /**
   * Joins of bordering capitals laid as a last resort, passing a village without calling there
   * (owner, 2026-11-27): the two capitals, the village and the line's stations.
   */
  villagesPassed?: Array<{ capitalIds: [number, number]; villageIds: number[]; stationIds: number[] }>;
  /**
   * Stretches the straightening could not pull straight end to end, keyed `a:b` (station ids, a < b), with
   * the rule that held the straight line back (owner ruling 2026-11-20: straight only where no dearer
   * on the ground and within every track rule).
   */
  notStraight?: Record<string, string>;
  /**
   * Lines the drawn-network checks barred between plans, in order: what was barred (seat or line
   * ends, by station ids), the check, and the faults it found (owner, 2026-11-27: an important line
   * is never dropped without its reason on record).
   */
  barredLines?: Array<{ what: string; ids: number[]; check: string; faults: string[] }>;
  /** Dead-end branches laid again (the jogging branches pass): the dead end, the station it left and the one it joined. */
  movedBranches?: Array<{ endId: number; fromId: number; toId: number }>;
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

/** Test seam: the per-half-edge metrics the planner prices steps with, on a world with nothing barred. */
export function halfEdgeMetricsFor(state: WorldState): HalfEdgeMetrics {
  const m = precomputeHalfEdgeMetrics(state, riverThresholdFor(state));
  for (let he = 0; he < m.origin.length; he++) m.ensure(he);
  return m;
}

/** The report of the last rail plan made for `state`, if rail was planned for it. */
export function railPlanReportFor(state: WorldState): RailPlanReport | undefined {
  return railPlanReports.get(state);
}

/**
 * Gives `state` the report of the plan that built its rail. For a world read back from storage (the
 * tests keep generated worlds on disk): the report is kept beside a world, not in it. The feeder
 * tonnes (`railFeederTonnesFor`) cannot be kept that way; `feederTonnes` stands in for them, so a
 * caller can make asking for them on such a world fail loudly instead of answering nothing.
 */
export function restoreRailPlanReport(
  state: WorldState,
  report: RailPlanReport,
  feederTonnes?: (stationId: number, settlementId: number, legCost: number) => number,
): void {
  railPlanReports.set(state, report);
  if (feederTonnes) railFeederTonnes.set(state, feederTonnes);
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
  simulatePostRailBase?: (base: ReadonlyArray<Route>, rail: ReadonlyArray<Route>) => Route[],
): Route[] {
  // The planner reads a step's grade between cell centres; the line is drawn on the ground the map
  // shows, where a step's fall can bunch into a few km (owner, 2026-11-20: grades are what the map
  // shows, ruling grade 3%). So each plan is drawn and measured on that ground, and a step where the
  // drawn line climbs too fast is barred and the network planned again, until none does. Each round
  // bars at least one more step, so it ends.
  // Likewise a spur dropped for leaving its line at more than a right angle: its first step is
  // barred so the next plan may join that town where a train can run on, or leave it off. A seat
  // (capital or provincial) whose spur was dropped, that no plan then joins another way and that a
  // line passes within two cells of keeps its spur: a line laid beside a seat calls there or keeps
  // clear of it, and the plan laid that line with the seat served.
  const barred = new Set<number>();
  const pairProfiles: PairProfiles = new Map();
  const exempt = new Set<number>();
  const stepsOf = new Map<number, number[]>();
  const noHomeSeats = new Set<number>();
  const seatsFirst = new Set<number>();
  const lateBanned = new Set<string>();
  const runOnFirst = new Set<string>();
  const crowdingLines = new Set<string>();
  let spurSteps: SpurStep[] = [];
  const memo = createRailPlanMemo();
  memo.servicesOnAsk = true;
  // Routes and settlements stay as they are while the network is planned: what the drawn readings work out of them is kept.
  const drawn = createDrawnReadings();
  /** Every line barred between plans, with its check and faults: put on the last plan's report. */
  const barredLog: NonNullable<RailPlanReport['barredLines']> = [];
  const plan = (): Route[] => {
    spurSteps = [];
    return planEngineeredRailRoutes(state, orderedSettlements, riverThreshold, startRouteId, existingPinnedRailRoutes, waterPortIds, baseRoutes, tech, barred, spurSteps, exempt, pairProfiles, noHomeSeats, seatsFirst, lateBanned, runOnFirst, crowdingLines, memo);
  };
  const served = (routes: ReadonlyArray<Route>): Set<number> => {
    const ids = new Set<number>();
    for (const r of [...existingPinnedRailRoutes, ...routes]) ids.add(r.fromSettlementId).add(r.toSettlementId);
    return ids;
  };
  const bar = (he: number, on: boolean): void => {
    const twin = twinHalfEdge(state, he);
    for (const x of twin >= 0 ? [he, twin] : [he]) (on ? barred.add(x) : barred.delete(x));
  };
  const byId = new Map(orderedSettlements.map((x) => [x.id, x]));
  /** Whether a line runs within two cells of settlement `id`. */
  const passedBeside = (id: number, routes: ReadonlyArray<Route>): boolean => {
    const { mesh } = state;
    const c = byId.get(id)!.cellId;
    const near = new Set<number>([c]);
    for (const ring of [0, 1]) {
      void ring;
      for (const u of [...near]) for (let k = mesh.cellNeighborOffsets[u]!; k < mesh.cellNeighborOffsets[u + 1]!; k++) near.add(mesh.cellNeighborIds[k]!);
    }
    return [...existingPinnedRailRoutes, ...routes].some((r) => r.cellPath?.some((x) => near.has(x)));
  };
  const ports = new Set<number>();
  for (const r of baseRoutes) if (r.medium === 'sea' || r.medium === 'river') ports.add(r.fromSettlementId).add(r.toSettlementId);
  const farLimits: FarRoundLimits = {
    neighbourKm: RAIL_PLAN_RULES.neighbourKm,
    neighbourDetour: RAIL_PLAN_RULES.neighbourDetour,
    farKm: RAIL_PLAN_RULES.farKm,
    farDetour: RAIL_PLAN_RULES.farDetour,
    throughDeg: RAILWAY_ENGINEERING_RULES.maxRenderedVertexDeflectionDeg,
    majorPopulation: RAIL_PLAN_RULES.majorPopulation,
  };
  /** Seats whose home line, as drawn in `routes`, adds a journey far round by rail. */
  const homeLinesFarRound = (routes: ReadonlyArray<Route>): Array<{ seat: number; late: boolean; call: boolean; join: boolean; stations: number[]; faults: string[] }> => {
    const rep = railPlanReports.get(state);
    const homes: Array<{ kind: RailLineKind; stationIds: number[]; seatId?: number; call?: boolean; join?: boolean }> = [
      ...(rep?.lines ?? []).filter((l) => l.kind === 'home' || l.kind === 'late'),
      ...(rep?.seatCalls ?? []).map((c) => ({ kind: 'late' as RailLineKind, stationIds: c.stationIds, seatId: c.seatId, call: true })),
      ...(rep?.relaxedJoins ?? []).map((c) => ({ kind: 'late' as RailLineKind, stationIds: c.stationIds, seatId: c.seatId, join: true })),
    ];
    if (homes.length === 0) return [];
    const all = [...existingPinnedRailRoutes, ...routes];
    // Track of home and late lines is not held to the crowding limit (a seat's way home, its first rail).
    const seatTrack = new Set<string>();
    for (const h of homes) for (let k = 1; k < h.stationIds.length; k++) seatTrack.add(`${Math.min(h.stationIds[k - 1]!, h.stationIds[k]!)}:${Math.max(h.stationIds[k - 1]!, h.stationIds[k]!)}`);
    const bulkLine = new Set(rep?.bulkStationIds ?? []);
    /** Every rule of the drawn network a line can break: journeys far round, ends stopping short or where no line may end, crowding, bordering capitals apart. */
    const drawnBad = (rs: ReadonlyArray<Route>): Set<string> => {
      const set = drawnFarRoundPairs(state, rs, ports, farLimits, drawn);
      const unreachable = new Set(rep?.unreachableAhead ?? []);
      for (const k of drawnStopShortEnds(state, rs, RAIL_PLAN_RULES.farKm, RAIL_PLAN_RULES.farDetour, RAIL_PLAN_RULES.drawnStopShortConeDeg, drawn)) if (!unreachable.has(k)) set.add(k);
      for (const k of drawnBadEnds(state, rs, ports, exporters, bulkLine)) set.add(k);
      for (const k of drawnCapitalsApart(state, rs, borders, landOf)) set.add(k);
      for (const k of drawnCrowded(state, rs, DENSITY_KM, DENSITY_LIMIT, (r) => seatTrack.has(`${Math.min(r.fromSettlementId, r.toSettlementId)}:${Math.max(r.fromSettlementId, r.toSettlementId)}`), drawn)) set.add(k);
      return set;
    };
    const withAll = drawnBad(all);
    const baseCapApart = drawnCapitalsApart(state, all, borders, landOf);
    const bad: Array<{ seat: number; late: boolean; call: boolean; join: boolean; stations: number[]; faults: string[] }> = [];
    // A stretch another planned line runs over too is not this line's alone: a line laid out over
    // track already there (out to a junction, or on through it) lists every station on that track,
    // and taking that track away would take the other lines' faults with it.
    const linesOn = new Map<string, number>();
    for (const l of rep?.lines ?? []) {
      const own = new Set<string>();
      for (let k = 1; k < l.stationIds.length; k++) own.add(`${Math.min(l.stationIds[k - 1]!, l.stationIds[k]!)}:${Math.max(l.stationIds[k - 1]!, l.stationIds[k]!)}`);
      for (const key of own) linesOn.set(key, (linesOn.get(key) ?? 0) + 1);
    }
    for (const h of homes) {
      const pairs = new Set<string>();
      for (let k = 1; k < h.stationIds.length; k++) {
        const key = `${Math.min(h.stationIds[k - 1]!, h.stationIds[k]!)}:${Math.max(h.stationIds[k - 1]!, h.stationIds[k]!)}`;
        if ((linesOn.get(key) ?? 0) <= 1) pairs.add(key);
      }
      if (pairs.size === 0) continue;
      const withoutRoutes = all.filter((r) => !pairs.has(`${Math.min(r.fromSettlementId, r.toSettlementId)}:${Math.max(r.fromSettlementId, r.toSettlementId)}`));
      // Never drop a capital-joining link if doing so would split bordering capitals.
      if (h.join) {
        const afterCapApart = drawnCapitalsApart(state, withoutRoutes, borders, landOf);
        if ([...afterCapApart].some((k) => !baseCapApart.has(k))) continue;
      }
      const without = drawnBad(withoutRoutes);
      const seatId = h.seatId ?? h.stationIds[0]!;
      const faults = [...withAll].filter((k) => !without.has(k));
      if (faults.length > 0) bad.push({ seat: seatId, late: h.kind === 'late', call: !!h.call, join: !!h.join, stations: h.stationIds.filter((x) => x !== seatId), faults });
    }
    return bad;
  };
  const seatHomeRounds = new Map<number, number>();
  let seatRounds = 0;
  let runOnRounds = 0;
  let movedRounds = 0;
  let crowdRounds = 0;
  let idleRounds = 0;
  let mainDetourRounds = 0;
  /** `a:b` ends of a main or bulk line whose track crowds a station on the drawn track and whose stations all keep rail without it, if any. */
  const crowdingLine = (routes: ReadonlyArray<Route>): string | null => {
    const rep = railPlanReports.get(state);
    if (!rep) return null;
    const pair = (r: Route): string => `${Math.min(r.fromSettlementId, r.toSettlementId)}:${Math.max(r.fromSettlementId, r.toSettlementId)}`;
    const seatTrack = new Set<string>();
    for (const l of rep.lines) if (l.kind === 'home' || l.kind === 'late') for (let k = 1; k < l.stationIds.length; k++) seatTrack.add(`${Math.min(l.stationIds[k - 1]!, l.stationIds[k]!)}:${Math.max(l.stationIds[k - 1]!, l.stationIds[k]!)}`);
    const skip = (r: Route): boolean => seatTrack.has(pair(r));
    const all = [...existingPinnedRailRoutes, ...routes];
    const crowded = drawnCrowded(state, all, DENSITY_KM, DENSITY_LIMIT, skip, drawn);
    if (crowded.size === 0) return null;
    for (const l of rep.lines) {
      if (l.kind !== 'main' && l.kind !== 'bulk') continue;
      const ends = `${Math.min(l.stationIds[0]!, l.stationIds[l.stationIds.length - 1]!)}:${Math.max(l.stationIds[0]!, l.stationIds[l.stationIds.length - 1]!)}`;
      if (crowdingLines.has(ends)) continue;
      const own = new Set<string>();
      for (let k = 1; k < l.stationIds.length; k++) own.add(`${Math.min(l.stationIds[k - 1]!, l.stationIds[k]!)}:${Math.max(l.stationIds[k - 1]!, l.stationIds[k]!)}`);
      const rest = all.filter((r) => !own.has(pair(r)));
      const served = new Set<number>();
      for (const r of rest) served.add(r.fromSettlementId).add(r.toSettlementId);
      if (!l.stationIds.every((id) => served.has(id))) continue;
      const after = drawnCrowded(state, rest, DENSITY_KM, DENSITY_LIMIT, skip, drawn);
      if ([...crowded].some((k) => !after.has(k)) && [...after].every((k) => crowded.has(k))) return ends;
    }
    return null;
  };
  /**
   * `a:b` ends of a main or bulk line whose drawn geometry creates a far-round detour, an unfixable
   * stop-short end, an idle stretch, or a winding (> 1.4x) stretch, and whose removal does not strand
   * a capital or split bordering capitals, if any.
   */
  const badMainLine = (
    routes: ReadonlyArray<Route>,
    kind: 'farRound' | 'stopShort' | 'idle' | 'winding' | 'crowded' | 'passedSeat',
    idleStretches?: ReadonlySet<string>,
  ): { ends: string[]; faults: string[] } | null => {
    const rep = railPlanReports.get(state);
    if (!rep) return null;
    const pair = (r: Route): string => `${Math.min(r.fromSettlementId, r.toSettlementId)}:${Math.max(r.fromSettlementId, r.toSettlementId)}`;
    const all = [...existingPinnedRailRoutes, ...routes];
    const bulkLine = new Set(rep.bulkStationIds ?? []);
    const seatTrack = new Set<string>();
    for (const l of rep.lines) if (l.kind === 'home' || l.kind === 'late') for (let k = 1; k < l.stationIds.length; k++) seatTrack.add(`${Math.min(l.stationIds[k - 1]!, l.stationIds[k]!)}:${Math.max(l.stationIds[k - 1]!, l.stationIds[k]!)}`);
    const skipCrowd = (r: Route): boolean => seatTrack.has(pair(r));
    const linesOn = new Map<string, number>();
    for (const l of rep.lines) {
      const seen = new Set<string>();
      for (let k = 1; k < l.stationIds.length; k++) seen.add(`${Math.min(l.stationIds[k - 1]!, l.stationIds[k]!)}:${Math.max(l.stationIds[k - 1]!, l.stationIds[k]!)}`);
      for (const key of seen) linesOn.set(key, (linesOn.get(key) ?? 0) + 1);
    }
    const capIds = new Set(orderedSettlements.filter((s) => s.administrativeTier === 'capital').map((s) => s.id));
    const servedCaps = new Set<number>();
    for (const r of all) {
      if (capIds.has(r.fromSettlementId)) servedCaps.add(r.fromSettlementId);
      if (capIds.has(r.toSettlementId)) servedCaps.add(r.toSettlementId);
    }
    const baseCapApart = drawnCapitalsApart(state, all, borders, landOf);
    const baseBadEnds = drawnBadEnds(state, all, ports, exporters, bulkLine);
    const basePassedSeats = new Set(seatsPassedOverIn(routes));
    const baseFar = kind === 'farRound' ? drawnFarRoundPairs(state, all, ports, farLimits, drawn) : null;
    const baseShort =
      kind === 'stopShort'
        ? new Set(
            [...drawnStopShortEnds(state, all, RAIL_PLAN_RULES.farKm, RAIL_PLAN_RULES.farDetour, RAIL_PLAN_RULES.drawnStopShortConeDeg, drawn)].filter(
              (k) => runOnFirst.has(k) || lateBanned.has(k) || (rep.unreachableAhead ?? []).includes(k),
            ),
          )
        : null;
    const baseCrowded = kind === 'crowded' ? drawnCrowded(state, all, DENSITY_KM, DENSITY_LIMIT, skipCrowd, drawn) : null;
    const coordsMeters = (r: Route): number => {
      if (r.lengthMeters !== undefined) return r.lengthMeters;
      const c = r.coordinates;
      let m = 0;
      for (let i = 2; i < c.length; i += 2) m += haversineMeters(c[i - 2]!, c[i - 1]!, c[i]!, c[i + 1]!, state.meta.planetRadiusMeters);
      return m;
    };
    const baseWinding =
      kind === 'winding'
        ? new Set(
            all
              .filter((r) => {
                const sa = byId.get(r.fromSettlementId);
                const sb = byId.get(r.toSettlementId);
                if (!sa || !sb) return false;
                const d = haversineMeters(sa.lon, sa.lat, sb.lon, sb.lat, state.meta.planetRadiusMeters);
                return d > 1e-6 && coordsMeters(r) > 1.4 * d;
              })
              .map(pair),
          )
        : null;
    const passedSeatPairsOf = (rs: ReadonlyArray<Route>): Set<string> => {
      const tr = new Map<number, number>();
      for (const r of rs) for (const id of [r.fromSettlementId, r.toSettlementId]) tr.set(id, (tr.get(id) ?? 0) + 1);
      const smallEnds = [...tr].filter(([id, n]) => n === 1 && byId.get(id)!.population < 5_000).map(([id]) => byId.get(id)!);
      const outSet = new Set<string>();
      for (const x of orderedSettlements) {
        if ((x.administrativeTier !== 'capital' && x.administrativeTier !== 'provincial') || tr.has(x.id)) continue;
        for (const t of smallEnds) {
          if (t.polityId === x.polityId && landOf[t.cellId] === landOf[x.cellId]) outSet.add(`${t.id}:${x.id}`);
        }
      }
      return outSet;
    };
    const basePassedPairs = kind === 'passedSeat' ? passedSeatPairsOf(all) : null;
    if (baseFar && baseFar.size === 0) return null;
    if (baseShort && baseShort.size === 0) return null;
    if (baseCrowded && baseCrowded.size === 0) return null;
    if (baseWinding && baseWinding.size === 0) return null;
    if (basePassedPairs && basePassedPairs.size === 0) return null;
    if (kind === 'idle' && (!idleStretches || idleStretches.size === 0)) return null;

    let best: { ends: string[]; faults: string[]; score: number } | null = null;
    // Prefer removing later-laid (lower-value) main/bulk lines first.
    for (let li = rep.lines.length - 1; li >= 0; li--) {
      const l = rep.lines[li]!;
      if (l.kind !== 'main' && l.kind !== 'bulk') continue;
      if (l.stationIds.length < 2) continue;
      const ends = `${Math.min(l.stationIds[0]!, l.stationIds[l.stationIds.length - 1]!)}:${Math.max(l.stationIds[0]!, l.stationIds[l.stationIds.length - 1]!)}`;
      const lineEnds = l.originEnds && l.originEnds !== ends ? [ends, l.originEnds] : [ends];
      if (lineEnds.every((k) => crowdingLines.has(k))) continue;
      const own = new Set<string>();
      for (let k = 1; k < l.stationIds.length; k++) {
        const key = `${Math.min(l.stationIds[k - 1]!, l.stationIds[k]!)}:${Math.max(l.stationIds[k - 1]!, l.stationIds[k]!)}`;
        if ((linesOn.get(key) ?? 0) <= 1) own.add(key);
      }
      if (own.size === 0) continue;
      if (kind === 'idle' && ![...own].some((k) => idleStretches!.has(k))) continue;
      if (kind === 'winding' && ![...own].some((k) => baseWinding!.has(k))) continue;
      const rest = all.filter((r) => !own.has(pair(r)));
      const restServed = new Set<number>();
      for (const r of rest) restServed.add(r.fromSettlementId).add(r.toSettlementId);
      // Never strand a capital that has rail.
      if ([...servedCaps].some((id) => !restServed.has(id))) continue;
      // Never split bordering capitals that are currently joined.
      const afterCapApart = drawnCapitalsApart(state, rest, borders, landOf);
      if ([...afterCapApart].some((k) => !baseCapApart.has(k))) continue;
      // Never introduce a new bad line end.
      const afterBadEnds = drawnBadEnds(state, rest, ports, exporters, bulkLine);
      if ([...afterBadEnds].some((k) => !baseBadEnds.has(k))) continue;
      // Never strand a provincial seat that already exhausted its fallback retries while a <5,000 town ends a line.
      if (seatsPassedOverIn(rest).some((id) => !basePassedSeats.has(id) && noHomeSeats.has(id))) continue;

      if (kind === 'farRound') {
        const afterFar = drawnFarRoundPairs(state, rest, ports, farLimits, drawn);
        if ([...afterFar].some((k) => !baseFar!.has(k))) continue;
        const fixed = [...baseFar!].filter((k) => !afterFar.has(k));
        if (fixed.length === 0) continue;
        // Prefer removing the line that fixes the most detours, breaking ties by later-laid line.
        const score = fixed.length * 1000 + li;
        if (!best || score > best.score) best = { ends: lineEnds, faults: fixed, score };
      } else if (kind === 'stopShort') {
        const afterShort = drawnStopShortEnds(state, rest, RAIL_PLAN_RULES.farKm, RAIL_PLAN_RULES.farDetour, RAIL_PLAN_RULES.drawnStopShortConeDeg, drawn);
        const fixed = [...baseShort!].filter((k) => !afterShort.has(k));
        if (fixed.length === 0) continue;
        // Strongly prefer barring the line that owns the stopping-short end station rather than the target station.
        const ownsEnd = fixed.some((k) => l.stationIds.includes(Number(k.split('>')[0])));
        const score = (ownsEnd ? 5000 : 0) + fixed.length * 1000 + li;
        if (!best || score > best.score) best = { ends: lineEnds, faults: fixed, score };
      } else if (kind === 'crowded') {
        const afterCrowded = drawnCrowded(state, rest, DENSITY_KM, DENSITY_LIMIT, skipCrowd, drawn);
        if ([...afterCrowded].some((k) => !baseCrowded!.has(k))) continue;
        const fixed = [...baseCrowded!].filter((k) => !afterCrowded.has(k));
        if (fixed.length === 0) continue;
        const score = fixed.length * 1000 + li;
        if (!best || score > best.score) best = { ends: lineEnds, faults: fixed, score };
      } else if (kind === 'winding') {
        const fixed = [...own].filter((k) => baseWinding!.has(k));
        return { ends: lineEnds, faults: fixed };
      } else if (kind === 'passedSeat') {
        const afterPassed = passedSeatPairsOf(rest);
        if ([...afterPassed].some((k) => !basePassedPairs!.has(k))) continue;
        const fixed = [...basePassedPairs!].filter((k) => !afterPassed.has(k));
        if (fixed.length === 0) continue;
        const score = fixed.length * 1000 + li;
        if (!best || score > best.score) best = { ends: lineEnds, faults: fixed, score };
      } else {
        const fixed = [...own].filter((k) => idleStretches!.has(k));
        return { ends: lineEnds, faults: fixed };
      }
    }
    if (best) return { ends: best.ends, faults: best.faults };
    // Ring detour fallback: when two parallel main/bulk lines through the same non-seat station
    // both carry a far-round pair (so removing just one leaves the other), verify that removing
    // all main/bulk lines touching that non-seat station strictly fixes faults with zero regressions.
    if (kind === 'farRound' && baseFar) {
      const nonSeats = new Set<number>();
      for (const k of baseFar) {
        for (const id of k.split('~').map(Number)) {
          const s = byId.get(id);
          if (s && s.administrativeTier !== 'capital' && s.administrativeTier !== 'provincial') nonSeats.add(id);
        }
      }
      for (const sid of nonSeats) {
        const touch = rep.lines.filter(
          (l) => (l.kind === 'main' || l.kind === 'bulk') && l.stationIds.length >= 2 && l.stationIds.includes(sid),
        );
        if (touch.length < 2) continue;
        const endsList: string[] = [];
        const own = new Set<string>();
        for (const l of touch) {
          const e = `${Math.min(l.stationIds[0]!, l.stationIds[l.stationIds.length - 1]!)}:${Math.max(l.stationIds[0]!, l.stationIds[l.stationIds.length - 1]!)}`;
          if (!crowdingLines.has(e) && !endsList.includes(e)) endsList.push(e);
          for (let k = 1; k < l.stationIds.length; k++) {
            const key = `${Math.min(l.stationIds[k - 1]!, l.stationIds[k]!)}:${Math.max(l.stationIds[k - 1]!, l.stationIds[k]!)}`;
            if ((linesOn.get(key) ?? 0) <= 1) own.add(key);
          }
        }
        if (endsList.length === 0 || own.size === 0) continue;
        const rest = all.filter((r) => !own.has(pair(r)));
        const restServed = new Set<number>();
        for (const r of rest) restServed.add(r.fromSettlementId).add(r.toSettlementId);
        if ([...servedCaps].some((id) => !restServed.has(id))) continue;
        if ([...drawnCapitalsApart(state, rest, borders, landOf)].some((k) => !baseCapApart.has(k))) continue;
        if ([...drawnBadEnds(state, rest, ports, exporters, bulkLine)].some((k) => !baseBadEnds.has(k))) continue;
        if (seatsPassedOverIn(rest).some((id) => !basePassedSeats.has(id) && noHomeSeats.has(id))) continue;
        const afterFar = drawnFarRoundPairs(state, rest, ports, farLimits, drawn);
        if ([...afterFar].some((k) => !baseFar.has(k))) continue;
        const fixed = [...baseFar].filter((k) => !afterFar.has(k));
        if (fixed.length > 0) return { ends: endsList, faults: fixed };
      }
    }
    return null;
  };
  /** `end>to` of each moved branch whose station left behind (the one it left) stops short or ends a line where none may end, in `routes`. */
  const movedBranchesBad = (routes: ReadonlyArray<Route>): string[] => {
    const moved = railPlanReports.get(state)?.movedBranches ?? [];
    if (moved.length === 0) return [];
    const all = [...existingPinnedRailRoutes, ...routes];
    const keys = new Set([...drawnStopShortEnds(state, all, RAIL_PLAN_RULES.farKm, RAIL_PLAN_RULES.farDetour, RAIL_PLAN_RULES.stopShortConeDeg, drawn), ...drawnBadEnds(state, all, ports, exporters, new Set(railPlanReports.get(state)?.bulkStationIds ?? []))]);
    const bad: string[] = [];
    for (const m of moved) if ([...keys].some((k) => k.startsWith(`${m.fromId}>`) || k === `end:${m.fromId}`)) bad.push(`${m.endId}>${m.toId}`);
    return bad;
  };
  const landOf = computeDryLandComponents(state);
  const exporters = bulkExporterIds(state, landOf);
  // Bordering polities by landmass, `p:q:land` with p < q.
  const borders = new Set<string>();
  {
    const { mesh, cells } = state;
    for (let u = 0; u < mesh.cellCount; u++) {
      const pu = cells.polityId[u]!;
      if (pu <= 0 || landOf[u]! < 0) continue;
      for (let k = mesh.cellNeighborOffsets[u]!; k < mesh.cellNeighborOffsets[u + 1]!; k++) {
        const v = mesh.cellNeighborIds[k]!;
        const pv = cells.polityId[v]!;
        if (pv > pu && landOf[v] === landOf[u]) borders.add(`${pu}:${pv}:${landOf[u]}`);
      }
    }
  }
  /** Provincial seats without rail while a place of their polity under 5,000 on their landmass ends a line, in `routes`. */
  const seatsPassedOverIn = (routes: ReadonlyArray<Route>): number[] => {
    const tracks = new Map<number, number>();
    for (const r of [...existingPinnedRailRoutes, ...routes]) for (const id of [r.fromSettlementId, r.toSettlementId]) tracks.set(id, (tracks.get(id) ?? 0) + 1);
    const ends = [...tracks].filter(([id, n]) => n === 1 && byId.get(id)!.population < 5_000).map(([id]) => byId.get(id)!);
    return orderedSettlements
      .filter((x) => x.administrativeTier === 'provincial' && !tracks.has(x.id))
      .filter((x) => ends.some((t) => t.polityId === x.polityId && landOf[t.cellId] === landOf[x.cellId]))
      .map((x) => x.id);
  };
  let out = plan();
  const seat = new Set(orderedSettlements.filter((x) => x.administrativeTier === 'capital' || x.administrativeTier === 'provincial').map((x) => x.id));
  for (let round = 0; round < MAX_GRADE_REPLANS + 5 * MAX_HOME_REPLANS; round++) {
    for (const { end, he } of spurSteps) (stepsOf.get(end) ?? stepsOf.set(end, []).get(end)!).push(he);
    const fresh = [...stepsTooSteepAsDrawn(state, out), ...stepsTunnelledOverCap(state, out, tech, barred, pairProfiles), ...spurSteps.map((x) => x.he)].filter((he) => !barred.has(he));
    if (fresh.length > 0) {
      for (const he of fresh) bar(he, true);
    } else {
      // A home line that makes a journey far round on the drawn track (a loop a train runs round
      // without reversing, where the plan's reading of station sides saw none) is not laid.
      const homeBad = homeLinesFarRound(out);
      const exhaustedBad = homeBad.filter((b) => !b.join && (seatHomeRounds.get(b.seat) ?? 0) >= MAX_HOME_REPLANS && !noHomeSeats.has(b.seat));
      if (exhaustedBad.length > 0) {
        // Out of rounds for these seats: they get no home/late line, and the network is planned again.
        for (const b of exhaustedBad) {
          barredLog.push({ what: 'seat gets no line (out of rounds)', ids: [b.seat, ...b.stations], check: 'home line far round on the drawn network', faults: b.faults });
          noHomeSeats.add(b.seat);
        }
        out = plan();
        continue;
      }
      const retryBad = homeBad.filter((b) => (seatHomeRounds.get(b.seat) ?? 0) < MAX_HOME_REPLANS);
      if (retryBad.length > 0) {
        for (const b of retryBad) {
          seatHomeRounds.set(b.seat, (seatHomeRounds.get(b.seat) ?? 0) + 1);
          barredLog.push({ what: b.call ? 'seat call' : b.late ? 'late line' : 'home line', ids: [b.seat, ...b.stations], check: 'home line far round on the drawn network', faults: b.faults });
          // A seat's second-pass line is barred to the stations it reached, so the next plan tries the
          // next way; a home line's seat gets none.
          if (b.call) lateBanned.add(`${b.seat}>${Math.min(b.stations[0]!, b.stations[1]!)}+${Math.max(b.stations[0]!, b.stations[1]!)}`);
          else if (b.late) {
            for (const x of b.stations) lateBanned.add(`${b.seat}>${x}`);
            if (b.stations.length === 2) lateBanned.add(`${b.seat}>${Math.min(b.stations[0]!, b.stations[1]!)}+${Math.max(b.stations[0]!, b.stations[1]!)}+beside`);
          }
          else noHomeSeats.add(b.seat);
        }
        out = plan();
        continue;
      }
      // A provincial seat without rail while a place of its polity under 5,000 on its landmass ends a
      // line: planned again with the seat joined first (largest first).
      const passed = seatsPassedOverIn(out).filter((id) => !seatsFirst.has(id));
      if (passed.length > 0 && seatRounds < MAX_HOME_REPLANS) {
        seatRounds++;
        for (const id of passed) seatsFirst.add(id);
        out = plan();
        continue;
      }
      // A branch moved off a station that then stops short, or ends a line where none may end: that
      // move is barred and the network planned again.
      const movedBad = movedBranchesBad(out).filter((k) => !lateBanned.has(k));
      if (movedBad.length > 0 && movedRounds < MAX_HOME_REPLANS) {
        movedRounds++;
        for (const k of movedBad) lateBanned.add(k);
        barredLog.push({ what: 'moved branch', ids: [], check: 'moved branch stops short or ends where no line may', faults: movedBad });
        out = plan();
        continue;
      }
      // A station crowded on the drawn track: a line whose track crowds it, and without which every one
      // of its stations keeps rail, is not laid, and the network is planned again.
      const crowder = crowdingLine(out);
      if (crowder && crowdRounds < MAX_HOME_REPLANS) {
        crowdRounds++;
        crowdingLines.add(crowder);
        barredLog.push({ what: 'main or bulk line', ids: crowder.split(':').map(Number), check: 'crowds a station on the drawn track', faults: [crowder] });
        out = plan();
        continue;
      }
      // A line end that stops short of a station on the drawn track: planned again with that end run on
      // to it in a second try (held as a seat's late line, and checked on the drawn network after).
      const shortNow = [...drawnStopShortEnds(state, [...existingPinnedRailRoutes, ...out], RAIL_PLAN_RULES.farKm, RAIL_PLAN_RULES.farDetour, RAIL_PLAN_RULES.drawnStopShortConeDeg, drawn)].filter(
        (k) => !runOnFirst.has(k) && !lateBanned.has(k) && !(railPlanReports.get(state)?.unreachableAhead ?? []).includes(k),
      );
      if (shortNow.length > 0 && runOnRounds < MAX_HOME_REPLANS) {
        runOnRounds++;
        for (const k of shortNow) runOnFirst.add(k);
        out = plan();
        continue;
      }
      // A seat's second-pass line with a stretch that, on the drawn network, is on no faster journey
      // of two places that trade (owner ruling 2026-11-19: rail is judged by travel time) is barred
      // from the station beyond that stretch, and the network planned again (rescale: a run-on from
      // Styub to Vyshl left Vyshl's line on to Puts carrying nothing).
      if (idleRounds < MAX_HOME_REPLANS) {
        const rep = railPlanReports.get(state);
        const pairs = (memo.economy ??= buildRailEconomy(state, baseRoutes)).pairs;
        const idleLandRoutes = baseRoutes
          .filter((r) => r.medium !== 'rail')
          .map((r) => (r.medium === 'land' && r.surface !== 'paved-road' ? { ...r, surface: 'unpaved-road' as const } : r));
        const idle = drawnIdleRailStretches(state, [...idleLandRoutes, ...existingPinnedRailRoutes, ...out], pairs, drawn);
        if (idle.size === 0 && simulatePostRailBase) {
          const postBase = simulatePostRailBase(baseRoutes, [...existingPinnedRailRoutes, ...out]);
          const postPairs = buildRailEconomy(state, postBase).pairs;
          for (const k of drawnIdleRailStretches(state, [...postBase, ...existingPinnedRailRoutes, ...out], postPairs, drawn)) {
            idle.add(k);
          }
        }
        const late = (rep?.lines ?? []).filter((l) => l.kind === 'late' && l.seatId !== undefined);
        const keys: string[] = [];
        const idleLateNoHome: number[] = [];
        for (const l of late) {
          const ids = l.stationIds;
          const from = ids.indexOf(l.seatId!);
          let hit = false;
          for (let k = 1; k < ids.length; k++) {
            if (!idle.has(`${Math.min(ids[k - 1]!, ids[k]!)}:${Math.max(ids[k - 1]!, ids[k]!)}`)) continue;
            hit = true;
            // The stretch's station farther along the line from the seat.
            const far = from >= 0 && from >= k ? ids[k - 1]! : ids[k]!;
            const key = `${l.seatId}>${far}`;
            if (!lateBanned.has(key) && !keys.includes(key)) keys.push(key);
          }
          if (hit && keys.length === 0) {
            // The idle stretch's near station was already banned (the late line passed through it
            // on the way to a farther destination): ban every remaining station on this late line.
            let added = false;
            for (const x of ids) {
              if (x === l.seatId) continue;
              const key = `${l.seatId}>${x}`;
              if (!lateBanned.has(key) && !keys.includes(key)) {
                keys.push(key);
                added = true;
              }
            }
            if (!added && !noHomeSeats.has(l.seatId!) && !idleLateNoHome.includes(l.seatId!)) {
              idleLateNoHome.push(l.seatId!);
            }
          }
        }
        if (keys.length > 0 || idleLateNoHome.length > 0) {
          idleRounds++;
          for (const key of keys) {
            lateBanned.add(key);
            barredLog.push({ what: 'late line', ids: key.split('>').map(Number), check: 'a stretch on no faster journey of two places that trade', faults: [key] });
          }
          for (const seatId of idleLateNoHome) {
            noHomeSeats.add(seatId);
            barredLog.push({ what: 'late line (seat gets no line)', ids: [seatId], check: 'a stretch on no faster journey of two places that trade', faults: [...idle] });
          }
          out = plan();
          continue;
        }
        const idleHomeSeats: number[] = [];
        for (const l of (rep?.lines ?? []).filter((x) => x.kind === 'home' && x.seatId !== undefined)) {
          if (noHomeSeats.has(l.seatId!) || idleHomeSeats.includes(l.seatId!)) continue;
          const ids = l.stationIds;
          for (let k = 1; k < ids.length; k++) {
            if (idle.has(`${Math.min(ids[k - 1]!, ids[k]!)}:${Math.max(ids[k - 1]!, ids[k]!)}`)) {
              idleHomeSeats.push(l.seatId!);
              break;
            }
          }
        }
        if (idleHomeSeats.length > 0) {
          idleRounds++;
          for (const seatId of idleHomeSeats) {
            noHomeSeats.add(seatId);
            barredLog.push({ what: 'home line', ids: [seatId], check: 'a stretch on no faster journey of two places that trade', faults: [...idle] });
          }
          out = plan();
          continue;
        }
        const idleMain = badMainLine(out, 'idle', idle);
        if (idleMain) {
          idleRounds++;
          for (const e of idleMain.ends) crowdingLines.add(e);
          barredLog.push({ what: 'main or bulk line', ids: idleMain.ends.flatMap((e) => e.split(':').map(Number)), check: 'a stretch on no faster journey of two places that trade', faults: idleMain.faults });
          out = plan();
          continue;
        }
      }
      // A main or bulk line whose drawn geometry creates a far-round detour, an unfixable
      // stop-short end, crowding, or a winding (> 1.4x) stretch is barred and the network planned again.
      if (mainDetourRounds < 2 * MAX_HOME_REPLANS) {
        const detourMain = badMainLine(out, 'farRound') ?? badMainLine(out, 'stopShort') ?? badMainLine(out, 'crowded') ?? badMainLine(out, 'winding') ?? badMainLine(out, 'passedSeat');
        if (detourMain) {
          mainDetourRounds++;
          for (const e of detourMain.ends) crowdingLines.add(e);
          barredLog.push({ what: 'main or bulk line', ids: detourMain.ends.flatMap((e) => e.split(':').map(Number)), check: 'far-round detour, stop-short end, or winding stretch on the drawn track', faults: detourMain.faults });
          out = plan();
          continue;
        }
      }
      const now = served(out);
      const lost = [...stepsOf.keys()].filter((id) => seat.has(id) && !now.has(id) && !exempt.has(id) && passedBeside(id, out));
      if (lost.length === 0) break;
      for (const id of lost) {
        exempt.add(id);
        for (const he of stepsOf.get(id)!) bar(he, false);
      }
    }
    out = plan();
  }
  const finalReport = railPlanReports.get(state);
  if (finalReport && barredLog.length > 0) finalReport.barredLines = barredLog;
  // The services of the plan kept (see RailPlanMemo.servicesOnAsk).
  if (memo.servicesAsked) state.railServices = memo.servicesAsked();
  return out;
}

/** How far a through station may sit from its town's centre, as a share of the town's radius. */
const STATION_OFF_CENTRE_SHARE = 0.6;
/** How many cells out each track's way is read for the line through a station. */
const STATION_SIGHT_CELLS = 2;

/** A spur's first step off its junction, and the town it led to. */
interface SpurStep {
  end: number;
  he: number;
}

/** Most times the network is planned again for steps barred (each round bars at least one). */
const MAX_GRADE_REPLANS = 6;
/** Most times the network is planned again for home lines that made a journey far round. */
const MAX_HOME_REPLANS = 8;
/** How much longer than the stretch it replaces a stretch laid again to call at a seat may be (see the seat calls). */
const SEAT_CALL_SHARE = 1.6;
/** The crowding limit the drawn network is read with: within this many km of a station (rail-shapes, owner fits). */
const DENSITY_KM = 80;
/** …at most this many times the track its stations and their own tracks need. */
const DENSITY_LIMIT = 1.5;

function twinHalfEdge(state: WorldState, he: number): number {
  const { mesh } = state;
  let u = -1;
  // The half-edge's origin: the cell whose neighbour range holds it.
  let lo = 0;
  let hi = mesh.cellCount - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (mesh.cellNeighborOffsets[mid]! <= he) {
      u = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  const v = mesh.cellNeighborIds[he]!;
  for (let k = mesh.cellNeighborOffsets[v]!; k < mesh.cellNeighborOffsets[v + 1]!; k++) if (mesh.cellNeighborIds[k] === u) return k;
  return -1;
}

/**
 * For each drawn tunnel longer than the cap of the tunnels where it lies (the cap the planner holds a
 * step to, with its tolerance), the planned step with the greatest fall beside where the drawn line
 * crosses, under that tunnel, a step too steep to climb in the open. Barring it moves the line.
 * A crossing's tunnel is placed as `withTunnelSpans` places it.
 */
function stepsTunnelledOverCap(
  state: WorldState,
  routes: ReadonlyArray<Route>,
  tech: TransportTechParams,
  barred: ReadonlySet<number>,
  pairProfiles: PairProfiles,
): number[] {
  const { mesh, cells } = state;
  const R = state.meta.planetRadiusMeters;
  const tunnellerCultures = new Set(
    state.cultures
      .filter((c) => (c.status ?? 'living') === 'living' && RAIL_ECONOMICS.tunnellerStyles.includes(c.architecturalStyle))
      .map((c) => c.id),
  );
  const tunnellerPolities = new Set(state.polities.filter((p) => tunnellerCultures.has(p.dominantCultureId)).map((p) => p.id));
  const out: number[] = [];
  for (const r of routes) {
    const spans = r.tunnelSpans;
    const path = r.cellPath;
    if (!spans || spans.length === 0 || !path || path.length < 2) continue;
    const c = r.coordinates;
    const n = c.length / 2;
    const along = new Float64Array(n);
    for (let k = 1; k < n; k++) along[k] = along[k - 1]! + haversineMeters(c[2 * k - 2]!, c[2 * k - 1]!, c[2 * k]!, c[2 * k + 1]!, R);
    // Every crossing of the drawn line from one cell to the next over ground too steep to climb in the open.
    const crossings: Array<{ from: number; to: number; cap: number; cells: [number, number] }> = [];
    let prev = findNearestCell(mesh, c[0]!, c[1]!, path[0]!);
    for (let k = 1; k < n; k++) {
      const next = findNearestCell(mesh, c[2 * k]!, c[2 * k + 1]!, prev);
      if (next === prev) continue;
      const u = prev;
      prev = next;
      if (!isDryLandCell(state, u) || !isDryLandCell(state, next)) continue;
      const piece = groundProfileOfCellPair(state, pairProfiles, u, next);
      if (!(piece.sustainedGrade > RAILWAY_ENGINEERING_RULES.rulingGradient) || !(piece.tunnelMeters > 0)) continue;
      const at = (along[k - 1]! + along[k]!) / 2;
      const upward = cells.elevationMeters[next]! >= cells.elevationMeters[u]!;
      const half = piece.lengthMeters / 2;
      const tunneller = tunnellerPolities.has(cells.polityId[u]!) || tunnellerPolities.has(cells.polityId[next]!);
      crossings.push({
        from: upward ? at + half - piece.tunnelMeters : at - half,
        to: upward ? at + half : at - half + piece.tunnelMeters,
        cap: tunnelCapMeters(tech.railMaturity, tunneller) * (1 + RAIL_ECONOMICS.tunnelCapTolerance),
        cells: [u, next],
      });
    }
    for (const [a, b] of spans) {
      const lo = along[Math.min(a, b)]!;
      const hi = along[Math.max(a, b)]!;
      const under = crossings.filter((x) => x.from <= hi + 1 && x.to >= lo - 1);
      if (under.length === 0 || hi - lo <= Math.max(...under.map((x) => x.cap))) continue;
      // The planned steps beside the crossing; where none can be barred (over water, or already barred), those a ring further out.
      let near = new Set<number>(under.flatMap((x) => x.cells));
      let best = -1;
      for (let ring = 0; ring < 3 && best < 0; ring++) {
        let bestFall = -1;
        for (let i = 0; i + 1 < path.length; i++) {
          const u = path[i]!;
          const v = path[i + 1]!;
          if (!near.has(u) && !near.has(v)) continue;
          // A step over water is a bridge; the planner prices only dry steps, so only those can be barred.
          if (!isDryLandCell(state, u) || !isDryLandCell(state, v)) continue;
          const fall = Math.abs(cells.elevationMeters[v]! - cells.elevationMeters[u]!);
          if (fall <= bestFall) continue;
          for (let h = mesh.cellNeighborOffsets[u]!; h < mesh.cellNeighborOffsets[u + 1]!; h++) {
            if (mesh.cellNeighborIds[h] === v && !barred.has(h)) {
              best = h;
              bestFall = fall;
            }
          }
        }
        const wider = new Set<number>(near);
        for (const u of near) for (let h = mesh.cellNeighborOffsets[u]!; h < mesh.cellNeighborOffsets[u + 1]!; h++) wider.add(mesh.cellNeighborIds[h]!);
        near = wider;
      }
      if (best >= 0) out.push(best);
    }
  }
  return out;
}

/**
 * For each drawn line that climbs faster than the ruling gradient on the ground the map shows
 * (earthworks allowed, over 2–30 km, outside its tunnels; the measure the drawing is held to), the
 * half-edge of its planned step with the greatest fall where it does so.
 */
function stepsTooSteepAsDrawn(state: WorldState, routes: ReadonlyArray<Route>): number[] {
  const { mesh, cells } = state;
  const R = state.meta.planetRadiusMeters;
  const out: number[] = [];
  for (const r of routes) {
    const path = r.cellPath;
    if (!path || path.length < 2) continue;
    const c = r.coordinates;
    const n = c.length / 2;
    const tunnels = r.tunnelSpans ?? [];
    const inTunnel = (k: number): boolean => tunnels.some(([a, b]) => k >= Math.min(a, b) && k <= Math.max(a, b));
    const h: number[] = [];
    const at: number[] = [];
    const ok: boolean[] = [];
    const cellAt: number[] = [];
    let hint = path[0]!;
    for (let k = 0; k < n; k++) {
      const seg = k === 0 ? 0 : haversineMeters(c[2 * k - 2]!, c[2 * k - 1]!, c[2 * k]!, c[2 * k + 1]!, R);
      const steps = k === 0 ? 1 : Math.max(1, Math.ceil(seg / 1000));
      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        const lon = k === 0 ? c[0]! : c[2 * k - 2]! + (c[2 * k]! - c[2 * k - 2]!) * t;
        const lat = k === 0 ? c[1]! : c[2 * k - 1]! + (c[2 * k + 1]! - c[2 * k - 1]!) * t;
        at.push(k === 0 ? 0 : at[at.length - 1]! + seg / steps);
        h.push(Math.max(0, groundElevationAt(state, lon, lat)));
        ok.push(k === 0 ? !inTunnel(0) : !inTunnel(k - 1) && !inTunnel(k));
        hint = findNearestCell(mesh, Math.fround(lon), Math.fround(lat), hint);
        cellAt.push(hint);
      }
    }
    let worst = 0;
    let wi = -1;
    let wj = -1;
    for (let i = 0; i < h.length; i++) {
      if (!ok[i]) continue;
      for (let j = i + 1; j < h.length && ok[j]; j++) {
        const run = at[j]! - at[i]!;
        if (run > 30_000) break;
        if (run < 2000) continue;
        const g = Math.max(0, Math.abs(h[j]! - h[i]!) - 2 * EARTHWORKS_METERS) / run;
        if (g > worst) (worst = g), (wi = i), (wj = j);
      }
    }
    if (worst <= RAILWAY_ENGINEERING_RULES.rulingGradient) continue;
    const near = new Set<number>(cellAt.slice(wi, wj + 1));
    let best = -1;
    let bestFall = -1;
    for (let i = 0; i + 1 < path.length; i++) {
      const u = path[i]!;
      const v = path[i + 1]!;
      if (!near.has(u) && !near.has(v)) continue;
      const fall = Math.abs(cells.elevationMeters[v]! - cells.elevationMeters[u]!);
      if (fall <= bestFall) continue;
      for (let k = mesh.cellNeighborOffsets[u]!; k < mesh.cellNeighborOffsets[u + 1]!; k++) {
        if (mesh.cellNeighborIds[k] === v) {
          best = k;
          bestFall = fall;
        }
      }
    }
    if (best >= 0) out.push(best);
  }
  return out;
}

function planEngineeredRailRoutes(
  state: WorldState,
  orderedSettlements: ReadonlyArray<Settlement>,
  riverThreshold: number,
  startRouteId: number,
  existingPinnedRailRoutes: ReadonlyArray<Route>,
  waterPortIds: ReadonlySet<number>,
  baseRoutes: ReadonlyArray<Route>,
  tech: TransportTechParams,
  barred: ReadonlySet<number>,
  spurSteps: SpurStep[],
  spurExempt: ReadonlySet<number>,
  pairProfiles: PairProfiles,
  /** Seats whose home (or late) line made a journey far round on the drawn track: no such line is laid for them. */
  noHomeSeats: ReadonlySet<number> = new Set(),
  /** Provincial seats a smaller place of theirs was put before in an earlier plan: joined in the second pass. */
  seatsFirst: ReadonlySet<number> = new Set(),
  /** `seat>station`: a second-pass line from the seat to that station made a journey far round when drawn. */
  lateBanned: ReadonlySet<string> = new Set(),
  /** `end>station`: line ends that stopped short of a station in an earlier plan, run on to it in a second try. */
  runOnFirst: ReadonlySet<string> = new Set(),
  /** `a:b` (station ids, a < b): lines between these ends crowded a station on the drawn track in an earlier plan, not laid. */
  crowdingLines: ReadonlySet<string> = new Set(),
  memo: RailPlanMemo = createRailPlanMemo(),
): Route[] {
  const { meta, mesh, cells } = state;
  const report: RailPlanReport = { capKm: {}, chargedKm: {}, planned: [], lines: [], skipped: [], bulkStationIds: [], gapsLeft: [], order: [] };
  railPlanReports.set(state, report);
  if (orderedSettlements.length < 2) return [];
  // Searches no plan has asked for since the plan before last are let go.
  memo.round++;
  memo.servicesAsked = undefined;
  for (const [key, list] of memo.legs) {
    const kept = list.filter((e) => e.round >= memo.round - 2);
    if (kept.length === 0) memo.legs.delete(key);
    else if (kept.length !== list.length) memo.legs.set(key, kept);
  }
  const R = meta.planetRadiusMeters;

  const settlementByCell = new Map<number, Settlement>();
  for (const s of orderedSettlements) {
    if (!settlementByCell.has(s.cellId)) settlementByCell.set(s.cellId, s);
  }
  const settlementCells = new Set<number>(settlementByCell.keys());
  // Only the settlement that owns its cell can be a station.
  const stationable = orderedSettlements.filter((s) => settlementByCell.get(s.cellId) === s);

  // Where track through each cell runs: the same in every plan (the same settlements on the same mesh), so worked out once; only read.
  const keptNodes = memo.nodes;
  const nodeNx = keptNodes ? keptNodes.nx : new Float64Array(mesh.cellCount);
  const nodeNy = keptNodes ? keptNodes.ny : new Float64Array(mesh.cellCount);
  /** Where track through each cell runs (see `lonLatOf`): its settlement's place, else the cell's centre. */
  const nodeLon = keptNodes ? keptNodes.lon : new Float64Array(mesh.cellCount);
  const nodeLat = keptNodes ? keptNodes.lat : new Float64Array(mesh.cellCount);
  memo.nodes ??= { nx: nodeNx, ny: nodeNy, lon: nodeLon, lat: nodeLat };
  for (let c = keptNodes ? mesh.cellCount : 0; c < mesh.cellCount; c++) {
    const s = settlementByCell.get(c);
    const [nx, ny] = s
      ? lonLatToMercatorNormalized(s.lon, s.lat)
      : lonLatToMercatorNormalized(mesh.cellLon[c]!, mesh.cellLat[c]!);
    nodeNx[c] = nx;
    nodeNy[c] = ny;
    nodeLon[c] = s ? s.lon : mesh.cellLon[c]!;
    nodeLat[c] = s ? s.lat : mesh.cellLat[c]!;
  }

  const capitals = stationable.filter((s) => s.administrativeTier === 'capital');
  const capitalCells = new Set<number>(capitals.map((s) => s.cellId));
  const heMetrics = precomputeHalfEdgeMetrics(state, riverThreshold, barred, (memo.ground ??= createHalfEdgeGround(mesh.cellNeighborIds.length)));
  const settlementById = new Map(orderedSettlements.map((s) => [s.id, s]));
  /** One more than the highest settlement id: two ids `a`, `b` make the one number `a * idSpan + b`. */
  let idSpan = 1;
  for (const s of orderedSettlements) if (s.id >= idSpan) idSpan = s.id + 1;

  // Tunnels: a step too steep to climb in the open may be tunnelled. The track holds the tunnel
  // grade from the foot of the step and runs under the part of it the ground has risen past.
  const tunnelGrade = GROUND_PROFILE_OPTS.tunnelGrade;
  const tunnellerCultures = new Set(
    state.cultures
      .filter((c) => (c.status ?? 'living') === 'living' && RAIL_ECONOMICS.tunnellerStyles.includes(c.architecturalStyle))
      .map((c) => c.id),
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
    const rules = tunnelRules;
    heMetrics.onFill = (he: number): void => {
      if (heMetrics.steep[he] !== 1) return;
      const u = heMetrics.origin[he]!;
      const v = mesh.cellNeighborIds[he]!;
      const tunneller = tunnellerPolities.has(cells.polityId[u]!) || tunnellerPolities.has(cells.polityId[v]!);
      rules.meters[he] = heMetrics.tunnelMeters[he]!;
      // The mature network is planned once, with the tunnels of a mature railway age; a maturity builds an item only once its tunnels fit that maturity's cap.
      rules.capMeters[he] = tunnelCapMeters(tech.railMaturity, tunneller) * (1 + RAIL_ECONOMICS.tunnelCapTolerance);
      if (tunneller) tunnellerHalfEdge[he] = 1;
      rules.costPerMeter[he] = tunnelCostFactor(groundFactor(u, v), tunneller);
    };
  }
  const tunnelMetersOfHalfEdge = (u: number, v: number): number => {
    const he = halfEdgeOf(u, v);
    return he >= 0 && tunnelRules && heMetrics.ensure(he) > 0 && heMetrics.steep[he] === 1 ? tunnelRules.meters[he]! : 0;
  };

  const tunnelCostOfStep = (u: number, v: number): number => {
    const he = halfEdgeOf(u, v);
    return he >= 0 && tunnelRules && heMetrics.ensure(he) > 0 ? tunnelRules.costPerMeter[he]! : 0;
  };
  /** What laying a line on the ground holds it to: the planner's own rules and prices. */
  const layRules: LayRules = {
    rulingGradient: RAILWAY_ENGINEERING_RULES.rulingGradient,
    steepGradeOnset: RAILWAY_ENGINEERING_RULES.steepGradeOnset,
    climbCostMetersPerMeter: RAILWAY_ENGINEERING_RULES.climbCostMetersPerMeter,
    curveGradeCompensationFactor: RAILWAY_ENGINEERING_RULES.curveGradeCompensationFactor,
    heightCutoffMeters: RAIL_HEIGHT_CUTOFF_METERS,
    bridgeCostFactor: RAILWAY_ENGINEERING_RULES.bridgeCostFactor,
    earthworksMeters: EARTHWORKS_METERS,
    tunnelGrade: tunnelRules ? tunnelGrade : null,
    staticMultiplier: (c, highest) => stepStaticMultiplier(state, c, c, riverThreshold, elevationPenaltyOf(highest)),
    tunnelCapMeters: (c) => tunnelCapMeters(tech.railMaturity, tunnellerPolities.has(cells.polityId[c]!)) * (1 + RAIL_ECONOMICS.tunnelCapTolerance),
    tunnelCostPerMeter: (c) => tunnelCostFactor(groundFactor(c, c), tunnellerPolities.has(cells.polityId[c]!)),
  };
  const railScratch = createRailSearchScratch(mesh.cellNeighborIds.length);
  const ringCache = (memo.rings ??= new Map<number, number[]>());
  let railGraph = new PlanarRailGraphState(state, nodeNx, nodeNy, capitalCells, ringCache);
  const landComp = computeDryLandComponents(state);
  // The straight distance between two settlements is the same whenever it is asked for: kept, by the
  // two settlements in the order given.
  // (By settlement id: `distOf[id]` is the settlement the row `distRows[id]` is for. Ids far beyond
  // the count of settlements would make the rows too long: then nothing is kept.)
  if (!memo.distOf) {
    memo.distOf = [];
    if (idSpan <= 4 * orderedSettlements.length + 4096) {
      for (const s of orderedSettlements) if (Number.isInteger(s.id) && s.id >= 0) memo.distOf[s.id] ??= s;
    }
    memo.distRows = [];
  }
  const distOf = memo.distOf;
  const distRows = memo.distRows!;
  const dist = (a: Settlement, b: Settlement): number => {
    const i = a.id;
    const j = b.id;
    if (distOf[i] !== a || distOf[j] !== b) return haversineMeters(a.lon, a.lat, b.lon, b.lat, R);
    let row = distRows[i];
    if (row === undefined) distRows[i] = row = new Float64Array(idSpan).fill(NaN);
    let m = row[j]!;
    if (m !== m) row[j] = m = haversineMeters(a.lon, a.lat, b.lon, b.lat, R);
    return m;
  };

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
  /** The chains of chainByPair in the order laid, each with its two stations (low id, high id) and its length (NaN until asked for). */
  const chainList: Array<{ lo: number; hi: number; chain: number[]; meters: number; /** Its cells' box: least and greatest lon, least and greatest lat (once asked for). */ box?: Float64Array }> = [];
  /** For each station, the stations it has a chain to, in the order the chains were laid (kept with chainByPair). */
  const joinedOf = new Map<number, number[]>();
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
      if (!chainByPair.has(key)) {
        const chain = a.id < b.id ? seg.slice() : seg.slice().reverse();
        chainByPair.set(key, chain);
        chainList.push({ lo: Math.min(a.id, b.id), hi: Math.max(a.id, b.id), chain, meters: NaN });
        (joinedOf.get(a.id) ?? joinedOf.set(a.id, []).get(a.id)!).push(b.id);
        (joinedOf.get(b.id) ?? joinedOf.set(b.id, []).get(b.id)!).push(a.id);
      }
      union(a.id, b.id);
    }
  };

  const pinnedEdges = new Set<number>();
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
  const joinedStations = (id: number): number[] => joinedOf.get(id)?.slice() ?? [];
  const stepMeters = (memo.stepMeters ??= new Float64Array(mesh.cellNeighborIds.length).fill(NaN));
  const cellMeters = (u: number, v: number): number => {
    // Between neighbouring cells (nearly every call) the distance is kept by half-edge.
    const e = mesh.cellNeighborOffsets[u + 1]!;
    for (let he = mesh.cellNeighborOffsets[u]!; he < e; he++) {
      if (mesh.cellNeighborIds[he] !== v) continue;
      let m = stepMeters[he]!;
      if (m !== m) stepMeters[he] = m = haversineMeters(mesh.cellLon[u]!, mesh.cellLat[u]!, mesh.cellLon[v]!, mesh.cellLat[v]!, R);
      return m;
    }
    return haversineMeters(mesh.cellLon[u]!, mesh.cellLat[u]!, mesh.cellLon[v]!, mesh.cellLat[v]!, R);
  };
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
   * track outside a station or a junction, fits every station it meets (`admitNewTrack`), runs
   * through stations within the station limit and through open country within the running limit,
   * gets on and off existing track at stations or at junctions in open country, visits no cell
   * twice and makes no hook near a station.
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
      if (shared[i - 1] !== shared[i] && !station) {
        // A junction in open country: on a plain cell of track (not already a junction), the branch
        // turning off the track it leaves (or joins) no more than a train turns through a station.
        if ((railGraph.nodeNeighbors.get(c)?.size ?? 0) !== 2) return { why: 'joins track at a junction already', at: i };
        if (cosOfTurn(path[i - 1]!, c, path[i + 1]!) < COS_MAX_STATION) return { why: 'leaves track too sharply', at: i };
      }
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
      const vd = heMetrics.ensure(he);
      if (vd === 0 || vd > (emergency ? 2 : 1)) return { why: 'not buildable ground', at: i };
      if (railGraph.wouldCrossExisting(he, u, v)) return { why: 'crosses track', at: i };
      // New track touches track only at stations, or at the junction where it leaves or joins it.
      if (railGraph.nodes.has(u) && !settlementCells.has(u) && !(i > 0 && shared[i - 1])) return { why: 'touches track', at: i };
      if (railGraph.nodes.has(v) && !settlementCells.has(v) && !(i + 1 < n - 1 && shared[i + 1])) return { why: 'touches track', at: i + 1 };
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
  // The same world and routes in every plan: worked out once.
  const economy = (memo.economy ??= buildRailEconomy(state, baseRoutes));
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
    for (let i = 0; i < chainList.length; i++) {
      const c = chainList[i]!;
      if (c.meters !== c.meters) c.meters = pathMeters(c.chain);
      add(c.lo, c.hi, c.meters);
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
    // The nearest station not yet done, the lower id among equals, each time: a heap of every
    // distance found, where a station comes out first at its least.
    const heap = new MinHeap();
    heap.push(from, 0);
    for (let u = heap.popId(); u >= 0; u = heap.popId()) {
      if (done.has(u)) continue;
      done.add(u);
      const d = meters.get(u)!;
      const list = links.get(u);
      if (!list) continue;
      for (let i = 0; i < list.length; i++) {
        const v = list[i]![0];
        const nm = d + list[i]![1];
        if ((meters.get(v) ?? Infinity) > nm) {
          meters.set(v, nm);
          via.set(v, u);
          heap.push(v, nm);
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
    // The same for the same two places whenever it is asked for: kept (it is only read).
    const key = `${a.id}>${b.id}`;
    let kept = memo.corridor.get(key);
    if (!kept) {
      memo.corridor.set(key, (kept = gapCorridorOf(a, b)));
      keptCorridors.add(kept);
    }
    return kept;
  };
  const keptCorridors = (memo.keptCorridors ??= new WeakSet<Uint8Array>());
  const bandsWithin = (memo.bandsWithin ??= new WeakMap<Uint8Array, WeakMap<Uint8Array, Uint8Array>>());
  const gapCorridorOf = (a: Settlement, b: Settlement): Uint8Array => {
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
    const u = heMetrics.origin[he]!;
    const v = mesh.cellNeighborIds[he]!;
    if (!isDryLandCell(state, u) || !isDryLandCell(state, v)) continue;
    stepSum += haversineMeters(mesh.cellLon[u]!, mesh.cellLat[u]!, mesh.cellLon[v]!, mesh.cellLat[v]!, R);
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
    const near = corridorAround(path, Math.max(2, Math.ceil((RULES.majorCallKm + cellKm) / cellKm)));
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
      const isMajorPlace =
        s.administrativeTier === 'capital' || (s.population >= RULES.majorPopulation && (s.administrativeTier === 'provincial' || waterPortIds.has(s.id)));
      if (!need && isCallingPlace(s) && kmToPath(s.lon, s.lat, path) < (isMajorPlace ? RULES.majorCallKm : RULES.callPlanKm)) {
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
    const had = memo.clearance.get(s.id);
    if (had) return had;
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
    const cellsOut = [...out].sort((x, y) => x - y);
    memo.clearance.set(s.id, cellsOut);
    return cellsOut;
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
  /**
   * A bridge between land cells `a` and `b` (either side of a water cell): the straight span's
   * length and the water under it, sampled every 250 m; null when the water is over
   * bridgeMaxWaterKm or the span is steeper than the ruling gradient.
   */
  const bridgeSpans = new Map<string, { meters: number; waterMeters: number } | null>();
  const bridgeSpan = (a: number, b: number): { meters: number; waterMeters: number } | null => {
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    if (bridgeSpans.has(key)) return bridgeSpans.get(key)!;
    const meters = cellMeters(a, b);
    let water = 0;
    const n = Math.max(2, Math.ceil(meters / 250));
    let at = a;
    for (let i = 1; i < n; i++) {
      const t = i / n;
      at = findNearestCell(mesh, mesh.cellLon[a]! + (mesh.cellLon[b]! - mesh.cellLon[a]!) * t, mesh.cellLat[a]! + (mesh.cellLat[b]! - mesh.cellLat[a]!) * t, at);
      if (!isDryLandCell(state, at)) water += meters / n;
    }
    const grade = Math.abs(cells.elevationMeters[b]! - cells.elevationMeters[a]!) / Math.max(1, meters);
    const out = water <= RAILWAY_ENGINEERING_RULES.bridgeMaxWaterKm * 1000 && grade <= RAILWAY_ENGINEERING_RULES.rulingGradient ? { meters, waterMeters: water } : null;
    bridgeSpans.set(key, out);
    return out;
  };
  // A step's plain cost is the same each time it is asked for in one plan: kept by half-edge (NaN: not yet worked out).
  const plainStepCosts = new Float64Array(mesh.cellNeighborIds.length).fill(NaN);
  const plainStepCost = (he: number, v: number): number => {
    const had = plainStepCosts[he]!;
    if (had === had) return had;
    return (plainStepCosts[he] = plainStepCostOf(he, v));
  };
  const plainStepCostOf = (he: number, v: number): number => {
    if (heMetrics.ensure(he) !== 1) return Infinity;
    if (gradeForbids(heMetrics, tunnelRules, he, -1, 0)) return Infinity;
    const tunnelled = heMetrics.steep[he] === 1 && tunnelRules !== undefined;
    const slope = tunnelled ? tunnelRules!.grade : heMetrics.rawSlope[he]!;
    const gradePenalty = stage1GradePenalty(slope, RAILWAY_ENGINEERING_RULES.steepGradeOnset);
    const d = heMetrics.distMeters[he]!;
    const under = tunnelled ? tunnelRules!.meters[he]! : 0;
    const climb = (tunnelled ? tunnelRules!.grade * d : heMetrics.climbMeters[he]!) * RAILWAY_ENGINEERING_RULES.climbCostMetersPerMeter;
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
  /** The end a refused line would stop short at, and the station it points at (set with neighboursWhy). */
  let stopsShort: { at: number; to: Settlement } | null = null;
  /** The two stations a refused line leaves too far apart by rail (set with neighboursWhy). */
  let farApart: [number, number] | null = null;
  /** While a refused line is run on to the station it pointed at (see the major places). */
  let runningOn = false;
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
    // Only new track counts against the landmass's rail: a line running on track already laid adds none.
    let newMeters = 0;
    for (let i = 0; i + 1 < path.length; i++) if (!railGraph.edges.has(edgeKey(path[i]!, path[i + 1]!))) newMeters += cellMeters(path[i]!, path[i + 1]!);
    kmOnLand.set(land, (kmOnLand.get(land) ?? 0) + newMeters / 1000);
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
  /** Most cells a leg runs on a track already laid before leaving it at a junction (or after joining it). */
  const JUNCTION_MAX_SHARED_CELLS = 3;
  /** Price of a metre of track run on out to a junction, in metres of new line. */
  const JUNCTION_SHARED_COST_SHARE = 1 / 3;
  const PARALLEL_COST = 2.5;
  const legScratchG = new Float64Array(mesh.cellNeighborIds.length);
  const legScratchPrev = new Int32Array(mesh.cellNeighborIds.length);
  const legScratchStamp = new Uint32Array(mesh.cellNeighborIds.length);
  let legGen = 0;
  let legStats = '';
  const dirOf = (a: number, b: number): [number, number] => unitVec(nodeNx[b]! - nodeNx[a]!, nodeNy[b]! - nodeNy[a]!);
  // dirOf along each half-edge, kept (NaN: not yet worked out).
  const heDirX = new Float64Array(mesh.cellNeighborIds.length).fill(NaN);
  const heDirY = new Float64Array(mesh.cellNeighborIds.length);
  const fillHeDir = (he: number, u: number, v: number): void => {
    const d = dirOf(u, v);
    heDirX[he] = d[0];
    heDirY[he] = d[1];
  };
  if (!memo.turnBase) {
    const total = mesh.cellNeighborIds.length;
    const base = new Uint32Array(total + 1);
    for (let he = 0; he < total; he++) {
      const v = mesh.cellNeighborIds[he]!;
      base[he + 1] = base[he]! + (mesh.cellNeighborOffsets[v + 1]! - mesh.cellNeighborOffsets[v]!);
    }
    memo.turnBase = base;
    memo.turnOf = new Float64Array(base[total]!).fill(NaN);
  }
  const turnBase = memo.turnBase;
  const turnOf = memo.turnOf!;
  // Whether each cell holds a settlement, and whether it is dry land (read at every step of a search).
  const settlementCellFlag = new Uint8Array(mesh.cellCount);
  for (const c of settlementCells) settlementCellFlag[c] = 1;
  const dryFlag = new Uint8Array(mesh.cellCount);
  for (let c = 0; c < mesh.cellCount; c++) dryFlag[c] = isDryLandCell(state, c) ? 1 : 0;
  // The search's estimate of what is left from each cell, kept for the search under way.
  const heurOf = new Float64Array(mesh.cellCount);
  const heurStamp = new Uint32Array(mesh.cellCount);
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
  const admit = (station: number, nb: number, g: PlanarRailGraphState = railGraph): number => {
    const existing = g.nodeNeighbors.get(station);
    if (!existing || existing.size === 0) return 1;
    if (existing.has(nb)) return REFUSED;
    const d = dirOf(station, nb);
    if (g.headOn.has(station)) {
      if (existing.size >= 2) return REFUSED;
      for (const t of existing) if (dot(d, dirOf(station, t)) > COS_OWN_CELL) return REFUSED;
      return 1;
    }
    const side = g.sideOf(station, nb);
    let best = REFUSED;
    for (const t of existing) {
      const cos = dot(d, dirOf(station, t));
      if (cos > COS_OWN_CELL) return REFUSED;
      if (side !== 0 && g.sideOf(station, t) === side) continue;
      if (-cos >= railGraph.startCos && -cos > best) best = -cos;
    }
    return best;
  };
  /** Whether a leg may run on track out to a junction in open country (off while lines already laid are reshaped). */
  let junctionsAllowed = true;
  /** While the last try at joining bordering capitals runs: a line may pass a village it cannot call at (see routeLine). */
  let villagesPassedAsLastResort = false;
  /** Villages the last try passes without calling from the start (see routeLine). */
  const villagesToPass = new Set<number>();
  /** Cheapest leg within the rules: no fork off track, no crossing, a turn limit, the ruling gradient. */
  const legTouchStamp = new Uint32Array(mesh.cellCount);
  let legTouched: number[] = [];
  /** Notes that the search under way reads the track, the barred steps or its band at cell `c`. */
  const touch = (c: number): void => {
    if (legTouchStamp[c] !== legGen) {
      legTouchStamp[c] = legGen;
      legTouched.push(c);
    }
  };
  // Barred steps, summed per cell they leave.
  const barredSig = new Int32Array(mesh.cellCount);
  for (const he of barred) barredSig[heMetrics.origin[he]!] = (barredSig[heMetrics.origin[he]!]! + mixBits(he, 0x3c6ef372)) | 0;
  let legSigA = 0;
  let legSigB = 0;
  /** Sums up, into legSigA/legSigB, all a search over `cellsRead` and `bucketsRead` reads of the track as it lies now. */
  const signLeg = (q: LegQuery, cellsRead: ArrayLike<number>, bucketsRead: ArrayLike<number>): void => {
    let a = 0;
    let b = 0;
    const g = railGraph;
    const { band, forbid } = q;
    for (let i = 0; i < cellsRead.length; i++) {
      const c = cellsRead[i]!;
      const ring = g.railRingDist[c]!;
      let v = ring | (g.stationRing[c]! << 8) | ((band === null ? 2 : band[c] === 1 ? 1 : 0) << 9) | ((forbid === null ? 2 : forbid[c] === 1 ? 1 : 0) << 11);
      const bs = barredSig[c]!;
      if (bs !== 0) v = mixBits(v, bs);
      if (ring === 0) {
        // A cell of track: its tracks, and its station's layout.
        let acc = 0;
        const nbs = g.nodeNeighbors.get(c);
        if (nbs) for (const t of nbs) acc = (acc + mixBits(t, 0x2545f491)) | 0;
        v = mixBits(v, acc);
        const axis = g.stationAxis.get(c);
        if (axis) v = mixFloat(mixFloat(v, axis[0]), axis[1]);
        if (g.headOn.has(c)) v = mixBits(v, 0x68bc21eb);
      }
      a = (a + mixBits(c, v)) | 0;
      b ^= mixBits(v ^ 0x5bd1e995, c);
    }
    for (let i = 0; i < bucketsRead.length; i++) {
      const k = bucketsRead[i]!;
      const sig = g.bucketSig[k]!;
      a = (a + mixBits(k ^ 0x40000000, sig)) | 0;
      b ^= mixBits(sig, k + 0x1b873593);
    }
    legSigA = a;
    legSigB = b;
  };
  /** Cheapest leg within the rules (see searchLegAnew); a search an earlier plan made over the same track and ground is read back. */
  const searchLeg = (q: LegQuery): number[] | null => {
    let key = `${q.from}|${q.after}|${q.land}|${q.maxStates ?? 0}|${railGraph.startCos}|${junctionsAllowed ? 1 : 0}|${q.inDir ? `${q.inDir[0]},${q.inDir[1]}` : ''}`;
    for (const [cell, extra] of q.goals) key += `|${cell}:${extra}`;
    let list = memo.legs.get(key);
    if (list) {
      for (let i = list.length - 1; i >= 0; i--) {
        const e = list[i]!;
        signLeg(q, e.cells, e.buckets);
        if (legSigA !== e.sigA || legSigB !== e.sigB) continue;
        e.round = memo.round;
        legStats = e.stats;
        return e.out ? e.out.slice() : null;
      }
    }
    legTouched = [];
    const bucketsRead: number[] = [];
    railGraph.recordBuckets(bucketsRead);
    let out: number[] | null;
    try {
      out = searchLegAnew(q);
    } finally {
      railGraph.recordBuckets(null);
    }
    const entry: LegMemoEntry = { cells: Int32Array.from(legTouched), buckets: Int32Array.from(bucketsRead), sigA: 0, sigB: 0, out: out ? out.slice() : null, stats: legStats, round: memo.round };
    signLeg(q, entry.cells, entry.buckets);
    entry.sigA = legSigA;
    entry.sigB = legSigB;
    if (!list) memo.legs.set(key, (list = []));
    list.push(entry);
    if (list.length > LEG_MEMO_PER_KEY) list.shift();
    return out;
  };
  const searchLegAnew = (q: LegQuery): number[] | null => {
    const startTracks = railGraph.nodeNeighbors.get(q.from);
    legGen++;
    if (legGen === 0xffffffff) {
      legScratchStamp.fill(0);
      legTouchStamp.fill(0);
      heurStamp.fill(0);
      legGen = 1;
    }
    touch(q.from);
    for (const goal of q.goals.keys()) touch(goal);
    const heap = new MinHeap();
    let legStarts = 0;
    let legClosest = Infinity;
    let arrivalsRefused = 0;
    const goalCells = [...q.goals.keys()];
    const cosLat = detCos(mesh.cellLat[q.from]! * DEG_TO_RAD);
    const heurGen = legGen;
    const heur = (c: number): number => {
      if (heurStamp[c] === heurGen) return heurOf[c]!;
      let best = Infinity;
      for (let i = 0; i < goalCells.length; i++) {
        const g = goalCells[i]!;
        const dx = (mesh.cellLon[c]! - mesh.cellLon[g]!) * cosLat;
        const dy = mesh.cellLat[c]! - mesh.cellLat[g]!;
        const d = dx * dx + dy * dy;
        if (d < best) best = d;
      }
      heurStamp[c] = heurGen;
      return (heurOf[c] = Math.sqrt(best) * KM_PER_DEG * 1000 * 0.75);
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
      touch(w);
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
    // Junctions in open country (owner, 2026-11-21: "tracks only meeting at stations is strictly
    // wrong"): a leg may run out of its station on a track already there for a few cells and leave it
    // at a junction, priced as shared track up to there; and may likewise join a track a few cells
    // short of its goal and run in on it. A junction is a plain cell of track (no station, no other
    // junction), and the branch turns off the track no more than a train runs through a station.
    const seedPrefix = new Map<number, number[]>();
    const junctionGoal = new Map<number, { suffix: number[]; extra: number }>();
    const withJunctions = junctionsAllowed;
    // Running out on another line's track to a junction saves building it but every journey still
    // runs the distance: a third of the price of new line, so a branch shares track where that saves
    // real building, not where it is a detour.
    const sharedPrice = (m: number): number => m * JUNCTION_SHARED_COST_SHARE;
    /** The cells along the track from `station` through its neighbour `t`, up to the first station or junction. */
    const trackOut = (station: number, t: number): number[] => {
      const out: number[] = [];
      let prev = station;
      let cur = t;
      for (let k = 0; k < JUNCTION_MAX_SHARED_CELLS; k++) {
        touch(cur);
        if (settlementCells.has(cur) || landComp[cur] !== q.land) break;
        const nbs = railGraph.nodeNeighbors.get(cur);
        if (!nbs || nbs.size !== 2) break;
        out.push(cur);
        const nx = [...nbs].find((x) => x !== prev);
        if (nx === undefined) break;
        prev = cur;
        cur = nx;
      }
      return out;
    };
    /**
     * A line may leave `station` on the track to `t` only where a train can run through the station
     * onto it as onto new track there (`admit`): straight on from a track at the other end.
     */
    const throughOnto = (station: number, t: number): boolean => {
      const side = railGraph.sideOf(station, t);
      for (const o of railGraph.nodeNeighbors.get(station) ?? []) {
        if (o === t || (side !== 0 && railGraph.sideOf(station, o) === side)) continue;
        if (-dot(dirOf(station, o), dirOf(station, t)) >= railGraph.startCos) return true;
      }
      return false;
    };
    for (const t of withJunctions ? [...(startTracks ?? [])].sort((a, b) => a - b) : []) {
      if (q.inDir && dot(q.inDir, dirOf(q.from, t)) < MAX_STATION_TURN_COS) continue;
      if (!q.inDir && !throughOnto(q.from, t)) continue;
      const along = trackOut(q.from, t);
      let sharedM = 0;
      let prev = q.from;
      for (let k = 0; k < along.length; k++) {
        const j = along[k]!;
        sharedM += cellMeters(prev, j);
        const trackDir = dirOf(prev, j);
        prev = j;
        for (let he = mesh.cellNeighborOffsets[j]!; he < mesh.cellNeighborOffsets[j + 1]!; he++) {
          const w = mesh.cellNeighborIds[he]!;
          touch(w);
          if (!cellOk(w) || (railGraph.nodes.has(w) && !q.goals.has(w))) continue;
          const cos = dot(trackDir, dirOf(j, w));
          if (cos < MAX_STATION_TURN_COS) continue;
          const c0 = plainStepCost(he, w);
          if (!Number.isFinite(c0) || railGraph.wouldCrossExisting(he, j, w)) continue;
          const turn = detAcos(Math.max(-1, Math.min(1, cos)));
          const g0 = sharedPrice(sharedM) + c0 + turn * turn * TURN_COST_PER_RAD2 * heMetrics.distMeters[he]!;
          if (legScratchStamp[he] === legGen && legScratchG[he]! <= g0) continue;
          legScratchStamp[he] = legGen;
          legScratchG[he] = g0;
          legScratchPrev[he] = -1;
          seedPrefix.set(he, [q.from, ...along.slice(0, k + 1)]);
          legStarts++;
          heap.push(he, g0 + heur(w));
          // The branch may run beside the track it has just left.
          for (let n = mesh.cellNeighborOffsets[j]!; n < mesh.cellNeighborOffsets[j + 1]!; n++) endZone.add(mesh.cellNeighborIds[n]!);
        }
      }
    }
    for (const [goal, goalExtra] of withJunctions ? q.goals : new Map<number, number>()) {
      for (const t of [...(railGraph.nodeNeighbors.get(goal) ?? [])].sort((a, b) => a - b)) {
        if (!throughOnto(goal, t)) continue;
        const along = trackOut(goal, t);
        let sharedM = 0;
        let prev = goal;
        for (let k = 0; k < along.length; k++) {
          const j = along[k]!;
          sharedM += cellMeters(prev, j);
          prev = j;
          const suffix = [...along.slice(0, k).reverse(), goal];
          const extra = goalExtra + sharedPrice(sharedM);
          const had = junctionGoal.get(j);
          if (!had || had.extra > extra) junctionGoal.set(j, { suffix, extra });
          for (let n = mesh.cellNeighborOffsets[j]!; n < mesh.cellNeighborOffsets[j + 1]!; n++) endZone.add(mesh.cellNeighborIds[n]!);
        }
      }
    }
    const maxStates = q.maxStates ?? 120_000;
    let settled = 0;
    let bestEnd = -1;
    let bestEndCost = Infinity;
    let bestSuffix: number[] | null = null;
    while (heap.size > 0) {
      const topKey = heap.peekKey();
      const he = heap.popId();
      const g = legScratchG[he]!;
      if (topKey - heur(mesh.cellNeighborIds[he]!) > g + 1e-6) continue;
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
        let ok = !tracks || tracks.size === 0 ? 1 : admit(v, u);
        // An arrival that leaves the line facing more than a right angle from its next call can
        // never carry on there (the next leg leaves within the station turn): it is no arrival.
        if (ok !== REFUSED && q.after >= 0 && q.after !== v && dot(dirOf(u, v), dirOf(v, q.after)) < 0) ok = REFUSED;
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
            bestSuffix = null;
          }
        }
        continue;
      }
      const jGoal = junctionGoal.get(v);
      if (jGoal && !q.goals.has(v)) {
        // Arrival at a junction: the branch joins the track facing on along it to the goal.
        const onward = dirOf(v, jGoal.suffix[0]!);
        const cos = dot(dirOf(u, v), onward);
        const lastFrom = jGoal.suffix.length >= 2 ? jGoal.suffix[jGoal.suffix.length - 2]! : v;
        const goal = jGoal.suffix[jGoal.suffix.length - 1]!;
        let ok = cos >= MAX_STATION_TURN_COS;
        if (ok && q.after >= 0 && q.after !== goal && dot(dirOf(lastFrom, goal), dirOf(goal, q.after)) < 0) ok = false;
        if (!ok) arrivalsRefused++;
        else {
          const turn = detAcos(Math.max(-1, Math.min(1, cos)));
          let extra = jGoal.extra + turn * turn * TURN_COST_PER_RAD2 * cellMeters(u, v);
          if (q.after >= 0 && q.after !== goal) {
            const t2 = detAcos(Math.max(-1, Math.min(1, dot(dirOf(lastFrom, goal), dirOf(goal, q.after)))));
            extra += t2 * t2 * 20_000;
          }
          if (g + extra < bestEndCost) {
            bestEndCost = g + extra;
            bestEnd = he;
            bestSuffix = jGoal.suffix;
          }
        }
        continue;
      }
      if (railGraph.railRingDist[v] === 0) continue;
      if (heDirX[he] !== heDirX[he]) fillHeDir(he, u, v);
      const inX = heDirX[he]!;
      const inY = heDirY[he]!;
      const atSettlement = settlementCellFlag[v] === 1;
      const limit = atSettlement ? MAX_STATION_TURN_COS : MAX_TURN_COS;
      const s0 = mesh.cellNeighborOffsets[v]!;
      const e = mesh.cellNeighborOffsets[v + 1]!;
      const turnAt = turnBase[he]! - s0;
      for (let he2 = s0; he2 < e; he2++) {
        const w = mesh.cellNeighborIds[he2]!;
        touch(w);
        if (w !== u && dryFlag[w] !== 1 && !atSettlement) {
          // A bridge: from v over the water cell w to land x beyond, the span straight.
          const ew = mesh.cellNeighborOffsets[w + 1]!;
          for (let hwx = mesh.cellNeighborOffsets[w]!; hwx < ew; hwx++) {
            const x = mesh.cellNeighborIds[hwx]!;
            touch(x);
            if (x === v || x === u || !cellOk(x) || dryFlag[x] !== 1) continue;
            if (railGraph.nodes.has(x) && !q.goals.has(x) && !junctionGoal.has(x)) continue;
            const outD = dirOf(v, x);
            const cosB = inX * outD[0] + inY * outD[1];
            if (cosB < limit) continue;
            const span = bridgeSpan(v, x);
            if (!span) continue;
            if (railGraph.wouldCrossExisting(he2, v, w) || railGraph.wouldCrossExisting(hwx, w, x)) continue;
            const turn = detAcos(Math.max(-1, Math.min(1, cosB)));
            const ng =
              g +
              span.meters * RAILWAY_ENGINEERING_RULES.bridgeCostFactor +
              Math.abs(cells.elevationMeters[x]! - cells.elevationMeters[v]!) * RAILWAY_ENGINEERING_RULES.climbCostMetersPerMeter +
              turn * turn * TURN_COST_PER_RAD2 * span.meters;
            if (legScratchStamp[hwx] === legGen && legScratchG[hwx]! <= ng) continue;
            // The step onto the water is a waypoint of the path, never a state of its own.
            if (legScratchStamp[he2] !== legGen || legScratchG[he2]! > g) {
              legScratchStamp[he2] = legGen;
              legScratchG[he2] = g;
              legScratchPrev[he2] = he;
            }
            legScratchStamp[hwx] = legGen;
            legScratchG[hwx] = ng;
            legScratchPrev[hwx] = he2;
            heap.push(hwx, ng + heur(x));
          }
          continue;
        }
        if (w === u || !cellOk(w)) continue;
        if (railGraph.railRingDist[w] === 0 && !q.goals.has(w) && !junctionGoal.has(w)) continue;
        // No running beside other track away from stations.
        if (railGraph.railRingDist[w] === 1 && railGraph.stationRing[w] !== 1 && !endZone.has(w)) continue;
        if (heDirX[he2] !== heDirX[he2]) fillHeDir(he2, v, w);
        const cos = inX * heDirX[he2]! + inY * heDirY[he2]!;
        if (cos < limit) continue;
        let c = plainStepCost(he2, w);
        if (!Number.isFinite(c) || railGraph.wouldCrossExisting(he2, v, w)) continue;
        let turn = turnOf[turnAt + he2]!;
        if (turn !== turn) turn = turnOf[turnAt + he2] = detAcos(Math.max(-1, Math.min(1, cos)));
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
    let first = bestEnd;
    for (let he = bestEnd; he >= 0; he = legScratchPrev[he]!) {
      out.push(mesh.cellNeighborIds[he]!);
      first = he;
    }
    const prefix = seedPrefix.get(first);
    if (prefix) for (let k = prefix.length - 1; k >= 0; k--) out.push(prefix[k]!);
    else out.push(q.from);
    out.reverse();
    if (bestSuffix) out.push(...bestSuffix);
    // A leg visits no cell twice.
    if (new Set(out).size !== out.length) return null;
    return out;
  };

  /**
   * Degrees of latitude beyond which a cell is farther than `reach` metres from a place, whatever its
   * longitude (a tenth of a percent over, so no cell the ellipse test would take is left out).
   */
  const ellipseLatClear = (reach: number): number => (reach / R) * (180 / Math.PI) * 1.001 + 1e-9;
  /** Settlements a path passes through (its stations), in order. */
  const stopsOn = (path: ReadonlyArray<number>): Settlement[] => path.filter((c) => settlementCells.has(c)).map((c) => settlementByCell.get(c)!);

  /**
   * A line through `stops` (settlements in order), leg by leg as one alignment: each leg carries
   * on from the heading the last one arrived with. Every place the line passes becomes a call and
   * the line is searched again; a call that cannot be made is dropped and kept clear of.
   * `endGoals`, when given, replaces the last stop: the line may end at any of those cells.
   *
   * While villagesPassedAsLastResort is set (the last try at joining bordering capitals), the line
   * passes the villages in villagesToPass without calling, and one that cannot be laid is tried
   * again passing as well one village it dropped (see routeLineOnce's `passBy`), the villages in
   * the order they were dropped.
   */
  const routeLine = (
    stopsIn: ReadonlyArray<Settlement>,
    band: Uint8Array | null,
    opts: { endGoals?: ReadonlyMap<number, number>; fixed?: ReadonlySet<number>; clear?: ReadonlyArray<number> } = {},
  ): { path: number[]; why: string } | { path: null; why: string } => {
    const base = villagesPassedAsLastResort && villagesToPass.size > 0 ? villagesToPass : null;
    const first = routeLineOnce(stopsIn, band, opts, base);
    if (first.path || !villagesPassedAsLastResort) return first;
    const ends = new Set([stopsIn[0]!.id, stopsIn[stopsIn.length - 1]!.id]);
    const villages = first.cleared.filter((id) => !ends.has(id) && !isCallingPlace(settlementById.get(id)!)).slice(0, RULES.lastResortPassTries);
    for (const id of villages) {
      const r = routeLineOnce(stopsIn, band, opts, new Set([...villagesToPass, id]));
      if (r.path) return r;
    }
    return first;
  };
  /**
   * routeLine's search. `passBy`, when given, holds villages the line may pass without calling
   * (owner, 2026-11-27, Magderfurg: where a village beside the only way through cannot be called at
   * within the rules, the line passes it rather than leave two networks apart): they are no stops,
   * and only their own cells are kept clear. Returns, with the result, the places dropped and kept clear of, in
   * the order they were dropped.
   */
  const routeLineOnce = (
    stopsIn: ReadonlyArray<Settlement>,
    band: Uint8Array | null,
    opts: { endGoals?: ReadonlyMap<number, number>; fixed?: ReadonlySet<number>; clear?: ReadonlyArray<number> },
    passBy: ReadonlySet<number> | null,
  ): ({ path: number[]; why: string } | { path: null; why: string }) & { cleared: number[] } => {
    const land = landComp[stopsIn[0]!.cellId]!;
    let stops = passBy ? stopsIn.filter((s, i) => !passBy.has(s.id) || i === 0 || i === stopsIn.length - 1) : stopsIn.slice();
    const fixed = new Set<number>(opts.fixed ?? []);
    fixed.add(stops[0]!.id);
    if (!opts.endGoals) fixed.add(stops[stops.length - 1]!.id);
    const forbid = new Uint8Array(mesh.cellCount);
    const cleared = new Set<number>((opts.clear ?? []).filter((id) => !passBy?.has(id)));
    const droppedOrder: number[] = [];
    const keepClear = (): void => {
      for (const id of cleared) for (const c of clearanceOf(settlementById.get(id)!)) forbid[c] = 1;
      for (const id of passBy ?? []) forbid[settlementById.get(id)!.cellId] = 1;
    };
    keepClear();
    const legFailures = new Map<number, number>();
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
          // The ellipse's cells that are in the band too. With no band that is the ellipse itself; with
          // a kept corridor (only read, like the ellipse) the two together are kept as well.
          const keptWith = band !== null && keptCorridors.has(band) ? (bandsWithin.get(ell) ?? bandsWithin.set(ell, new WeakMap()).get(ell)!) : null;
          const had = band === null ? ell : keptWith?.get(band);
          if (had) legBand = had;
          else {
            legBand = new Uint8Array(mesh.cellCount);
            for (let c = 0; c < mesh.cellCount; c++) legBand[c] = ell[c] === 1 && (band === null || band[c] === 1) ? 1 : 0;
            if (keptWith && band !== null) keptWith.set(band, legBand);
          }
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
        // The leg cannot be straightened within the 1.3x ellipse: try 1.37x before relaxing to full band.
        const pairK = pairKeyOf(stops[failedAt - 1]!.id, stops[failedAt]!.id);
        const curEll = ellipse.get(pairK)!;
        const sa = stops[failedAt - 1]!;
        const sb = stops[failedAt]!;
        const wideKey = `${sa.id}>${sb.id}:w`;
        if (!memo.ellipse.has(wideKey) || curEll !== memo.ellipse.get(wideKey)) {
          let wide = memo.ellipse.get(wideKey);
          if (!wide) {
            wide = new Uint8Array(mesh.cellCount);
            const reach = 1.37 * dist(sa, sb);
            const latClear = ellipseLatClear(reach);
            for (let c = 0; c < mesh.cellCount; c++) {
              const lon = mesh.cellLon[c]!;
              const lat = mesh.cellLat[c]!;
              if (Math.abs(lat - sa.lat) > latClear || Math.abs(lat - sb.lat) > latClear) continue;
              if (haversineMeters(sa.lon, sa.lat, lon, lat, R) + haversineMeters(lon, lat, sb.lon, sb.lat, R) <= reach) wide[c] = 1;
            }
            wide[sa.cellId] = 1;
            wide[sb.cellId] = 1;
            memo.ellipse.set(wideKey, wide);
          }
          ellipse.set(pairK, wide);
        } else {
          ellipse.set(pairK, new Uint8Array(0));
        }
        forbid.fill(0);
        keepClear();
        continue;
      }
      if (failedAt >= 0) {
        // Drop the call nearest the failure that is not fixed; with none left the line fails.
        // Of the two, the smaller place's call goes first (a major place keeps its call longest),
        // unless the larger has failed a leg before: then the trouble is reaching it.
        const pair = [failedAt, failedAt - 1]
          .filter((i) => !(opts.endGoals && i === stops.length - 1))
          .map((i) => stops[i]!)
          .filter((s) => s && !fixed.has(s.id));
        for (const s of pair) legFailures.set(s.id, (legFailures.get(s.id) ?? 0) + 1);
        const victim =
          pair.find((s) => legFailures.get(s.id)! >= 2 && pair.length > 1 && s.population >= Math.max(...pair.map((p) => p.population))) ??
          pair.sort((x, y) => x.population - y.population || x.id - y.id)[0];
        if (!victim) return { path: null, why: why || `no leg ${stops[failedAt - 1]!.name}–${stops[failedAt]!.name} (${legStats})`, cleared: droppedOrder };
        why = `could not call at ${victim.name}`;
        report.skipped.push({ targetId: victim.id, why: `call dropped by ${stops[0]!.name}–${stops[stops.length - 1]!.name}: no leg ${stops[failedAt - 1]!.name}–${stops[failedAt]!.name} (${legStats})`, score: 0 });
        stops = stops.filter((s) => s !== victim);
        cleared.add(victim.id);
        droppedOrder.push(victim.id);
        forbid.fill(0);
        keepClear();
        continue;
      }
      if (path.length < 2) return { path: null, why: 'no line', cleared: droppedOrder };
      const allPassed = placesPassed(path);
      // A settlement previously dropped as a call must stay clear of the line (not brushed via shared track).
      const brushedCleared = allPassed.find((n) => cleared.has(n.s.id) && !passBy?.has(n.s.id));
      if (brushedCleared) return { path: null, why: `could not keep clear of ${brushedCleared.s.name}`, cleared: droppedOrder };
      const passed = allPassed.filter((n) => !cleared.has(n.s.id) && !passBy?.has(n.s.id));
      if (passed.length === 0) {
        // No stretch between two stations winds: a winding one is searched again within its ellipse.
        let winding = false;
        for (const seg of splitAtStations(path)) {
          const a = settlementByCell.get(seg[0]!)!;
          const b = settlementByCell.get(seg[seg.length - 1]!)!;
          if (pathMeters(seg) <= 1.33 * dist(a, b)) continue;
          const key = pairKeyOf(a.id, b.id);
          if (ellipse.has(key)) continue;
          // The ellipse between two places is the same whenever it is asked for: kept (it is only read).
          const maskKey = `${a.id}>${b.id}`;
          let mask = memo.ellipse.get(maskKey);
          if (!mask) {
            mask = new Uint8Array(mesh.cellCount);
            const reach = 1.3 * dist(a, b);
            const latClear = ellipseLatClear(reach);
            for (let c = 0; c < mesh.cellCount; c++) {
              const lon = mesh.cellLon[c]!;
              const lat = mesh.cellLat[c]!;
              if (Math.abs(lat - a.lat) > latClear || Math.abs(lat - b.lat) > latClear) continue;
              if (haversineMeters(a.lon, a.lat, lon, lat, R) + haversineMeters(lon, lat, b.lon, b.lat, R) <= reach) mask[c] = 1;
            }
            mask[a.cellId] = 1;
            mask[b.cellId] = 1;
            memo.ellipse.set(maskKey, mask);
          }
          ellipse.set(key, mask);
          winding = true;
        }
        if (!winding) return { path, why: '', cleared: droppedOrder };
        stops = stopsOn(path);
        if (opts.endGoals) {
          stops.pop();
          stops.push(settlementByCell.get(path[path.length - 1]!)!);
        }
        forbid.fill(0);
        keepClear();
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
      keepClear();
    }
    return { path: null, why: why || 'calls did not settle', cleared: droppedOrder };
  };

  // New track may carry on from a station's track at up to the open-country limit, at a cost.
  railGraph.startCos = STATION_START_COS_TIERS[1];
  const report2 = report;
  const linePaths: Array<{ path: number[]; kind: RailLineKind; trunk: boolean; land: number; seat?: number; originEnds?: string }> = [];
  /** Stations a line crosses across their axis: the way its track to each neighbouring station (by cell) leaves. */
  const crossingTangent = new Map<number, Array<{ far: number; dir: [number, number] }>>();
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
      const cosLat = detCos((me.lat * Math.PI) / 180);
      const degs = (links.get(me.id) ?? []).map(([o]) => {
        const t = settlementById.get(o)!;
        return (detAtan2(t.lat - me.lat, (t.lon - me.lon) * cosLat) * 180) / Math.PI;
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
  // ---- Rail round 7 (owner rulings 2026-11-19): one network, judged with the roads and the water
  // by travel time at the default speeds. Lines are added in order of the journey hours they save
  // for the traffic between places, per kilometre of line, each one checked against every rule of
  // the network as it is laid, until the landmass has about half its paved road in rail; then the
  // capitals that still lack rail, and bordering capitals still apart, are joined.
  const SPEED = DEFAULT_TRAVEL_SPEEDS_KMH;
  /** Hours a train loses at each stretch's station stop. */
  const STOP_HOURS = 0.25;
  /** Rail a landmass is built to, as a share of its paved road before rail (owner: about half). */
  const RAIL_TARGET_SHARE = 0.5;
  /**
   * Branches and other lines laid after the capitals are joined, as a share of the main lines that
   * join them: branches lag the main lines and pass them only in a mature network (research: about
   * 1.4 to 1 on a mature system; the default is a railway age of about thirty years, owner ruling).
   * A tuning value: the owner found round 6's network too thin in branches (2026-11-19).
   */
  const BRANCH_SHARE = 1;
  const routeKmOf = (r: Route): number => {
    if ((r.lengthMeters ?? 0) > 0) return r.lengthMeters! / 1000;
    let m = 0;
    for (let i = 0; i + 3 < r.coordinates.length; i += 2) {
      m += haversineMeters(r.coordinates[i]!, r.coordinates[i + 1]!, r.coordinates[i + 2]!, r.coordinates[i + 3]!, R);
    }
    return m / 1000;
  };
  const speedOf = (r: Route): number => {
    // Paved or not is all rail reads of a road (rail-network test): every unpaved road is taken at
    // cart-road speed, so which ones were made cart roads does not move the railway.
    if (r.medium === 'land') return r.surface === 'paved-road' ? SPEED['paved-road'] : SPEED['unpaved-road'];
    if (r.medium === 'sea') return SPEED.sea;
    if (r.medium === 'river') return SPEED.river;
    return 0;
  };
  // Hours between every two settlements by road and water.
  const ids = orderedSettlements.map((s) => s.id).sort((a, b) => a - b);
  const N = ids.length;
  const idx = new Map(ids.map((id, i) => [id, i]));
  const adj: Array<Array<[number, number]>> = ids.map(() => []);
  // The hours by road and water are the same in every plan: worked out in the first, copied after.
  for (const r of memo.roadHours ? [] : baseRoutes) {
    const v = speedOf(r);
    const a = idx.get(r.fromSettlementId);
    const b = idx.get(r.toSettlementId);
    if (!(v > 0) || a === undefined || b === undefined || a === b) continue;
    const h = routeKmOf(r) / v;
    adj[a]!.push([b, h]);
    adj[b]!.push([a, h]);
  }
  const H = memo.roadHours ? memo.roadHours.slice() : new Float64Array(N * N).fill(Infinity);
  for (let s = 0; s < (memo.roadHours ? 0 : N); s++) {
    const heap = new MinHeap();
    H[s * N + s] = 0;
    heap.push(s, 0);
    while (heap.size > 0) {
      const { id: u, key } = heap.pop()!;
      if (key > H[s * N + u]! + 1e-12) continue;
      for (const [v, h] of adj[u]!) {
        const nh = key + h;
        if (nh < H[s * N + v]! - 1e-12) {
          H[s * N + v] = nh;
          heap.push(v, nh);
        }
      }
    }
  }
  memo.roadHours ??= H.slice();
  // Demand, grouped by origin.
  const demandBy = new Map<number, Array<[number, number]>>();
  for (const p of economy.pairs) {
    const a = idx.get(p.a);
    const b = idx.get(p.b);
    if (a === undefined || b === undefined) continue;
    (demandBy.get(a) ?? demandBy.set(a, []).get(a)!).push([b, p.tonnes]);
  }
  /** Tonne-hours a year a line through `stops` (settlement ids) at `legHours` between them would save. */
  const hoursSaved = (stops: ReadonlyArray<number>, legHours: ReadonlyArray<number>): number => {
    const k = stops.length;
    const at = stops.map((id) => idx.get(id)!);
    const along: number[] = [0];
    for (let i = 0; i < legHours.length; i++) along.push(along[i]! + legHours[i]!);
    let saved = 0;
    const entry = new Float64Array(k);
    for (const [a, list] of demandBy) {
      // Best time from a to each station of the line, by the line itself from where a joins it.
      for (let j = 0; j < k; j++) {
        let best = Infinity;
        for (let i = 0; i < k; i++) {
          const t = H[a * N + at[i]!]! + Math.abs(along[j]! - along[i]!);
          if (t < best) best = t;
        }
        entry[j] = best;
      }
      for (const [b, tonnes] of list) {
        const now = H[a * N + b]!;
        let best = now;
        for (let j = 0; j < k; j++) {
          const t = entry[j]! + H[at[j]! * N + b]!;
          if (t < best) best = t;
        }
        if (best < now) saved += tonnes * (Number.isFinite(now) ? now - best : 24 * 30);
      }
    }
    return saved;
  };
  // Every plan starts from the same hours and, until the plans part ways, takes the same lines in the
  // same order: what each line changed in an earlier plan is kept (`memo.taken`), and a plan still
  // taking the same lines as that one reads the changes back.
  const taken = (memo.taken ??= []);
  let takenAt = 0;
  let takenFollows = true;
  let takenKeeps = true;
  let takenCells = 0;
  for (const t of taken) takenCells += t.cells.length;
  /** Most cells of the hours kept in `memo.taken` (twelve bytes each). */
  const TAKEN_CELLS_MOST = 12_000_000;
  const rowBefore = new Float64Array(N);
  let changedCells = new Int32Array(1024);
  let changedHours = new Float64Array(1024);
  /** The hours of the whole system once a line through `stops` is laid. */
  const takeLine = (stops: ReadonlyArray<number>, legHours: ReadonlyArray<number>): void => {
    const step = takenAt++;
    const had = takenFollows ? taken[step] : undefined;
    if (had && had.stops.length === stops.length && had.hours.length === legHours.length && had.stops.every((x, i) => x === stops[i]) && had.hours.every((x, i) => x === legHours[i])) {
      const { cells: hadCells, values } = had;
      for (let i = 0; i < hadCells.length; i++) H[hadCells[i]!] = values[i]!;
      return;
    }
    // From here this plan is its own: what later lines change is kept anew.
    takenFollows = false;
    if (taken.length > step) {
      taken.length = step;
      takenCells = 0;
      for (const t of taken) takenCells += t.cells.length;
    }
    // Only while every line of this plan so far is kept (a line left out would put the later ones out of step).
    const keeping = takenKeeps && taken.length === step;
    if (!keeping) takenKeeps = false;
    let changed = 0;
    const k = stops.length;
    const at = stops.map((id) => idx.get(id)!);
    const along: number[] = [0];
    for (let i = 0; i < legHours.length; i++) along.push(along[i]! + legHours[i]!);
    const toLine = new Float64Array(N * k);
    for (let a = 0; a < N; a++) {
      for (let j = 0; j < k; j++) {
        let best = Infinity;
        for (let i = 0; i < k; i++) {
          const t = H[a * N + at[i]!]! + Math.abs(along[j]! - along[i]!);
          if (t < best) best = t;
        }
        toLine[a * k + j] = best;
      }
    }
    const fromLine = new Float64Array(k * N);
    for (let j = 0; j < k; j++) for (let b = 0; b < N; b++) fromLine[j * N + b] = H[at[j]! * N + b]!;
    // (Each station of the line in turn over the whole row: the least of the same times.)
    for (let a = 0; a < N; a++) {
      const row = a * N;
      if (keeping) rowBefore.set(H.subarray(row, row + N));
      for (let j = 0; j < k; j++) {
        const to = toLine[a * k + j]!;
        // No way to the line here: nothing it leads to is nearer.
        if (to === Infinity) continue;
        const line = j * N;
        for (let b = 0; b < N; b++) {
          const t = to + fromLine[line + b]!;
          if (t < H[row + b]!) H[row + b] = t;
        }
      }
      for (let b = 0; keeping && b < N; b++) {
        if (H[row + b] === rowBefore[b]) continue;
        if (changed === changedCells.length) {
          const cellsGrown = new Int32Array(changed * 2);
          cellsGrown.set(changedCells);
          changedCells = cellsGrown;
          const hoursGrown = new Float64Array(changed * 2);
          hoursGrown.set(changedHours);
          changedHours = hoursGrown;
        }
        changedCells[changed] = row + b;
        changedHours[changed++] = H[row + b]!;
      }
    }
    if (!keeping) return;
    taken.push({ stops: stops.slice(), hours: legHours.slice(), cells: changedCells.slice(0, changed), values: changedHours.slice(0, changed) });
    takenCells += changed;
    // Past this much kept, the rest of this plan's lines are worked out each time.
    if (takenCells > TAKEN_CELLS_MOST) takenKeeps = false;
  };
  const legHoursOf = (path: ReadonlyArray<number>): { stops: number[]; hours: number[] } => {
    const stopsIds: number[] = [];
    const hours: number[] = [];
    for (const seg of splitAtStations(path)) {
      if (stopsIds.length === 0) stopsIds.push(settlementByCell.get(seg[0]!)!.id);
      stopsIds.push(settlementByCell.get(seg[seg.length - 1]!)!.id);
      hours.push(pathMeters(seg) / 1000 / SPEED.rail + STOP_HOURS);
    }
    return { stops: stopsIds, hours };
  };

  // Rules every line is checked against as it is laid.
  /** No two stretches out of one station run to places within sideBySideDeg of each other. */
  const sideBySideOk = (path: ReadonlyArray<number>, links: Map<number, Array<[number, number]>> = railLinks(splitAtStations(path))): boolean => {
    for (const me of stopsOn(path)) {
      const cosLat = detCos((me.lat * Math.PI) / 180);
      const degs = (links.get(me.id) ?? []).map(([o]) => {
        const t = settlementById.get(o)!;
        return (detAtan2(t.lat - me.lat, (t.lon - me.lon) * cosLat) * 180) / Math.PI;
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
    return true;
  };
  /**
   * Within 80 km of every station on `path`, the track is at most 1.5 times what the stations there
   * need: their spanning tree by rail plus one radius per track at the centre (rail-shapes measure).
   */
  const densityOk = (path: ReadonlyArray<number>, links: Map<number, Array<[number, number]>> = railLinks(splitAtStations(path))): boolean => {
    const radius = RULES.densityKm * 1000;
    const pathSegs = splitAtStations(path);
    const stationIds = [...links.keys()];
    // A stretch whose box lies clear of the circle by this much has no track in it.
    const clear = radius * 1.01 + 1;
    for (const c of stopsOn(path)) {
      const cosLat = detCos((c.lat * Math.PI) / 180);
      const cLon = c.lon;
      const cLat = c.lat;
      const xOf = (lon: number): number => ((lon - cLon) * Math.PI) / 180 * R * cosLat;
      const yOf = (lat: number): number => ((lat - cLat) * Math.PI) / 180 * R;
      const inside = stationIds.filter((id) => dist(settlementById.get(id)!, c) <= radius).sort((a, b) => a - b);
      let track = 0;
      const addTrackOf = (seg: ReadonlyArray<number>): void => {
        if (seg.length < 2) return;
        let ax = xOf(nodeLon[seg[0]!]!);
        let ay = yOf(nodeLat[seg[0]!]!);
        for (let i = 0; i + 1 < seg.length; i++) {
          const bx = xOf(nodeLon[seg[i + 1]!]!);
          const by = yOf(nodeLat[seg[i + 1]!]!);
          const dx = bx - ax;
          const dy = by - ay;
          const qa = dx * dx + dy * dy;
          if (qa >= 1e-6) {
            const qb = 2 * (ax * dx + ay * dy);
            const qc = ax * ax + ay * ay - radius * radius;
            const disc = qb * qb - 4 * qa * qc;
            if (disc > 0) {
              const t0 = Math.max(0, (-qb - Math.sqrt(disc)) / (2 * qa));
              const t1 = Math.min(1, (-qb + Math.sqrt(disc)) / (2 * qa));
              if (t1 > t0) track += Math.sqrt(qa) * (t1 - t0);
            }
          }
          ax = bx;
          ay = by;
        }
      };
      // The stretches as planned, then the path's own.
      for (let k = 0; k < chainList.length; k++) {
        const ch = chainList[k]!;
        let box = ch.box;
        if (!box) {
          box = ch.box = new Float64Array([Infinity, -Infinity, Infinity, -Infinity]);
          for (const cell of ch.chain) {
            const lon = nodeLon[cell]!;
            const lat = nodeLat[cell]!;
            if (lon < box[0]!) box[0] = lon;
            if (lon > box[1]!) box[1] = lon;
            if (lat < box[2]!) box[2] = lat;
            if (lat > box[3]!) box[3] = lat;
          }
        }
        if (xOf(box[0]!) > clear || xOf(box[1]!) < -clear || yOf(box[2]!) > clear || yOf(box[3]!) < -clear) continue;
        addTrackOf(ch.chain);
      }
      for (const seg of pathSegs) addTrackOf(seg);
      let mst = 0;
      const inTree = new Set<number>([inside[0] ?? c.id]);
      const best = new Map<number, number>();
      let last = inside[0] ?? c.id;
      while (inTree.size < inside.length) {
        const from = railMetersOver(links, last).meters;
        for (const id of inside) if (!inTree.has(id)) best.set(id, Math.min(best.get(id) ?? Infinity, from.get(id) ?? Infinity));
        let next = -1;
        let d = Infinity;
        for (const id of inside) if (!inTree.has(id) && (next < 0 || best.get(id)! < d)) (next = id), (d = best.get(id)!);
        if (Number.isFinite(d)) mst += d;
        inTree.add(next);
        last = next;
      }
      const tracks = links.get(c.id)?.length ?? 0;
      if (track > RULES.densityLimit * (mst + radius * Math.max(2, tracks)) + 1) {
        neighboursWhy = `${Math.round(track / 1000)} km of track within ${RULES.densityKm} km of ${c.name}`;
        return false;
      }
    }
    return true;
  };
  /** Station sides: the side of `station` a stretch to neighbour `other` leaves by (0 when it has no axis). */
  const sideToward = (station: number, other: number): number => {
    const s = settlementById.get(station)!;
    const chain = chainByPair.get(pairKeyOf(station, other));
    if (!chain) return 0;
    return railGraph.sideOf(s.cellId, station < other ? chain[1]! : chain[chain.length - 2]!);
  };
  /**
   * After `path`, no two stations of it and others under neighbourKm (farKm) apart that a train links
   * without reversing are more than neighbourDetour (farDetour) times that apart along the run, and
   * no line ends pointed at a station under farKm ahead that is farDetour times that by rail.
   */
  /** `end>station`: whether a line can reach the station from that end at all (see the stop-short check). */
  const reachableAhead = new Map<string, boolean>();
  /** Whether a run round a ring back to a station is left out of the detour limits (see the major places). */
  let ringsAreNoJourney = false;
  /**
   * With `collect`, every station is read (not only the path's), and each pair or end that breaks a
   * limit is added to it (keyed `a~b`, `a>b` for an end stopping short) instead of the first ending
   * the check: what a line adds anywhere in the network is then the difference with and without it.
   */
  const throughRunningOk = (path: ReadonlyArray<number>, collect?: Set<string>, links: Map<number, Array<[number, number]>> = railLinks(splitAtStations(path))): boolean => {
    // Sides of stretches on the new path itself, read from the path.
    // (Keyed by the two station ids as one number, `from * idSpan + to`.)
    const pathSide = new Map<number, number>();
    for (const seg of splitAtStations(path)) {
      const a = settlementByCell.get(seg[0]!)!;
      const b = settlementByCell.get(seg[seg.length - 1]!)!;
      pathSide.set(a.id * idSpan + b.id, railGraph.sideOf(a.cellId, seg[1]!));
      pathSide.set(b.id * idSpan + a.id, railGraph.sideOf(b.cellId, seg[seg.length - 2]!));
    }
    // The side a stretch leaves a station by is read over and over below: kept while the check runs
    // (let go where a line is searched, see `reachableAhead`).
    const sideKept = new Map<number, number>();
    const side = (s: number, o: number): number => {
      const key = s * idSpan + o;
      let v = sideKept.get(key);
      if (v === undefined) sideKept.set(key, (v = pathSide.get(key) ?? sideToward(s, o)));
      return v;
    };
    const touched = collect ? [...stations].sort((x, y) => x - y) : stopsOn(path).map((s) => s.id);
    // Where a journey may turn back: a central station (a major place: passengers change there) or
    // an end station (every track on one side: trains reverse there) (owner, 2026-11-19).
    const turnsKept = new Map<number, boolean>();
    const turnsAt = (id: number): boolean => {
      let v = turnsKept.get(id);
      if (v === undefined) turnsKept.set(id, (v = turnsAtOf(id)));
      return v;
    };
    const turnsAtOf = (id: number): boolean => {
      const st = settlementById.get(id)!;
      if (st.administrativeTier === 'capital' || (st.population >= RULES.majorPopulation && (st.administrativeTier === 'provincial' || waterPortIds.has(id)))) return true;
      const sides = (links.get(id) ?? []).map(([o]) => side(id, o));
      return sides.length >= 2 && sides.every((x) => x !== 0 && x === sides[0]);
    };
    const farLimit = RULES.farKm * 1000 * RULES.farDetour;
    // The runs waiting to be carried on, by metres so far and, among equals, the order they were added.
    const runMeters: number[] = [];
    const runAt: number[] = [];
    const runPrev: number[] = [];
    const runFrom = (from: number, turns: boolean): Map<number, number> => {
      const best = new Map<number, number>();
      const seen = new Map<number, number>();
      const heap = new MinHeap();
      runMeters.length = 0;
      runAt.length = 0;
      runPrev.length = 0;
      for (const [o, m] of links.get(from) ?? []) {
        runMeters.push(m);
        runAt.push(o);
        runPrev.push(from);
        heap.push(runMeters.length - 1, m);
      }
      for (let top = heap.popId(); top >= 0; top = heap.popId()) {
        const m = runMeters[top]!;
        const at = runAt[top]!;
        const prev = runPrev[top]!;
        const key = at * idSpan + prev;
        if ((seen.get(key) ?? Infinity) <= m) continue;
        seen.set(key, m);
        if (m < (best.get(at) ?? Infinity)) best.set(at, m);
        if (m > farLimit) continue;
        const inSide = side(at, prev);
        const free = turns && turnsAt(at);
        const list = links.get(at);
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const o = list[i]![0];
          if (o === prev) continue;
          const outSide = side(at, o);
          if (!free && inSide !== 0 && outSide !== 0 && inSide === outSide) continue;
          const nm = m + list[i]![1];
          runMeters.push(nm);
          runAt.push(o);
          runPrev.push(at);
          heap.push(runMeters.length - 1, nm);
        }
      }
      return best;
    };
    // In the major places' second pass the drawn network is checked for journeys far round instead
    // (see generateEngineeredRailRoutes): the plan's reading of station sides refused seats it need not.
    for (const from of ringsAreNoJourney && !collect ? [] : touched) {
      const me = settlementById.get(from)!;
      // Pairs a train links without reversing, measured along the shortest run journeys take.
      const linked = runFrom(from, false);
      const shortest = runFrom(from, true);
      const best = new Map([...linked.keys()].map((o) => [o, Math.min(linked.get(o)!, shortest.get(o) ?? Infinity)]));
      // The search above stops at the far-round limit; a station linked only beyond it is further
      // round than any limit allows. Reachability without reversing, unbounded, finds those.
      const reach = new Set<number>();
      const seenR = new Set<number>();
      const queue: Array<[number, number]> = (links.get(from) ?? []).map(([o]) => [o, from]);
      while (queue.length > 0) {
        const [at, prev] = queue.pop()!;
        const key = at * idSpan + prev;
        if (seenR.has(key)) continue;
        seenR.add(key);
        reach.add(at);
        const inSide = side(at, prev);
        for (const [o] of links.get(at) ?? []) {
          if (o === prev) continue;
          const outSide = side(at, o);
          if (inSide !== 0 && outSide !== 0 && inSide === outSide) continue;
          queue.push([o, at]);
        }
      }
      for (const o of reach) {
        if (o === from || best.has(o)) continue;
        const d = dist(me, settlementById.get(o)!);
        const m = shortest.get(o);
        if (m !== undefined && !((d < RULES.neighbourKm * 1000 && m > RULES.neighbourDetour * d) || m > RULES.farDetour * d)) continue;
        if (d < RULES.farKm * 1000) {
          if (collect) {
            collect.add(`${Math.min(from, o)}~${Math.max(from, o)}`);
            continue;
          }
          neighboursWhy = `${me.name}~${settlementById.get(o)!.name} over ${Math.round((RULES.farKm * RULES.farDetour))} km by rail without reversing, ${Math.round(d / 1000)} km straight`;
          return false;
        }
      }
      for (const [o, m] of best) {
        // A run round a ring back to the station itself is no journey (read so where a seat or major
        // place still lacking rail is joined: Perrak, Ata and Verva were refused for rings).
        if (o === from && ringsAreNoJourney) continue;
        const d = dist(me, settlementById.get(o)!);
        // A line run on to a station it pointed at holds a town it gives its first rail only to the
        // far-round limit: rail round by a neighbour beats none (owner, 2026-11-22: Kurosladogda on the
        // coast line on to Ugano, Pinsk on its spur from Ugano, 202 km round for 98 km straight).
        const fresh = runningOn && (!stations.has(me.id) || !stations.has(o));
        if ((!fresh && d < RULES.neighbourKm * 1000 && m > RULES.neighbourDetour * d) || (d < RULES.farKm * 1000 && m > RULES.farDetour * d)) {
          if (collect) {
            collect.add(`${Math.min(from, o)}~${Math.max(from, o)}`);
            continue;
          }
          neighboursWhy = `${me.name}~${settlementById.get(o)!.name} ${Math.round(m / 1000)} km by rail without reversing, ${Math.round(d / 1000)} km straight`;
          farApart = [me.id, o];
          return false;
        }
      }
    }
    // Lines that stop short: every station with one track, near the path.
    for (const [id, list] of links) {
      if (list.length !== 1) continue;
      const me = settlementById.get(id)!;
      if (!touched.some((t) => dist(settlementById.get(t)!, me) < RULES.farKm * 1000 * 2)) continue;
      // Only an end this path makes: a path only shortens rail distances, so a stop-short at an end
      // it leaves alone is not its doing (and one excused below must not block every later line
      // near it: Changzi's end at Natchillicoo cost Kang, Quang and Pakanaskia their rail).
      if (!path.includes(me.cellId)) continue;
      const nb = list[0]![0];
      const pc = pathSide.has(id * idSpan + nb) ? splitAtStations(path).find((seg) => seg[0] === me.cellId || seg[seg.length - 1] === me.cellId) : undefined;
      let first: number;
      if (pc) first = pc[0] === me.cellId ? pc[1]! : pc[pc.length - 2]!;
      else {
        const chain = chainByPair.get(pairKeyOf(id, nb))!;
        first = (id < nb ? chain : chain.slice().reverse())[1]!;
      }
      const ahead = dirOf(first, me.cellId);
      const by = railMetersOver(links, id).meters;
      for (const [o, m] of by) {
        if (o === id) continue;
        const so = settlementById.get(o)!;
        const d = dist(me, so);
        if (d >= RULES.farKm * 1000 || m <= RULES.farDetour * d) continue;
        // A station this path makes (it had no track): the line pointed at it runs on to it once it
        // is laid (the run-on step); refusing would block the link that lets it (owner, 2026-11-20:
        // Hedelkovara–Ederva refused for Yanovgorskol's end, Yanovgorskol–Ederva for Grod's).
        if (!railGraph.nodeNeighbors.has(so.cellId) && path.includes(so.cellId)) continue;
        if (dot(ahead, dirOf(me.cellId, so.cellId)) >= detCos((RULES.stopShortConeDeg * Math.PI) / 180)) {
          // In the second pass a station no line within the rules can reach from this end is no stop:
          // the line cannot run on to it (Luxor pointed at Shirenna, past ground no leg crosses).
          if (ringsAreNoJourney && !collect) {
            const key = `${id}>${o}`;
            let reach = reachableAhead.get(key);
            if (reach === undefined) {
              reach = !!routeLine([me, so], null).path;
              reachableAhead.set(key, reach);
              sideKept.clear();
              turnsKept.clear();
            }
            if (!reach) {
              (report.unreachableAhead ??= []).push(key, `${o}>${id}`);
              continue;
            }
          }
          if (collect) {
            collect.add(`${id}>${o}`);
            continue;
          }
          neighboursWhy = `${me.name} ends heading at ${so.name}`;
          stopsShort = { at: id, to: so };
          return false;
        }
      }
    }
    return true;
  };
  /** A line's own train runs through each station between its ends without reversing. */
  const runsThrough = (path: ReadonlyArray<number>): string => {
    const segs = splitAtStations(path);
    for (let i = 0; i + 1 < segs.length; i++) {
      const at = segs[i]![segs[i]!.length - 1]!;
      const inFirst = segs[i]![segs[i]!.length - 2]!;
      const outFirst = segs[i + 1]![1]!;
      const back = dirOf(at, inFirst);
      const on = dirOf(at, outFirst);
      // Leaving on the side it came in by: the line turns back on itself here.
      const sIn = railGraph.sideOf(at, inFirst);
      const sOut = railGraph.sideOf(at, outFirst);
      if ((sIn !== 0 && sOut !== 0 && sIn === sOut) || dot(back, on) > 0) return `turns back on itself at ${settlementByCell.get(at)!.name}`;
    }
    return '';
  };
  const rulesHold = (path: ReadonlyArray<number>, crowdingIn = true, sideBySideIn = true): string => {
    // A seat joined in the major places' second pass is held as a home line is (neither the crowding
    // limit nor two tracks leaving a station close together holds it back); the drawn network is
    // checked for journeys made far round afterwards (see generateEngineeredRailRoutes).
    const crowding = crowdingIn && !ringsAreNoJourney;
    const sideBySide = sideBySideIn && !ringsAreNoJourney;
    stopsShort = null;
    farApart = null;
    const back = runsThrough(path);
    if (back) return back;
    if (ringClosedBy(path) < RULES.minRingKm * 1000) return 'closes a short ring';
    // The three checks below read the same links (none of them lays track or changes them).
    let links: Map<number, Array<[number, number]>> | null = null;
    const linksOf = (): Map<number, Array<[number, number]>> => (links ??= railLinks(splitAtStations(path)));
    if (sideBySide && !sideBySideOk(path, linksOf())) return neighboursWhy;
    if (crowding && !densityOk(path, linksOf())) return neighboursWhy;
    if (!throughRunningOk(path, undefined, linksOf())) return neighboursWhy;
    return '';
  };

  // Straight track: each stretch pulled tight into straight runs of cells wherever the straight
  // line is open ground (owner, 2026-11-19: rail runs straight; arcs are a defect).
  /** The cells the straight line from cell a to cell b crosses, in order (null if they are not a chain of neighbours). */
  const rasterLine = (a: number, b: number, _maxSteps: number): number[] | null => {
    const key = a * mesh.cellCount + b;
    let line = memo.raster.get(key);
    if (line === undefined) memo.raster.set(key, (line = rasterLineOf(a, b)));
    return line;
  };
  const rasterLineOf = (a: number, b: number): number[] | null => {
    const [lonA, latA] = lonLatOf(a);
    const [lonB, latB] = lonLatOf(b);
    const km = haversineMeters(lonA, latA, lonB, latB, R) / 1000;
    const n = Math.max(8, Math.ceil((km / cellKm) * 24));
    const out = [a];
    for (let i = 1; i <= n; i++) {
      const t = i / n;
      const c = i === n ? b : findNearestCell(mesh, lonA + (lonB - lonA) * t, latA + (latB - latA) * t, out[out.length - 1]!);
      if (c === out[out.length - 1]) continue;
      if (halfEdgeOf(out[out.length - 1]!, c) < 0) return null;
      // Drop any grazing corner cell when the previous and next cells are already direct neighbors.
      if (out.length >= 2 && halfEdgeOf(out[out.length - 2]!, c) >= 0) out.pop();
      out.push(c);
    }
    return out[out.length - 1] === b ? out : null;
  };
  let stationCellsAll = new Set<number>();
  const pieceOk = (cellsP: ReadonlyArray<number>, own: ReadonlySet<number>, land: number, g: PlanarRailGraphState): boolean => {
    for (let k = 1; k < cellsP.length; k++) {
      const u = cellsP[k - 1]!;
      const v = cellsP[k]!;
      const he = halfEdgeOf(u, v);
      if (he < 0) return false;
      if (landComp[v] !== land || heMetrics.ensure(he) !== 1) return false;
      if (heMetrics.steep[he] === 1) return false;
      if (g.wouldCrossExisting(he, u, v)) return false;
      if (k < cellsP.length - 1) {
        if (settlementCells.has(v)) return false;
        if (g.nodes.has(v)) return false;
        if (own.has(v)) return false;
        // No track within two cells of other track away from stations (rail-traceable), and none
        // next to a settlement that is not a station (a line calls or stays clear).
        if (g.railRingDist[v]! <= 2 && g.stationRing[v] !== 1) return false;
        for (let he2 = mesh.cellNeighborOffsets[v]!; he2 < mesh.cellNeighborOffsets[v + 1]!; he2++) {
          const nb = mesh.cellNeighborIds[he2]!;
          if (settlementCells.has(nb) && !stationCellsAll.has(nb)) return false;
        }
      }
    }
    return true;
  };
  /** Which track rule a straight piece breaks first (pieceOk's reasons), for reports. */
  const pieceWhy = (cellsP: ReadonlyArray<number>, own: ReadonlySet<number>, land: number, g: PlanarRailGraphState): string => {
    for (let k = 1; k < cellsP.length; k++) {
      const u = cellsP[k - 1]!;
      const v = cellsP[k]!;
      const he = halfEdgeOf(u, v);
      const name = settlementByCell.get(v)?.name ?? `cell ${v}`;
      if (he < 0) return 'a gap';
      if (landComp[v] !== land || heMetrics.ensure(he) !== 1) return `off dry land at ${name}`;
      if (heMetrics.steep[he] === 1) return `too steep at ${name}`;

      if (g.wouldCrossExisting(he, u, v)) return `crosses track at ${name}`;
      if (k < cellsP.length - 1) {
        if (settlementCells.has(v)) return `through ${name}`;
        if (g.nodes.has(v)) return `onto other track at ${name}`;
        if (own.has(v)) return 'over itself';
        if (g.railRingDist[v]! <= 2 && g.stationRing[v] !== 1) return `beside other track at ${name}`;
      }
    }
    return 'next to a town';
  };
  /**
   * Whether a step from station cell `st` to `nb` may leave it, `prev` being the line's own cell on
   * the station's other side (or -1). The line carries straight on from its own track there, within
   * the station turn, and runs along no other line's track; only a line that ends at the station
   * must carry on from a track already there. (Straightening a line, `g` holds every line but its
   * own: asking it to continue another line's track kept a line through a junction from running
   * straight, and drew it in an arc.)
   */
  const leavesStation = (st: number, nb: number, prev: number, g: PlanarRailGraphState): boolean => {
    const tracks = g.nodeNeighbors.get(st);
    if (tracks && tracks.has(nb)) return false;
    if (tracks) {
      const d = dirOf(st, nb);
      for (const t of tracks) if (dot(d, dirOf(st, t)) > COS_OWN_CELL) return false;
    }
    if (prev >= 0) return dot(dirOf(prev, st), dirOf(st, nb)) >= MAX_STATION_TURN_COS;
    if (tracks && tracks.size > 0) return admit(st, nb, g) !== REFUSED;
    return true;
  };
  /**
   * A line that doubles back at a station (turning more than a right angle there, by where the
   * stations stand) to call at a place on no other line runs straight past instead, where a
   * straight piece from the station before to the station after keeps every rule (owner,
   * 2026-11-19: the Elen–Tianming link ran from Aniqual down to Amana and back up to Aniquet).
   */
  const skipDetours = (path: ReadonlyArray<number>, g: PlanarRailGraphState): number[] => {
    let cur = path.slice();
    const land = landComp[cur[0]!]!;
    for (let guard = 0; guard < 16; guard++) {
      const segs = splitAtStations(cur);
      let changed = false;
      for (let i = 0; i + 1 < segs.length && !changed; i++) {
        const A = segs[i]![0]!;
        const B = segs[i]![segs[i]!.length - 1]!;
        const C = segs[i + 1]![segs[i + 1]!.length - 1]!;
        // B on another line stays served by it (owner, 2026-11-20: the Elen line dipped to Amana and
        // back again once Amana had its own leg to Pelenoron) — where that line still reaches this
        // one without it, so nothing hanging off B is cut off.
        if (dot(dirOf(A, B), dirOf(B, C)) >= 0) continue;
        if (g.nodes.has(B)) {
          const mine = new Set(cur);
          mine.delete(B);
          const seen = new Set([B]);
          const stack = [B];
          let reaches = false;
          while (stack.length && !reaches) {
            const u = stack.pop()!;
            for (const w of g.nodeNeighbors.get(u) ?? []) {
              if (mine.has(w)) reaches = true;
              if (!seen.has(w)) seen.add(w), stack.push(w);
            }
          }
          if (!reaches) continue;
        }
        const r = rasterLine(A, C, 0);
        if (!r) continue;
        const before = segs.slice(0, i).flatMap((sg, k) => (k === 0 ? sg : sg.slice(1)));
        const after = segs.slice(i + 2).flatMap((sg) => sg.slice(1));
        const own = new Set([...before, ...after]);
        own.delete(A);
        own.delete(C);
        if (!pieceOk(r, own, land, g)) continue;
        const intoA = before.length >= 2 ? before[before.length - 2]! : -1;
        const outC = after.length >= 1 ? after[0]! : -1;
        if (!leavesStation(A, r[1]!, intoA, g)) continue;
        if (!leavesStation(C, r[r.length - 2]!, outC, g)) continue;
        const next = [...(before.length ? before : [A]), ...r.slice(1), ...after];
        if (new Set(next).size !== next.length) continue;
        cur = next;
        changed = true;
      }
      if (!changed) break;
    }
    return cur;
  };
  /** Cost on the ground of open line along a piece, m of level line (Infinity where too steep to climb in the open). */
  const groundCostOf = (p: GroundProfile): number =>
    p.sustainedGrade > RAILWAY_ENGINEERING_RULES.rulingGradient
      ? Infinity
      : p.lengthMeters * elevationPenaltyOf(p.highestMeters) * stage1GradePenalty(p.sustainedGrade, RAILWAY_ENGINEERING_RULES.steepGradeOnset) +
        p.climbMeters * RAILWAY_ENGINEERING_RULES.climbCostMetersPerMeter;
  const straightGroundCost = (a: number, b: number): number => {
    const key = a * mesh.cellCount + b;
    let cost = memo.straightCost.get(key);
    if (cost === undefined) {
      const [la, aa] = lonLatOf(a);
      const [lb, ab] = lonLatOf(b);
      cost = groundCostOf(groundProfileOfPiece(state, la, aa, lb, ab, GROUND_PROFILE_OPTS));
      memo.straightCost.set(key, cost);
    }
    return cost;
  };
  /** The same price for the way through `seg` from index i to j, step by step as the planner priced it. */
  const wayGroundCost = (seg: ReadonlyArray<number>, i: number, j: number): number => {
    let sum = 0;
    for (let k = i; k < j; k++) {
      const u = seg[k]!;
      const v = seg[k + 1]!;
      if (!isDryLandCell(state, u) || !isDryLandCell(state, v)) {
        // A bridge: its span priced as the planner prices bridges.
        sum += cellMeters(u, v) * RAILWAY_ENGINEERING_RULES.bridgeCostFactor;
        continue;
      }
      const he = halfEdgeOf(u, v);
      sum += he >= 0 ? groundCostOf(halfEdgeProfile(state, he, u, v)) : straightGroundCost(u, v);
    }
    return sum;
  };
  const pullTight = (path: ReadonlyArray<number>, g: PlanarRailGraphState): number[] => {
    const land = landComp[path[0]!]!;
    const out: number[] = [path[0]!];
    const segs = splitAtStations(path);
    for (let si = 0; si < segs.length; si++) {
      const seg = segs[si]!;
      const n = seg.length - 1;
      if (n < 2) {
        out.push(...seg.slice(1));
        continue;
      }
      const own = new Set<number>([...out, ...path]);
      for (const c of seg) own.delete(c);
      const intoStart = out.length >= 2 ? out[out.length - 2]! : -1;
      // Where the line goes on from this stretch's end: the next stretch is pulled straight too, so
      // its direction is toward its far station, not along its old first cell.
      const nextAfter = si + 1 < segs.length ? segs[si + 1]![segs[si + 1]!.length - 1]! : -1;
      // Calling places near the stretch that it does not pass already: pulled tight, it may not come
      // within calling distance of one without calling there (the planner's rule; owner standard: a
      // line passing a town of 5,000 within 30 km calls).
      const reachKm = cellMeters(seg[0]!, seg[n]!) / 1000 + RULES.majorCallKm + cellKm;
      const callLimit = (x: Settlement): number =>
        x.administrativeTier === 'capital' || (x.population >= RULES.majorPopulation && (x.administrativeTier === 'provincial' || waterPortIds.has(x.id))) ? RULES.majorCallKm : RULES.callPlanKm;
      const watch = (settlementsOnLand.get(land) ?? []).filter(
        (x) => isCallingPlace(x) && !stationCellsAll.has(x.cellId) && dist(x, settlementByCell.get(seg[0]!)!) / 1000 < reachKm && kmToPath(x.lon, x.lat, seg) >= callLimit(x),
      );
      /** A straight piece from seg[i] to seg[j] that keeps the station rules at whichever ends are stations. */
      const fits = (r: ReadonlyArray<number>, i: number, j: number, pulledSoFar: ReadonlyArray<number>): boolean => {
        // Straightened only where it is no dearer on the ground (spec 2026-11-20): the straight line
        // between the two cells, priced on the ground, costs no more than the way it replaces.
        // Track it runs on with another line (out to a junction) stays as it is.
        for (let k = i; k < j; k++) if (g.edges.has(edgeKey(seg[k]!, seg[k + 1]!))) return false;
        if (!(straightGroundCost(seg[i]!, seg[j]!) <= wayGroundCost(seg, i, j))) return false;
        if (!pieceOk(r, new Set([...own, ...pulledSoFar]), land, g)) return false;
        if (watch.some((x) => kmToPath(x.lon, x.lat, r) < callLimit(x))) return false;
        if (i === 0 && !leavesStation(seg[0]!, r[1]!, intoStart, g)) return false;
        if (j === n && !leavesStation(seg[n]!, r[r.length - 2]!, si + 1 < segs.length ? segs[si + 1]![1]! : -1, g)) return false;
        if (j === n && nextAfter >= 0 && dot(dirOf(r[r.length - 2]!, seg[n]!), dirOf(seg[n]!, nextAfter)) < MAX_STATION_TURN_COS) return false;
        return true;
      };
      const pulled: number[] = [seg[0]!];
      let i = 0;
      while (i < n) {
        let found: number[] | null = null;
        let j = n;
        for (; j > i + 1; j--) {
          const r = rasterLine(seg[i]!, seg[j]!, 0);
          if (r && fits(r, i, j, pulled.slice(0, -1))) {
            found = r;
            break;
          }
        }
        if (i === 0 && j === n && found && report.notStraight) {
          const sa = settlementByCell.get(seg[0]!)!.id;
          const sb = settlementByCell.get(seg[n]!)!.id;
          delete report.notStraight[`${Math.min(sa, sb)}:${Math.max(sa, sb)}`];
        }
        if (i === 0 && j !== n) {
          // Not straight end to end: the rule that held the straight line back, for the report.
          const r = rasterLine(seg[0]!, seg[n]!, 0);
          const own0 = new Set([...own]);
          let why = '';
          if (!r) why = 'no straight run of cells';
          else if (seg.some((c, k) => k < n && g.edges.has(edgeKey(c, seg[k + 1]!)))) why = 'runs on another line\'s track';
          else if (!(straightGroundCost(seg[0]!, seg[n]!) <= wayGroundCost(seg, 0, n))) why = 'dearer on the ground';
          else if (!pieceOk(r, own0, land, g)) why = pieceWhy(r, own0, land, g);
          else if (watch.some((x) => kmToPath(x.lon, x.lat, r) < callLimit(x))) why = 'would pass a town without calling';
          else if (!leavesStation(seg[0]!, r[1]!, intoStart, g) || !leavesStation(seg[n]!, r[r.length - 2]!, si + 1 < segs.length ? segs[si + 1]![1]! : -1, g)) why = "leaves a station off its axis";
          else why = 'turns too far into the next stretch';
          const sa = settlementByCell.get(seg[0]!)!.id;
          const sb = settlementByCell.get(seg[n]!)!.id;
          (report.notStraight ??= {})[`${Math.min(sa, sb)}:${Math.max(sa, sb)}`] = why;
        }
        if (!found) {
          pulled.push(seg[i + 1]!);
          i++;
          continue;
        }
        pulled.push(...found.slice(1));
        i = j;
      }
      out.push(...(new Set(pulled).size === pulled.length ? pulled.slice(1) : seg.slice(1)));
    }
    return new Set(out).size === out.length ? out : path.slice();
  };

  /**
   * A line meets a station along its axis: real through stations turn 0–10°, 20–30° at most, and
   * the line spends its change of direction on the open line (reports/Rail curvature and station
   * alignment.md). Where a stretch's first cell lies more than SQUARE_DEG off the axis of a station
   * other lines already use, the drawn line must hook round to come in straight (owner, 2026-11-22:
   * Pakanaskia–Okintelle, "a more sweeping motion"); the stretch is routed again so that it
   * leaves within SQUARE_DEG of the axis (on track already there out to a junction where the axis
   * cells are taken), where that costs at most SQUARE_COST_SHARE times as much on the ground.
   */
  const SQUARE_DEG = 30;
  const SQUARE_COST_SHARE = 1.25;
  /**
   * Running on along another line's track to its end is overlap the map shows (owner, 2026-11-22: "less
   * overlap"): priced as new line, so a line running on joins the track near its end, not early.
   */
  const RUN_ON_SHARED_SHARE = 0.6;
  const sqG = new Float64Array(mesh.cellNeighborIds.length);
  const sqPrev = new Int32Array(mesh.cellNeighborIds.length);
  const sqStamp = new Uint32Array(mesh.cellNeighborIds.length);
  /**
   * The drawn river each cell holds (-1: none). A river is drawn through the cells it drains, so a line
   * laid along those cells weaves over it, crossing twice where once would do (owner, 2026-11-22:
   * Pakanaskia–Okintelle, Abilley–Natchillicoo–Chee). A line takes a river's cell only to cross it.
   */
  const riverOfCell = new Int32Array(mesh.cellCount).fill(-1);
  for (const rv of state.rivers) {
    const c = rv.coordinates;
    let hint = 0;
    for (let k = 0; k + 1 < c.length; k += 2) {
      hint = findNearestCell(mesh, c[k]!, c[k + 1]!, hint);
      riverOfCell[hint] = rv.id;
    }
  }
  /** What a step into a river's cell costs on top of the ground: a bridge, m. */
  const RIVER_CELL_COST_M = 5_000;
  /** River cells of `p` between its ends, as their cost. */
  const riverCost = (p: ReadonlyArray<number>, i: number, j: number): number => {
    let m = 0;
    for (let k = Math.max(1, i + 1); k < Math.min(p.length - 1, j); k++) if (riverOfCell[p[k]!]! >= 0) m += RIVER_CELL_COST_M;
    return m;
  };
  /** Whether `seg` runs along a river: two or more of its inner cells are the same river's. */
  const hugsRiver = (seg: ReadonlyArray<number>): boolean => {
    const seen = new Map<number, number>();
    for (let k = 1; k + 1 < seg.length; k++) {
      const r = riverOfCell[seg[k]!]!;
      if (r < 0) continue;
      const n = (seen.get(r) ?? 0) + 1;
      if (n >= 2) return true;
      seen.set(r, n);
    }
    return false;
  };
  let sqGen = 0;
  const squareEnds = (path: ReadonlyArray<number>, g: PlanarRailGraphState, runOn = true): number[] => {
    const cosSq = detCos(SQUARE_DEG * DEG_TO_RAD);
    const land = landComp[path[0]!]!;
    const segs = splitAtStations(path);
    let out: number[] = [path[0]!];
    /** Whether leaving station `st` to cell `nb` is within the square limit of its axis (true where it has none or no other track). */
    const squareAt = (st: number, nb: number): boolean => {
      const axis = g.stationAxis.get(st);
      if (!axis || (g.nodeNeighbors.get(st)?.size ?? 0) === 0) return true;
      const d = dirOf(st, nb);
      return Math.abs(d[0] * axis[0] + d[1] * axis[1]) >= cosSq;
    };
    /**
     * The end of station `st` a stretch heading for `sight` (its cell some way out) is drawn leaving by:
     * the end it heads for, or, nearly square to the axis, the end opposite the track it lines up with
     * best (the drawing's rule, below). Changing ends would change which lines trains run on to.
     */
    const drawnEnd = (st: number, sight: number): number => {
      const axis = g.stationAxis.get(st);
      if (!axis) return 0;
      const d = dirOf(st, sight);
      const along = d[0] * axis[0] + d[1] * axis[1];
      if (Math.abs(along) >= 0.5) return along >= 0 ? 1 : -1;
      let partner = -1;
      let bestCos = -Infinity;
      for (const t of g.nodeNeighbors.get(st) ?? []) {
        const c = -dot(d, dirOf(st, t));
        if (c > bestCos) (bestCos = c), (partner = t);
      }
      return partner >= 0 ? -g.sideOf(st, partner) : along >= 0 ? 1 : -1;
    };
    /**
     * Whether another line comes into `st` nearly square to its axis (heading 30 km out): its drawn
     * end follows the track it lines up with best, so turning this stretch could flip it onto
     * another line, and trains would run on where they did not.
     */
    const sideOnOther = (st: number): boolean => {
      const axis = g.stationAxis.get(st);
      if (!axis) return false;
      for (const l of linePaths) {
        if (l.path === path) continue;
        const i = l.path.indexOf(st);
        if (i < 0) continue;
        for (const cells of [l.path.slice(i + 1), l.path.slice(0, i).reverse()]) {
          if (cells.length === 0) continue;
          const sight = cells.find((c) => cellMeters(st, c) >= 30_000) ?? cells[cells.length - 1]!;
          const d = dirOf(st, sight);
          if (Math.abs(d[0] * axis[0] + d[1] * axis[1]) < 0.5) return true;
        }
      }
      return false;
    };
    /**
     * Whether another line's dead-end spur hangs at `st`: a spur is dropped where every way on turns more
     * than a right angle, so turning the tracks it would carry on onto could cost its town its rail
     * (Bixian: straightening the Yingzixiangz line left Jingxianyuji's spur at under a right angle).
     */
    const spurAt = (st: number): number => {
      // Only where the spur's one way on is this line (it is the station's only other track).
      if ((g.nodeNeighbors.get(st)?.size ?? 0) !== 1) return -1;
      for (const t of g.nodeNeighbors.get(st) ?? []) {
        let prev = st;
        let cur = t;
        let sight = -1;
        for (let k = 0; k < 64; k++) {
          if (sight < 0 && cellMeters(st, cur) >= 15_000) sight = cur;
          if (settlementCells.has(cur)) {
            if (cur !== st && (g.nodeNeighbors.get(cur)?.size ?? 0) === 1 && !path.includes(cur)) return sight >= 0 ? sight : cur;
            break;
          }
          const nbs = g.nodeNeighbors.get(cur);
          if (!nbs || nbs.size !== 2) break;
          const nx = [...nbs].find((x) => x !== prev);
          if (nx === undefined) break;
          prev = cur;
          cur = nx;
        }
      }
      return -1;
    };
    /** A re-route keeps a hanging spur's way on: 15 km out, this stretch and the spur stay at least 100° apart. */
    const SPUR_WAY_ON_COS = detCos(100 * DEG_TO_RAD);
    const keepsSpur = (st: number, cellsOut: ReadonlyArray<number>): boolean => {
      const sp = spurAt(st);
      if (sp < 0) return true;
      const mine = cellsOut.find((c) => cellMeters(st, c) >= 15_000) ?? cellsOut[cellsOut.length - 1]!;
      return dot(dirOf(st, mine), dirOf(st, sp)) <= SPUR_WAY_ON_COS;
    };
    /** Square at `st` and leaving by the end `end` the stretch was drawn leaving by. */
    const squareSameEnd = (st: number, nb: number, end: number): boolean => squareAt(st, nb) && (end === 0 || g.sideOf(st, nb) === end);
    /**
     * At a station only this line uses, the line runs on through it: the step to `nb` carries on from
     * its step on the other side (`other`, or none) within OWN_THROUGH_DEG (owner, 2026-11-22: "the rail
     * wiggles at each of the stations"; Kremenezhere: the Izbov line left 74° round from the Grov line).
     */
    const OWN_THROUGH_COS = detCos(45 * DEG_TO_RAD);
    /** Tracks this line has at station `st`: one where it ends there, two where it runs through. */
    const ownTracksAt = (st: number): number => (st === path[0] || st === path[path.length - 1] ? 1 : 2);
    /** Whether `st` then has just two tracks in all, so takes its axis from them as laid (not from its plan). */
    const twoTrack = (st: number): boolean => (g.nodeNeighbors.get(st)?.size ?? 0) + ownTracksAt(st) === 2;
    const throughOwn = (st: number, nb: number, other: number): boolean => {
      // The station then has two tracks in all: this line's on the other side, or another line's one
      // track where this line ends here (its axis is taken from the two as laid, so the line runs on).
      const tr = g.nodeNeighbors.get(st);
      const n0 = tr?.size ?? 0;
      const o = n0 === 0 ? other : n0 === 1 && other < 0 ? [...tr!][0]! : -1;
      return o < 0 || -dot(dirOf(st, nb), dirOf(st, o)) >= OWN_THROUGH_COS;
    };
    for (let si = 0; si < segs.length; si++) {
      const seg = segs[si]!;
      const n = seg.length - 1;
      const a = seg[0]!;
      const b = seg[n]!;
      const intoA = out.length >= 2 ? out[out.length - 2]! : -1;
      const afterB = si + 1 < segs.length ? segs[si + 1]![1]! : -1;
      if (
        n < 1 ||
        ((twoTrack(a) ? throughOwn(a, seg[1]!, intoA) : squareAt(a, seg[1]!)) && (twoTrack(b) ? throughOwn(b, seg[n - 1]!, afterB) : squareAt(b, seg[n - 1]!)) && !hugsRiver(seg)) ||
        sideOnOther(a) ||
        sideOnOther(b)
      ) {
        out.push(...seg.slice(1));
        continue;
      }
      const own = new Set<number>([...out, ...path]);
      for (const c of seg) own.delete(c);
      const intoStart = out.length >= 2 ? out[out.length - 2]! : -1;
      const nextAfter = si + 1 < segs.length ? segs[si + 1]![1]! : -1;
      // The end of a station a stretch leaves by is the side it heads for some way out (as drawn).
      const sightOf = (st: number, cells: ReadonlyArray<number>): number => cells.find((c) => cellMeters(st, c) >= 30_000) ?? cells[cells.length - 1]!;
      const wasA = drawnEnd(a, sightOf(a, seg.slice(1)));
      const wasB = drawnEnd(b, sightOf(b, seg.slice(0, -1).reverse()));
      const reachKm = cellMeters(a, b) / 1000 + RULES.majorCallKm + cellKm;
      const callLimit = (x: Settlement): number =>
        x.administrativeTier === 'capital' || (x.population >= RULES.majorPopulation && (x.administrativeTier === 'provincial' || waterPortIds.has(x.id))) ? RULES.majorCallKm : RULES.callPlanKm;
      const watch = (settlementsOnLand.get(land) ?? []).filter(
        (x) => isCallingPlace(x) && !stationCellsAll.has(x.cellId) && dist(x, settlementByCell.get(a)!) / 1000 < reachKm && kmToPath(x.lon, x.lat, seg) >= callLimit(x),
      );
      const oldCost = wayGroundCost(seg, 0, n) + riverCost(seg, 0, n);
      // A stretch through a tunnel the ground price cannot cost is left as it is.
      if (!Number.isFinite(oldCost)) {
        out.push(...seg.slice(1));
        continue;
      }
      const budget = SQUARE_COST_SHARE * oldCost;
      const direct = cellMeters(a, b);
      /** Far stations a line may run on to (the ends of lines it may join), whose way is searched too. */
      const runOnFar: number[] = [];
      const inEllipse = (c: number): boolean =>
        cellMeters(a, c) + cellMeters(c, b) <= 1.5 * direct + 2 * cellKm * 1000 ||
        runOnFar.some((f) => {
          const other = f === a || cellMeters(f, a) > cellMeters(f, b) ? a : b;
          return cellMeters(other, c) + cellMeters(c, f) <= 1.5 * cellMeters(other, f) + 2 * cellKm * 1000;
        });
      const stepOk = (u: number, v: number, he: number): boolean => {
        if (landComp[v] !== land || heMetrics.ensure(he) !== 1 || heMetrics.steep[he] === 1) return false;
        if (g.wouldCrossExisting(he, u, v)) return false;
        if (v === b) return true;
        if (settlementCells.has(v) || g.nodes.has(v) || own.has(v) || !inEllipse(v)) return false;
        // Beside other track only near the stretch's ends and junctions, where a branch parts from
        // the track it leaves (as the line search allows); a cell further off costs as parallel track.
        if (g.railRingDist[v] === 1 && g.stationRing[v] !== 1 && !endZone.has(v)) return false;
        for (let h2 = mesh.cellNeighborOffsets[v]!; h2 < mesh.cellNeighborOffsets[v + 1]!; h2++) {
          const nb = mesh.cellNeighborIds[h2]!;
          if (settlementCells.has(nb) && !stationCellsAll.has(nb)) return false;
        }
        return true;
      };
      const endZone = new Set<number>();
      for (const c0 of [a, b]) {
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
      const stepCost = (u: number, v: number, he: number): number =>
        (!isDryLandCell(state, u) || !isDryLandCell(state, v) ? cellMeters(u, v) * RAILWAY_ENGINEERING_RULES.bridgeCostFactor : groundCostOf(halfEdgeProfile(state, he, u, v))) *
        (v !== b && g.railRingDist[v]! <= 2 && g.stationRing[v] !== 1 ? PARALLEL_COST : 1) +
        (v !== b && v !== a && riverOfCell[v]! >= 0 ? RIVER_CELL_COST_M : 0);
      sqGen++;
      const heap = new MinHeap();
      for (let he = mesh.cellNeighborOffsets[a]!; he < mesh.cellNeighborOffsets[a + 1]!; he++) {
        const w = mesh.cellNeighborIds[he]!;
        if (!stepOk(a, w, he) || !(twoTrack(a) ? throughOwn(a, w, intoStart) : squareSameEnd(a, w, wasA)) || !leavesStation(a, w, intoStart, g)) continue;
        const c0 = stepCost(a, w, he);
        if (!Number.isFinite(c0)) continue;
        sqStamp[he] = sqGen;
        sqG[he] = c0;
        sqPrev[he] = -1;
        heap.push(he, c0 + cellMeters(w, b));
      }
      // Or run out on a track along the axis to a junction and branch off there (the York pattern:
      // lines meet outside the station and run in together).
      const sqPrefix = new Map<number, number[]>();
      /** Cells along the track from `st` through its neighbour `t`, to the first station or junction (at most 3). */
      const trackCells = (st: number, t: number): number[] => {
        const cells: number[] = [];
        let prev = st;
        let cur = t;
        for (let k = 0; k < JUNCTION_MAX_SHARED_CELLS; k++) {
          if (settlementCells.has(cur) || landComp[cur] !== land) break;
          const nbs = g.nodeNeighbors.get(cur);
          if (!nbs || nbs.size !== 2) break;
          cells.push(cur);
          const nx = [...nbs].find((x) => x !== prev);
          if (nx === undefined) break;
          prev = cur;
          cur = nx;
        }
        return cells;
      };
      /** The track from `st` through `t` to the next station, where that station is the end of a line: [its plain cells, that station], or null. */
      const runToEnd = (st: number, t: number): [number[], number] | null => {
        const cells: number[] = [];
        let prev = st;
        let cur = t;
        for (let k = 0; k < 64; k++) {
          if (settlementCells.has(cur)) return cur !== st && (g.nodeNeighbors.get(cur)?.size ?? 0) === 1 ? [cells, cur] : null;
          const nbs = g.nodeNeighbors.get(cur);
          if (!nbs || nbs.size !== 2 || landComp[cur] !== land) return null;
          cells.push(cur);
          const nx = [...nbs].find((x) => x !== prev);
          if (nx === undefined) return null;
          prev = cur;
          cur = nx;
        }
        return null;
      };
      /**
       * Whether a train coming in to `st` on its track from `t` carries on through it onto another of its
       * tracks. Running on along that track to the end of a line is for a line that would otherwise turn
       * back at `st` (Abilley at Chaoxian, run on to Jing); where trains coming in that way carry on
       * through `st`, the line ends at `st` (owner, 2026-11-27: Dvarbhashti's line "should be making a
       * gentler turn left and terminating at Takeo", not running on to Kergui, the coast line's end).
       */
      const carriesThrough = (st: number, t: number): boolean => {
        for (const o of g.nodeNeighbors.get(st) ?? []) if (o !== t && dot(dirOf(t, st), dirOf(st, o)) >= MAX_STATION_TURN_COS) return true;
        return false;
      };
      /** A train through `st` can run onto its track to `t`: from `before` (or, with none, straight on from a track at the other end). */
      const throughOn = (st: number, t: number, before: number): boolean => {
        if (before >= 0) return dot(dirOf(before, st), dirOf(st, t)) >= MAX_STATION_TURN_COS;
        const side = g.sideOf(st, t);
        for (const o of g.nodeNeighbors.get(st) ?? []) {
          if (o === t || (side !== 0 && g.sideOf(st, o) === side)) continue;
          if (-dot(dirOf(st, o), dirOf(st, t)) >= g.startCos) return true;
        }
        return false;
      };
      for (const t of [...(g.nodeNeighbors.get(a) ?? [])].sort((x, y) => x - y)) {
        if (!squareSameEnd(a, t, wasA) || !throughOn(a, t, intoStart)) continue;
        // Where the line may run on along this track to the end of a line, it does not join it to turn
        // back into this station (Chaoxian: the Abilley line looped round onto the Jing track and back).
        if (si === 0 && a === path[0] && runToEnd(a, t)) continue;
        const along = trackCells(a, t);
        for (const j of along) for (let k = mesh.cellNeighborOffsets[j]!; k < mesh.cellNeighborOffsets[j + 1]!; k++) endZone.add(mesh.cellNeighborIds[k]!);
        let shared = 0;
        let prev = a;
        for (let k = 0; k < along.length; k++) {
          const j = along[k]!;
          shared += cellMeters(prev, j);
          const tdir = dirOf(prev, j);
          prev = j;
          for (let he = mesh.cellNeighborOffsets[j]!; he < mesh.cellNeighborOffsets[j + 1]!; he++) {
            const w = mesh.cellNeighborIds[he]!;
            if (w === b || !stepOk(j, w, he)) continue;
            const cos = dot(tdir, dirOf(j, w));
            if (cos < MAX_STATION_TURN_COS) continue;
            const c0 = stepCost(j, w, he);
            if (!Number.isFinite(c0)) continue;
            const turn = detAcos(Math.max(-1, Math.min(1, cos)));
            const g0 = shared * JUNCTION_SHARED_COST_SHARE + c0 + turn * turn * TURN_COST_PER_RAD2 * cellMeters(j, w);
            if (sqStamp[he] === sqGen && sqG[he]! <= g0) continue;
            sqStamp[he] = sqGen;
            sqG[he] = g0;
            sqPrev[he] = -1;
            sqPrefix.set(he, [a, ...along.slice(0, k + 1)]);
            heap.push(he, g0 + cellMeters(w, b));
          }
        }
      }
      // A line that starts here may instead start at the far end of one of the station's tracks (the end
      // of a line), run in on it towards here and leave it at a junction before reaching the station.
      if (runOn && si === 0 && a === path[0]) {
        for (const t of [...(g.nodeNeighbors.get(a) ?? [])].sort((x, y) => x - y)) {
          const run = runToEnd(a, t);
          if (!run || carriesThrough(a, t)) continue;
          const [along, far] = run;
          runOnFar.push(far);
          const inward = [far, ...[...along].reverse()];
          for (let k = 0; k < along.length; k++) {
            const j = along[k]!;
            const idx = inward.indexOf(j);
            const pre0 = inward.slice(0, idx + 1);
            const tdir = dirOf(pre0[pre0.length - 2]!, j);
            const shared = pre0.reduce((m, c, q) => (q === 0 ? 0 : m + cellMeters(pre0[q - 1]!, c)), 0);
            for (let n = mesh.cellNeighborOffsets[j]!; n < mesh.cellNeighborOffsets[j + 1]!; n++) endZone.add(mesh.cellNeighborIds[n]!);
            for (let he = mesh.cellNeighborOffsets[j]!; he < mesh.cellNeighborOffsets[j + 1]!; he++) {
              const w = mesh.cellNeighborIds[he]!;
              if (w === b || w === a || !stepOk(j, w, he)) continue;
              const cos = dot(tdir, dirOf(j, w));
              if (cos < MAX_STATION_TURN_COS) continue;
              const c0 = stepCost(j, w, he);
              if (!Number.isFinite(c0)) continue;
              const turn = detAcos(Math.max(-1, Math.min(1, cos)));
              const g0 = shared * RUN_ON_SHARED_SHARE + c0 + turn * turn * TURN_COST_PER_RAD2 * cellMeters(j, w);
              if (sqStamp[he] === sqGen && sqG[he]! <= g0) continue;
              sqStamp[he] = sqGen;
              sqG[he] = g0;
              sqPrev[he] = -1;
              sqPrefix.set(he, pre0);
              heap.push(he, g0 + cellMeters(w, b));
            }
          }
        }
      }
      // Likewise into the far station: join a track along its axis a few cells out.
      type SqGoal = { suffix: number[]; extra: number; onward: [number, number]; mergeCos: number };
      const sqGoal = new Map<number, SqGoal[]>();
      const addGoal = (j: number, g0: SqGoal): void => void (sqGoal.get(j) ?? sqGoal.set(j, []).get(j)!).push(g0);
      /** The suffix a stretch reaching a goal cell by half-edge `he` runs on with. */
      const sqChosen = new Map<number, number[]>();
      for (const t of [...(g.nodeNeighbors.get(b) ?? [])].sort((x, y) => x - y)) {
        if (!squareSameEnd(b, t, wasB)) continue;
        if (si === segs.length - 1 && b === path[path.length - 1] && runToEnd(b, t)) continue;
        if (nextAfter >= 0 ? dot(dirOf(t, b), dirOf(b, nextAfter)) < MAX_STATION_TURN_COS : !throughOn(b, t, -1)) continue;
        const along = trackCells(b, t);
        for (const j of along) for (let k = mesh.cellNeighborOffsets[j]!; k < mesh.cellNeighborOffsets[j + 1]!; k++) endZone.add(mesh.cellNeighborIds[k]!);
        let shared = 0;
        let prev = b;
        for (let k = 0; k < along.length; k++) {
          const j = along[k]!;
          shared += cellMeters(prev, j);
          prev = j;
          const suffix = [...along.slice(0, k).reverse(), b];
          addGoal(j, { suffix, extra: shared * JUNCTION_SHARED_COST_SHARE, onward: dirOf(j, suffix[0]!), mergeCos: MAX_STATION_TURN_COS });
        }
      }
      // A line that ends here may instead join one of the station's tracks facing away from it and run
      // on to the station at that track's far end, where that is the end of a line: it stops at the end
      // of a line rather than turning back into this one (owner, 2026-11-22: the Abilley line "running up
      // to, and stopping at, Jing ... stopping at the end of a line, less overlap, feels more straight").
      const meters = (p: ReadonlyArray<number>): number => p.reduce((m, c, k) => (k === 0 ? 0 : m + cellMeters(p[k - 1]!, c)), 0);
      if (runOn && si === segs.length - 1 && b === path[path.length - 1]) {
        for (const t of [...(g.nodeNeighbors.get(b) ?? [])].sort((x, y) => x - y)) {
          const run = runToEnd(b, t);
          if (!run || carriesThrough(b, t)) continue;
          const [along, far] = run;
          runOnFar.push(far);
          // Anywhere along it: the branch merges where it meets the track at a gentle angle.
          for (let k = 0; k < along.length; k++) {
            const j = along[k]!;
            const suffix = [...along.slice(k + 1), far];
            for (let n = mesh.cellNeighborOffsets[j]!; n < mesh.cellNeighborOffsets[j + 1]!; n++) endZone.add(mesh.cellNeighborIds[n]!);
            addGoal(j, { suffix, extra: meters([j, ...suffix]) * RUN_ON_SHARED_SHARE, onward: dirOf(j, suffix[0]!), mergeCos: MAX_STATION_TURN_COS });
          }
        }
      }
      let bestSuffix: number[] | null = null;
      let bestHe = -1;
      while (heap.size > 0) {
        const top = heap.pop()!;
        const he = top.id;
        const gc = sqG[he]!;
        if (top.key - cellMeters(mesh.cellNeighborIds[he]!, b) > gc + 1e-6) continue;
        if (gc > budget) break;
        const v = mesh.cellNeighborIds[he]!;
        if (v === b) {
          bestHe = he;
          break;
        }
        // A junction cell is only ever reached by a branch joining the track there.
        const chosen = sqGoal.has(v) ? sqChosen.get(he) : undefined;
        if (chosen) {
          bestHe = he;
          bestSuffix = chosen;
          break;
        }
        const u = heMetrics.origin[he]!;
        const din = dirOf(u, v);
        for (let h2 = mesh.cellNeighborOffsets[v]!; h2 < mesh.cellNeighborOffsets[v + 1]!; h2++) {
          const w = mesh.cellNeighborIds[h2]!;
          const jgs = sqGoal.get(w);
          if (jgs && w !== b) {
            for (const jg of jgs) {
              const cj = dot(dirOf(v, w), jg.onward);
              if (cj < jg.mergeCos || g.wouldCrossExisting(h2, v, w) || dot(din, dirOf(v, w)) < MAX_TURN_COS) continue;
              const c1 = stepCost(v, w, h2);
              const tj = detAcos(Math.max(-1, Math.min(1, cj)));
              const ng = gc + c1 + jg.extra + tj * tj * TURN_COST_PER_RAD2 * cellMeters(v, w);
              if (Number.isFinite(ng) && (sqStamp[h2] !== sqGen || sqG[h2]! > ng)) {
                sqStamp[h2] = sqGen;
                sqG[h2] = ng;
                sqPrev[h2] = he;
                sqChosen.set(h2, jg.suffix);
                heap.push(h2, ng);
              }
            }
            continue;
          }
          if (w === u || !stepOk(v, w, h2)) continue;
          const cos = dot(din, dirOf(v, w));
          if (cos < MAX_TURN_COS) continue;
          if (w === b) {
            // Into the far station: square to its axis, fitting its tracks, facing on to the next call.
            if (!(twoTrack(b) ? throughOwn(b, v, nextAfter) : squareSameEnd(b, v, wasB)) || !leavesStation(b, v, -1, g)) continue;
            if (nextAfter >= 0 && dot(dirOf(v, b), dirOf(b, nextAfter)) < MAX_STATION_TURN_COS) continue;
          }
          const c1 = stepCost(v, w, h2);
          if (!Number.isFinite(c1)) continue;
          const turn = detAcos(Math.max(-1, Math.min(1, cos)));
          const ng = gc + c1 + turn * turn * TURN_COST_PER_RAD2 * cellMeters(v, w);
          if (sqStamp[h2] === sqGen && sqG[h2]! <= ng) continue;
          sqStamp[h2] = sqGen;
          sqG[h2] = ng;
          sqPrev[h2] = he;
          heap.push(h2, ng + cellMeters(w, b));
        }
      }
      if (bestHe < 0) {
        out.push(...seg.slice(1));
        continue;
      }
      const r: number[] = [];
      let first = bestHe;
      for (let h = bestHe; h >= 0; h = sqPrev[h]!) (r.push(mesh.cellNeighborIds[h]!), (first = h));
      const pre = sqPrefix.get(first) ?? [a];
      r.push(...[...pre].reverse());
      r.reverse();
      if (bestSuffix) r.push(...bestSuffix);
      // Pulled tight between its square ends (the way it leaves and the way it comes in stay as found):
      // a re-routed stretch is a search's chain of cells, and drawn through every one it weaves
      // (owner, 2026-11-22: Pakanaskia's line "curving towards Okintelle then back out to curve back in").
      {
        // A station no other line uses has no axis to meet yet (it takes its axis from this line):
        // the stretch is pulled tight right into it.
        // So is one with a single other track, where the stretch then carries straight on from it (the
        // station takes its axis from the two as laid): Abilley, between Natchillicoo and Jing.
        // Only where the station then has just two tracks in all (this line's own, one or two, and the
        // others'): with more, it keeps the axis it was planned with, and the stretch must meet that.
        const ownAt = (st: number): number => (st === path[0] || st === path[path.length - 1] ? 1 : 2);
        const freeA = pre.length === 1 && (g.nodeNeighbors.get(a)?.size ?? 0) + ownAt(a) === 2;
        const freeB = !bestSuffix && (g.nodeNeighbors.get(b)?.size ?? 0) + ownAt(b) === 2;
        /**
         * Whether arriving at (or leaving) station `st` from cell `nb` carries on from its one other track,
         * if it has one, within the station limit and no more bent than the way found (`was`).
         */
        const carriesOn = (st: number, nb: number, was: number): boolean => {
          const tr = g.nodeNeighbors.get(st);
          if (!tr || tr.size === 0) return true;
          const o = dirOf(st, [...tr][0]!);
          const through = (c: number): number => -dot(dirOf(st, c), o);
          return through(nb) >= Math.min(cosSq, Math.max(MAX_STATION_TURN_COS, through(was)));
        };
        const i0 = freeA ? 0 : pre.length;
        const iLast = freeB ? r.length - 1 : r.length - 2 - (bestSuffix ? bestSuffix.length : 0);
        const tight: number[] = r.slice(0, i0 + 1);
        let i = i0;
        while (i < iLast) {
          let took = false;
          for (let j = iLast; j > i + 1; j--) {
            const line = rasterLine(r[i]!, r[j]!, 0);
            if (!line) continue;
            const used = new Set<number>([...tight, ...r.slice(j)]);
            let ok = true;
            for (let k = 1; k < line.length && ok; k++) {
              const he = halfEdgeOf(line[k - 1]!, line[k]!);
              if (he < 0 || (k < line.length - 1 && used.has(line[k]!)) || !stepOk(line[k - 1]!, line[k]!, he)) ok = false;
            }
            if (!ok || !(straightGroundCost(r[i]!, r[j]!) + riverCost(line, 0, line.length - 1) <= wayGroundCost(r, i, j) + riverCost(r, i, j))) continue;
            if (i === 0 && !carriesOn(a, line[1]!, r[1]!)) continue;
            if (j === r.length - 1 && !carriesOn(b, line[line.length - 2]!, r[r.length - 2]!)) continue;
            const prev = i === 0 ? intoStart : tight[tight.length - 2];
            if (prev !== undefined && prev >= 0 && dot(dirOf(prev, r[i]!), dirOf(r[i]!, line[1]!)) < (i === 0 ? MAX_STATION_TURN_COS : MAX_TURN_COS)) continue;
            const after = j === r.length - 1 ? nextAfter : r[j + 1];
            if (after !== undefined && after >= 0 && dot(dirOf(line[line.length - 2]!, r[j]!), dirOf(r[j]!, after)) < (j === r.length - 1 ? MAX_STATION_TURN_COS : MAX_TURN_COS)) continue;
            tight.push(...line.slice(1));
            i = j;
            took = true;
            break;
          }
          if (!took) tight.push(r[++i]!);
        }
        tight.push(...r.slice(iLast + 1));
        if (new Set(tight).size === tight.length) r.splice(0, r.length, ...tight);
      }
      // No wandering: a stretch is no longer than 1.35 times the straight line between its stations
      // (the traceable-rail limit is 1.4), unless the way it replaces was longer still.
      const lenOf = (p: ReadonlyArray<number>): number => p.reduce((m2, c, k) => (k === 0 ? 0 : m2 + cellMeters(p[k - 1]!, c)), 0);
      const straightM = cellMeters(r[0]!, r[r.length - 1]!);
      const runsOn = r[0] !== seg[0] || r[r.length - 1] !== seg[n];
      // Re-routed only to keep off a river (its ends were square), it stays about as long as it was.
      const forRiverOnly =
        (twoTrack(a) ? throughOwn(a, seg[1]!, intoA) : squareAt(a, seg[1]!)) && (twoTrack(b) ? throughOwn(b, seg[n - 1]!, afterB) : squareAt(b, seg[n - 1]!));
      if (!runsOn && (lenOf(r) > Math.max(1.35 * straightM, lenOf(seg)) || (forRiverOnly && lenOf(r) > 1.1 * lenOf(seg)))) {
        out.push(...seg.slice(1));
        continue;
      }
      if (!keepsSpur(a, r.slice(1)) || !keepsSpur(b, r.slice(0, -1).reverse())) {
        out.push(...seg.slice(1));
        continue;
      }
      if (watch.some((x) => kmToPath(x.lon, x.lat, r) < callLimit(x))) {
        out.push(...seg.slice(1));
        continue;
      }
      if (si === 0) out[0] = r[0]!;
      out.push(...r.slice(1));
      // Laid again to meet its stations along their axes (or to keep off a river): the rule that shapes
      // it, for the report (owner rulings 2026-11-22). Under the stations it runs between as laid: a
      // stretch that runs on to the end of another line no longer starts (or ends) where it did.
      {
        const sa = settlementByCell.get(r[0]!)!.id;
        const sb = settlementByCell.get(r[r.length - 1]!)!.id;
        (report.notStraight ??= {})[`${Math.min(sa, sb)}:${Math.max(sa, sb)}`] = forRiverOnly ? 'laid again to keep off a river' : 'laid again to meet its stations along their axes';
      }
    }
    if (new Set(out).size !== out.length) out = path.slice();
    return out;
  };

  // ---- The candidates: lines between places a line may end at, each to its near neighbours.
  const targetKm = new Map<number, number>();
  for (const land of lands) targetKm.set(land, RAIL_TARGET_SHARE * (pavedOnLand.get(land) ?? 0));
  for (const land of lands) report.capKm[String(land)] = targetKm.get(land)!;
  const ends = stationable
    .filter((s) => isLineEnd(s) && lands.includes(landComp[s.cellId]!) && hasPaved(s.polityId, landComp[s.cellId]!))
    .sort((a, b) => a.id - b.id);
  interface Candidate {
    a: Settlement;
    b: Settlement;
    land: number;
    path: number[] | null;
    /** Network generation the score was computed at. */
    gen: number;
    score: number;
    dead: boolean;
  }
  const candidates: Candidate[] = [];
  for (let i = 0; i < ends.length; i++) {
    const a = ends[i]!;
    for (let j = i + 1; j < ends.length; j++) {
      const b = ends[j]!;
      if (landComp[a.cellId] !== landComp[b.cellId]) continue;
      const d = dist(a, b);
      if (d > RULES.maxLineKm * 1000) continue;
      // Near neighbours only: no other line end both nearer to a and nearer to b than they are to each other.
      if (ends.some((c) => c !== a && c !== b && landComp[c.cellId] === landComp[a.cellId] && Math.max(dist(a, c), dist(b, c)) < d)) continue;
      // A line that crowded a station on the drawn track in an earlier plan is not laid (see generateEngineeredRailRoutes).
      if (crowdingLines.has(`${Math.min(a.id, b.id)}:${Math.max(a.id, b.id)}`)) continue;
      candidates.push({ a, b, land: landComp[a.cellId]!, path: null, gen: -1, score: 0, dead: false });
    }
  }
  // Bordering polities: capitals of two of them on one landmass are joined first (research rec. 10:
  // cross-border links came within about a decade of the first trunks).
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
  for (const p of ends) {
    for (const q of ends) {
      if (p.id >= q.id || p.administrativeTier !== 'capital' || q.administrativeTier !== 'capital') continue;
      if (landComp[p.cellId] !== landComp[q.cellId] || !borders(p.polityId, q.polityId)) continue;
      if (candidates.some((c) => c.a === p && c.b === q)) continue;
      candidates.push({ a: p, b: q, land: landComp[p.cellId]!, path: null, gen: -1, score: 0, dead: false });
    }
  }
  let gen = 0;
  const estimate = (c: Candidate): number => {
    if (c.path) {
      const { stops, hours } = legHoursOf(c.path);
      return hoursSaved(stops, hours) / (pathMeters(c.path) / 1000);
    }
    const km = (1.15 * dist(c.a, c.b)) / 1000;
    return hoursSaved([c.a.id, c.b.id], [km / SPEED.rail + STOP_HOURS]) / km;
  };
  const route = (c: Candidate): number[] | null => {
    let res = routeLine([c.a, c.b], gapCorridor(c.a, c.b));
    if (!res.path) res = routeLine([c.a, c.b], null);
    if (!res.path) {
      report.skipped.push({ targetId: c.b.id, why: `line ${c.a.name}–${c.b.name}: ${res.why}`, score: c.score });
      return null;
    }
    let path = res.path;
    let why = rulesHold(path);
    const runsOnTrack = (p: ReadonlyArray<number>): boolean => p.some((cell, i) => i + 1 < p.length && railGraph.edges.has(edgeKey(cell, p[i + 1]!)));
    if (why && runsOnTrack(path)) {
      // A junction is a way a line may take, never the reason it is lost: where the line through a
      // junction breaks a rule of the network, it is routed again on track of its own.
      junctionsAllowed = false;
      let plain = routeLine([c.a, c.b], gapCorridor(c.a, c.b));
      if (!plain.path) plain = routeLine([c.a, c.b], null);
      junctionsAllowed = true;
      if (plain.path) {
        const whyPlain = rulesHold(plain.path);
        if (!whyPlain) (path = plain.path), (why = '');
      }
    }
    if (why) {
      report.skipped.push({ targetId: c.b.id, why: `line ${c.a.name}–${c.b.name}: ${why}`, score: c.score });
      return null;
    }
    return path;
  };
  const layLine = (path: number[], kind: RailLineKind, seat?: number): void => {
    const { stops, hours } = legHoursOf(path);
    layPlanned(path, kind);
    const originEnds = stops.length >= 2 ? pairKeyOf(stops[0]!, stops[stops.length - 1]!) : undefined;
    linePaths.push({ path, kind, trunk: kind === 'main', land: landComp[path[0]!]!, ...(seat !== undefined ? { seat } : {}), ...(originEnds ? { originEnds } : {}) });
    takeLine(stops, hours);
    gen++;
  };
  const stillFree = (path: ReadonlyArray<number>): boolean => {
    for (let k = 1; k < path.length; k++) {
      const u = path[k - 1]!;
      const v = path[k]!;
      // Track already laid that the path runs on (out to a junction, or in from one) is no obstacle;
      // whether the junction still holds is checked with the rest of the rules before it is laid.
      if (railGraph.edges.has(edgeKey(u, v))) {
        // Where the path leaves (or joins) that track, the junction cell must still be a plain one.
        const leaves = k + 1 < path.length && !railGraph.edges.has(edgeKey(v, path[k + 1]!)) && !settlementCells.has(v);
        const joins = k >= 2 && !railGraph.edges.has(edgeKey(path[k - 2]!, u)) && !settlementCells.has(u);
        if ((leaves && railGraph.nodeNeighbors.get(v)!.size !== 2) || (joins && railGraph.nodeNeighbors.get(u)!.size !== 2)) return false;
        continue;
      }
      const he = halfEdgeOf(u, v);
      if (he < 0 || railGraph.wouldCrossExisting(he, u, v)) return false;
      const onTrackNext = k < path.length - 1 && railGraph.edges.has(edgeKey(v, path[k + 1]!));
      if (k < path.length - 1 && railGraph.nodes.has(v) && !settlementCells.has(v) && !onTrackNext) return false;
    }
    return true;
  };

  /** The best candidate still unlaid that `want` accepts, routed and within the rules, laid. */
  const layBestWhere = (want: (c: Candidate) => boolean, kind: RailLineKind = 'main', seat?: number): boolean => {
    const list = candidates
      .map((c, i) => ({ c, i }))
      .filter(({ c }) => !c.dead && (kind === 'link' || !crowdingLines.has(pairKeyOf(c.a.id, c.b.id))) && want(c))
      .map(({ c, i }) => ({ c, i, s: estimate(c) }))
      .sort((p, q) => q.s - p.s || p.i - q.i);
    for (const { c } of list) {
      if (c.path && !stillFree(c.path)) c.path = null;
      const path = c.path ?? route(c);
      if (!path) {
        c.dead = true;
        continue;
      }
      if (rulesHold(path)) {
        c.path = null;
        continue;
      }
      layLine(path, kind, seat);
      c.dead = true;
      return true;
    }
    return false;
  };
  // ---- First the capitals: lines between the pieces holding the capitals of bordering polities,
  // best by hours saved per kilometre, until each such pair is on one network.
  for (let round = 0; round < 200; round++) {
    const apart: Array<[number, number]> = [];
    for (const p of ends) {
      for (const q of ends) {
        if (p.id >= q.id || p.administrativeTier !== 'capital' || q.administrativeTier !== 'capital') continue;
        if (landComp[p.cellId] !== landComp[q.cellId] || !borders(p.polityId, q.polityId) || find(p.id) === find(q.id)) continue;
        apart.push([find(p.id), find(q.id)]);
      }
    }
    if (apart.length === 0) break;
    const joins = (c: Candidate): boolean => {
      const x = find(c.a.id);
      const y = find(c.b.id);
      return apart.some(([P, Q]) => (x === P && y === Q) || (x === Q && y === P));
    };
    // A line joining two such pieces; else, for the nearest pair, a line across from the stations
    // of one nearest the other, searched over the whole landmass.
    // A line joining bordering capitals is a link: laid whatever the trade (research rec. 10).
    if (layBestWhere(joins, 'link')) continue;
    let crossed = false;
    for (const [P, Q] of apart) {
      const pieceOf = (root: number): Settlement[] => {
        const on = ends.filter((s) => find(s.id) === root);
        return on.length > 0 ? on : [settlementById.get(root)!];
      };
      const pp = pieceOf(P);
      const qq = pieceOf(Q);
      const starts = pp
        .slice()
        .sort((x, y) => Math.min(...qq.map((b) => dist(x, b))) - Math.min(...qq.map((b) => dist(y, b))) || x.id - y.id)
        .slice(0, RULES.joinTries);
      for (const a of starts) {
        const r = lineTo(a, qq, 2000, new Set(), true);
        if (!r.path) continue;
        const path = r.path;
        const why = rulesHold(path);
        if (why) {
          report.skipped.push({ targetId: a.id, why: `join from ${a.name}: ${why}`, score: 0 });
          continue;
        }
        layLine(path, 'link');
        crossed = true;
        break;
      }
      if (crossed) break;
      report.skipped.push({ targetId: P, why: `join ${settlementById.get(P)!.name}~${settlementById.get(Q)!.name}: no line within the rules`, score: 0 });
    }
    if (!crossed) break;
  }
  // ---- Lines by hours saved per kilometre, lazily re-scored, until each landmass has its rail:
  // half its paved road, or its capital lines and half again as branches, whichever is more. Where
  // that is more than half the paved road, more road is paved (owner ruling 2026-11-19).
  for (const land of lands) targetKm.set(land, Math.max(targetKm.get(land)!, (1 + BRANCH_SHARE) * (kmOnLand.get(land) ?? 0)));
  const pq = new MinHeap();
  candidates.forEach((c, i) => {
    c.score = estimate(c);
    c.gen = gen;
    if (c.score > 0) pq.push(i, -c.score);
  });
  /** Whether a candidate joins the network (a piece with a capital), or is a bulk exporter's own short line to the water. */
  const joinsNetwork = (c: Candidate): boolean => {
    const capRoots = new Set(capitals.filter((x) => stations.has(x.id)).map((x) => find(x.id)));
    if (capRoots.has(find(c.a.id)) || capRoots.has(find(c.b.id))) return true;
    // A lone bulk-to-port line stands as a single two-end line without a capital, never a branching tree.
    if (stations.has(c.a.id) || stations.has(c.b.id)) return false;
    const bulkToPort = (x: Settlement, y: Settlement): boolean => bulkIds.has(x.id) && waterPortIds.has(y.id);
    return (bulkToPort(c.a, c.b) || bulkToPort(c.b, c.a)) && dist(c.a, c.b) <= RULES.maxLoneBulkKm * 1000;
  };
  let waiting: number[] = [];
  for (let guard = 0; guard < 100_000 && pq.size > 0; guard++) {
    const { id: ci } = pq.pop()!;
    const c = candidates[ci]!;
    if (c.dead) continue;
    if ((kmOnLand.get(c.land) ?? 0) >= targetKm.get(c.land)!) continue;
    if (!joinsNetwork(c)) {
      waiting.push(ci);
      continue;
    }
    if (c.path && !stillFree(c.path)) c.path = null;
    if (c.gen !== gen || !c.path) {
      if (!c.path) {
        c.path = route(c);
        if (!c.path) {
          c.dead = true;
          continue;
        }
      }
      c.score = estimate(c);
      c.gen = gen;
      if (c.score > 0) pq.push(ci, -c.score);
      continue;
    }
    // Fresh and routed against the network as it stands: the rules are checked again and it is laid.
    const why = rulesHold(c.path);
    if (why) {
      c.path = null;
      c.gen = -1;
      pq.push(ci, -c.score);
      continue;
    }
    // A lone bulk line (touching no capital piece) must stay a single line within maxLoneBulkKm,
    // never joining another lone bulk line into a disconnected multi-branch piece.
    const capRootsNow = new Set(capitals.filter((x) => stations.has(x.id)).map((x) => find(x.id)));
    const touchesCap = stopsOn(c.path).some((s) => capRootsNow.has(find(s.id)));
    if (!touchesCap && (stopsOn(c.path).some((s) => stations.has(s.id)) || pathMeters(c.path) > RULES.maxLoneBulkKm * 1000)) {
      c.dead = true;
      continue;
    }
    layLine(c.path, bulkIds.has(c.a.id) || bulkIds.has(c.b.id) ? 'bulk' : 'main');
    c.dead = true;
    // Lines held back for not touching the network may touch it now.
    for (const w2 of waiting) pq.push(w2, -candidates[w2]!.score);
    waiting = [];
  }

  // ---- Capitals that still lack rail, and bordering capitals still apart.
  for (const cap of capitals.slice().sort((a, b) => b.population - a.population || a.id - b.id)) {
    const land = landComp[cap.cellId]!;
    if (!hasPaved(cap.polityId, land) || stations.has(cap.id)) continue;
    if (layBestWhere((c) => c.a === cap || c.b === cap)) continue;
    // No candidate of its own: a line from the capital to the nearest stations on its landmass.
    const r = lineTo(cap, onLandStations(land), 2000, new Set(), true);
    if (r.path) {
      const path = r.path;
      if (!rulesHold(path)) layLine(path, 'main');
      else report.skipped.push({ targetId: cap.id, why: `capital ${cap.name}: ${neighboursWhy}`, score: 0 });
    } else report.skipped.push({ targetId: cap.id, why: `capital ${cap.name}: ${r.why}`, score: 0 });
  }
  // ---- The other major places (RULES.majorPopulation: provincial seats and port towns at least
  // that large are places trunks join) that still lack rail, largest first, the same way.
  const majorPlaces = stationable
    .filter((s) => s.administrativeTier !== 'capital' && s.population >= RULES.majorPopulation && (s.administrativeTier === 'provincial' || waterPortIds.has(s.id)))
    .filter((s) => lands.includes(landComp[s.cellId]!))
    .sort((a, b) => b.population - a.population || a.id - b.id);
  // Then once more for those still without rail, with runs round a ring back to a station left out
  // of the detour limits (they had barred Perrak), held as home lines are (see rulesHold), and with
  // the seats a smaller place of theirs has been put before.
  /**
   * Provincial seats without rail while a place of theirs under 5,000 on their landmass ends a line
   * (a seat comes first: rail economics, largest first), for the second pass.
   */
  const seatsPassedOver = (): Settlement[] =>
    stationable
      .filter((x) => x.administrativeTier === 'provincial' && !stations.has(x.id) && !majorPlaces.includes(x) && lands.includes(landComp[x.cellId]!))
      .filter((x) =>
        seatsFirst.has(x.id) ||
        [...stations].some((id) => {
          const t = settlementById.get(id)!;
          return t.polityId === x.polityId && landComp[t.cellId] === landComp[x.cellId] && t.population < 5_000 && joinedStations(id).length === 1;
        }),
      )
      .sort((a, b) => b.population - a.population || a.id - b.id);
  for (const ringsOk of [false, true]) {
    ringsAreNoJourney = ringsOk;
    for (const m of ringsOk ? [...majorPlaces, ...seatsPassedOver()] : majorPlaces) {
      const land = landComp[m.cellId]!;
      if (!hasPaved(m.polityId, land) || stations.has(m.id) || (ringsOk && noHomeSeats.has(m.id))) continue;
      const banned = (x: Settlement): boolean =>
        (ringsOk && lateBanned.has(`${m.id}>${x.id}`)) || (!ringsOk && crowdingLines.has(pairKeyOf(m.id, x.id)));
      if (layBestWhere((c) => (c.a === m || c.b === m) && joinsNetwork(c) && !banned(c.a === m ? c.b : c.a), ringsOk ? 'late' : 'main', ringsOk ? m.id : undefined)) continue;
      // Else a line to the nearest station that takes one within the rules, nearest first.
      let why = 'no station on its landmass';
      // A seat a smaller place of its own was put before tries first to take that place's line on to
      // it (the small place then lies on the line, not at its end), then the nearest stations.
      const smallEnds = ringsOk
        ? onLandStations(land)
            .filter((x) => x.polityId === m.polityId && x.population < 5_000 && joinedStations(x.id).length === 1 && dist(m, x) <= RULES.maxLineKm * 1000)
            .sort((x, y) => dist(m, x) - dist(m, y) || x.id - y.id)
        : [];
      const nearest = onLandStations(land)
        .slice()
        .sort((x, y) => dist(m, x) - dist(m, y) || x.id - y.id)
        .filter((x) => !smallEnds.includes(x))
        .slice(0, RULES.joinTries);
      for (const st of [...smallEnds, ...nearest].filter((x) => !banned(x))) {
        let r = routeLine([m, st], gapCorridor(m, st));
        if (!r.path) r = routeLine([m, st], null);
        if (!r.path) {
          why = r.why;
          report.skipped.push({ targetId: m.id, why: `major place ${m.name} to ${st.name}: ${why}`, score: 0 });
          continue;
        }
        let path = r.path;
        why = rulesHold(path);
        // A line that would stop short, pointed at a station beyond its end, runs on to that station
        // instead of being dropped; one that passes a station too far round by rail calls at it, where
        // it fits best (owner, 2026-11-22: the Term line runs on along the coast through Suzdal and Puts
        // to Kurosladogda, and could go on to Ugano).
        let stops: Settlement[] = [m, st];
        for (let more = 0; why && (stopsShort || farApart) && more < 3; more++) {
          if (stopsShort) {
            const { at, to } = stopsShort as { at: number; to: Settlement };
            if (stops.some((x) => x.id === to.id)) break;
            if (stops[0]!.id === at) stops = [to, ...stops];
            else if (stops[stops.length - 1]!.id === at) stops = [...stops, to];
            else break;
          } else {
            const [p, q] = farApart as unknown as [number, number];
            if (p === q) break;
            const onLine = new Set(path.map((c) => settlementByCell.get(c)?.id));
            const add = onLine.has(p) && !onLine.has(q) ? q : onLine.has(q) && !onLine.has(p) ? p : -1;
            if (add < 0 || stops.some((x) => x.id === add)) break;
            const t = settlementById.get(add)!;
            let bestAt = -1;
            let bestLen = Infinity;
            for (let k = 0; k <= stops.length; k++) {
              const tryStops = [...stops.slice(0, k), t, ...stops.slice(k)];
              let len = 0;
              for (let i = 0; i + 1 < tryStops.length; i++) len += dist(tryStops[i]!, tryStops[i + 1]!);
              if (len < bestLen) [bestLen, bestAt] = [len, k];
            }
            stops = [...stops.slice(0, bestAt), t, ...stops.slice(bestAt)];
          }
          // An end already joined by track to the stop beside it is reached over that track: the line
          // ends at that stop rather than lay the same way twice.
          const linked = railLinks();
          const joined = (a: Settlement, b: Settlement): boolean => (linked.get(a.id) ?? []).some(([o]) => o === b.id);
          while (stops.length > 2 && joined(stops[stops.length - 1]!, stops[stops.length - 2]!)) stops = stops.slice(0, -1);
          while (stops.length > 2 && joined(stops[0]!, stops[1]!)) stops = stops.slice(1);
          const r2 = routeLine(stops, null);
          if (!r2.path) break;
          path = r2.path;
          runningOn = true;
          why = rulesHold(path);
          runningOn = false;
        }
        const endStops = stopsOn(path);
        const endPair = endStops.length >= 2 ? pairKeyOf(endStops[0]!.id, endStops[endStops.length - 1]!.id) : '';
        if (!why && (ringsOk || !crowdingLines.has(endPair))) {
          layLine(path, ringsOk ? 'late' : 'main', ringsOk ? m.id : undefined);
          break;
        }
        report.skipped.push({ targetId: m.id, why: `major place ${m.name} to ${st.name}: ${why}`, score: 0 });
      }
    }
  }
  ringsAreNoJourney = false;
  for (let round = 0; round < 40; round++) {
    let joined = false;
    for (const p of capitals) {
      for (const q of capitals) {
        if (p.id >= q.id || landComp[p.cellId] !== landComp[q.cellId] || !borders(p.polityId, q.polityId)) continue;
        if (!stations.has(p.id) || !stations.has(q.id) || find(p.id) === find(q.id)) continue;
        const P = find(p.id);
        const Q = find(q.id);
        if (layBestWhere((c) => (find(c.a.id) === P && find(c.b.id) === Q) || (find(c.a.id) === Q && find(c.b.id) === P), 'link')) {
          joined = true;
          continue;
        }
        // A line across from the nearest stations of one piece to the other.
        const land = landComp[p.cellId]!;
        const pieceQ = onLandStations(land).filter((s) => find(s.id) === Q);
        const starts = onLandStations(land)
          .filter((s) => find(s.id) === P)
          .sort((x, y) => Math.min(...pieceQ.map((b) => dist(x, b))) - Math.min(...pieceQ.map((b) => dist(y, b))) || x.id - y.id)
          .slice(0, RULES.joinTries);
        for (const a of starts) {
          const r = lineTo(a, pieceQ, 2000, new Set(), true);
          if (!r.path) continue;
          const path = r.path;
          if (rulesHold(path)) continue;
          layLine(path, 'link');
          joined = true;
          break;
        }
        // A second try held as a seat's late line is (bordering capitals are joined: research rec. 10),
        // checked on the drawn network after (a join that breaks a rule there is barred).
        if (!joined && find(p.id) !== find(q.id)) {
          ringsAreNoJourney = true;
          for (const a of starts) {
            if (lateBanned.has(`${p.id}>${a.id}`)) continue;
            const r = lineTo(a, pieceQ, 2000, new Set(), true);
            if (!r.path || rulesHold(r.path)) continue;
            layLine(r.path, 'link', p.id);
            (report.relaxedJoins ??= []).push({ seatId: p.id, stationIds: stopsOn(r.path).map((x) => x.id) });
            joined = true;
            break;
          }
          ringsAreNoJourney = false;
        }
        // Last, where neither try joined them: the same lines, each allowed to pass a village it
        // cannot call at without calling there (owner, 2026-11-27, Magderfurg: a village beside the
        // only way through does not keep two networks apart). A line that could call at a village
        // only by winding round to come in from its far side passes that village too: no railway
        // swung round in open country just to enter a town from the far side, and no train reverses
        // mid-line (owner, 2026-11-27, Erburt). Laid only within every other rule, passing no seat or
        // town and no village that has a station.
        if (!joined && find(p.id) !== find(q.id)) {
          villagesPassedAsLastResort = true;
          // Held as the second try's join is: as a seat's late line, checked on the drawn network after.
          ringsAreNoJourney = true;
          const passedOf = (path: ReadonlyArray<number>): Settlement[] => placesPassed(path).map((n) => n.s);
          const windingVillages = (path: ReadonlyArray<number>): Settlement[] => {
            const out: Settlement[] = [];
            const lineEnds = new Set([path[0]!, path[path.length - 1]!]);
            for (const seg of splitAtStations(path)) {
              const a = settlementByCell.get(seg[0]!)!;
              const b = settlementByCell.get(seg[seg.length - 1]!)!;
              if (pathMeters(seg) <= 1.33 * dist(a, b)) continue;
              for (const x of [a, b]) if (!lineEnds.has(x.cellId) && !stations.has(x.id) && !isCallingPlace(x) && !out.includes(x)) out.push(x);
            }
            return out;
          };
          const tries: Array<() => number[] | null> = [
            ...candidates
              .filter((c) => (find(c.a.id) === P && find(c.b.id) === Q) || (find(c.a.id) === Q && find(c.b.id) === P))
              .sort((x, y) => estimate(y) - estimate(x))
              .map((c) => () => route(c)),
            ...starts.map((a) => () => lineTo(a, pieceQ, 2000, new Set(), true).path),
          ];
          for (const attempt of tries) {
            villagesToPass.clear();
            let path = attempt();
            // A stretch that winds into a village: tried again passing that village.
            for (let more = 0; path && more < RULES.lastResortPassTries; more++) {
              const wind = windingVillages(path).filter((x) => !villagesToPass.has(x.id));
              if (wind.length === 0) break;
              for (const x of wind) villagesToPass.add(x.id);
              path = attempt();
            }
            const tag = `join ${p.name}–${q.name} as a last resort${villagesToPass.size ? ` passing ${[...villagesToPass].map((id) => settlementById.get(id)!.name).join(', ')}` : ''}`;
            if (!path) {
              report.skipped.push({ targetId: p.id, why: `${tag}: no line`, score: 0 });
              continue;
            }
            const broken = rulesHold(path);
            if (broken) {
              report.skipped.push({ targetId: p.id, why: `${tag}: ${broken}`, score: 0 });
              continue;
            }
            const passed = passedOf(path);
            // Villages passed, and nothing else: no seat or town, and no village with a station.
            if (passed.length === 0 || passed.length > RULES.lastResortPassTries || passed.some((x) => isCallingPlace(x) || stations.has(x.id))) {
              report.skipped.push({ targetId: p.id, why: `${tag}: passes ${passed.map((x) => x.name).join(', ') || 'nothing'}`, score: 0 });
              continue;
            }
            // No stretch of it winds (the limit routeLine straightens to).
            const winds = splitAtStations(path).some((seg) => pathMeters(seg) > 1.33 * dist(settlementByCell.get(seg[0]!)!, settlementByCell.get(seg[seg.length - 1]!)!));
            if (winds) {
              report.skipped.push({ targetId: p.id, why: `join ${p.name}–${q.name} passing ${passed.map((x) => x.name).join(', ')}: a stretch winds`, score: 0 });
              continue;
            }
            layLine(path, 'link', p.id);
            (report.relaxedJoins ??= []).push({ seatId: p.id, stationIds: stopsOn(path).map((x) => x.id) });
            (report.villagesPassed ??= []).push({ capitalIds: [p.id, q.id], villageIds: passed.map((x) => x.id), stationIds: stopsOn(path).map((x) => x.id) });
            joined = true;
            break;
          }
          villagesToPass.clear();
          villagesPassedAsLastResort = false;
          ringsAreNoJourney = false;
        }
        if (!joined) report.skipped.push({ targetId: p.id, why: `join ${p.name}–${q.name}: no line within the rules`, score: 0 });
      }
    }
    if (!joined) break;
  }

  // Capitals at the end of a line run on through: a line carrying straight on from the capital to
  // a place beyond it, or, where none runs straight on, a head-on terminus (one capital in six).
  for (const c of capitals) {
    const land = landComp[c.cellId]!;
    const nbs = railGraph.nodeNeighbors.get(c.cellId);
    if (!nbs || nbs.size !== 1) continue;
    const back = dirOf(c.cellId, [...nbs][0]!);
    const goals = new Map<number, number>();
    for (const t of settlementsOnLand.get(land) ?? []) {
      if (t.id === c.id || !(isLineEnd(t) || stations.has(t.id))) continue;
      if (crowdingLines.has(pairKeyOf(c.id, t.id))) continue;
      const d = dist(c, t);
      if (d < 40_000 || d > 300_000 || dot(dirOf(c.cellId, t.cellId), back) > -0.2) continue;
      goals.set(t.cellId, d * 0.3);
    }
    let laid = false;
    if (goals.size > 0) {
      const byNear = [...goals.keys()].map((x) => settlementByCell.get(x)!).sort((x, y) => dist(x, c) - dist(y, c) || x.id - y.id);
      const r = routeLine([c, byNear[0]!], gapCorridor(c, byNear[byNear.length - 1]!), { endGoals: goals });
      if (r.path) {
        const path = r.path;
        const endStops = stopsOn(path);
        const endPair = endStops.length >= 2 ? pairKeyOf(endStops[0]!.id, endStops[endStops.length - 1]!.id) : '';
        if (!rulesHold(path) && !crowdingLines.has(endPair)) {
          layLine(path, 'main');
          laid = true;
        }
      }
    }
    if (laid || headOnLeft <= 0) continue;
    railGraph.headOn.add(c.cellId);
    const wide = new Map<number, number>();
    for (const t of settlementsOnLand.get(land) ?? []) {
      if (t.id === c.id || !(isLineEnd(t) || stations.has(t.id))) continue;
      if (crowdingLines.has(pairKeyOf(c.id, t.id))) continue;
      const d = dist(c, t);
      if (d < 40_000 || d > 300_000 || dot(dirOf(c.cellId, t.cellId), back) > 0.5) continue;
      wide.set(t.cellId, d * 0.3);
    }
    const near2 = [...wide.keys()].map((x) => settlementByCell.get(x)!).sort((x, y) => dist(x, c) - dist(y, c) || x.id - y.id);
    const r = near2.length ? routeLine([c, near2[0]!], gapCorridor(c, near2[near2.length - 1]!), { endGoals: wide }) : null;
    const path = r?.path ?? null;
    const wideStops = path ? stopsOn(path) : [];
    const widePair = wideStops.length >= 2 ? pairKeyOf(wideStops[0]!.id, wideStops[wideStops.length - 1]!.id) : '';
    if (path && !rulesHold(path) && !crowdingLines.has(widePair)) {
      layLine(path, 'main');
      headOnLeft--;
    } else railGraph.headOn.delete(c.cellId);
  }

  /**
   * Ways the network of `paths` leaves stations `at` badly off by rail: a station near one of them
   * far round by rail (the near and far limits), or one of them ending pointed at a station it is
   * far round from (a line stopping short). A branch moves only where it adds none of these.
   */
  const roundabout = (paths: ReadonlyArray<ReadonlyArray<number>>, at: ReadonlyArray<number>): Set<string> => {
    const adj = new Map<number, Array<[number, number, number]>>();
    const firstOut = new Map<string, number>();
    for (const p of paths) {
      for (const seg of splitAtStations(p)) {
        const u = seg[0]!;
        const v = seg[seg.length - 1]!;
        if (u === v) continue;
        const m = pathMeters(seg);
        (adj.get(u) ?? adj.set(u, []).get(u)!).push([v, m, seg[seg.length - 2]!]);
        (adj.get(v) ?? adj.set(v, []).get(v)!).push([u, m, seg[1]!]);
        firstOut.set(`${u}>${v}`, seg[1]!);
        firstOut.set(`${v}>${u}`, seg[seg.length - 2]!);
      }
    }
    const out = new Set<string>();
    const coneCos = detCos((RULES.stopShortConeDeg * Math.PI) / 180);
    // Where a journey may turn back: a capital or a major place (passengers change there).
    const turns = (u: number): boolean => {
      const st = settlementByCell.get(u)!;
      return st.administrativeTier === 'capital' || (st.population >= RULES.majorPopulation && (st.administrativeTier === 'provincial' || waterPortIds.has(st.id)));
    };
    for (const c of at) {
      // Journeys without reversing: a state is a station and the cell the train came in by.
      const by = new Map<number, number>([[c, 0]]);
      const seen = new Map<string, number>();
      const heap = new MinHeap();
      const states: Array<[number, number, number]> = [];
      const push = (u: number, inCell: number, m: number): void => {
        const key = `${u}:${inCell}`;
        if ((seen.get(key) ?? Infinity) <= m) return;
        seen.set(key, m);
        states.push([u, inCell, m]);
        heap.push(states.length - 1, m);
        if (m < (by.get(u) ?? Infinity)) by.set(u, m);
      };
      for (const [v, m, inV] of adj.get(c) ?? []) push(v, inV, m);
      while (heap.size > 0) {
        const [u, inCell, mu] = states[heap.pop()!.id]!;
        if (seen.get(`${u}:${inCell}`)! < mu || mu > RULES.farKm * 1000 * RULES.farDetour) continue;
        const back = dirOf(u, inCell);
        for (const [v, m, inV] of adj.get(u) ?? []) {
          const first = firstOut.get(`${u}>${v}`)!;
          if (first === inCell) continue;
          if (!turns(u) && dot(back, dirOf(u, first)) > 0) continue;
          push(v, inV, mu + m);
        }
      }
      const me = settlementByCell.get(c)!;
      const tracks = adj.get(c) ?? [];
      const ahead = tracks.length === 1 ? dirOf(tracks[0]![2], c) : null;
      // Only journeys between places a line calls at (a seat, or a town of callPopulation or more).
      if (!isCallingPlace(me)) continue;
      for (const o of adj.keys()) {
        if (o === c || !isCallingPlace(settlementByCell.get(o)!)) continue;
        const d = dist(me, settlementByCell.get(o)!);
        if (d >= RULES.farKm * 1000) continue;
        // A pair no train links without reversing is not a journey one makes round.
        const m = by.get(o);
        if (m === undefined) continue;
        if ((d < RULES.neighbourKm * 1000 && m > RULES.neighbourDetour * d) || m > RULES.farDetour * d) {
          out.add(`${Math.min(c, o)}~${Math.max(c, o)}`);
          if (ahead && dot(ahead, dirOf(c, o)) >= coneCos) out.add(`${c}>${o}`);
        }
      }
    }
    return out;
  };
  /** Home lines laid below: laid to join a seat at home, they are not taken up as the end of a sharp meeting. */
  const homeLines = new Set<(typeof linePaths)[number]>();
  // ---- Home lines (owner, 2026-11-23: Yanovgorskol reached its country's network only through
  // Dahliabloom or round the coast, and should run through Ryasladogdal; Wutuo reached Tianming only
  // back through Dahlia, and should run south through Taiqilingwuj and Fanmenyanmen to Olena and on
  // by the line there). A seat's rail journey to its capital is at most HOME_DETOUR times the
  // straight line; where it is more, a line is laid from the seat to a station joined to the capital
  // that shortens that journey most (to at most farDetour times the straight line), leaving the seat
  // carrying straight on (within the through-running limit) from a track it has, and calling only at
  // places of its own country on the way.
  {
    /** Metres by rail from `from` to every station joined to it. */
    const railFrom = (from: number): Map<number, number> => {
      const by = new Map<number, number>([[from, 0]]);
      const heap = new MinHeap();
      heap.push(from, 0);
      while (heap.size > 0) {
        const { id: u } = heap.pop()!;
        const mu = by.get(u)!;
        for (const v of joinedStations(u)) {
          const m = mu + pathMeters(chainByPair.get(pairKeyOf(u, v))!);
          if (m < (by.get(v) ?? Infinity)) {
            by.set(v, m);
            heap.push(v, m);
          }
        }
      }
      return by;
    };
    const carryCos = -detCos((THROUGH_RUNNING_MAX_TURN_DEG * Math.PI) / 180);
    for (const cap of capitals.slice().sort((a, b) => a.id - b.id)) {
      if (!stations.has(cap.id)) continue;
      const land = landComp[cap.cellId]!;
      const seats = stationable
        .filter((x) => x !== cap && x.polityId === cap.polityId && isSeat(x) && stations.has(x.id) && landComp[x.cellId] === land)
        .sort((a, b) => b.population - a.population || a.id - b.id);
      for (const seat of seats) {
        if (noHomeSeats.has(seat.id)) continue;
        const fromCap = railFrom(cap.id);
        const straight = dist(seat, cap);
        const now = fromCap.get(seat.id) ?? Infinity;
        if (now <= HOME_DETOUR * straight) continue;
        const total = (x: Settlement): number => dist(seat, x) + fromCap.get(x.id)!;
        const options = [...fromCap.keys()]
          .filter((id) => id !== seat.id)
          .map((id) => settlementById.get(id)!)
          .filter((x) => dist(seat, x) <= RULES.maxLineKm * 1000 && total(x) < now && total(x) <= RULES.farDetour * straight)
          .sort((x, y) => total(x) - total(y) || x.id - y.id)
          .slice(0, RULES.joinTries);
        for (const st of options) {
          // Its own line: clear of the other stations (it may call at places without rail on the way).
          const clear = [...stations].filter((id) => id !== seat.id && id !== st.id);
          let r = routeLine([seat, st], gapCorridor(seat, st), { clear });
          if (!r.path) r = routeLine([seat, st], null, { clear });
          if (!r.path) continue;
          const path = r.path[0] === seat.cellId ? r.path : r.path.slice().reverse();
          // Out of the seat carrying straight on from a track there, as the track is laid.
          const out = dirOf(seat.cellId, path[1]!);
          if (![...(railGraph.nodeNeighbors.get(seat.cellId) ?? [])].some((o) => dot(dirOf(seat.cellId, o), out) <= carryCos)) continue;
          // It calls only at places of its own country on the way (its far end may lie across a border).
          if (stopsOn(path).slice(0, -1).some((x) => x.polityId !== cap.polityId)) continue;
          // A seat's way home is not track beside other track: neither the crowding limit nor two
          // tracks leaving a station close together holds it back (Wutuo's line into Olena, 27° from the
          // Yingzixiangz line, parts from it a few km out).
          if (rulesHold(path, false, false)) continue;
          // Nor may it make any journey between places a line calls at far round by rail that was not.
          const pinned = existingPinnedRailRoutes.map((x) => Array.from(x.cellPath));
          const all = [...stations].map((id) => settlementById.get(id)!.cellId);
          const before = roundabout([...pinned, ...linePaths.map((l) => l.path)], all);
          const after = roundabout([...pinned, ...linePaths.map((l) => l.path), path], all);
          if ([...after].some((k) => !before.has(k))) continue;
          // And by the planner's own reading of journeys (station sides), over every station.
          const farBefore = new Set<string>();
          throughRunningOk([], farBefore);
          const farAfter = new Set<string>();
          throughRunningOk(path, farAfter);
          if ([...farAfter].some((k) => !farBefore.has(k))) continue;
          layLine(path, 'home', seat.id);
          homeLines.add(linePaths[linePaths.length - 1]!);
          break;
        }
      }
    }
  }

  // ---- Run on: a line ending pointed (within stopShortConeDeg) at a station under farKm ahead that
  // it does not reach runs on to it, straight, where the extension keeps every rule (owner,
  // 2026-11-19: Jingxianyuji–Bixian ended pointed at Tianming, 87 km on; the straight run, with its
  // tunnel, is the line). Nearest first; lines laid stay as they are.
  {
    const coneCos = detCos((RULES.stopShortConeDeg * Math.PI) / 180);
    const tried = new Set<string>();
    for (const l of linePaths.slice()) {
      const st = l.path.filter((c) => settlementCells.has(c));
      if (st.length < 2) continue;
      // The way the line heads at its end: from the station before it (its cells zigzag).
      for (const [endCell, from] of [
        [st[0]!, st[1]!],
        [st[st.length - 1]!, st[st.length - 2]!],
      ] as const) {
        const me = settlementByCell.get(endCell)!;
        if ((railGraph.nodeNeighbors.get(endCell)?.size ?? 0) !== 1) continue;
        const ahead = dirOf(from, endCell);
        const targets = onLandStations(landComp[endCell]!)
          .filter((t) => t.id !== me.id && dist(me, t) < RULES.farKm * 1000 && dot(ahead, dirOf(endCell, t.cellId)) >= coneCos)
          .sort((x, y) => dist(me, x) - dist(me, y) || x.id - y.id);
        const t = targets[0];
        if (!t) continue;
        const key = pairKeyOf(me.id, t.id);
        if (tried.has(key) || crowdingLines.has(key) || railGraph.edges.has(edgeKey(endCell, t.cellId))) continue;
        tried.add(key);
        let r = routeLine([me, t], gapCorridor(me, t));
        if (!r.path) r = routeLine([me, t], null);
        if (!r.path) {
          report.skipped.push({ targetId: t.id, why: `run on ${me.name}–${t.name}: ${r.why}`, score: 0 });
          continue;
        }
        const why = rulesHold(r.path);
        if (why) {
          report.skipped.push({ targetId: t.id, why: `run on ${me.name}–${t.name}: ${why}`, score: 0 });
          continue;
        }
        layLine(r.path, 'main');
      }
      // A second try for ends that stopped short on the drawn track in an earlier plan, at the station
      // the drawn track points them at: held as a seat's late line is, and checked on the drawn
      // network after (a run-on that breaks a rule there is barred and the next plan tries without it).
      for (const endCell of [st[0]!, st[st.length - 1]!]) {
        const me = settlementByCell.get(endCell)!;
        if ((railGraph.nodeNeighbors.get(endCell)?.size ?? 0) !== 1) continue;
        for (const key of [...runOnFirst].filter((k) => k.startsWith(`${me.id}>`)).sort()) {
          if (lateBanned.has(key)) continue;
          const t = settlementById.get(Number(key.split('>')[1]))!;
          if (!t || railGraph.edges.has(edgeKey(endCell, t.cellId))) continue;
          ringsAreNoJourney = true;
          let r = routeLine([me, t], gapCorridor(me, t));
          if (!r.path) r = routeLine([me, t], null);
          // Where no way leaves the end (a coast town), the line is searched from the far station in.
          if (!r.path) r = routeLine([t, me], gapCorridor(t, me));
          const why = r.path ? rulesHold(r.path) : r.why;
          ringsAreNoJourney = false;
          if (!r.path || why) {
            report.skipped.push({ targetId: t.id, why: `run on (second try) ${me.name}–${t.name}: ${why}`, score: 0 });
            continue;
          }
          layLine(r.path, 'late', me.id);
          (report.runOns ??= []).push({ endId: me.id, toId: t.id, stationIds: stopsOn(r.path).map((x) => x.id) });
          break;
        }
      }
    }
  }

  // ---- Straight through a sharp meeting (owner, 2026-11-19: remove Feixianshan–Jingxianyuji; run
  // Feixianshan–Huashan–Bixian–Yingzixiangz straight, crossing Jingxianyuji–Bixian–Tianming at
  // Bixian). Where two lines meet end to end at a station J and a train would turn back there (by
  // where the stations stand), the leg from the station before, A, into J is taken up, and a line
  // runs straight from A to the station beyond, C, calling at the towns it passes and carrying on
  // straight to the station it then points at, crossing any line at a station on its way. Laid only
  // where every piece keeps the track rules against every other line.
  {
    const graphWithout = (skip: number, cutPath: number[] | null): PlanarRailGraphState => {
      const g = new PlanarRailGraphState(state, nodeNx, nodeNy, capitalCells, ringCache);
      for (const r of existingPinnedRailRoutes) g.addPath(Array.from(r.cellPath));
      linePaths.forEach((l, k) => {
        const path = k === skip ? cutPath : l.path;
        if (!path || path.length < 2) return;
        for (const c of path) if (settlementCells.has(c)) g.markStation(c);
        g.addPath(path);
      });
      for (const [cell, axis] of railGraph.stationAxis) g.stationAxis.set(cell, axis);
      for (const cell of railGraph.headOn) g.headOn.add(cell);
      g.startCos = railGraph.startCos;
      return g;
    };
    const stationsOfPath = (path: ReadonlyArray<number>): number[] => path.filter((c) => settlementCells.has(c));
    const endsAt = new Map<number, Array<{ line: number; prev: number }>>();
    linePaths.forEach((l, li) => {
      const st = stationsOfPath(l.path);
      if (st.length < 2) return;
      (endsAt.get(st[0]!) ?? endsAt.set(st[0]!, []).get(st[0]!)!).push({ line: li, prev: st[1]! });
      (endsAt.get(st[st.length - 1]!) ?? endsAt.set(st[st.length - 1]!, []).get(st[st.length - 1]!)!).push({ line: li, prev: st[st.length - 2]! });
    });
    const coneCos = detCos((RULES.stopShortConeDeg * Math.PI) / 180);
    const turnCos = MAX_STATION_TURN_COS;
    for (const [j, list] of [...endsAt].sort((x, y) => x[0] - y[0])) {
      // A capital or other major place is where lines meet and passengers change: its legs stay.
      const sj = settlementByCell.get(j)!;
      if (sj.administrativeTier === 'capital' || (sj.population >= RULES.majorPopulation && (sj.administrativeTier === 'provincial' || waterPortIds.has(sj.id)))) continue;
      let done = false;
      for (let p = 0; p < list.length && !done; p++) {
        for (let q = 0; q < list.length && !done; q++) {
          if (p === q || list[p]!.line === list[q]!.line) continue;
          if (homeLines.has(linePaths[list[p]!.line]!)) continue;
          const A = list[p]!.prev;
          const C = list[q]!.prev;
          // A turn no train carries on through (over the through-running limit).
          if (A === C || dot(dirOf(A, j), dirOf(j, C)) >= detCos((THROUGH_RUNNING_MAX_TURN_DEG * Math.PI) / 180)) continue;
          // The leg A–J is the end of line p: taken up, line p ends at A, which it runs on through.
          const line = linePaths[list[p]!.line]!;
          const st = stationsOfPath(line.path);
          if (st.length < 3) continue;
          const atStart = st[0] === j;
          const iA = line.path.indexOf(A);
          const cut = atStart ? line.path.slice(iA) : line.path.slice(0, iA + 1);
          const beforeA = atStart ? cut[1]! : cut[cut.length - 2]!;
          const g = graphWithout(list[p]!.line, cut);
          const land = landComp[A]!;
          /** The nearest station straight ahead of `from` heading `dir`, other than `skip`. */
          const aheadOf = (from: number, dir: [number, number], skip: number[]): number | null =>
            onLandStations(land)
              .filter((t) => !skip.includes(t.cellId) && t.cellId !== from && dist(settlementByCell.get(from)!, t) < RULES.farKm * 1000 && dot(dir, dirOf(from, t.cellId)) >= coneCos)
              .sort((x, y) => dist(settlementByCell.get(from)!, x) - dist(settlementByCell.get(from)!, y) || x.id - y.id)[0]?.cellId ?? null;
          // Two straight ways: where the lines turn back, A runs straight to C past J (carrying on
          // past C to the station it points at); where they meet at about a right angle, C's line
          // runs on through J to the station straight ahead, and on again (owner, 2026-11-20:
          // Orcus–Derdahlingk–Dewlemagnol–Petara, the black line ending at Elvanthorcu).
          const tries: Array<{ start: number; before: number; stops: number[] }> = [];
          if (dot(dirOf(A, j), dirOf(j, C)) < 0) {
            const beyond = aheadOf(C, dirOf(A, C), [j, A]);
            if (beyond !== null) tries.push({ start: A, before: beforeA, stops: [A, C, beyond] });
            tries.push({ start: A, before: beforeA, stops: [A, C] });
          }
          {
            // Cutting line p back to A leaves A as a line end if the replacement starts at j instead of A:
            // only allow that where A is a valid line end (or already has other tracks).
            const aOkAsEnd = isLineEnd(settlementByCell.get(A)!) || (g.nodeNeighbors.get(A)?.size ?? 0) >= 2;
            const lq = linePaths[list[q]!.line]!.path;
            const ij = lq.indexOf(j);
            const beforeJ = lq[ij === 0 ? 1 : ij - 1]!;
            const t1 = aOkAsEnd ? aheadOf(j, dirOf(C, j), [A, C]) : null;
            if (t1 !== null) {
              const t2 = aheadOf(t1, dirOf(j, t1), [A, C, j]);
              if (t2 !== null) tries.push({ start: j, before: beforeJ, stops: [j, t1, t2] });
              tries.push({ start: j, before: beforeJ, stops: [j, t1] });
            }
          }
          for (const { start, before, stops: stopsTry } of tries) {
            const stops = stopsTry.slice();
            let path: number[] | null = null;
            let lastWhy = 'no straight run';
            for (let guard = 0; guard < 8 && !path; guard++) {
              const pieces: number[][] = [];
              let blocked: number | null = null;
              let failed = false;
              for (let k = 0; k + 1 < stops.length && !failed && blocked === null; k++) {
                const r = rasterLine(stops[k]!, stops[k + 1]!, 0);
                if (!r) {
                  failed = true;
                  break;
                }
                // A town the straight run passes through or beside becomes a call.
                for (let i = 1; i + 1 < r.length && blocked === null; i++) {
                  if (settlementCells.has(r[i]!) && !stationCellsAll.has(r[i]!)) blocked = r[i]!;
                  for (let he = mesh.cellNeighborOffsets[r[i]!]!; he < mesh.cellNeighborOffsets[r[i]! + 1]! && blocked === null; he++) {
                    const nb = mesh.cellNeighborIds[he]!;
                    if (settlementCells.has(nb) && !stationCellsAll.has(nb) && !stops.includes(nb)) blocked = nb;
                  }
                }
                pieces.push(r);
              }
              if (failed) break;
              if (blocked !== null) {
                // Insert the town between the stops either side of it, by distance along A→end.
                const along = (c: number): number => dot(dirOf(start, c), dirOf(start, stops[stops.length - 1]!)) * cellMeters(start, c);
                const at = stops.findIndex((x, k) => k > 0 && along(x) > along(blocked!));
                stops.splice(at < 0 ? stops.length - 1 : at, 0, blocked);
                continue;
              }
              const full = [stops[0]!];
              for (const r of pieces) full.push(...r.slice(1));
              if (new Set(full).size !== full.length) break;
              const own = new Set<number>();
              let why = '';
              // The line's calls are its stations (a town beside it is a call, not an obstacle).
              const added = stops.filter((c) => !stationCellsAll.has(c));
              for (const c of added) stationCellsAll.add(c);
              pieces.forEach((r, k) => {
                if (why) return;
                const own0 = new Set(own);
                if (pieceOk(r, own, land, g)) return;
                // The straight cells collide (a crossing station's approach cell is another line's):
                // the planner's own route for the piece, held to the same rules.
                const a = settlementByCell.get(stops[k]!)!;
                const b = settlementByCell.get(stops[k + 1]!)!;
                // Reshaping lines already laid: the piece is new track of its own, not a junction.
                junctionsAllowed = false;
                let alt = routeLine([a, b], gapCorridor(a, b)).path;
                if (!alt) alt = routeLine([a, b], null).path;
                junctionsAllowed = true;
                own.clear();
                for (const c of own0) own.add(c);
                if (alt && pieceOk(alt, own, land, g)) {
                  pieces[k] = alt;
                  return;
                }
                own.clear();
                for (const c of own0) own.add(c);
                pieceOk(r, own, land, g);
                why = `piece ${a.name}–${b.name}: ${pieceWhy(r, own0, land, g)}`;
              });
              if (!why) {
                full.length = 1;
                for (const r of pieces) full.push(...r.slice(1));
                if (new Set(full).size !== full.length) why = 'runs over itself';
              }
              // Straight on from line p through A, and straight through every call and crossing.
              const st2 = stationsOfPath(full);
              const via = (c: number): number => full.indexOf(c);
              if (!why && dot(dirOf(before, start), dirOf(start, full[1]!)) < turnCos) why = `turns at ${settlementByCell.get(start)!.name}`;
              for (let k = 1; !why && k + 1 < st2.length; k++) {
                const c = st2[k]!;
                if (dot(dirOf(full[via(c) - 1]!, c), dirOf(c, full[via(c) + 1]!)) < turnCos) why = `turns at ${settlementByCell.get(c)!.name}`;
              }
              if (!why) path = full;
              else {
                for (const c of added) stationCellsAll.delete(c);
                lastWhy = why;
                break;
              }
            }
            if (!path) {
              report.skipped.push({ targetId: settlementByCell.get(C)!.id, why: `straight through ${settlementByCell.get(j)!.name}: ${stops.map((c) => settlementByCell.get(c)!.name).join('–')}: ${lastWhy}`, score: 0 });
              continue;
            }
            const st3 = stationsOfPath(path);
            if (st3.length >= 2 && crowdingLines.has(pairKeyOf(settlementByCell.get(st3[0]!)!.id, settlementByCell.get(st3[st3.length - 1]!)!.id))) {
              continue;
            }
            line.path = cut;
            linePaths.push({ path, kind: 'main', trunk: false, land });
            for (const c of path) if (settlementCells.has(c)) stationCellsAll.add(c);
            // A station the line crosses: its tracks leave along the line, not the station's axis.
            for (let k = 1; k + 1 < st3.length; k++) {
              const c = st3[k]!;
              (crossingTangent.get(c) ?? crossingTangent.set(c, []).get(c)!).push({ far: st3[k + 1]!, dir: dirOf(c, st3[k + 1]!) }, { far: st3[k - 1]!, dir: dirOf(c, st3[k - 1]!) });
            }
            done = true;
            break;
          }
        }
      }
    }
  }

  /** Branches laid again below: they keep the station they were laid to (see squareEnds' runOn). */
  const reattached = new Set<(typeof linePaths)[number]>();
  // ---- Branches that jog: a dead-end stretch hung off a station with two tracks, at an angle that
  // carries straight on from neither, makes the line jog through that station. Such a branch is
  // laid again from its dead end to a station near it where it does carry straight on, within
  // BRANCH_REATTACH_SHARE times its length, and taken off the station it jogged through (owner,
  // 2026-11-23: Grov joins Ugano, not Kremenezhere; Kremenezhere joins Ugano, not Izbov). Every
  // station keeps its rail: a branch moves only where its new way is found.
  {
    /** Station cells joined by one stretch, from the lines and the pinned routes as they stand. */
    const stretchesNow = (): Map<number, Set<number>> => {
      const nb = new Map<number, Set<number>>();
      const add = (p: ReadonlyArray<number>): void => {
        const st = p.filter((c) => settlementCells.has(c));
        for (let k = 1; k < st.length; k++) {
          if (st[k] === st[k - 1]) continue;
          (nb.get(st[k - 1]!) ?? nb.set(st[k - 1]!, new Set()).get(st[k - 1]!)!).add(st[k]!);
          (nb.get(st[k]!) ?? nb.set(st[k]!, new Set()).get(st[k]!)!).add(st[k - 1]!);
        }
      };
      for (const r of existingPinnedRailRoutes) add(Array.from(r.cellPath));
      for (const l of linePaths) add(l.path);
      return nb;
    };
    const bearing = (from: number, to: number): [number, number] => {
      const a = settlementByCell.get(from)!;
      const b = settlementByCell.get(to)!;
      return unitVec((b.lon - a.lon) * detCos(a.lat * DEG_TO_RAD), b.lat - a.lat);
    };
    /** Whether a track from `at` towards `to` carries straight on from one of `others` there. */
    const carriesOn = (at: number, to: number, others: Iterable<number>): boolean => {
      for (const o of others) if (o !== to && -dot(bearing(at, o), bearing(at, to)) >= COS_LINE_CARRY_ON) return true;
      return false;
    };
    const tried = new Set<number>();
    for (let round = 0; round < 64; round++) {
      const nb = stretchesNow();
      let moved = false;
      const ends = [...nb.keys()].filter((t) => nb.get(t)!.size === 1).sort((a, b) => a - b);
      for (const T of ends) {
        const J = [...nb.get(T)!][0]!;
        const atJ = nb.get(J)!;
        if (atJ.size !== 2 || carriesOn(J, T, atJ)) continue;
        // Detaching T from a degree-2 station J turns J into a line end: only where J may end a line.
        if (!isLineEnd(settlementByCell.get(J)!)) continue;
        // Each dead end is moved at most once (it never swings back).
        if (tried.has(T)) continue;
        tried.add(T);
        // The line the branch ends: T is the first or last cell of its path, and the stretch to J
        // its end. Branches on pinned routes stay.
        // Only a branch one line runs on (a line sharing its track would keep it).
        if (linePaths.filter((l) => l.path.includes(T)).length !== 1) continue;
        const li = linePaths.findIndex((l) => l.path[0] === T || l.path[l.path.length - 1] === T);
        if (li < 0) continue;
        const line = linePaths[li]!;
        const fwd = line.path[line.path.length - 1] === T;
        const p0 = fwd ? line.path.slice() : line.path.slice().reverse();
        const jAt = p0.lastIndexOf(J);
        if (jAt < 0 || p0.slice(jAt + 1, -1).some((c) => settlementCells.has(c))) continue;
        const rest = p0.slice(0, jAt + 1);
        const oldMeters = pathMeters(p0.slice(jAt));
        // The network without the branch, to route the new one against.
        const g = new PlanarRailGraphState(state, nodeNx, nodeNy, capitalCells, ringCache);
        for (const r of existingPinnedRailRoutes) g.addPath(Array.from(r.cellPath));
        const others = linePaths.filter((_, k) => k !== li).map((l) => l.path);
        if (rest.length > 1) others.push(rest);
        for (const p of others) {
          g.addPath(p);
          for (const c of p) if (settlementCells.has(c)) g.markStation(c);
        }
        for (const [cell, axis] of railGraph.stationAxis) if (cell !== J && cell !== T) g.stationAxis.set(cell, axis);
        for (const [cell, t] of railGraph.pinnedTangent) g.pinnedTangent.set(cell, t);
        for (const cell of railGraph.headOn) g.headOn.add(cell);
        g.startCos = railGraph.startCos;
        const tS = settlementByCell.get(T)!;
        const land = landComp[T]!;
        const near = [...nb.keys()]
          .filter((x) => x !== T && x !== J && landComp[x] === land && carriesOn(x, T, nb.get(x)!))
          // Not to a station a seat's second-pass line or barred main/bulk line was barred from.
          .filter((x) => !lateBanned.has(`${tS.id}>${settlementByCell.get(x)!.id}`) && !lateBanned.has(`${settlementByCell.get(x)!.id}>${tS.id}`) && !crowdingLines.has(pairKeyOf(tS.id, settlementByCell.get(x)!.id)))
          .map((x) => settlementByCell.get(x)!)
          .filter((x) => dist(tS, x) <= BRANCH_REATTACH_SHARE * oldMeters)
          .sort((x, y) => dist(tS, x) - dist(tS, y) || x.id - y.id)
          .slice(0, RULES.joinTries);
        const held = railGraph;
        railGraph = g;
        let found: number[] | null = null;
        for (const x of near) {
          // It keeps clear of every other station: a branch of its own, not a line through them.
          const clear = [...nb.keys()].filter((c) => c !== T && c !== x.cellId).map((c) => settlementByCell.get(c)!.id);
          let r = routeLine([tS, x], gapCorridor(tS, x), { clear });
          if (!r.path) r = routeLine([tS, x], null, { clear });
          const p = r.path;
          if (!p || pathMeters(p) > BRANCH_REATTACH_SHARE * oldMeters) continue;
          // A branch of its own: it calls nowhere on the way, and leaves X carrying straight on.
          if (p.slice(1, -1).some((c) => settlementCells.has(c))) continue;
          const X = p[p.length - 1]!;
          const out = dirOf(X, p[p.length - 2]!);
          let straight = false;
          for (const o of g.nodeNeighbors.get(X) ?? []) if (-dot(dirOf(X, o), out) >= COS_LINE_CARRY_ON) straight = true;
          if (!straight) continue;
          // Nothing near the branch's two ends or X left far round by rail that was not before.
          const othersNow = linePaths.filter((_, k) => k !== li).map((l) => l.path);
          const before = roundabout([...othersNow, p0, ...existingPinnedRailRoutes.map((r) => Array.from(r.cellPath))], [T, J, X]);
          const after = roundabout([...othersNow, ...(rest.length > 1 ? [rest] : []), p, ...existingPinnedRailRoutes.map((r) => Array.from(r.cellPath))], [T, J, X]);
          if ([...after].some((k) => !before.has(k))) continue;
          found = fwd ? p.slice().reverse() : p;
          break;
        }
        railGraph = held;
        if (!found) continue;
        // Moved: the line keeps its way to J, and the branch is a line of its own.
        if (rest.length > 1) line.path = fwd ? rest : rest.slice().reverse();
        else linePaths.splice(li, 1);
        linePaths.push({ path: found, kind: line.kind, trunk: false, land, ...(line.seat !== undefined ? { seat: line.seat } : {}) });
        reattached.add(linePaths[linePaths.length - 1]!);
        (report.movedBranches ??= []).push({ endId: tS.id, fromId: settlementByCell.get(J)!.id, toId: settlementByCell.get(found[0] === T ? found[found.length - 1]! : found[0]!)!.id });
        g.addPath(found);
        g.stationAxis.delete(T);
        for (const c of found) if (settlementCells.has(c)) g.settleAxis(c);
        crossingTangent.delete(J);
        railGraph = g;
        moved = true;
        break;
      }
      if (!moved) break;
    }
  }

  // ---- Seats called at by a stretch passing them. A seat still without rail, a smaller place of its
  // own having been put before it (or a major place), where every branch to it made a journey far
  // round (Perrak between Atheb and Tjen, already joined: a branch to either leaves it far round from
  // the other), is called at instead by a stretch passing it: the stretch between two stations either
  // side of it is laid again through it, at most SEAT_CALL_SHARE times as long, the train running
  // through it within the through-running limit. The drawn network is checked as a late line's is.
  {
    const carry = -detCos((THROUGH_RUNNING_MAX_TURN_DEG * Math.PI) / 180);
    const onLines = new Set<number>();
    for (const l of linePaths) for (const c of l.path) if (settlementCells.has(c)) onLines.add(c);
    const seats = stationable
      .filter((x) => !onLines.has(x.cellId) && !noHomeSeats.has(x.id) && (seatsFirst.has(x.id) || majorPlaces.includes(x)) && lands.includes(landComp[x.cellId]!))
      .sort((a, b) => b.population - a.population || a.id - b.id);
    for (const m of seats) {
      type Option = { li: number; ia: number; ib: number; a: Settlement; b: Settlement; extra: number; beside: boolean };
      const options: Option[] = [];
      linePaths.forEach((l, li) => {
        let prev = -1;
        for (let k = 0; k < l.path.length; k++) {
          if (!settlementCells.has(l.path[k]!)) continue;
          if (prev >= 0) {
            const a = settlementByCell.get(l.path[prev]!)!;
            const b = settlementByCell.get(l.path[k]!)!;
            const ab = dist(a, b);
            const via = dist(a, m) + dist(m, b);
            if (
              landComp[a.cellId] === landComp[m.cellId] &&
              dist(a, m) <= RULES.farKm * 1000 &&
              dist(m, b) <= RULES.farKm * 1000 &&
              via <= SEAT_CALL_SHARE * ab &&
              !lateBanned.has(`${m.id}>${Math.min(a.id, b.id)}+${Math.max(a.id, b.id)}+beside`)
            ) {
              // Laid again through the seat; where that was barred, a line through the seat beside it.
              const beside = lateBanned.has(`${m.id}>${Math.min(a.id, b.id)}+${Math.max(a.id, b.id)}`);
              options.push({ li, ia: prev, ib: k, a, b, extra: via - ab, beside });
            }
          }
          prev = k;
        }
      });
      options.sort((x, y) => x.extra - y.extra || x.a.id - y.a.id || x.b.id - y.b.id);
      for (const o of options.slice(0, RULES.joinTries)) {
        const line = linePaths[o.li]!;
        const before = line.path.slice(0, o.ia + 1);
        const after = line.path.slice(o.ib);
        const g = new PlanarRailGraphState(state, nodeNx, nodeNy, capitalCells, ringCache);
        for (const r of existingPinnedRailRoutes) g.addPath(Array.from(r.cellPath));
        const others = linePaths.filter((_, k) => k !== o.li).map((l) => l.path);
        for (const p of o.beside ? linePaths.map((l) => l.path) : [...others, before, after]) {
          if (p.length < 2) continue;
          g.addPath(p);
          for (const c of p) if (settlementCells.has(c)) g.markStation(c);
        }
        for (const [cell, axis] of railGraph.stationAxis) g.stationAxis.set(cell, axis);
        for (const [cell, t] of railGraph.pinnedTangent) g.pinnedTangent.set(cell, t);
        for (const cell of railGraph.headOn) g.headOn.add(cell);
        g.startCos = railGraph.startCos;
        const held = railGraph;
        railGraph = g;
        const clear = [...onLines].map((c) => settlementByCell.get(c)!.id).filter((id) => id !== o.a.id && id !== o.b.id);
        let r = routeLine([o.a, m, o.b], gapCorridor(o.a, o.b), { clear, fixed: new Set([m.id]) });
        if (!r.path) r = routeLine([o.a, m, o.b], null, { clear, fixed: new Set([m.id]) });
        railGraph = held;
        const p = r.path;
        if (!p) continue;
        const stopIds = stopsOn(p).map((x) => x.id);
        if (stopIds.length !== 3 || stopIds[1] !== m.id) continue;
        if (pathMeters(p) > SEAT_CALL_SHARE * pathMeters(line.path.slice(o.ia, o.ib + 1))) continue;
        // Beside the stretch, the ring it closes is no shorter than any ring may be.
        if (o.beside && pathMeters(p) + pathMeters(line.path.slice(o.ia, o.ib + 1)) < RULES.minRingKm * 1000) continue;
        const im = p.indexOf(m.cellId);
        if (im <= 0 || im >= p.length - 1 || dot(dirOf(m.cellId, p[im - 1]!), dirOf(m.cellId, p[im + 1]!)) > carry) continue;
        const forward = p[0] === o.a.cellId ? p : p.slice().reverse();
        if (o.beside) linePaths.push({ path: forward, kind: 'late', trunk: false, land: landComp[m.cellId]!, seat: m.id });
        else line.path = [...before.slice(0, -1), ...forward, ...after.slice(1)];
        g.addPath(forward);
        g.markStation(m.cellId);
        g.settleAxis(m.cellId);
        railGraph = g;
        stations.add(m.id);
        onLines.add(m.cellId);
        if (!o.beside) (report.seatCalls ??= []).push({ seatId: m.id, stationIds: [o.a.id, m.id, o.b.id] });
        break;
      }
    }
  }

  // ---- Straight track: with the network and its stations laid out, each line is pulled tight
  // against every other line as it stands, keeping every station's layout.
  stationCellsAll = new Set<number>();
  for (const l of linePaths) for (const c of l.path) if (settlementCells.has(c)) stationCellsAll.add(c);
  for (let li = 0; li < linePaths.length; li++) {
    const g = new PlanarRailGraphState(state, nodeNx, nodeNy, capitalCells, ringCache);
    for (const c of linePaths[li]!.path) if (settlementCells.has(c)) g.markStation(c);
    for (const r of existingPinnedRailRoutes) g.addPath(Array.from(r.cellPath));
    for (let k = 0; k < linePaths.length; k++) {
      if (k === li) continue;
      for (const c of linePaths[k]!.path) if (settlementCells.has(c)) g.markStation(c);
      g.addPath(linePaths[k]!.path);
    }
    for (const [cell, axis] of railGraph.stationAxis) g.stationAxis.set(cell, axis);
    for (const cell of railGraph.headOn) g.headOn.add(cell);
    g.startCos = railGraph.startCos;
    linePaths[li]!.path = pullTight(skipDetours(linePaths[li]!.path, g), g);
    // (Its own path is in `linePaths` by now, so the station check skips it.)
    // A branch laid again keeps the station it was laid to (it may not run on to a line's end instead).
    linePaths[li]!.path = squareEnds(linePaths[li]!.path, g, !reattached.has(linePaths[li]!));
  }

  // ---- What is built: the whole plan (one network; maturity is parked).
  const builtItems: Array<{ path: number[] }> = linePaths.map((l) => ({ path: l.path }));
  for (const l of linePaths) {
    const ids2 = l.path.filter((c) => settlementCells.has(c)).map((c) => settlementByCell.get(c)!.id);
    const km = pathMeters(l.path) / 1000;
    report.lines.push({ kind: l.kind, stationIds: ids2, km, costKm: km, tonnes: 0, score: 0, ...(l.seat !== undefined ? { seatId: l.seat } : {}), ...(l.originEnds ? { originEnds: l.originEnds } : {}) });
    if (l.kind === 'bulk') report.bulkStationIds.push(ids2[0]!, ids2[ids2.length - 1]!);
  }
  for (const [land, km] of kmOnLand) report.chargedKm[String(land)] = km;

  // The built network: its own graph, with the station layouts of the mature plan.
  const builtGraph = new PlanarRailGraphState(state, nodeNx, nodeNy, capitalCells, ringCache);
  chainByPair.clear();
  chainList.length = 0;
  joinedOf.clear();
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
  // A station two tracks run through lies along the line through it as finally laid: the way each
  // track heads some way out. Its axis was set while the lines were planned, and straightening moves
  // their cells, so the drawn line left along the old axis and jogged back at every station (owner,
  // 2026-11-22: "the rail wiggles at each of the stations", Chee–Natchillicoo–Abilley).
  const THROUGH_SIGHT_M = 20_000;
  const throughAxis = new Map<number, [number, number]>();
  {
    const sights = new Map<number, Array<[number, number]>>();
    for (const it of builtItems) {
      const p = it.path;
      for (let i = 0; i < p.length; i++) {
        const st = p[i]!;
        if (!settlementCells.has(st)) continue;
        for (const way of [p.slice(i + 1), p.slice(0, i).reverse()]) {
          if (way.length === 0) continue;
          const far = way.find((c) => settlementCells.has(c) || cellMeters(st, c) >= THROUGH_SIGHT_M) ?? way[way.length - 1]!;
          (sights.get(st) ?? sights.set(st, []).get(st)!).push(dirOf(st, far));
        }
      }
    }
    for (const [st, ds] of sights) {
      if (ds.length !== 2 || railGraph.pinnedTangent.has(st)) continue;
      const [d1, d2] = [ds[0]!, ds[1]!];
      if (d1[0] * d2[0] + d1[1] * d2[1] > 0) continue; // the line turns back here: not run through
      const ax = d1[0] - d2[0];
      const ay = d1[1] - d2[1];
      const l = Math.hypot(ax, ay);
      if (l > 0) throughAxis.set(st, [ax / l, ay / l]);
    }
  }
  for (const [cell, nbs] of builtGraph.nodeNeighbors) {
    // A head-on terminus has no axis: each line ends there in its own direction.
    if (!settlementCells.has(cell) || nbs.size < 2 || railGraph.headOn.has(cell)) continue;
    const axis = (nbs.size === 2 ? throughAxis.get(cell) : undefined) ?? railGraph.stationAxis.get(cell);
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
  /** Settlements within reach beyond a station along the track whose first cell is `first` (a few stations out). */
  const reachBeyond = (station: number, first: number): Set<number> => {
    const ids = new Set<number>();
    const seen = new Set<number>([station, first]);
    let frontier = [first];
    for (let step = 0; step < 40 && frontier.length > 0; step++) {
      const next: number[] = [];
      for (const c of frontier) {
        const s = settlementByCell.get(c);
        if (s) ids.add(s.id);
        for (const nb of builtGraph.nodeNeighbors.get(c) ?? []) if (!seen.has(nb)) seen.add(nb), next.push(nb);
      }
      frontier = next;
    }
    return ids;
  };
  /** Rail metres from a settlement to every other on the built network, by settlement id. */
  const railFrom = new Map<number, Map<number, number>>();
  const builtMetersFrom = (id: number): Map<number, number> => {
    let m = railFrom.get(id);
    if (!m) railFrom.set(id, (m = railMetersOver(builtLinks, id).meters));
    return m;
  };
  const continuingFirst = (station: number, first: number, others: ReadonlyArray<number>): number | null => {
    const mine = reachBeyond(station, first);
    const at = settlementByCell.get(station)?.id;
    if (at === undefined) return null;
    const viaStation = builtMetersFrom(at);
    let stub: { first: number; size: number } | null = null;
    let best: number | null = null;
    let bestT = 0;
    for (const o of [...others].sort((x, y) => x - y)) {
      const theirs = reachBeyond(station, o);
      let t = 0;
      for (const id of mine) {
        if (theirs.has(id)) continue;
        for (const i of economy.pairsOf.get(id) ?? []) {
          const p = economy.pairs[i]!;
          const other = p.a === id ? p.b : p.a;
          if (!theirs.has(other) || mine.has(other)) continue;
          // Only goods whose shortest way by rail runs through this station (within 5%).
          const direct = builtMetersFrom(id).get(other);
          const a = viaStation.get(id);
          const b = viaStation.get(other);
          if (direct === undefined || a === undefined || b === undefined || a + b > direct * 1.05) continue;
          t += p.tonnes;
        }
      }
      if (t > bestT) (bestT = t), (best = o);
      if (t === 0 && bestT === 0 && (stub === null || theirs.size < stub.size)) stub = { first: o, size: theirs.size };
    }
    // No tonnes either way: the track whose line ends soonest beyond the station, so the joining
    // line's trains run through to its end rather than stopping one station short of it (owner,
    // 2026-11-20, Chaoxian: changing trains one stop short "doesn't feel right").
    return best ?? stub?.first ?? null;
  };
  const emitted = emitStationToStationRoutes(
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
    layRules,
    crossingTangent,
    continuingFirst,
    [...chainByPair.values()],
    memo,
  );
  // Train services are read off the finished track, not off the planning steps.
  // Triangles where lines meet at a wide angle (owner ruling 2026-11-19).
  const isInterchange = (id: number): boolean => {
    const s = settlementById.get(id);
    return !!s && (s.administrativeTier === 'capital' || (s.population >= RULES.majorPopulation && (s.administrativeTier === 'provincial' || waterPortIds.has(s.id))));
  };
  const chords = junctionTriangleChords(state, [...existingPinnedRailRoutes, ...emitted], startRouteId + emitted.length, isInterchange, {
    neighbourKm: RULES.neighbourKm,
    neighbourDetour: RULES.neighbourDetour,
    farKm: RULES.farKm,
    farDetour: RULES.farDetour,
    throughDeg: RAILWAY_ENGINEERING_RULES.maxRenderedVertexDeflectionDeg,
  });
  emitted.push(...chords);
  // A spur no line can run onto: a stretch off a line to a dead end where a train off it would turn more than
  // a right angle onto every other track at its junction, read as the drawn tracks leave it 15 km out
  // (as the services read a junction). A line would end at a corner or turn back onto it (owner,
  // 2026-11-20: Wintella's spur at 113–116°, "agreed"; Amana's at right angles to the line it ended).
  // A triangle's curve does not make a spur a way on: Pukhov's spur ran at right angles off the
  // coast line at Suzdal with a triangle to Puts, "the same 90 degree turn terminus that Amana was";
  // nor does a junction with one other track (Kashaalassha's line turned 102° at Nerelagia) (owner,
  // 2026-11-20). A spur dropped takes its triangle's curves with it.
  {
    const chordSet = new Set<Route>(chords);
    const routesAt = new Map<number, Route[]>();
    for (const r of [...existingPinnedRailRoutes, ...emitted]) {
      if (chordSet.has(r)) continue;
      for (const id of [r.fromSettlementId, r.toSettlementId]) (routesAt.get(id) ?? routesAt.set(id, []).get(id)!).push(r);
    }
    const headingAt = (r: Route, id: number, km: number): [number, number] => {
      const st = settlementById.get(id)!;
      const c = r.coordinates;
      const n = c.length / 2;
      const fwd = (c[0]! - st.lon) ** 2 + (c[1]! - st.lat) ** 2 <= (c[2 * n - 2]! - st.lon) ** 2 + (c[2 * n - 1]! - st.lat) ** 2;
      const cos = detCos((st.lat * Math.PI) / 180);
      let v: [number, number] = [0, 0];
      for (let k = 1; k < n; k++) {
        const i = fwd ? k : n - 1 - k;
        v = [(c[2 * i]! - st.lon) * cos, c[2 * i + 1]! - st.lat];
        if (Math.hypot(v[0], v[1]) * 111 >= km) break;
      }
      const l = Math.hypot(v[0], v[1]) || 1;
      return [v[0] / l, v[1] / l];
    };
    const drop = new Set<Route>();
    for (const r of emitted) {
      if (chordSet.has(r)) continue;
      for (const [end, j] of [
        [r.fromSettlementId, r.toSettlementId],
        [r.toSettlementId, r.fromSettlementId],
      ] as const) {
        if ((routesAt.get(end)?.length ?? 0) !== 1 || spurExempt.has(end)) continue;
        const others = (routesAt.get(j) ?? []).filter((x) => x !== r && !drop.has(x));
        if (others.length < 1) continue;
        // At a capital, dropping the only other track off a 2-track terminus would leave a lone 2-station
        // ping-pong line; a capital may act as a head-on terminus instead.
        if (
          settlementById.get(j)!.administrativeTier === 'capital' &&
          others.length === 1 &&
          (routesAt.get(others[0]!.fromSettlementId === j ? others[0]!.toSettlementId : others[0]!.fromSettlementId)?.length ?? 0) === 1
        ) {
          continue;
        }
        const mine = headingAt(r, j, 15);
        // Carrying on from the spur into track x turns 180° less the angle between them.
        if (others.some((x) => { const h = headingAt(x, j, 15); return mine[0] * h[0] + mine[1] * h[1] <= 0; })) continue;
        report.skipped.push({ targetId: end, why: `spur ${settlementById.get(j)!.name}–${settlementById.get(end)!.name}: every way on turns over a right angle`, score: 0 });
        drop.add(r);
        // Its first step off the junction, so the next plan may join the town some other way.
        const path = r.cellPath;
        const jCell = settlementById.get(j)!.cellId;
        if (path && path.length >= 2) {
          const [a, b] = path[0] === jCell ? [path[0]!, path[1]!] : [path[path.length - 1]!, path[path.length - 2]!];
          for (let k = mesh.cellNeighborOffsets[a]!; k < mesh.cellNeighborOffsets[a + 1]!; k++) if (mesh.cellNeighborIds[k] === b) spurSteps.push({ end, he: k });
        }
        for (const x of chords) if (x.fromSettlementId === end || x.toSettlementId === end) drop.add(x);
      }
    }
    for (let i = emitted.length - 1; i >= 0; i--) if (drop.has(emitted[i]!)) emitted.splice(i, 1);
  }
  {
    // Passenger services read off the track, then trains a day for each and the goods services over the same track.
    const railRoutes = [...existingPinnedRailRoutes, ...emitted];
    const services = (): RailService[] => withServiceLevels(state, deriveRailServices(state, railRoutes, waterPortIds), railRoutes, waterPortIds, bulkIds);
    // Where the network is planned several times over, only the last plan's services are wanted
    // (nothing reads them between plans): the caller asks for them once it has its last plan.
    if (memo.servicesOnAsk) memo.servicesAsked = services;
    else state.railServices = services();
  }
  return emitted;
}

/** One rail route per stretch of track between two consecutive stations, smoothed. */
/** Whether polyline `a` properly crosses polyline `b` anywhere but at a shared point (both lon/lat, flat). */
function crossesTrack(a: Float32Array, b: Float32Array): boolean {
  const na = a.length / 2;
  const nb = b.length / 2;
  if (na < 2 || nb < 2) return false;
  // Lines whose boxes do not meet cannot cross (the same test each pair of their pieces is put to below).
  let aMinX = Infinity;
  let aMaxX = -Infinity;
  let aMinY = Infinity;
  let aMaxY = -Infinity;
  for (let i = 0; i < na; i++) {
    const x = a[2 * i]!;
    const y = a[2 * i + 1]!;
    if (x < aMinX) aMinX = x;
    if (x > aMaxX) aMaxX = x;
    if (y < aMinY) aMinY = y;
    if (y > aMaxY) aMaxY = y;
  }
  let bMinX = Infinity;
  let bMaxX = -Infinity;
  let bMinY = Infinity;
  let bMaxY = -Infinity;
  for (let j = 0; j < nb; j++) {
    const x = b[2 * j]!;
    const y = b[2 * j + 1]!;
    if (x < bMinX) bMinX = x;
    if (x > bMaxX) bMaxX = x;
    if (y < bMinY) bMinY = y;
    if (y > bMaxY) bMaxY = y;
  }
  if (aMaxX < bMinX || bMaxX < aMinX || aMaxY < bMinY || bMaxY < aMinY) return false;
  const cross = (ox: number, oy: number, px: number, py: number, qx: number, qy: number): number => (px - ox) * (qy - oy) - (py - oy) * (qx - ox);
  for (let i = 0; i + 1 < na; i++) {
    const ax0 = a[2 * i]!;
    const ay0 = a[2 * i + 1]!;
    const ax1 = a[2 * i + 2]!;
    const ay1 = a[2 * i + 3]!;
    // A piece clear of the other line's box crosses none of its pieces.
    if (Math.max(ax0, ax1) < bMinX || bMaxX < Math.min(ax0, ax1) || Math.max(ay0, ay1) < bMinY || bMaxY < Math.min(ay0, ay1)) continue;
    for (let j = 0; j + 1 < nb; j++) {
      const bx0 = b[2 * j]!;
      const by0 = b[2 * j + 1]!;
      const bx1 = b[2 * j + 2]!;
      const by1 = b[2 * j + 3]!;
      if (Math.max(ax0, ax1) < Math.min(bx0, bx1) || Math.max(bx0, bx1) < Math.min(ax0, ax1)) continue;
      if (Math.max(ay0, ay1) < Math.min(by0, by1) || Math.max(by0, by1) < Math.min(ay0, ay1)) continue;
      const d1 = cross(ax0, ay0, ax1, ay1, bx0, by0);
      const d2 = cross(ax0, ay0, ax1, ay1, bx1, by1);
      const d3 = cross(bx0, by0, bx1, by1, ax0, ay0);
      const d4 = cross(bx0, by0, bx1, by1, ax1, ay1);
      const eps = 1e-12;
      if (((d1 > eps && d2 < -eps) || (d1 < -eps && d2 > eps)) && ((d3 > eps && d4 < -eps) || (d3 < -eps && d4 > eps))) return true;
    }
  }
  return false;
}

function emitStationToStationRoutes(
  state: WorldState,
  railGraph: PlanarRailGraphState,
  settlementByCell: ReadonlyMap<number, Settlement>,
  nodeNx: Float64Array,
  nodeNy: Float64Array,
  pinnedEdges: ReadonlySet<number>,
  existingPinnedRailRoutes: ReadonlyArray<Route>,
  startRouteId: number,
  chainTraffic: ReadonlyMap<string, TrafficByClass>,
  busiestTonnes: number,
  layRules: LayRules,
  /** Stations a line crosses across their axis: the way its track to each neighbouring station leaves (they keep their own line). */
  crossingTangent: ReadonlyMap<number, ReadonlyArray<{ far: number; dir: [number, number] }>> = new Map(),
  /** At a junction station, which of the other tracks (by first cell) a track's trains continue on, or null. */
  continuingFirst: (station: number, first: number, others: ReadonlyArray<number>) => number | null = () => null,
  /** The lines' stretches between consecutive stations, as cells (for stretches through junctions in open country). */
  stationStretches: ReadonlyArray<ReadonlyArray<number>> = [],
  memo: RailPlanMemo = createRailPlanMemo(),
): Route[] {
  interface Chain {
    u: number;
    v: number;
    cells: number[];
  }
  const chains: Chain[] = [];
  const visited = new Set<number>();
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

  // Stretches through a junction in open country: the graph walk above stops at the junction (it is
  // no station), so those stretches are taken whole from the lines, station to station. The first of
  // them laid over a piece of track lays it; the others run on it to the junction and leave there.
  const isJunction = (c: number): boolean => !settlementByCell.has(c) && (railGraph.nodeNeighbors.get(c)?.size ?? 0) >= 3;
  for (const cells of [...stationStretches].sort((a, b) => a[0]! - b[0]! || a[a.length - 1]! - b[b.length - 1]!)) {
    if (cells.length < 3 || !cells.slice(1, -1).some(isJunction)) continue;
    chains.push({ u: cells[0]!, v: cells[cells.length - 1]!, cells: cells.slice() });
  }

  // Every track at a station leaves along the station's axis, so tracks that continue each other
  // share a tangent there. Tracks leaving the same end run together for one handle length, then part.
  // The end of the station a track leaves by: the side the line is heading for some way out
  // (owner, 2026-11-19: Pakanaskia's line, at right angles to Okintelle's axis, left by the far end
  // because its first cell lay a little that way, and then could not run on to Thal), not the side
  // its first cell happens to lie on.
  const sideByStart = new Map<string, number>();
  const SIDE_SIGHT_M = 30_000;
  const { mesh, meta } = state;
  /** The cell some way out along `cellsOut` (from a station): where the line is heading. */
  const sightCell = (station: number, cellsOut: ReadonlyArray<number>): number => {
    for (const c of cellsOut) {
      if (haversineMeters(mesh.cellLon[station]!, mesh.cellLat[station]!, mesh.cellLon[c]!, mesh.cellLat[c]!, meta.planetRadiusMeters) >= SIDE_SIGHT_M) return c;
    }
    return cellsOut[cellsOut.length - 1]!;
  };
  const legsOut = new Map<number, Array<{ first: number; d: [number, number] }>>();
  const addLeg = (station: number, cellsOut: ReadonlyArray<number>): void => {
    if (!railGraph.stationAxis.has(station) || cellsOut.length < 2) return;
    (legsOut.get(station) ?? legsOut.set(station, []).get(station)!).push({ first: cellsOut[1]!, d: railGraph.dirFrom(station, sightCell(station, cellsOut)) });
  };
  for (const ch of chains) {
    addLeg(ch.u, ch.cells);
    addLeg(ch.v, [...ch.cells].reverse());
  }
  // A track heading well off the axis leaves by the end it heads for. One heading nearly across
  // the axis (within 30° of square to it) could leave by either: it leaves by the end opposite the
  // track it lines up with best, so the line the map shows straightest is straight on the track
  // (owner, 2026-11-19: Quang–Xuzhou–Changzi; Pinsk–Ugano–Grod; Pakanaskia–Okintelle–Thal).
  const ACROSS = 0.5;
  for (const [station, legs] of legsOut) {
    const axis = railGraph.stationAxis.get(station)!;
    const along = (d: [number, number]): number => d[0] * axis[0] + d[1] * axis[1];
    const side = new Map<number, number>();
    for (const l of legs) if (Math.abs(along(l.d)) >= ACROSS) side.set(l.first, along(l.d) >= 0 ? 1 : -1);
    for (const l of legs) {
      if (side.has(l.first)) continue;
      let partner: { first: number; d: [number, number] } | null = null;
      // The track it lines up with best (owner, 2026-11-19: Pakanaskia runs on to Thal at Okintelle)
      // where that is clear; where two line up about as well (within 20°), the one its trains
      // continue on (spec 2026-11-20, junction rule: most of its tonnes beyond, else the track whose
      // line ends soonest: Chaoxian, the Abilley line on to Jing).
      const ranked = legs
        .filter((o) => o !== l)
        .map((o) => ({ o, turn: detAcos(Math.max(-1, Math.min(1, -(l.d[0] * o.d[0] + l.d[1] * o.d[1])))) }))
        .sort((x, y) => x.turn - y.turn || x.o.first - y.o.first);
      if (ranked.length > 0) {
        partner = ranked[0]!.o;
        const close = ranked.filter((x) => x.turn - ranked[0]!.turn < (20 * Math.PI) / 180).map((x) => x.o.first);
        if (close.length > 1) {
          const cont = continuingFirst(station, l.first, close);
          if (cont !== null) partner = legs.find((o) => o.first === cont) ?? partner;
        }
      }
      // Never by a hook of more than 100° beside the station (the track layer's hairpin limit): a
      // track heading that far from the partner's far end leaves by its own end, and the line ends
      // there (owner, 2026-11-21: Abilley's line made "a harsh 90 degree turn" round Chaoxian to run on
      // to Jing; it ends at Chaoxian).
      if (partner && side.has(partner.first) && along(l.d) * -side.get(partner.first)! < -0.17) side.set(l.first, along(l.d) >= 0 ? 1 : -1);
      else if (partner && side.has(partner.first)) side.set(l.first, -side.get(partner.first)!);
      else {
        const own = along(l.d) >= 0 ? 1 : -1;
        side.set(l.first, own);
        if (partner) side.set(partner.first, -own);
      }
    }
    for (const [first, sd] of side) sideByStart.set(`${station}:${first}`, sd);
  }
  const sideOfStart = (station: number, first: number): number => sideByStart.get(`${station}:${first}`) ?? railGraph.sideOf(station, first);
  /** The crossing line's way out at `station` for its track whose first cell is `first`, if any (found by the station at the track's far end). */
  const crossingByFirst = new Map<string, [number, number]>();
  for (const ch of chains) {
    for (const [st, first, far] of [
      [ch.u, ch.cells[1]!, ch.v],
      [ch.v, ch.cells[ch.cells.length - 2]!, ch.u],
    ] as const) {
      const way = crossingTangent.get(st)?.find((w) => w.far === far);
      if (way) crossingByFirst.set(`${st}:${first}`, way.dir);
    }
  }
  const crossingAt = (station: number, first: number): [number, number] | null => crossingByFirst.get(`${station}:${first}`) ?? null;
  const tangentAt = (station: number, first: number): [number, number] | null => {
    const crossing = crossingAt(station, first);
    if (crossing) return crossing;
    const axis = railGraph.stationAxis.get(station);
    if (!axis) return null;
    const side = sideOfStart(station, first);
    return [axis[0] * side, axis[1] * side];
  };
  const throatSpan = new Map<string, number>();
  const throatKey = (station: number, first: number): string =>
    crossingAt(station, first) ? `${station}:x${first}` : `${station}:${sideOfStart(station, first)}`;
  for (const [station, nbs] of railGraph.nodeNeighbors) {
    if (!railGraph.stationAxis.has(station)) continue;
    for (const nb of nbs) {
      const span = Math.hypot(nodeNx[nb]! - nodeNx[station]!, nodeNy[nb]! - nodeNy[station]!);
      const key = throatKey(station, nb);
      throatSpan.set(key, Math.min(throatSpan.get(key) ?? Infinity, span));
    }
  }

  /** A Mercator direction at a station as a (lon·cos lat, lat) direction. */
  const lonLatDirOf = (station: number, d: [number, number]): [number, number] => {
    const [lon0, lat0] = mercatorNormalizedToLonLat(nodeNx[station]!, nodeNy[station]!);
    const [lon1, lat1] = mercatorNormalizedToLonLat(nodeNx[station]! + d[0] * 1e-5, nodeNy[station]! + d[1] * 1e-5);
    const dx = (lon1 - lon0) * detCos((lat0 * Math.PI) / 180);
    const dy = lat1 - lat0;
    const len = Math.sqrt(dx * dx + dy * dy);
    return len > 0 ? [dx / len, dy / len] : [1, 0];
  };
  // A line runs through a town where it runs straightest, not through its exact centre (owner,
  // 2026-11-23: "instead of trying to get the trains to pass through the exact center of a city, just
  // make sure they pass through the bounds of the city in a logical place"). At a station two of whose
  // tracks leave by opposite ends (a station with just those two), the station point is the point of the straight chord between those
  // tracks STATION_SIGHT_CELLS cells out nearest the town's centre, at most STATION_OFF_CENTRE_SHARE of
  // the town's radius from it (the radius the city layout gives a town of its population). Every
  // stretch there is laid from that point, so the tracks still meet. Ends of lines and stations on
  // pinned track keep the centre.
  const stationPoint = new Map<number, [number, number]>();
  {
    const pinnedAt = new Set<number>();
    for (const r of existingPinnedRailRoutes) for (const c of r.cellPath) if (settlementByCell.has(c)) pinnedAt.add(c);
    const ways = new Map<number, Array<{ first: number; sight: number }>>();
    for (const ch of chains) {
      const k = Math.min(STATION_SIGHT_CELLS, ch.cells.length - 1);
      (ways.get(ch.u) ?? ways.set(ch.u, []).get(ch.u)!).push({ first: ch.cells[1]!, sight: ch.cells[k]! });
      (ways.get(ch.v) ?? ways.set(ch.v, []).get(ch.v)!).push({ first: ch.cells[ch.cells.length - 2]!, sight: ch.cells[ch.cells.length - 1 - k]! });
    }
    for (const [station, list] of ways) {
      if (list.length !== 2 || pinnedAt.has(station) || !railGraph.stationAxis.has(station)) continue;
      const st = settlementByCell.get(station)!;
      const cl = detCos((st.lat * Math.PI) / 180);
      const m = (Math.PI / 180) * meta.planetRadiusMeters;
      const xy = (c: number): [number, number] => [(mesh.cellLon[c]! - st.lon) * cl * m, (mesh.cellLat[c]! - st.lat) * m];
      let best: [number, number, number, number] | null = null;
      let bestCos = Infinity;
      for (let i = 0; i < list.length; i++)
        for (let j = i + 1; j < list.length; j++) {
          const a = list[i]!;
          const b = list[j]!;
          if (sideOfStart(station, a.first) === sideOfStart(station, b.first)) continue;
          const [ax, ay] = xy(a.sight);
          const [bx, by] = xy(b.sight);
          const c = (ax * bx + ay * by) / Math.max(1e-9, Math.hypot(ax, ay) * Math.hypot(bx, by));
          if (c < bestCos) (bestCos = c), (best = [ax, ay, bx, by]);
        }
      if (!best || bestCos > -detCos((THROUGH_RUNNING_MAX_TURN_DEG * Math.PI) / 180)) continue;
      const [ax, ay, bx, by] = best;
      const dx = bx - ax;
      const dy = by - ay;
      const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy)));
      let px = ax + t * dx;
      let py = ay + t * dy;
      const townR = Math.max(160, Math.sqrt(((Math.max(500, st.population) / 3_200) * 1_000_000) / Math.PI));
      const off = Math.hypot(px, py);
      const maxOff = STATION_OFF_CENTRE_SHARE * townR;
      if (off < 1) continue;
      if (off > maxOff) (px *= maxOff / off), (py *= maxOff / off);
      // Keep the shifted station point strictly inside its own Voronoi cell so both track throats stay valid.
      for (let shrink = 0; shrink < 8; shrink++) {
        const candLon = st.lon + px / (cl * m);
        const candLat = st.lat + py / m;
        if (findNearestCell(mesh, candLon, candLat, station) === station) {
          stationPoint.set(station, [candLon, candLat]);
          break;
        }
        px *= 0.5;
        py *= 0.5;
      }
    }
  }
  const emittedPairs = new Set<string>();
  for (const r of existingPinnedRailRoutes) {
    emittedPairs.add(`${Math.min(r.fromSettlementId, r.toSettlementId)}:${Math.max(r.fromSettlementId, r.toSettlementId)}`);
  }
  const out: Route[] = [];
  let nextId = startRouteId;
  /** The route laid over each piece of track (by edge key), as an index into `out`. */
  const edgeRoute = new Map<number, number>();
  /**
   * Where a stretch leaves (or joins) a route already laid at junction cell `junction`, reached from
   * station `from` at one end of that route: the route's points from the station to the junction
   * point (the middle of its run through the junction cell), its tunnels there, and the direction it
   * runs on beyond the junction (away from the station).
   */
  /**
   * A branch may part from the track anywhere from beyond its station's platforms (still in the
   * station's cell) through the junction cell: lines from other sides meet the track just outside the station and run in on it (research,
   * Rail curvature and station alignment: the York pattern; owner, 2026-11-22: a sweeping junction).
   */
  const JUNCTION_FROM_STATION_M = 1500;
  /** Lengths a branch may run beside the track it leaves before curving away, longest first, m. */
  const JUNCTION_THROATS_M = [2500, 1200, 400];
  const onTrunk = (
    trunk: Route,
    from: Settlement,
    junction: number,
    offCell: number,
    choice = 0,
  ): { coords: Float32Array; tunnels: Array<[number, number]>; at: [number, number]; dir: [number, number]; insertAt: number } | null => {
    const c = trunk.coordinates;
    const n = c.length / 2;
    const forward = trunk.fromSettlementId === from.id;
    if (!forward && trunk.toSettlementId !== from.id) return null;
    const idx = (k: number): number => (forward ? k : n - 1 - k);
    const ptAt = (k: number): [number, number] => [c[2 * idx(k)]!, c[2 * idx(k) + 1]!];
    // The track's run through the junction cell: its drawn line sampled about every 500 m (a straight
    // piece may cross a cell with no point of its own inside it), as (segment, share along it).
    const samples: Array<{ seg: number; t: number; x: number; y: number }> = [];
    let hint = junction;
    let inside = false;
    for (let k = 0; k + 1 < n && !(inside && samples.length > 0 && hint !== junction); k++) {
      const [x0, y0] = ptAt(k);
      const [x1, y1] = ptAt(k + 1);
      const steps = Math.max(1, Math.ceil(haversineMeters(x0, y0, x1, y1, meta.planetRadiusMeters) / 500));
      for (let s2 = 0; s2 < steps; s2++) {
        const t = s2 / steps;
        const x = x0 + (x1 - x0) * t;
        const y = y0 + (y1 - y0) * t;
        hint = findNearestCell(mesh, x, y, hint);
        if (hint === junction) {
          inside = true;
          if (k >= 1 || t > 0) samples.push({ seg: k, t, x, y });
        } else if (inside) break;
        else if (hint !== from.cellId) samples.length = 0; // the junction cell is not the station's neighbour on the track
        else if (hint === from.cellId && (k >= 1 || t > 0) && haversineMeters(ptAt(0)[0], ptAt(0)[1], x, y, meta.planetRadiusMeters) >= JUNCTION_FROM_STATION_M) samples.push({ seg: k, t, x, y });
      }
    }
    // The drawn track may cut the corner of the junction cell and never enter it: then the branch
    // leaves where the track passes closest by, within the cell's own reach of its centre.
    if (samples.length === 0) {
      const jx = mesh.cellLon[junction]!;
      const jy = mesh.cellLat[junction]!;
      let reach = 0;
      for (let q = mesh.cellVertexOffsets[junction]!; q < mesh.cellVertexOffsets[junction + 1]!; q++) {
        const v = mesh.cellVertexIds[q]!;
        reach = Math.max(reach, haversineMeters(jx, jy, mesh.vertexLon[v]!, mesh.vertexLat[v]!, meta.planetRadiusMeters));
      }
      let near = false;
      for (let k = 0; k + 1 < n; k++) {
        const [x0, y0] = ptAt(k);
        const [x1, y1] = ptAt(k + 1);
        const steps = Math.max(1, Math.ceil(haversineMeters(x0, y0, x1, y1, meta.planetRadiusMeters) / 500));
        let left = false;
        for (let s2 = 0; s2 < steps; s2++) {
          const t = s2 / steps;
          const x = x0 + (x1 - x0) * t;
          const y = y0 + (y1 - y0) * t;
          if ((k >= 1 || t > 0) && haversineMeters(jx, jy, x, y, meta.planetRadiusMeters) <= reach) {
            near = true;
            samples.push({ seg: k, t, x, y });
          } else if (near) left = true;
        }
        if (left) break;
      }
    }
    if (samples.length === 0) return null;
    /** The way the track runs on from a point on segment `seg` (away from the station), read about a km on. */
    const runOn = (seg: number, x: number, y: number): [number, number] => {
      let jj = seg + 1;
      while (jj < n - 1 && haversineMeters(x, y, ptAt(jj)[0], ptAt(jj)[1], meta.planetRadiusMeters) < 1000) jj++;
      const ex = (ptAt(jj)[0] - x) * detCos((y * Math.PI) / 180);
      const ey = ptAt(jj)[1] - y;
      const l = Math.sqrt(ex * ex + ey * ey);
      return l > 0 ? [ex / l, ey / l] : [1, 0];
    };
    // The junction point: the first point of the track's run through the junction cell from which
    // the branch's way off (the edge into its next cell) lies ahead, within the station limit, so
    // the branch runs on from the junction and never doubles back to it.
    const edge = getSharedVoronoiEdge(mesh, junction, offCell);
    const gx = edge ? edge.midpoint[0] : mesh.cellLon[offCell]!;
    const gy = edge ? edge.midpoint[1] : mesh.cellLat[offCell]!;
    // Candidates in order: the point the branch turns least from (a sharp turn off the track is a
    // hook, owner 2026-11-22: "an almost exact 90 degree turn where Pakanaskia meets the line"),
    // nearer the station first among points within a few degrees of it.
    const scored = samples.map((sm, k) => {
      const ex = (gx - sm.x) * detCos((sm.y * Math.PI) / 180);
      const ey = gy - sm.y;
      const l = Math.sqrt(ex * ex + ey * ey);
      const d = runOn(sm.seg, sm.x, sm.y);
      return { k, cos: l > 0 ? (ex * d[0] + ey * d[1]) / l : -2 };
    });
    const bestCos = Math.max(...scored.map((x) => x.cos));
    const near = (x: { cos: number }): boolean => x.cos >= bestCos - 0.02;
    const order = [...scored.filter(near).sort((a, b) => a.k - b.k), ...scored.filter((x) => !near(x)).sort((a, b) => b.cos - a.cos || a.k - b.k)];
    if (choice >= order.length) return null;
    const at = samples[order[choice]!.k]!;
    // The shared run: the track's points from the station up to the junction point.
    const shared: number[] = [];
    for (let k = 0; k <= at.seg; k++) shared.push(ptAt(k)[0], ptAt(k)[1]);
    if (at.t > 0) shared.push(Math.fround(at.x), Math.fround(at.y));
    const pts = Float32Array.from(shared);
    const lastIdx = pts.length / 2 - 1;
    const tunnels: Array<[number, number]> = [];
    for (const [a, b] of trunk.tunnelSpans ?? []) {
      const ka = forward ? a : n - 1 - b;
      const kb = forward ? b : n - 1 - a;
      if (kb <= Math.min(at.seg, lastIdx)) tunnels.push([ka, kb]);
    }
    // A branch leaves the track at a turnout of about 5° (1 in 8 to 1 in 12; research, Rail curvature and
    // station alignment), turned towards the side its way off lies on: it parts from the track at once.
    const along = runOn(at.seg, at.x, at.y);
    const ox = (gx - at.x) * detCos((at.y * Math.PI) / 180);
    const oy = gy - at.y;
    const side = along[0] * oy - along[1] * ox >= 0 ? 1 : -1;
    const turn = (5 * Math.PI) / 180;
    const [cs, sn] = [detCos(turn), side * detSin(turn)];
    const dir: [number, number] = [along[0] * cs - along[1] * sn, along[0] * sn + along[1] * cs];
    // Where the junction point lies inside a piece of the track, the track gains it as a point of its
    // own (index in the track's stored order), so both lines share it exactly.
    const insertAt = at.t > 0 ? (forward ? at.seg + 1 : n - 1 - at.seg) : -1;
    return { coords: pts, tunnels, at: [pts[2 * lastIdx]!, pts[2 * lastIdx + 1]!], dir, insertAt };
  };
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
    // Track already laid by another stretch at either end (running out to a junction, or in from one).
    const laidEdge = (i: number): number => edgeRoute.get(edgeKey(ch.cells[i]!, ch.cells[i + 1]!)) ?? -1;
    let pre = 0;
    while (pre + 1 < ch.cells.length && laidEdge(pre) >= 0) pre++;
    let suf = ch.cells.length - 1;
    while (suf > pre && laidEdge(suf - 1) >= 0) suf--;
    const headTrunk = pre > 0 && pre < ch.cells.length - 1 ? out[laidEdge(pre - 1)]! : null;
    const tailTrunk = suf < ch.cells.length - 1 && suf > pre ? out[laidEdge(suf)]! : null;
    let head: ReturnType<typeof onTrunk> = null;
    let tail: ReturnType<typeof onTrunk> = null;
    let laid: ReturnType<typeof layStretch> | null = null;
    // The line is laid on the ground through the stretch's cells, free of their centres, leaving each
    // station along its axis (or, at a junction, along the track it leaves). A branch never crosses
    // the track it leaves: where its curve away would, it leaves from the next point the track offers.
    // A branch runs beside the track it leaves at the turnout angle for as long as it stays clear of
    // it, so its curve away opens broadly instead of hooking off a short throat.
    let found = false;
    for (const throatMeters of headTrunk || tailTrunk ? JUNCTION_THROATS_M : [0]) {
      if (found) break;
      for (let choice = 0; choice < 64; choice++) {
        const h = headTrunk ? onTrunk(headTrunk, sU, ch.cells[pre]!, ch.cells[pre + 1]!, choice) : null;
        const t = tailTrunk ? onTrunk(tailTrunk, sV, ch.cells[suf]!, ch.cells[suf - 1]!, choice) : null;
        if (choice > 0 && !h && !t) break;
        const layWith = (smooth: boolean): ReturnType<typeof layStretch> => {
          const cellsIn = ch.cells.slice(h ? pre : 0, t ? suf + 1 : ch.cells.length);
          const start = h ? h.at : (stationPoint.get(ch.u) ?? [sU.lon, sU.lat]);
          const end = t ? t.at : (stationPoint.get(ch.v) ?? [sV.lon, sV.lat]);
          const startOut = h ? h.dir : atU ? lonLatDirOf(ch.u, atU) : null;
          const endOut = t ? t.dir : atV ? lonLatDirOf(ch.v, atV) : null;
          // The laid line is a function of these alone (and the world), so a later plan reads it back.
          const key = `${cellsIn.join(',')}|${start[0]},${start[1]}|${end[0]},${end[1]}|${startOut ? `${startOut[0]},${startOut[1]}` : ''}|${endOut ? `${endOut[0]},${endOut[1]}` : ''}|${h ? 1 : 0}${t ? 1 : 0}|${throatMeters}|${smooth ? 1 : 0}`;
          let stretch = memo.laid.get(key);
          if (!stretch) {
            stretch = layStretch(state, layRules, cellsIn, start as [number, number], end as [number, number], startOut, endOut, { start: !!h, end: !!t, ...(throatMeters > 0 ? { throatMeters } : {}) }, smooth);
            memo.laid.set(key, stretch);
          }
          return stretch;
        };
        let lay = layWith(true);
        // Smoothing slides the line within its cells; where that takes it across a line already drawn,
        // the stretch is laid as it lay before smoothing.
        if (out.some((o) => o !== headTrunk && o !== tailTrunk && crossesTrack(lay.coords, o.coordinates))) lay = layWith(false);
        if (!laid) (laid = lay), (head = h), (tail = t);
        // Nor any track already drawn: a branch leaving early runs beside the track through cells
        // other lines may also cross.
        const crosses =
          (h && headTrunk && crossesTrack(lay.coords, headTrunk.coordinates)) ||
          (t && tailTrunk && crossesTrack(lay.coords, tailTrunk.coordinates)) ||
          ((h || t) && out.some((o) => o !== headTrunk && o !== tailTrunk && crossesTrack(lay.coords, o.coordinates)));
        if (!crosses) {
          (laid = lay), (head = h), (tail = t);
          found = true;
          break;
        }
      }
    }
    laid = laid!;
    /** Gives route `t` the junction point `p` as a point of its own at index `k` (its tunnels and shared runs move with it). */
    const addPoint = (t: Route, k: number, p: [number, number]): void => {
      if (k <= 0 || k >= t.coordinates.length / 2) return;
      const c = new Float32Array(t.coordinates.length + 2);
      c.set(t.coordinates.subarray(0, 2 * k), 0);
      c[2 * k] = p[0];
      c[2 * k + 1] = p[1];
      c.set(t.coordinates.subarray(2 * k), 2 * k + 2);
      t.coordinates = c;
      const up = (x: number): number => (x >= k ? x + 1 : x);
      if (t.tunnelSpans) t.tunnelSpans = t.tunnelSpans.map(([a, b]) => [up(a), up(b)] as [number, number]);
      if (t.sharedSpans) t.sharedSpans = t.sharedSpans.map(([a, b]) => [up(a), up(b)] as [number, number]);
    };
    if (head && headTrunk && head.insertAt > 0) addPoint(headTrunk, head.insertAt, head.at);
    if (tail && tailTrunk && tail.insertAt > 0) addPoint(tailTrunk, tail.insertAt, tail.at);
    const parts: number[] = [];
    const spans: Array<[number, number]> = [];
    const sharedSpans: Array<[number, number]> = [];
    const pushPart = (pts: Float32Array, tun: ReadonlyArray<readonly [number, number]>, shared: boolean): void => {
      const skip = parts.length > 0 ? 1 : 0;
      const base = parts.length / 2 - skip;
      for (let k = skip * 2; k < pts.length; k++) parts.push(pts[k]!);
      for (const [a, b] of tun) if (a >= skip && b >= skip) spans.push([base + a, base + b]);
      if (shared) sharedSpans.push([Math.max(0, base), parts.length / 2 - 1]);
    };
    if (head) pushPart(head.coords, head.tunnels, true);
    pushPart(laid.coords, laid.tunnelSpans, false);
    if (tail) {
      // From the junction on to the station: the trunk's points read the other way.
      const n = tail.coords.length / 2;
      const rev = new Float32Array(tail.coords.length);
      for (let k = 0; k < n; k++) (rev[2 * k] = tail.coords[2 * (n - 1 - k)]!), (rev[2 * k + 1] = tail.coords[2 * (n - 1 - k) + 1]!);
      pushPart(rev, tail.tunnels.map(([a, b]) => [n - 1 - b, n - 1 - a] as [number, number]), true);
    }
    const coords = Float32Array.from(parts);
    const carried = chainTraffic.get(`${Math.min(sU.id, sV.id)}:${Math.max(sU.id, sV.id)}`);
    out.push({
      id: nextId++,
      medium: 'rail',
      surface: null,
      cellPath: Uint32Array.from(ch.cells),
      coordinates: coords,
      ...(spans.length > 0 ? { tunnelSpans: spans } : {}),
      ...(sharedSpans.length > 0 ? { sharedSpans } : {}),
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
    for (let i = 0; i + 1 < ch.cells.length; i++) {
      const k = edgeKey(ch.cells[i]!, ch.cells[i + 1]!);
      if (!edgeRoute.has(k)) edgeRoute.set(k, out.length - 1);
    }
  }
  return out;
}

/**
 * Re-assigns `traffic.trade` and `traffic.administrative` on unpinned rail routes after road paving
 * (`paveForRail`) updates base-route surfaces so rail traffic matches the final transport graph.
 */
export function refreshRailTraffic(state: WorldState, routes: ReadonlyArray<Route>): void {
  const railRoutes = routes.filter((r) => r.medium === 'rail');
  if (railRoutes.length === 0) return;
  const baseRoutes = routes.filter(
    (r) => r.toRuralSiteId === undefined && (r.medium === 'land' || r.medium === 'sea' || r.medium === 'river'),
  );
  const economy = buildRailEconomy(state, baseRoutes);
  const { mesh, meta } = state;
  const R = meta.planetRadiusMeters;
  const links = new Map<number, Array<[number, number]>>();
  for (const r of railRoutes) {
    let m = 0;
    if (r.cellPath.length >= 2) {
      for (let i = 0; i + 1 < r.cellPath.length; i++) {
        const u = r.cellPath[i]!;
        const v = r.cellPath[i + 1]!;
        m += haversineMeters(mesh.cellLon[u]!, mesh.cellLat[u]!, mesh.cellLon[v]!, mesh.cellLat[v]!, R);
      }
    } else {
      for (let i = 2; i < r.coordinates.length; i += 2) {
        m += haversineMeters(r.coordinates[i - 2]!, r.coordinates[i - 1]!, r.coordinates[i]!, r.coordinates[i + 1]!, R);
      }
    }
    if (m <= 0) continue;
    (links.get(r.fromSettlementId) ?? links.set(r.fromSettlementId, []).get(r.fromSettlementId)!).push([r.toSettlementId, m]);
    (links.get(r.toSettlementId) ?? links.set(r.toSettlementId, []).get(r.toSettlementId)!).push([r.fromSettlementId, m]);
  }
  // Best single-hop feeder from any non-station settlement to an adjacent rail station, matching
  // the feeder model used by `upgradeStationFeeders` (`railFeederTonnes`).
  const nearestStation = new Map<number, { stationId: number; legCost: number }>();
  for (const r of baseRoutes) {
    const mode = r.medium === 'land' ? r.surface : r.medium;
    const rate = mode && mode in MODE_COST_PER_TONNE_KM ? MODE_COST_PER_TONNE_KM[mode as keyof typeof MODE_COST_PER_TONNE_KM] : null;
    if (rate === null) continue;
    let km = 0;
    for (let i = 2; i < r.coordinates.length; i += 2) {
      km += haversineMeters(r.coordinates[i - 2]!, r.coordinates[i - 1]!, r.coordinates[i]!, r.coordinates[i + 1]!, R) / 1000;
    }
    const legCost = km * rate;
    for (const [sId, stId] of [
      [r.fromSettlementId, r.toSettlementId],
      [r.toSettlementId, r.fromSettlementId],
    ] as const) {
      if (links.has(sId) || !links.has(stId)) continue;
      const cur = nearestStation.get(sId);
      if (!cur || legCost < cur.legCost) nearestStation.set(sId, { stationId: stId, legCost });
    }
  }
  const railMetersCache = new Map<number, { meters: Map<number, number>; via: Map<number, number> }>();
  const railMetersOver = (from: number): { meters: Map<number, number>; via: Map<number, number> } => {
    const cached = railMetersCache.get(from);
    if (cached) return cached;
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
    const res = { meters, via };
    railMetersCache.set(from, res);
    return res;
  };
  const carriedByPair = new Map<string, TrafficByClass>();
  for (const p of economy.pairs) {
    const stA = links.has(p.a) ? { stationId: p.a, legCost: 0 } : nearestStation.get(p.a);
    const stB = links.has(p.b) ? { stationId: p.b, legCost: 0 } : nearestStation.get(p.b);
    if (!stA || !stB || stA.stationId === stB.stationId) continue;
    const search = railMetersOver(stA.stationId);
    const meters = search.meters.get(stB.stationId);
    if (meters === undefined) continue;
    const byRail = p.tonnes * shareByRail(stA.legCost + stB.legCost + railJourneyCost(meters / 1000), p.presentCost);
    if (!(byRail > 0)) continue;
    for (let at = stB.stationId; at !== stA.stationId; ) {
      const before = search.via.get(at)!;
      const key = `${Math.min(before, at)}:${Math.max(before, at)}`;
      const t = carriedByPair.get(key) ?? carriedByPair.set(key, { market: 0, goods: 0, state: 0 }).get(key)!;
      t[p.cls] += byRail;
      at = before;
    }
  }
  for (const r of railRoutes) {
    if (r.pinned) continue;
    const key = `${Math.min(r.fromSettlementId, r.toSettlementId)}:${Math.max(r.fromSettlementId, r.toSettlementId)}`;
    const carried = carriedByPair.get(key);
    const nextTrade = scaleTraffic((carried?.market ?? 0) + (carried?.goods ?? 0), economy.busiestTonnes);
    const nextAdm = scaleTraffic(carried?.state ?? 0, economy.busiestTonnes);
    if (r.sharedSpans?.length) {
      r.traffic.trade = Math.max(r.traffic.trade, nextTrade);
      r.traffic.administrative = Math.max(r.traffic.administrative, nextAdm);
    } else {
      r.traffic.trade = nextTrade;
      r.traffic.administrative = nextAdm;
    }
  }
}
