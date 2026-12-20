// `cityGeometryState`, `cityGeometryCache`, `ruralSiteGeometryState`, `ruralSiteGeometryCache`, `tileCacheDb`, `currentState` and what goes with them.
import { computeSettlementSignature, TileCacheDb } from '../tile-cache-db.js';
import { broadcastCityGeometry } from './deliver-tile-payload.js';
import { wasmThreadBudget } from '../wasm-thread-budget.js';
import type {
  RealizedRuralSiteGeometry,
  RealizedSettlementGeometry,
  RuralSite,
  Settlement,
  TileCoord,
  WorldState,
} from '@fantasy-maps/core';
import {
  hydrateDeferredWorldGeometry,
  synthesizeRuralSiteGeometry,
  synthesizeSettlementGeometry,
} from '@fantasy-maps/worldgen';
import type { SpatialQueryEngine, SubdivisionOverlaySources, TilePipeline, VoronoiTopology } from '@fantasy-maps/tiles';

const MAX_CACHED_CITIES = 256;

/**
 * Each town's street-level geometry, by the world it was made for and the town: a world being
 * replaced keeps being drawn (and its towns made) while the next one is built, and the next world's
 * towns share its ids, so a cache by town alone handed the new world the old one's towns (owner
 * 2026-11-26: Tirilmar's station drawn off the main line after a rescale until the page reloaded).
 */
const cityGeometryState: { now: WorldState | null } = { now: null };

export const cityGeometryCache = new Map<number, RealizedSettlementGeometry>();

const MAX_CACHED_RURAL_SITES = 512;

const ruralSiteGeometryState: { now: WorldState | null } = { now: null };

export const ruralSiteGeometryCache = new Map<number, RealizedRuralSiteGeometry>();

export const tileCacheDb = new TileCacheDb();

export const currentState: { now: WorldState | null } = { now: null };

export const tilePipeline: { now: TilePipeline | null } = { now: null };

export const spatialIndex: { now: SpatialQueryEngine | null } = { now: null };

export const firstTilesReady = { now: false };

/** True when the active world was hydrated from IndexedDB (`openKeptWorld`), false on fresh generation. */
export const activeWorldFromCache = { now: false };

export const minActiveEpoch = { now: 0 };

/** Incremented every time a new `TilePipeline` is installed (a world generated or opened). */
export const worldGeneration = { now: 0 };

/** Monotonic edit counter for future user-specific in-place edits that mutate the active world. */
export const editRevision = { now: 0 };

/** Recipe cache key for the currently displayed world (if any). */
export const activeRecipeKey: { now: string | undefined } = { now: undefined! };

/** IndexedDB cache scope key for the active world, or null before one is shown. */
export const activeTileScopeKey: { now: string | null } = { now: null };

export function rememberCityGeometry(
  settlementId: number,
  geometry: RealizedSettlementGeometry,
  persist: boolean,
): void {
  cityGeometryCache.set(settlementId, geometry);
  if (cityGeometryCache.size > MAX_CACHED_CITIES) {
    const oldestKey = cityGeometryCache.keys().next().value as number;
    cityGeometryCache.delete(oldestKey);
  }
  if (persist && activeTileScopeKey.now && currentState.now) {
    const settlement = currentState.now.settlements.find((s) => s.id === settlementId);
    if (settlement && !settlement.realizedGeometry) {
      const sig = computeSettlementSignature(currentState.now, settlement);
      tileCacheDb.queueCitySave(activeTileScopeKey.now, settlementId, sig, geometry);
    }
  }
}

export function resolveSettlementGeometry(
  state: WorldState,
  settlement: Settlement,
): RealizedSettlementGeometry {
  if (settlement.realizedGeometry) return settlement.realizedGeometry;
  hydrateDeferredWorldGeometry(state);
  if (cityGeometryState.now !== state) {
    cityGeometryState.now = state;
    cityGeometryCache.clear();
  }
  const cached = cityGeometryCache.get(settlement.id);
  if (cached) {
    cityGeometryCache.delete(settlement.id);
    cityGeometryCache.set(settlement.id, cached);
    return cached;
  }
  const synthesized = synthesizeSettlementGeometry(state, settlement);
  rememberCityGeometry(settlement.id, synthesized, true);
  broadcastCityGeometry(settlement.id, synthesized);
  return synthesized;
}

export function resolveRuralSiteGeometry(
  state: WorldState,
  site: RuralSite,
): RealizedRuralSiteGeometry {
  hydrateDeferredWorldGeometry(state);
  if (ruralSiteGeometryState.now !== state) {
    ruralSiteGeometryState.now = state;
    ruralSiteGeometryCache.clear();
  }
  const cached = ruralSiteGeometryCache.get(site.id);
  if (cached) {
    ruralSiteGeometryCache.delete(site.id);
    ruralSiteGeometryCache.set(site.id, cached);
    return cached;
  }
  const synthesized = synthesizeRuralSiteGeometry(state, site);
  ruralSiteGeometryCache.set(site.id, synthesized);
  if (ruralSiteGeometryCache.size > MAX_CACHED_RURAL_SITES) {
    const oldestKey = ruralSiteGeometryCache.keys().next().value as number;
    ruralSiteGeometryCache.delete(oldestKey);
  }
  return synthesized;
}

// --- Parallel Tile Worker Pool ---

export interface PendingTileJob {
  jobId: number;
  requestId: number;
  epoch: number;
  worldGen: number;
  coord: TileCoord;
  coordKey: string;
  priority: 'visible' | 'prefetch';
  /** Settlement IDs overlapping this z>=7 tile (empty for z<7). */
  overlappingSettlementIds: number[];
}

export interface PoolSlot {
  worker: Worker;
  worldGen: number;
  ready: boolean;
  hydratingGen: number;
  busyJob: PendingTileJob | null;
  claimedCityIds: number[];
  wasmMemoryBytes: number;
}

/** How many tile workers to start: their share of the machine's threads (`wasm-thread-budget.ts`). */
export const POOL_SIZE = wasmThreadBudget(typeof navigator !== 'undefined' ? navigator.hardwareConcurrency : undefined)
  .tileWorkers;

/** Optional bake-off override capping active tile workers (`null` in production). */
export const poolMaxWorkersOverride: { now: number | null } = { now: null };

export const poolSlots: { now: PoolSlot[] } = { now: [] };

export const poolDisabled = { now: false };

export const poolHydrationTimers: { now: Array<ReturnType<typeof setTimeout>> } = { now: [] };

export const poolHydrationStartedGen = { now: -1 };

export const religionsOverlayActive = { now: false };

export const religionsOverlayEnabledGen = { now: -1 };

export const cachedReligionsSource: { now: GeoJSON.FeatureCollection | null } = { now: null };

export const pendingReligionPatchTimer: { now: ReturnType<typeof setTimeout> | null } = { now: null };

export const languagesOverlayActive = { now: false };

export const languagesOverlayEnabledGen = { now: -1 };

export const cachedLanguagesSource: { now: GeoJSON.FeatureCollection | null } = { now: null };

export const pendingLanguagePatchTimer: { now: ReturnType<typeof setTimeout> | null } = { now: null };

export const culturesOverlayActive = { now: false };

export const culturesOverlayEnabledGen = { now: -1 };

export const cachedCulturesSource: { now: GeoJSON.FeatureCollection | null } = { now: null };

export const pendingCulturePatchTimer: { now: ReturnType<typeof setTimeout> | null } = { now: null };

export const provincesOverlayActive = { now: false };

export const provincesOverlayEnabledGen = { now: -1 };

export const cachedProvincesSources: { now: SubdivisionOverlaySources | null } = { now: null };

export const pendingProvincePatchTimer: { now: ReturnType<typeof setTimeout> | null } = { now: null };

export const municipalitiesOverlayActive = { now: false };

export const municipalitiesOverlayEnabledGen = { now: -1 };

export const cachedMunicipalitiesSources: { now: SubdivisionOverlaySources | null } = { now: null };

export const pendingMunicipalityPatchTimer: { now: ReturnType<typeof setTimeout> | null } = { now: null };

export const cachedVoronoiTopo: { now: VoronoiTopology | null } = { now: null };

export const cachedVoronoiTopoGen = { now: -1 };

export const volcanoesOverlayActive = { now: false };

export const volcanoesOverlayEnabledGen = { now: -1 };

export const cachedVolcanoesSource: { now: GeoJSON.FeatureCollection | null } = { now: null };

export const pendingVolcanoesPatchTimer: { now: ReturnType<typeof setTimeout> | null } = { now: null };

export const seismicOverlayActive = { now: false };

export const seismicOverlayEnabledGen = { now: -1 };

export const cachedSeismicZonesSource: { now: GeoJSON.FeatureCollection | null } = { now: null };

export const cachedFaultLinesSource: { now: GeoJSON.FeatureCollection | null } = { now: null };

export const pendingSeismicPatchTimer: { now: ReturnType<typeof setTimeout> | null } = { now: null };

export const cellsOverlayActive = { now: false };

export const cellsOverlayEnabledGen = { now: -1 };

export const cachedCellsSource: { now: GeoJSON.FeatureCollection | null } = { now: null };

export const pendingCellsPatchTimer: { now: ReturnType<typeof setTimeout> | null } = { now: null };

export const landUseOverlayActive = { now: false };

export const landUseOverlayEnabledGen = { now: -1 };

export const cachedLandUseSource: { now: GeoJSON.FeatureCollection | null } = { now: null };

export const cachedRuralSitesSource: { now: GeoJSON.FeatureCollection | null } = { now: null };

export const pendingLandUsePatchTimer: { now: ReturnType<typeof setTimeout> | null } = { now: null };

export const nextTileJobId = { now: 1 };

export const pendingTileQueue: PendingTileJob[] = [];

export const cancelledKeysByEpoch = new Map<number, Set<string>>();

/** Uncached settlement IDs currently being synthesized by a worker (prevents N-way duplicate synthesis). */
export const synthesizingCityIds = new Set<number>();

export function tileCoordKey(c: TileCoord): string {
  return `${c.z}/${c.x}/${c.y}`;
}

export function isJobCancelled(epoch: number, coordKey: string): boolean {
  if (epoch < minActiveEpoch.now) return true;
  return cancelledKeysByEpoch.get(epoch)?.has(coordKey) === true;
}

export function clearPoolHydrationTimers(): void {
  for (const t of poolHydrationTimers.now) clearTimeout(t);
  poolHydrationTimers.now = [];
}

export function clearReligionPatchTimer(): void {
  if (pendingReligionPatchTimer.now !== null) {
    clearTimeout(pendingReligionPatchTimer.now);
    pendingReligionPatchTimer.now = null;
  }
}

export function clearLanguagePatchTimer(): void {
  if (pendingLanguagePatchTimer.now !== null) {
    clearTimeout(pendingLanguagePatchTimer.now);
    pendingLanguagePatchTimer.now = null;
  }
}

export function clearCulturePatchTimer(): void {
  if (pendingCulturePatchTimer.now !== null) {
    clearTimeout(pendingCulturePatchTimer.now);
    pendingCulturePatchTimer.now = null;
  }
}
