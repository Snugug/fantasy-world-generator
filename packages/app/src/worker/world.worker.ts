import {
  tileXYToBounds,
  type RealizedRuralSiteGeometry,
  type RealizedSettlementGeometry,
  type RuralSite,
  type Settlement,
  type TileCoord,
  type WorldState,
} from '@fantasy-maps/core';
import {
  completeTransportNetworks,
  generateWorld,
  recomputeWorldClimate,
  rescaleWorldState,
  synthesizeRuralSiteGeometry,
  synthesizeSettlementGeometry,
} from '@fantasy-maps/generator';
import {
  buildCellsGeoJsonSource,
  buildCultureGeoJsonSource,
  buildFaultLinesGeoJsonSource,
  buildLandUseGeoJsonSource,
  buildLanguageGeoJsonSource,
  buildMunicipalityOverlaySources,
  buildNaturalLandmarksGeoJsonSource,
  buildProvinceOverlaySources,
  buildReligionGeoJsonSource,
  buildRuralSitesGeoJsonSource,
  buildSeismicZonesGeoJsonSource,
  buildVolcanoesGeoJsonSource,
  buildVoronoiTopology,
  collectWorldAtlasCharset,
  exportTerrainCacheSnapshot,
  invalidateWorldTerrainCache,
  SpatialQueryEngine,
  TilePipeline,
  type CompiledTilePayload,
  type SubdivisionOverlaySources,
  type VoronoiTopology,
} from '@fantasy-maps/tiles';
import type {
  GenerateParams,
  LoadStage,
  WorkerGenerationMode,
  WorkerRequest,
  WorkerResponse,
} from './protocol.js';
import { WorldStages } from './world-stages.js';
import {
  computePolityGeoSummaries,
  computeTerritoryGeographySummaries,
  extractCityA11yDetails,
  extractNaturalLandmarks,
} from '../lib/map-a11y/worker-helpers.js';
import type { TransportJob, TransportJobResult } from './transport.worker.js';
import type { TileWorkerRequest, TileWorkerResponse } from './tile.worker.js';
import worldVersion from 'virtual:world-cache-version';
import tileVersion from 'virtual:tile-cache-version';
import { loadCachedWorld, saveCachedWorld } from './world-cache.js';
import { loadCachedGlyphAtlas, saveCachedGlyphAtlas } from './glyph-atlas-cache.js';
import {
  buildTileScopeKey,
  collectTileTransferables,
  computeSettlementSignature,
  TileCacheDb,
} from './tile-cache-db.js';

const MAX_CACHED_CITIES = 256;
/**
 * Each town's street-level geometry, by the world it was made for and the town: a world being
 * replaced keeps being drawn (and its towns made) while the next one is built, and the next world's
 * towns share its ids, so a cache by town alone handed the new world the old one's towns (owner
 * 2026-11-26: Tirilmar's station drawn off the main line after a rescale until the page reloaded).
 */
let cityGeometryState: WorldState | null = null;
const cityGeometryCache = new Map<number, RealizedSettlementGeometry>();
const MAX_CACHED_RURAL_SITES = 512;
let ruralSiteGeometryState: WorldState | null = null;
const ruralSiteGeometryCache = new Map<number, RealizedRuralSiteGeometry>();

const tileCacheDb = new TileCacheDb();

let currentState: WorldState | null = null;
let tilePipeline: TilePipeline | null = null;
let spatialIndex: SpatialQueryEngine | null = null;
let minActiveEpoch = 0;

/** Incremented every time a new `TilePipeline` is installed (generation, edit, transport complete). */
let worldGeneration = 0;
/** Monotonic edit counter for future user-specific in-place edits that mutate the active world. */
let editRevision = 0;
/** Recipe cache key for the currently displayed world (if any). */
let activeRecipeKey: string | undefined;
/**
 * IndexedDB cache scope key for the active *complete* world, or null while a staged world is still
 * planning transport networks (so incomplete pre-railway tiles are never persisted to IndexedDB).
 */
let activeTileScopeKey: string | null = null;

function rememberCityGeometry(
  settlementId: number,
  geometry: RealizedSettlementGeometry,
  persist: boolean,
): void {
  cityGeometryCache.set(settlementId, geometry);
  if (cityGeometryCache.size > MAX_CACHED_CITIES) {
    const oldestKey = cityGeometryCache.keys().next().value as number;
    cityGeometryCache.delete(oldestKey);
  }
  if (persist && activeTileScopeKey && currentState) {
    const settlement = currentState.settlements.find((s) => s.id === settlementId);
    if (settlement && !settlement.realizedGeometry) {
      const sig = computeSettlementSignature(currentState, settlement);
      tileCacheDb.queueCitySave(activeTileScopeKey, settlementId, sig, geometry);
    }
  }
}

function resolveSettlementGeometry(
  state: WorldState,
  settlement: Settlement,
): RealizedSettlementGeometry {
  if (settlement.realizedGeometry) return settlement.realizedGeometry;
  if (cityGeometryState !== state) {
    cityGeometryState = state;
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

function resolveRuralSiteGeometry(
  state: WorldState,
  site: RuralSite,
): RealizedRuralSiteGeometry {
  if (ruralSiteGeometryState !== state) {
    ruralSiteGeometryState = state;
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

interface PendingTileJob {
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

interface PoolSlot {
  worker: Worker;
  worldGen: number;
  ready: boolean;
  hydratingGen: number;
  busyJob: PendingTileJob | null;
  claimedCityIds: number[];
}

const POOL_SIZE = (() => {
  try {
    const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 4 : 4;
    return Math.max(2, Math.min(4, cores - 1));
  } catch {
    return 2;
  }
})();

let poolSlots: PoolSlot[] = [];
let poolDisabled = false;
let poolHydrationTimers: Array<ReturnType<typeof setTimeout>> = [];
let poolHydrationStartedGen = -1;
let activeWorldComplete = false;
let religionsOverlayActive = false;
let religionsOverlayEnabledGen = -1;
let cachedReligionsSource: GeoJSON.FeatureCollection | null = null;
let pendingReligionPatchTimer: ReturnType<typeof setTimeout> | null = null;
let languagesOverlayActive = false;
let languagesOverlayEnabledGen = -1;
let cachedLanguagesSource: GeoJSON.FeatureCollection | null = null;
let pendingLanguagePatchTimer: ReturnType<typeof setTimeout> | null = null;
let culturesOverlayActive = false;
let culturesOverlayEnabledGen = -1;
let cachedCulturesSource: GeoJSON.FeatureCollection | null = null;
let pendingCulturePatchTimer: ReturnType<typeof setTimeout> | null = null;
let provincesOverlayActive = false;
let provincesOverlayEnabledGen = -1;
let cachedProvincesSources: SubdivisionOverlaySources | null = null;
let pendingProvincePatchTimer: ReturnType<typeof setTimeout> | null = null;
let municipalitiesOverlayActive = false;
let municipalitiesOverlayEnabledGen = -1;
let cachedMunicipalitiesSources: SubdivisionOverlaySources | null = null;
let pendingMunicipalityPatchTimer: ReturnType<typeof setTimeout> | null = null;
let cachedVoronoiTopo: VoronoiTopology | null = null;
let cachedVoronoiTopoGen = -1;
let volcanoesOverlayActive = false;
let volcanoesOverlayEnabledGen = -1;
let cachedVolcanoesSource: GeoJSON.FeatureCollection | null = null;
let pendingVolcanoesPatchTimer: ReturnType<typeof setTimeout> | null = null;
let seismicOverlayActive = false;
let seismicOverlayEnabledGen = -1;
let cachedSeismicZonesSource: GeoJSON.FeatureCollection | null = null;
let cachedFaultLinesSource: GeoJSON.FeatureCollection | null = null;
let pendingSeismicPatchTimer: ReturnType<typeof setTimeout> | null = null;
let cellsOverlayActive = false;
let cellsOverlayEnabledGen = -1;
let cachedCellsSource: GeoJSON.FeatureCollection | null = null;
let pendingCellsPatchTimer: ReturnType<typeof setTimeout> | null = null;
let landUseOverlayActive = false;
let landUseOverlayEnabledGen = -1;
let cachedLandUseSource: GeoJSON.FeatureCollection | null = null;
let cachedRuralSitesSource: GeoJSON.FeatureCollection | null = null;
let pendingLandUsePatchTimer: ReturnType<typeof setTimeout> | null = null;
let nextTileJobId = 1;
const pendingTileQueue: PendingTileJob[] = [];
const cancelledKeysByEpoch = new Map<number, Set<string>>();
/** Uncached settlement IDs currently being synthesized by a worker (prevents N-way duplicate synthesis). */
const synthesizingCityIds = new Set<number>();

function tileCoordKey(c: TileCoord): string {
  return `${c.z}/${c.x}/${c.y}`;
}

function isJobCancelled(epoch: number, coordKey: string): boolean {
  if (epoch < minActiveEpoch) return true;
  return cancelledKeysByEpoch.get(epoch)?.has(coordKey) === true;
}

function clearPoolHydrationTimers(): void {
  for (const t of poolHydrationTimers) clearTimeout(t);
  poolHydrationTimers = [];
}

function clearReligionPatchTimer(): void {
  if (pendingReligionPatchTimer !== null) {
    clearTimeout(pendingReligionPatchTimer);
    pendingReligionPatchTimer = null;
  }
}

function clearLanguagePatchTimer(): void {
  if (pendingLanguagePatchTimer !== null) {
    clearTimeout(pendingLanguagePatchTimer);
    pendingLanguagePatchTimer = null;
  }
}

function clearCulturePatchTimer(): void {
  if (pendingCulturePatchTimer !== null) {
    clearTimeout(pendingCulturePatchTimer);
    pendingCulturePatchTimer = null;
  }
}

function clearProvincePatchTimer(): void {
  if (pendingProvincePatchTimer !== null) {
    clearTimeout(pendingProvincePatchTimer);
    pendingProvincePatchTimer = null;
  }
}

function clearMunicipalityPatchTimer(): void {
  if (pendingMunicipalityPatchTimer !== null) {
    clearTimeout(pendingMunicipalityPatchTimer);
    pendingMunicipalityPatchTimer = null;
  }
}

function clearVolcanoesPatchTimer(): void {
  if (pendingVolcanoesPatchTimer !== null) {
    clearTimeout(pendingVolcanoesPatchTimer);
    pendingVolcanoesPatchTimer = null;
  }
}

function clearSeismicPatchTimer(): void {
  if (pendingSeismicPatchTimer !== null) {
    clearTimeout(pendingSeismicPatchTimer);
    pendingSeismicPatchTimer = null;
  }
}

function clearLandUsePatchTimer(): void {
  if (pendingLandUsePatchTimer !== null) {
    clearTimeout(pendingLandUsePatchTimer);
    pendingLandUsePatchTimer = null;
  }
}

function clearCellsPatchTimer(): void {
  if (pendingCellsPatchTimer !== null) {
    clearTimeout(pendingCellsPatchTimer);
    pendingCellsPatchTimer = null;
  }
}

function getOrBuildVoronoiTopology(state: WorldState, gen: number): VoronoiTopology {
  if (cachedVoronoiTopo && cachedVoronoiTopoGen === gen) {
    return cachedVoronoiTopo;
  }
  cachedVoronoiTopo = buildVoronoiTopology(state);
  cachedVoronoiTopoGen = gen;
  return cachedVoronoiTopo;
}

const LAZY_POLYGON_KEYS = new Set([
  'religions',
  'languages',
  'cultures',
  'provinces',
  'municipalities',
  'seismic-zones',
]);
const LAZY_LINE_KEYS = new Set(['province-borders', 'municipality-borders', 'fault-lines', 'cells']);
const LAZY_SYMBOL_KEYS = new Set(['province-labels', 'municipality-labels', 'volcanoes']);

function stripKeys<T>(dict: Record<string, T>, excluded: ReadonlySet<string>): Record<string, T> {
  let hasExcluded = false;
  for (const k of excluded) {
    if (k in dict) {
      hasExcluded = true;
      break;
    }
  }
  if (!hasExcluded) return dict;
  const copy: Record<string, T> = {};
  for (const [k, v] of Object.entries(dict)) {
    if (!excluded.has(k)) copy[k] = v;
  }
  return copy;
}

function withoutLazyOverlayLayers(payload: CompiledTilePayload): CompiledTilePayload {
  const polygons = stripKeys(payload.polygons, LAZY_POLYGON_KEYS);
  const lines = stripKeys(payload.lines, LAZY_LINE_KEYS);
  const symbols = stripKeys(payload.symbols, LAZY_SYMBOL_KEYS);
  if (polygons === payload.polygons && lines === payload.lines && symbols === payload.symbols) {
    return payload;
  }
  return { ...payload, polygons, lines, symbols };
}

function releaseSlotCityClaims(slot: PoolSlot): void {
  for (const sid of slot.claimedCityIds) {
    synthesizingCityIds.delete(sid);
  }
  slot.claimedCityIds = [];
}

function broadcastCityGeometry(
  settlementId: number,
  geometry: RealizedSettlementGeometry,
  skipSlot?: PoolSlot,
): void {
  const gen = worldGeneration;
  for (const slot of poolSlots) {
    if (slot === skipSlot || !slot.ready || slot.worldGen !== gen) continue;
    const msg: TileWorkerRequest = {
      type: 'putCityGeometry',
      worldGen: gen,
      settlementId,
      geometry,
    };
    slot.worker.postMessage(msg);
  }
}

function deliverTilePayload(
  requestId: number,
  epoch: number,
  priority: 'visible' | 'prefetch',
  payload: CompiledTilePayload,
  fromCache: boolean,
  persistScopeKey: string | null,
): void {
  if (epoch < minActiveEpoch) return;
  if (!fromCache && persistScopeKey) {
    tileCacheDb.queueTileSave(persistScopeKey, withoutLazyOverlayLayers(payload));
  }
  // Ensure every delivered tile (IDB cache hit, in-flight pool worker, or inline compile)
  // carries any active lazy overlay layers for this world.
  if (religionsOverlayEnabledGen === worldGeneration && tilePipeline && !payload.polygons.religions) {
    payload.polygons.religions = tilePipeline.compileReligionsTile(payload.coord).buffer;
  }
  if (languagesOverlayEnabledGen === worldGeneration && tilePipeline && !payload.polygons.languages) {
    payload.polygons.languages = tilePipeline.compileLanguagesTile(payload.coord).buffer;
  }
  if (culturesOverlayEnabledGen === worldGeneration && tilePipeline && !payload.polygons.cultures) {
    payload.polygons.cultures = tilePipeline.compileCulturesTile(payload.coord).buffer;
  }
  if (provincesOverlayEnabledGen === worldGeneration && tilePipeline && !payload.polygons.provinces) {
    const patch = tilePipeline.compileProvincesTile(payload.coord);
    Object.assign(payload.polygons, patch.polygons);
    Object.assign(payload.lines, patch.lines);
    Object.assign(payload.symbols, patch.symbols);
  }
  if (
    municipalitiesOverlayEnabledGen === worldGeneration &&
    tilePipeline &&
    !payload.polygons.municipalities
  ) {
    const patch = tilePipeline.compileMunicipalitiesTile(payload.coord);
    Object.assign(payload.polygons, patch.polygons);
    Object.assign(payload.lines, patch.lines);
    Object.assign(payload.symbols, patch.symbols);
  }
  if (volcanoesOverlayEnabledGen === worldGeneration && tilePipeline && !payload.symbols.volcanoes) {
    payload.symbols.volcanoes = tilePipeline.compileVolcanoesTile(payload.coord).buffer;
  }
  if (
    seismicOverlayEnabledGen === worldGeneration &&
    tilePipeline &&
    (!payload.polygons['seismic-zones'] || !payload.lines['fault-lines'])
  ) {
    const compiled = tilePipeline.compileSeismicTile(payload.coord);
    payload.polygons['seismic-zones'] = compiled.zones;
    payload.lines['fault-lines'] = compiled.faults;
  }
  const transferables = collectTileTransferables(payload);
  const response: WorkerResponse = {
    type: 'tile',
    requestId,
    epoch,
    payload,
    priority,
    fromCache,
  };
  (self as unknown as DedicatedWorkerGlobalScope).postMessage(response, transferables);
}

function createPoolSlot(): PoolSlot | null {
  if (poolDisabled || typeof Worker === 'undefined') return null;
  try {
    const worker = new Worker(new URL('./tile.worker.ts', import.meta.url), { type: 'module' });
    const slot: PoolSlot = {
      worker,
      worldGen: -1,
      ready: false,
      hydratingGen: -1,
      busyJob: null,
      claimedCityIds: [],
    };
    worker.onmessage = (event: MessageEvent<TileWorkerResponse>) => {
      const msg = event.data;
      if (msg.type === 'ready') {
        if (msg.worldGen === worldGeneration) {
          slot.worldGen = msg.worldGen;
          slot.ready = true;
          if (religionsOverlayEnabledGen === worldGeneration && cachedReligionsSource) {
            const setRel: TileWorkerRequest = {
              type: 'setReligionsSource',
              worldGen: msg.worldGen,
              source: cachedReligionsSource,
            };
            slot.worker.postMessage(setRel);
          }
          if (languagesOverlayEnabledGen === worldGeneration && cachedLanguagesSource) {
            const setLang: TileWorkerRequest = {
              type: 'setLanguagesSource',
              worldGen: msg.worldGen,
              source: cachedLanguagesSource,
            };
            slot.worker.postMessage(setLang);
          }
          if (culturesOverlayEnabledGen === worldGeneration && cachedCulturesSource) {
            const setCult: TileWorkerRequest = {
              type: 'setCulturesSource',
              worldGen: msg.worldGen,
              source: cachedCulturesSource,
            };
            slot.worker.postMessage(setCult);
          }
          if (provincesOverlayEnabledGen === worldGeneration && cachedProvincesSources) {
            const setProv: TileWorkerRequest = {
              type: 'setProvincesSources',
              worldGen: msg.worldGen,
              sources: cachedProvincesSources,
            };
            slot.worker.postMessage(setProv);
          }
          if (municipalitiesOverlayEnabledGen === worldGeneration && cachedMunicipalitiesSources) {
            const setMuni: TileWorkerRequest = {
              type: 'setMunicipalitiesSources',
              worldGen: msg.worldGen,
              sources: cachedMunicipalitiesSources,
            };
            slot.worker.postMessage(setMuni);
          }
          if (volcanoesOverlayEnabledGen === worldGeneration && cachedVolcanoesSource) {
            const setVolc: TileWorkerRequest = {
              type: 'setVolcanoesSource',
              worldGen: msg.worldGen,
              source: cachedVolcanoesSource,
            };
            slot.worker.postMessage(setVolc);
          }
          if (
            seismicOverlayEnabledGen === worldGeneration &&
            (cachedSeismicZonesSource || cachedFaultLinesSource)
          ) {
            const setSeis: TileWorkerRequest = {
              type: 'setSeismicSources',
              worldGen: msg.worldGen,
              zones: cachedSeismicZonesSource,
              faults: cachedFaultLinesSource,
            };
            slot.worker.postMessage(setSeis);
          }
          // Seed worker with any cities already synthesized for this world
          for (const [sid, geom] of cityGeometryCache.entries()) {
            const put: TileWorkerRequest = {
              type: 'putCityGeometry',
              worldGen: msg.worldGen,
              settlementId: sid,
              geometry: geom,
            };
            slot.worker.postMessage(put);
          }
          drainTileQueue();
        }
        return;
      }

      const job = slot.busyJob;
      slot.busyJob = null;
      releaseSlotCityClaims(slot);

      if (msg.type === 'tileDone' && job && msg.jobId === job.jobId) {
        if (msg.worldGen === worldGeneration) {
          for (const item of msg.newlySynthesized) {
            rememberCityGeometry(item.id, item.geometry, true);
            broadcastCityGeometry(item.id, item.geometry, slot);
          }
          if (!isJobCancelled(job.epoch, job.coordKey)) {
            deliverTilePayload(
              job.requestId,
              job.epoch,
              job.priority,
              msg.payload,
              false,
              activeTileScopeKey,
            );
          }
        }
      } else if (msg.type === 'tileError' && job && msg.jobId === job.jobId) {
        // Fallback to inline compilation if worker missed a world sync
        if (job.worldGen === worldGeneration && tilePipeline && !isJobCancelled(job.epoch, job.coordKey)) {
          try {
            const { payload } = tilePipeline.getTile(job.coord);
            deliverTilePayload(
              job.requestId,
              job.epoch,
              job.priority,
              payload,
              false,
              activeTileScopeKey,
            );
          } catch (err) {
            postError(job.requestId, err);
          }
        }
      }
      drainTileQueue();
    };
    worker.onerror = () => {
      const failedJob = slot.busyJob;
      slot.busyJob = null;
      slot.ready = false;
      releaseSlotCityClaims(slot);
      try {
        worker.terminate();
      } catch {
        // Ignore
      }
      poolSlots = poolSlots.filter((s) => s !== slot);
      if (poolSlots.length === 0) {
        // Nested workers failed to load (e.g., restricted runtime): fall back cleanly to inline.
        poolDisabled = true;
      }
      if (failedJob && failedJob.worldGen === worldGeneration && !isJobCancelled(failedJob.epoch, failedJob.coordKey)) {
        pendingTileQueue.unshift(failedJob);
      }
      drainTileQueue();
    };
    return slot;
  } catch {
    poolDisabled = true;
    return null;
  }
}

/**
 * Lazily and staggeredly hydrates the parallel tile worker pool for a completed world.
 * Never runs while staged transport planning is in progress (`complete === false`) or on warm
 * IndexedDB reloads where every visible tile hits cache.
 */
function ensurePoolHydratedForCurrentWorld(): void {
  if (poolDisabled || !activeWorldComplete || !currentState || !tilePipeline) return;
  const targetGen = worldGeneration;
  if (poolHydrationStartedGen === targetGen) return;
  poolHydrationStartedGen = targetGen;
  clearPoolHydrationTimers();

  const state = currentState;
  const pipeline = tilePipeline;
  const terrainSnapshot = exportTerrainCacheSnapshot(state);
  const initMsg: TileWorkerRequest = {
    type: 'initWorld',
    worldGen: targetGen,
    state,
    glyphAtlas: pipeline.glyphAtlas,
    precomputedSources: pipeline.geoJsonSources,
    terrainSnapshot,
    religionsSource: religionsOverlayEnabledGen === targetGen ? cachedReligionsSource : null,
    languagesSource: languagesOverlayEnabledGen === targetGen ? cachedLanguagesSource : null,
    culturesSource: culturesOverlayEnabledGen === targetGen ? cachedCulturesSource : null,
    provincesSources: provincesOverlayEnabledGen === targetGen ? cachedProvincesSources : null,
    municipalitiesSources:
      municipalitiesOverlayEnabledGen === targetGen ? cachedMunicipalitiesSources : null,
    volcanoesSource: volcanoesOverlayEnabledGen === targetGen ? cachedVolcanoesSource : null,
    seismicZonesSource: seismicOverlayEnabledGen === targetGen ? cachedSeismicZonesSource : null,
    faultLinesSource: seismicOverlayEnabledGen === targetGen ? cachedFaultLinesSource : null,
    cellsSource: cellsOverlayEnabledGen === targetGen ? cachedCellsSource : null,
    landUseSource: landUseOverlayEnabledGen === targetGen ? cachedLandUseSource : null,
    ruralSitesSource: landUseOverlayEnabledGen === targetGen ? cachedRuralSitesSource : null,
    naturalLandmarksSource: getNaturalLandmarksBundle(state).source,
  };

  // Stagger worker creation & structured-clone handoff across ticks so the coordinator stays
  // responsive to incoming tile requests, IDB lookups, and hit-tests.
  for (let i = 0; i < POOL_SIZE; i++) {
    const delayMs = i === 0 ? 0 : i * 28;
    const timer = setTimeout(() => {
      if (targetGen !== worldGeneration || currentState !== state || tilePipeline !== pipeline || poolDisabled) {
        return;
      }
      let slot = poolSlots[i];
      if (!slot) {
        const created = createPoolSlot();
        if (!created) return;
        poolSlots.push(created);
        slot = created;
      }
      if (slot.hydratingGen === targetGen) return;
      slot.hydratingGen = targetGen;
      slot.ready = false;
      slot.busyJob = null;
      releaseSlotCityClaims(slot);
      slot.worker.postMessage(initMsg);
    }, delayMs);
    poolHydrationTimers.push(timer);
  }
}

function jobBlockedByInFlightCity(job: PendingTileJob): boolean {
  if (job.overlappingSettlementIds.length === 0) return false;
  for (const sid of job.overlappingSettlementIds) {
    if (!cityGeometryCache.has(sid) && synthesizingCityIds.has(sid)) {
      return true;
    }
  }
  return false;
}

function popNextPendingJob(respectCityDedup: boolean): PendingTileJob | null {
  // Always serve visible tiles ahead of background prefetches, skipping cancelled/stale jobs.
  let bestIdx = -1;
  for (let i = 0; i < pendingTileQueue.length; i++) {
    const job = pendingTileQueue[i]!;
    if (job.worldGen !== worldGeneration || isJobCancelled(job.epoch, job.coordKey)) {
      pendingTileQueue.splice(i, 1);
      i--;
      continue;
    }
    if (respectCityDedup && jobBlockedByInFlightCity(job)) {
      continue;
    }
    if (job.priority === 'visible') {
      bestIdx = i;
      break;
    }
    if (bestIdx < 0) bestIdx = i;
  }
  if (bestIdx < 0) return null;
  return pendingTileQueue.splice(bestIdx, 1)[0] ?? null;
}

function drainTileQueue(): void {
  if (!tilePipeline || pendingTileQueue.length === 0) return;

  const readySlots = poolSlots.filter((s) => s.ready && s.worldGen === worldGeneration);
  if (readySlots.length > 0) {
    for (const slot of readySlots) {
      if (slot.busyJob !== null) continue;
      const job = popNextPendingJob(true);
      if (!job) break;
      slot.busyJob = job;
      slot.claimedCityIds = [];
      for (const sid of job.overlappingSettlementIds) {
        if (!cityGeometryCache.has(sid) && !synthesizingCityIds.has(sid)) {
          synthesizingCityIds.add(sid);
          slot.claimedCityIds.push(sid);
        }
      }
      const req: TileWorkerRequest = {
        type: 'compileTile',
        jobId: job.jobId,
        worldGen: job.worldGen,
        coord: job.coord,
      };
      slot.worker.postMessage(req);
    }
    return;
  }

  // No pool worker ready yet (staged reveal, initial warm-up window, or nested workers unavailable):
  // compile one tile per tick on the coordinator so first tiles never wait for pool init.
  const job = popNextPendingJob(false);
  if (!job) return;
  try {
    const { payload } = tilePipeline.getTile(job.coord);
    if (!isJobCancelled(job.epoch, job.coordKey)) {
      deliverTilePayload(
        job.requestId,
        job.epoch,
        job.priority,
        payload,
        false,
        activeTileScopeKey,
      );
    }
  } catch (err) {
    postError(job.requestId, err);
  }
  if (pendingTileQueue.length > 0) {
    setTimeout(drainTileQueue, 0);
  }
}

/** Finds settlements whose bounding box overlaps `coord` (for z >= 7 city tiles). */
function findOverlappingSettlements(pipeline: TilePipeline, coord: TileCoord): Settlement[] {
  if (coord.z < 7) return [];
  const bounds = tileXYToBounds(coord);
  const padLon = (bounds.maxLon - bounds.minLon) * 0.04;
  const padLat = (bounds.maxLat - bounds.minLat) * 0.04;
  return pipeline.settlementBboxIndex.searchBounds(
    bounds.minLon - padLon,
    bounds.minLat - padLat,
    bounds.maxLon + padLon,
    bounds.maxLat + padLat,
  );
}

/** Pre-hydrates any cached city geometries overlapping `coord` from IndexedDB before dispatching. */
async function hydrateOverlappingCitiesFromCache(
  scopeKey: string,
  state: WorldState,
  candidates: Settlement[],
  gen: number,
): Promise<void> {
  if (candidates.length === 0) return;

  const missing: Array<{ settlement: Settlement; sig: string }> = [];
  for (const s of candidates) {
    if (s.realizedGeometry || cityGeometryCache.has(s.id)) continue;
    missing.push({ settlement: s, sig: computeSettlementSignature(state, s) });
  }
  if (missing.length === 0) return;

  const loaded = await Promise.all(
    missing.map(({ settlement, sig }) => tileCacheDb.loadCity(scopeKey, settlement.id, sig)),
  );
  if (gen !== worldGeneration) return;
  for (let i = 0; i < missing.length; i++) {
    const geom = loaded[i];
    if (!geom) continue;
    const sid = missing[i]!.settlement.id;
    if (!cityGeometryCache.has(sid)) {
      rememberCityGeometry(sid, geom, false);
      broadcastCityGeometry(sid, geom);
    }
  }
}

function handleTileRequest(msg: Extract<WorkerRequest, { type: 'requestTile' }>): void {
  if (!tilePipeline || !currentState || msg.epoch < minActiveEpoch) return;
  const coordKey = tileCoordKey(msg.coord);
  // A fresh request for a previously cancelled tile un-cancels it for this epoch.
  cancelledKeysByEpoch.get(msg.epoch)?.delete(coordKey);
  const priority = msg.priority ?? 'visible';
  const gen = worldGeneration;
  const scopeKey = activeTileScopeKey;
  const state = currentState;
  const pipeline = tilePipeline;

  const enqueueCompile = (overlappingSettlementIds: number[]): void => {
    if (gen !== worldGeneration || isJobCancelled(msg.epoch, coordKey)) return;
    ensurePoolHydratedForCurrentWorld();
    pendingTileQueue.push({
      jobId: nextTileJobId++,
      requestId: msg.requestId,
      epoch: msg.epoch,
      worldGen: gen,
      coord: msg.coord,
      coordKey,
      priority,
      overlappingSettlementIds,
    });
    drainTileQueue();
  };

  if (!scopeKey) {
    const candidates = findOverlappingSettlements(pipeline, msg.coord);
    enqueueCompile(candidates.filter((s) => !s.realizedGeometry).map((s) => s.id));
    return;
  }

  void tileCacheDb.loadTile(scopeKey, msg.coord).then((cached) => {
    if (gen !== worldGeneration || isJobCancelled(msg.epoch, coordKey)) return;
    if (cached) {
      deliverTilePayload(msg.requestId, msg.epoch, priority, cached, true, null);
      return;
    }
    const candidates = findOverlappingSettlements(pipeline, msg.coord);
    const overlappingIds = candidates.filter((s) => !s.realizedGeometry).map((s) => s.id);
    if (candidates.length > 0) {
      void hydrateOverlappingCitiesFromCache(scopeKey, state, candidates, gen).then(() => {
        enqueueCompile(overlappingIds);
      });
    } else {
      enqueueCompile(overlappingIds);
    }
  });
}

// --- World Lifecycle & Caching ---

function timed<T>(requestId: number, stage: LoadStage, run: () => T): T {
  const post = (phase: 'start' | 'end', elapsedMs: number) => {
    const response: WorkerResponse = { type: 'progress', requestId, stage, phase, elapsedMs };
    self.postMessage(response);
  };
  const t0 = performance.now();
  post('start', 0);
  const result = run();
  post('end', performance.now() - t0);
  return result;
}

function generateWithProgress(
  requestId: number,
  options: Parameters<typeof generateWorld>[0],
  stopBeforeTransport = false,
): WorldState {
  const starts = new Map<LoadStage, number>();
  return generateWorld(options, {
    stopBeforeTransport,
    onProgress: (e) => {
      const now = performance.now();
      if (e.phase === 'start') starts.set(e.stage, now);
      const response: WorkerResponse = {
        type: 'progress',
        requestId,
        stage: e.stage,
        phase: e.phase,
        elapsedMs: e.phase === 'start' ? 0 : now - (starts.get(e.stage) ?? now),
      };
      self.postMessage(response);
    },
  });
}

const naturalLandmarksCache = new WeakMap<
  WorldState,
  {
    extracted: ReturnType<typeof extractNaturalLandmarks>;
    source: GeoJSON.FeatureCollection;
    extraChars: string;
  }
>();

function getNaturalLandmarksBundle(state: WorldState) {
  const cached = naturalLandmarksCache.get(state);
  if (cached) return cached;
  const extracted = extractNaturalLandmarks(state);
  const source = buildNaturalLandmarksGeoJsonSource(extracted.naturalLandmarks);
  const extraChars = extracted.naturalLandmarks.map((lm) => lm.name).join('');
  const entry = { extracted, source, extraChars };
  naturalLandmarksCache.set(state, entry);
  return entry;
}

function postGenerated(
  requestId: number,
  mode: WorkerGenerationMode,
  state: WorldState,
  pipeline: TilePipeline,
  complete = true,
): void {
  const polityGeo = computePolityGeoSummaries(state);
  const { naturalLandmarks, lakeNames, lakeOutlines, volcanoSacredReligionIds } =
    getNaturalLandmarksBundle(state).extracted;
  const response: WorkerResponse = {
    type: 'generated',
    requestId,
    mode,
    complete,
    summary: {
      meta: state.meta,
      polities: state.polities,
      provinces: state.provinces ?? [],
      municipalities: state.municipalities ?? [],
      polityGeo,
      territoryGeography: computeTerritoryGeographySummaries(state, polityGeo, naturalLandmarks),
      cultures: state.cultures,
      architecturalSpheres: state.architecturalSpheres ?? [],
      religions: state.religions,
      languages: state.languages,
      namebaseNames: Object.fromEntries(state.namebases.map((nb) => [nb.id, nb.name])),
      hasTectonics: (state.tectonicPlates?.length ?? 0) > 0,
      volcanoes: state.volcanoes ?? [],
      volcanoSacredReligionIds,
      naturalLandmarks,
      lakeNames,
      lakeOutlines,
      ruralSites: state.ruralSites ?? [],
      settlements: state.settlements,
      riverCount: state.rivers.length,
      routeCount: state.routes.length,
      glyphAtlas: pipeline.glyphAtlas,
    },
  };
  self.postMessage(response);
}

/** The request whose transport networks are being planned; a finished world for any other is dropped. */
let transportJobId = -1;

/** A pipeline request: the world of `worldSeed` and `params`; its `type` only labels progress. */
type PipelineRequest = Extract<WorkerRequest, { type: WorkerGenerationMode }>;
/** The world whose transport networks are being planned: its request's settings, label and key. */
let transportBuild: Pick<PipelineRequest, 'worldSeed' | 'params' | 'type' | 'cacheKey'> | null = null;

/** The request whose world is being built, for the progress its stages report. */
let buildingRequestId = -1;
/**
 * Every world is built from its settings by one fixed route (base, then Width, then
 * Latitude/Regime), resuming from the latest world of each stage it keeps: identical settings
 * give the identical world, whatever order they were changed in.
 */
const stages = new WorldStages({
  generate: (seed, params, o) =>
    generateWithProgress(buildingRequestId, { worldSeed: seed, ...params }, o?.stopBeforeTransport),
  rescale: (state, mapWidthKm) => void timed(buildingRequestId, 'remap', () => rescaleWorldState(state, mapWidthKm)),
  climate: (state, o) => void timed(buildingRequestId, 'climate', () => recomputeWorldClimate(state, o)),
  clone: (state) => structuredClone(state),
});

/** The newest request that makes or opens a world: an answer for an older one is dropped. */
let latestWorldRequestId = -1;
let pendingSave: ReturnType<typeof setTimeout> | undefined;
/** How long after a world is shown it is written to the cache: after its first tiles are out. */
const SAVE_DELAY_MS = 1500;

/**
 * The fingerprint of the generator's source worlds are kept under. A build carries its own; on the
 * dev server the source can change under a running page, so the server is asked for it as it is now.
 */
const versionNow: Promise<string> = import.meta.env.DEV
  ? fetch('/__world-cache-version', { cache: 'no-store' })
      .then((r) => (r.ok ? r.text() : worldVersion))
      .catch(() => worldVersion)
  : Promise.resolve(worldVersion);
const cacheKeyOf = async (recipeKey: string): Promise<string> => `${await versionNow}|${recipeKey}`;

/** Fingerprint of core + generator + tiles source for compiled tile and city caching. */
let resolvedTileVersion: string = tileVersion;
const tileVersionNow: Promise<string> = import.meta.env.DEV
  ? fetch('/__tile-cache-version', { cache: 'no-store' })
      .then((r) => (r.ok ? r.text() : tileVersion))
      .catch(() => tileVersion)
  : Promise.resolve(tileVersion);
void tileVersionNow.then((v) => {
  resolvedTileVersion = v;
  if (currentState && tilePipeline && activeTileScopeKey !== null) {
    activeTileScopeKey = buildTileScopeKey(v, activeRecipeKey, currentState, true, tilePipeline.glyphAtlas, editRevision);
  }
});

function installActiveWorldPipeline(
  state: WorldState,
  pipeline: TilePipeline,
  recipeKey: string | undefined,
  complete: boolean,
  preserveReligionsSource = false,
  preserveLanguagesSource = false,
  preserveCulturesSource = false,
  preserveProvincesSources = false,
  preserveMunicipalitiesSources = false,
  preserveTectonicSources = false,
  preserveCellsSource = false,
  preserveLandUseSources = false,
): void {
  worldGeneration++;
  cachedVoronoiTopo = null;
  cachedVoronoiTopoGen = -1;
  clearReligionPatchTimer();
  clearVolcanoesPatchTimer();
  clearSeismicPatchTimer();
  clearCellsPatchTimer();
  clearLandUsePatchTimer();
  if (preserveReligionsSource && religionsOverlayActive && cachedReligionsSource) {
    religionsOverlayEnabledGen = worldGeneration;
  } else {
    cachedReligionsSource = null;
    religionsOverlayEnabledGen = -1;
  }
  clearLanguagePatchTimer();
  if (preserveLanguagesSource && languagesOverlayActive && cachedLanguagesSource) {
    languagesOverlayEnabledGen = worldGeneration;
  } else {
    cachedLanguagesSource = null;
    languagesOverlayEnabledGen = -1;
  }
  clearCulturePatchTimer();
  if (preserveCulturesSource && culturesOverlayActive && cachedCulturesSource) {
    culturesOverlayEnabledGen = worldGeneration;
  } else {
    cachedCulturesSource = null;
    culturesOverlayEnabledGen = -1;
  }
  clearProvincePatchTimer();
  if (preserveProvincesSources && provincesOverlayActive && cachedProvincesSources) {
    provincesOverlayEnabledGen = worldGeneration;
  } else {
    cachedProvincesSources = null;
    provincesOverlayEnabledGen = -1;
  }
  clearMunicipalityPatchTimer();
  if (preserveMunicipalitiesSources && municipalitiesOverlayActive && cachedMunicipalitiesSources) {
    municipalitiesOverlayEnabledGen = worldGeneration;
  } else {
    cachedMunicipalitiesSources = null;
    municipalitiesOverlayEnabledGen = -1;
  }
  if (preserveTectonicSources && volcanoesOverlayActive && cachedVolcanoesSource) {
    volcanoesOverlayEnabledGen = worldGeneration;
  } else {
    cachedVolcanoesSource = null;
    volcanoesOverlayEnabledGen = -1;
  }
  if (preserveTectonicSources && seismicOverlayActive && (cachedSeismicZonesSource || cachedFaultLinesSource)) {
    seismicOverlayEnabledGen = worldGeneration;
  } else {
    cachedSeismicZonesSource = null;
    cachedFaultLinesSource = null;
    seismicOverlayEnabledGen = -1;
  }
  if (preserveCellsSource && cellsOverlayActive && cachedCellsSource) {
    cellsOverlayEnabledGen = worldGeneration;
  } else {
    cachedCellsSource = null;
    cellsOverlayEnabledGen = -1;
  }
  if (preserveLandUseSources && landUseOverlayActive && (cachedLandUseSource || cachedRuralSitesSource)) {
    landUseOverlayEnabledGen = worldGeneration;
  } else {
    cachedLandUseSource = null;
    cachedRuralSitesSource = null;
    landUseOverlayEnabledGen = -1;
  }
  editRevision = 0;
  pendingTileQueue.length = 0;
  synthesizingCityIds.clear();
  clearPoolHydrationTimers();
  for (const slot of poolSlots) {
    slot.ready = false;
    slot.busyJob = null;
    releaseSlotCityClaims(slot);
  }
  activeWorldComplete = complete;
  currentState = state;
  tilePipeline = pipeline;
  activeRecipeKey = recipeKey;
  activeTileScopeKey = complete
    ? buildTileScopeKey(resolvedTileVersion, recipeKey, state, true, pipeline.glyphAtlas, editRevision)
    : null;
}

/** Keeps the finished world `state` under `recipeKey`, once the first tiles are out and if it is still the world shown. */
function keepWorld(requestId: number, recipeKey: string | undefined, state: WorldState): void {
  if (recipeKey === undefined) return;
  pendingSave = setTimeout(() => {
    pendingSave = undefined;
    void cacheKeyOf(recipeKey).then((key) => {
      if (requestId === latestWorldRequestId && currentState === state) void saveCachedWorld(key, state);
    });
  }, SAVE_DELAY_MS);
}

/** Notes a new request that makes or opens a world; a save still waiting is for a world being replaced or edited. */
function beginWorldRequest(requestId: number): void {
  latestWorldRequestId = requestId;
  clearTimeout(pendingSave);
  pendingSave = undefined;
}
let transportWorker: Worker | null = null;

function postProgress(requestId: number, stage: LoadStage, phase: 'start' | 'end', elapsedMs: number): void {
  const response: WorkerResponse = { type: 'progress', requestId, stage, phase, elapsedMs };
  self.postMessage(response);
}

function postError(requestId: number, err: unknown): void {
  const response: WorkerResponse = { type: 'error', requestId, message: err instanceof Error ? err.message : String(err) };
  self.postMessage(response);
}

/** Swaps in the finished world of request `requestId` and builds it for display. */
function adoptCompleteWorld(requestId: number, state: WorldState, planningMs: number): void {
  if (requestId !== transportJobId || !transportBuild) return;
  const build = transportBuild;
  transportJobId = -1;
  transportBuild = null;
  postProgress(requestId, 'transport-networks', 'end', planningMs);
  const reusableAtlas = tilePipeline?.glyphAtlas;
  const preservedReligions = religionsOverlayActive ? cachedReligionsSource : null;
  const preservedLanguages = languagesOverlayActive ? cachedLanguagesSource : null;
  const preservedCultures = culturesOverlayActive ? cachedCulturesSource : null;
  const preservedProvinces = provincesOverlayActive ? cachedProvincesSources : null;
  const preservedMunicipalities = municipalitiesOverlayActive ? cachedMunicipalitiesSources : null;
  const preservedVolcanoes = volcanoesOverlayActive ? cachedVolcanoesSource : null;
  const preservedSeismicZones = seismicOverlayActive ? cachedSeismicZonesSource : null;
  const preservedFaultLines = seismicOverlayActive ? cachedFaultLinesSource : null;
  const preservedCells = cellsOverlayActive ? cachedCellsSource : null;
  const preservedLandUse = landUseOverlayActive ? cachedLandUseSource : null;
  const preservedRuralSites = landUseOverlayActive ? cachedRuralSitesSource : null;
  const nat = getNaturalLandmarksBundle(state);
  cityGeometryCache.clear();
  ruralSiteGeometryCache.clear();
  const nextPipeline = timed(requestId, 'tile-pipeline', () =>
    new TilePipeline(state, reusableAtlas, resolveSettlementGeometry, {
      religionsSource: preservedReligions,
      languagesSource: preservedLanguages,
      culturesSource: preservedCultures,
      provincesSources: preservedProvinces,
      municipalitiesSources: preservedMunicipalities,
      volcanoesSource: preservedVolcanoes,
      seismicZonesSource: preservedSeismicZones,
      faultLinesSource: preservedFaultLines,
      cellsSource: preservedCells,
      landUseSource: preservedLandUse,
      ruralSitesSource: preservedRuralSites,
      naturalLandmarksSource: nat.source,
      extraAtlasChars: nat.extraChars,
      resolveRuralSiteGeometry,
    }),
  );
  spatialIndex = timed(
    requestId,
    'spatial-index',
    () => new SpatialQueryEngine(state, resolveSettlementGeometry, resolveRuralSiteGeometry),
  );
  installActiveWorldPipeline(
    state,
    nextPipeline,
    build.cacheKey,
    true,
    Boolean(preservedReligions),
    Boolean(preservedLanguages),
    Boolean(preservedCultures),
    Boolean(preservedProvinces),
    Boolean(preservedMunicipalities),
    Boolean(preservedVolcanoes || preservedSeismicZones || preservedFaultLines),
    Boolean(preservedCells),
    Boolean(preservedLandUse || preservedRuralSites),
  );
  // Finished, it is the base world later Width and Latitude/Regime changes start from.
  stages.keep(build.worldSeed, build.params, state);
  postGenerated(requestId, build.type, state, nextPipeline, true);
  keepWorld(requestId, build.cacheKey, state);
}

/**
 * Plans the transport networks of the world just shown, on a second worker so this one keeps
 * serving tiles; where no second worker can be made, here.
 */
function planTransport(requestId: number, state: WorldState, build: NonNullable<typeof transportBuild>): void {
  transportJobId = requestId;
  transportBuild = build;
  postProgress(requestId, 'transport-networks', 'start', 0);
  const inline = (): void => {
    try {
      const t0 = performance.now();
      completeTransportNetworks(state);
      adoptCompleteWorld(requestId, state, performance.now() - t0);
    } catch (err) {
      postError(requestId, err);
    }
  };
  try {
    // One planner at a time: a newer world's job replaces an older one still running.
    transportWorker?.terminate();
    const worker = new Worker(new URL('./transport.worker.ts', import.meta.url), { type: 'module' });
    transportWorker = worker;
    worker.onmessage = (event: MessageEvent<TransportJobResult>) => {
      const result = event.data;
      if (transportWorker === worker) transportWorker = null;
      worker.terminate();
      try {
        if ('error' in result) postError(result.jobId, result.error);
        else adoptCompleteWorld(result.jobId, result.state, result.elapsedMs);
      } catch (err) {
        postError(requestId, err);
      }
    };
    worker.onerror = () => {
      if (transportWorker === worker) transportWorker = null;
      worker.terminate();
      // The second worker failed to load or crashed: plan here instead.
      if (requestId === transportJobId) inline();
    };
    const job: TransportJob = { jobId: requestId, state };
    worker.postMessage(job);
  } catch {
    transportWorker = null;
    inline();
  }
}

/** Forgets any transport job under way: the world it was for is being replaced or edited. */
function dropTransportJob(): void {
  transportJobId = -1;
  transportBuild = null;
  transportWorker?.terminate();
  transportWorker = null;
}

/**
 * Opens the finished world kept under `recipeKey` (the world of `world`'s settings) as the answer
 * to request `requestId`, if one is kept; otherwise (or with no key) calls `otherwise`, unless a
 * newer world request has come in.
 */
function openKeptWorld(
  requestId: number,
  recipeKey: string | undefined,
  mode: WorkerGenerationMode,
  world: { worldSeed: number; params: GenerateParams },
  otherwise: () => void,
): void {
  const fallBack = (): void => {
    if (requestId !== latestWorldRequestId) return;
    try {
      otherwise();
    } catch (err) {
      postError(requestId, err);
    }
  };
  if (recipeKey === undefined) return fallBack();
  void Promise.all([cacheKeyOf(recipeKey).then(loadCachedWorld), tileVersionNow]).then(async ([state, tv]) => {
    resolvedTileVersion = tv;
    if (requestId !== latestWorldRequestId) return;
    if (!state) return fallBack();
    try {
      const kept: WorkerResponse = { type: 'madeBefore', requestId };
      self.postMessage(kept);
      cityGeometryCache.clear();
      const nat = getNaturalLandmarksBundle(state);
      // Reuse a cached glyph atlas ONLY if it matches this world's exact sorted character set;
      // otherwise build a fresh atlas for this world's names and cache it for subsequent loads.
      const charsetKey = collectWorldAtlasCharset(state, nat.extraChars);
      const cachedAtlas = (await loadCachedGlyphAtlas(charsetKey)) ?? undefined;
      if (requestId !== latestWorldRequestId) return;
      const nextPipeline = timed(requestId, 'tile-pipeline', () =>
        new TilePipeline(state, cachedAtlas, resolveSettlementGeometry, {
          naturalLandmarksSource: nat.source,
          extraAtlasChars: nat.extraChars,
          resolveRuralSiteGeometry,
        }),
      );
      if (!cachedAtlas) {
        void saveCachedGlyphAtlas(charsetKey, nextPipeline.glyphAtlas);
      }
      spatialIndex = timed(
        requestId,
        'spatial-index',
        () => new SpatialQueryEngine(state, resolveSettlementGeometry, resolveRuralSiteGeometry),
      );
      installActiveWorldPipeline(state, nextPipeline, recipeKey, true);
      // The world of these settings, so later changes resume from it as from the world built here.
      stages.keep(world.worldSeed, world.params, state);
      postGenerated(requestId, mode, state, nextPipeline, true);
    } catch (err) {
      postError(requestId, err);
    }
  });
}

/**
 * Builds the world of `msg`'s settings by the fixed route and shows it. A fresh base world is
 * shown before its transport networks are planned, then finished on the transport worker.
 */
function buildWorld(msg: PipelineRequest): void {
  const { requestId, worldSeed, params, cacheKey, type: mode } = msg;
  buildingRequestId = requestId;
  const { state, unfinished } = stages.build(worldSeed, params, { stageTransport: true });
  invalidateWorldTerrainCache(state);
  // A fresh glyph atlas: a world built here may have names the world shown before did not.
  const nat = getNaturalLandmarksBundle(state);
  const nextPipeline = timed(requestId, 'tile-pipeline', () =>
    new TilePipeline(state, undefined, resolveSettlementGeometry, {
      naturalLandmarksSource: nat.source,
      extraAtlasChars: nat.extraChars,
      resolveRuralSiteGeometry,
    }),
  );
  void saveCachedGlyphAtlas(collectWorldAtlasCharset(state, nat.extraChars), nextPipeline.glyphAtlas);
  spatialIndex = timed(
    requestId,
    'spatial-index',
    () => new SpatialQueryEngine(state, resolveSettlementGeometry, resolveRuralSiteGeometry),
  );
  installActiveWorldPipeline(state, nextPipeline, cacheKey, !unfinished);
  postGenerated(requestId, mode, state, nextPipeline, !unfinished);
  if (unfinished) planTransport(requestId, state, { worldSeed, params, type: mode, cacheKey });
  else keepWorld(requestId, cacheKey, state);
}

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const msg = event.data;
  try {
    if (msg.type === 'cancelBelowZoom') {
      minActiveEpoch = Math.max(minActiveEpoch, msg.minEpoch);
      for (const ep of [...cancelledKeysByEpoch.keys()]) {
        if (ep < minActiveEpoch) cancelledKeysByEpoch.delete(ep);
      }
      return;
    }

    if (msg.type === 'cancelTiles') {
      if (msg.epoch < minActiveEpoch || msg.coords.length === 0) return;
      let set = cancelledKeysByEpoch.get(msg.epoch);
      if (!set) {
        set = new Set();
        cancelledKeysByEpoch.set(msg.epoch, set);
      }
      for (const c of msg.coords) {
        set.add(tileCoordKey(c));
      }
      return;
    }

    if (msg.type === 'prewarmSettlement') {
      if (!currentState || msg.epoch < minActiveEpoch) return;
      const settlement = currentState.settlements.find((s) => s.id === msg.settlementId);
      if (!settlement || settlement.realizedGeometry || cityGeometryCache.has(settlement.id)) return;
      const state = currentState;
      const gen = worldGeneration;
      const scopeKey = activeTileScopeKey;
      if (scopeKey) {
        const sig = computeSettlementSignature(state, settlement);
        void tileCacheDb.loadCity(scopeKey, settlement.id, sig).then((cached) => {
          if (gen !== worldGeneration || currentState !== state) return;
          if (cached) {
            rememberCityGeometry(settlement.id, cached, false);
            broadcastCityGeometry(settlement.id, cached);
          } else {
            resolveSettlementGeometry(state, settlement);
          }
        });
      } else {
        resolveSettlementGeometry(state, settlement);
      }
      return;
    }

    if (msg.type === 'invalidateRegion') {
      editRevision++;
      if (activeTileScopeKey) {
        void tileCacheDb.invalidateRegion(activeTileScopeKey, msg.bounds);
      }
      return;
    }

    if (msg.type === 'invalidateSettlement') {
      editRevision++;
      cityGeometryCache.delete(msg.settlementId);
      for (const slot of poolSlots) {
        if (slot.ready && slot.worldGen === worldGeneration) {
          slot.worker.postMessage({
            type: 'invalidateSettlement',
            worldGen: worldGeneration,
            settlementId: msg.settlementId,
          } satisfies TileWorkerRequest);
        }
      }
      if (activeTileScopeKey) {
        void tileCacheDb.invalidateSettlement(activeTileScopeKey, msg.settlementId, msg.bounds);
      }
      return;
    }

    if (msg.type === 'restore') {
      beginWorldRequest(msg.requestId);
      dropTransportJob();
      const { requestId, worldSeed, params } = msg;
      openKeptWorld(requestId, msg.cacheKey, 'generate', { worldSeed, params }, () => {
        const miss: WorkerResponse = { type: 'cacheMiss', requestId };
        self.postMessage(miss);
      });
      return;
    }

    if (msg.type === 'generate' || msg.type === 'rescale' || msg.type === 'recomputeClimate') {
      beginWorldRequest(msg.requestId);
      cityGeometryCache.clear();
      // The store sends nothing while a world's transport is being planned; if a request arrives
      // all the same, that plan is for a world being replaced, and is dropped.
      dropTransportJob();
      // Settings built before (going back to a seed, or reopening) open the world kept for them.
      openKeptWorld(msg.requestId, msg.cacheKey, msg.type, msg, () => buildWorld(msg));
      return;
    }

    if (msg.type === 'requestTile') {
      handleTileRequest(msg);
      return;
    }

    if (msg.type === 'enableReligionsOverlay') {
      if (!tilePipeline || !currentState || msg.epoch < minActiveEpoch) return;
      religionsOverlayActive = true;
      const gen = worldGeneration;
      if (religionsOverlayEnabledGen !== gen || !cachedReligionsSource) {
        const topo = getOrBuildVoronoiTopology(currentState, gen);
        cachedReligionsSource = buildReligionGeoJsonSource(currentState, topo);
        tilePipeline.setReligionsSource(cachedReligionsSource);
        religionsOverlayEnabledGen = gen;
        for (const slot of poolSlots) {
          if (slot.ready && slot.worldGen === gen) {
            const setRel: TileWorkerRequest = {
              type: 'setReligionsSource',
              worldGen: gen,
              source: cachedReligionsSource,
            };
            slot.worker.postMessage(setRel);
          }
        }
      }
      clearReligionPatchTimer();
      const coords = msg.coords;
      const BATCH_SIZE = 16;
      const emitBatch = (startIdx: number): void => {
        if (gen !== worldGeneration || !tilePipeline || msg.epoch < minActiveEpoch) return;
        const end = Math.min(coords.length, startIdx + BATCH_SIZE);
        for (let i = startIdx; i < end; i++) {
          const coord = coords[i]!;
          const { buffer, transferables } = tilePipeline.compileReligionsTile(coord);
          const patch: WorkerResponse = {
            type: 'tilePolygonPatch',
            epoch: msg.epoch,
            coord,
            source: 'religions',
            buffer,
          };
          (self as unknown as DedicatedWorkerGlobalScope).postMessage(patch, transferables);
        }
        if (end < coords.length) {
          pendingReligionPatchTimer = setTimeout(() => {
            pendingReligionPatchTimer = null;
            emitBatch(end);
          }, 0);
        }
      };
      if (coords.length > 0) emitBatch(0);
      return;
    }

    if (msg.type === 'enableLanguagesOverlay') {
      if (!tilePipeline || !currentState || msg.epoch < minActiveEpoch) return;
      languagesOverlayActive = true;
      const gen = worldGeneration;
      if (languagesOverlayEnabledGen !== gen || !cachedLanguagesSource) {
        const topo = getOrBuildVoronoiTopology(currentState, gen);
        cachedLanguagesSource = buildLanguageGeoJsonSource(currentState, topo);
        tilePipeline.setLanguagesSource(cachedLanguagesSource);
        languagesOverlayEnabledGen = gen;
        for (const slot of poolSlots) {
          if (slot.ready && slot.worldGen === gen) {
            const setLang: TileWorkerRequest = {
              type: 'setLanguagesSource',
              worldGen: gen,
              source: cachedLanguagesSource,
            };
            slot.worker.postMessage(setLang);
          }
        }
      }
      clearLanguagePatchTimer();
      const coords = msg.coords;
      const BATCH_SIZE = 16;
      const emitBatch = (startIdx: number): void => {
        if (gen !== worldGeneration || !tilePipeline || msg.epoch < minActiveEpoch) return;
        const end = Math.min(coords.length, startIdx + BATCH_SIZE);
        for (let i = startIdx; i < end; i++) {
          const coord = coords[i]!;
          const { buffer, transferables } = tilePipeline.compileLanguagesTile(coord);
          const patch: WorkerResponse = {
            type: 'tilePolygonPatch',
            epoch: msg.epoch,
            coord,
            source: 'languages',
            buffer,
          };
          (self as unknown as DedicatedWorkerGlobalScope).postMessage(patch, transferables);
        }
        if (end < coords.length) {
          pendingLanguagePatchTimer = setTimeout(() => {
            pendingLanguagePatchTimer = null;
            emitBatch(end);
          }, 0);
        }
      };
      if (coords.length > 0) emitBatch(0);
      return;
    }

    if (msg.type === 'enableCulturesOverlay') {
      if (!tilePipeline || !currentState || msg.epoch < minActiveEpoch) return;
      culturesOverlayActive = true;
      const gen = worldGeneration;
      if (culturesOverlayEnabledGen !== gen || !cachedCulturesSource) {
        const topo = getOrBuildVoronoiTopology(currentState, gen);
        cachedCulturesSource = buildCultureGeoJsonSource(currentState, topo);
        tilePipeline.setCulturesSource(cachedCulturesSource);
        culturesOverlayEnabledGen = gen;
        for (const slot of poolSlots) {
          if (slot.ready && slot.worldGen === gen) {
            const setCult: TileWorkerRequest = {
              type: 'setCulturesSource',
              worldGen: gen,
              source: cachedCulturesSource,
            };
            slot.worker.postMessage(setCult);
          }
        }
      }
      clearCulturePatchTimer();
      const coords = msg.coords;
      const BATCH_SIZE = 16;
      const emitBatch = (startIdx: number): void => {
        if (gen !== worldGeneration || !tilePipeline || msg.epoch < minActiveEpoch) return;
        const end = Math.min(coords.length, startIdx + BATCH_SIZE);
        for (let i = startIdx; i < end; i++) {
          const coord = coords[i]!;
          const { buffer, transferables } = tilePipeline.compileCulturesTile(coord);
          const patch: WorkerResponse = {
            type: 'tilePolygonPatch',
            epoch: msg.epoch,
            coord,
            source: 'cultures',
            buffer,
          };
          (self as unknown as DedicatedWorkerGlobalScope).postMessage(patch, transferables);
        }
        if (end < coords.length) {
          pendingCulturePatchTimer = setTimeout(() => {
            pendingCulturePatchTimer = null;
            emitBatch(end);
          }, 0);
        }
      };
      if (coords.length > 0) emitBatch(0);
      return;
    }

    if (msg.type === 'enableProvincesOverlay') {
      if (!tilePipeline || !currentState || msg.epoch < minActiveEpoch) return;
      provincesOverlayActive = true;
      const gen = worldGeneration;
      if (provincesOverlayEnabledGen !== gen || !cachedProvincesSources) {
        const topo = getOrBuildVoronoiTopology(currentState, gen);
        cachedProvincesSources = buildProvinceOverlaySources(currentState, topo);
        tilePipeline.setProvincesSources(cachedProvincesSources);
        provincesOverlayEnabledGen = gen;
        for (const slot of poolSlots) {
          if (slot.ready && slot.worldGen === gen) {
            const setProv: TileWorkerRequest = {
              type: 'setProvincesSources',
              worldGen: gen,
              sources: cachedProvincesSources,
            };
            slot.worker.postMessage(setProv);
          }
        }
      }
      clearProvincePatchTimer();
      const coords = msg.coords;
      const BATCH_SIZE = 16;
      const emitBatch = (startIdx: number): void => {
        if (gen !== worldGeneration || !tilePipeline || msg.epoch < minActiveEpoch) return;
        const end = Math.min(coords.length, startIdx + BATCH_SIZE);
        for (let i = startIdx; i < end; i++) {
          const coord = coords[i]!;
          const { polygons, lines, symbols, transferables } = tilePipeline.compileProvincesTile(coord);
          const patch: WorkerResponse = {
            type: 'tileLayerPatch',
            epoch: msg.epoch,
            coord,
            polygons,
            lines,
            symbols,
          };
          (self as unknown as DedicatedWorkerGlobalScope).postMessage(patch, transferables);
        }
        if (end < coords.length) {
          pendingProvincePatchTimer = setTimeout(() => {
            pendingProvincePatchTimer = null;
            emitBatch(end);
          }, 0);
        }
      };
      if (coords.length > 0) emitBatch(0);
      return;
    }

    if (msg.type === 'enableMunicipalitiesOverlay') {
      if (!tilePipeline || !currentState || msg.epoch < minActiveEpoch) return;
      municipalitiesOverlayActive = true;
      const gen = worldGeneration;
      if (municipalitiesOverlayEnabledGen !== gen || !cachedMunicipalitiesSources) {
        const topo = getOrBuildVoronoiTopology(currentState, gen);
        cachedMunicipalitiesSources = buildMunicipalityOverlaySources(currentState, topo);
        tilePipeline.setMunicipalitiesSources(cachedMunicipalitiesSources);
        municipalitiesOverlayEnabledGen = gen;
        for (const slot of poolSlots) {
          if (slot.ready && slot.worldGen === gen) {
            const setMuni: TileWorkerRequest = {
              type: 'setMunicipalitiesSources',
              worldGen: gen,
              sources: cachedMunicipalitiesSources,
            };
            slot.worker.postMessage(setMuni);
          }
        }
      }
      clearMunicipalityPatchTimer();
      const coords = msg.coords;
      const BATCH_SIZE = 16;
      const emitBatch = (startIdx: number): void => {
        if (gen !== worldGeneration || !tilePipeline || msg.epoch < minActiveEpoch) return;
        const end = Math.min(coords.length, startIdx + BATCH_SIZE);
        for (let i = startIdx; i < end; i++) {
          const coord = coords[i]!;
          const { polygons, lines, symbols, transferables } =
            tilePipeline.compileMunicipalitiesTile(coord);
          const patch: WorkerResponse = {
            type: 'tileLayerPatch',
            epoch: msg.epoch,
            coord,
            polygons,
            lines,
            symbols,
          };
          (self as unknown as DedicatedWorkerGlobalScope).postMessage(patch, transferables);
        }
        if (end < coords.length) {
          pendingMunicipalityPatchTimer = setTimeout(() => {
            pendingMunicipalityPatchTimer = null;
            emitBatch(end);
          }, 0);
        }
      };
      if (coords.length > 0) emitBatch(0);
      return;
    }

    if (msg.type === 'enableVolcanoesOverlay') {
      if (!tilePipeline || !currentState || msg.epoch < minActiveEpoch) return;
      volcanoesOverlayActive = true;
      const gen = worldGeneration;
      if (volcanoesOverlayEnabledGen !== gen || !cachedVolcanoesSource) {
        cachedVolcanoesSource = buildVolcanoesGeoJsonSource(currentState);
        tilePipeline.setVolcanoesSource(cachedVolcanoesSource);
        volcanoesOverlayEnabledGen = gen;
        for (const slot of poolSlots) {
          if (slot.ready && slot.worldGen === gen) {
            const setVolc: TileWorkerRequest = {
              type: 'setVolcanoesSource',
              worldGen: gen,
              source: cachedVolcanoesSource,
            };
            slot.worker.postMessage(setVolc);
          }
        }
      }
      clearVolcanoesPatchTimer();
      const coords = msg.coords;
      const BATCH_SIZE = 16;
      const emitBatch = (startIdx: number): void => {
        if (gen !== worldGeneration || !tilePipeline || msg.epoch < minActiveEpoch) return;
        const end = Math.min(coords.length, startIdx + BATCH_SIZE);
        for (let i = startIdx; i < end; i++) {
          const coord = coords[i]!;
          const { buffer, transferables } = tilePipeline.compileVolcanoesTile(coord);
          const patch: WorkerResponse = {
            type: 'tileSymbolPatch',
            epoch: msg.epoch,
            coord,
            source: 'volcanoes',
            buffer,
          };
          (self as unknown as DedicatedWorkerGlobalScope).postMessage(patch, transferables);
        }
        if (end < coords.length) {
          pendingVolcanoesPatchTimer = setTimeout(() => {
            pendingVolcanoesPatchTimer = null;
            emitBatch(end);
          }, 0);
        }
      };
      if (coords.length > 0) emitBatch(0);
      return;
    }

    if (msg.type === 'enableSeismicOverlay') {
      if (!tilePipeline || !currentState || msg.epoch < minActiveEpoch) return;
      seismicOverlayActive = true;
      const gen = worldGeneration;
      if (seismicOverlayEnabledGen !== gen || !cachedSeismicZonesSource) {
        const topo = getOrBuildVoronoiTopology(currentState, gen);
        cachedSeismicZonesSource = buildSeismicZonesGeoJsonSource(currentState, topo);
        cachedFaultLinesSource = buildFaultLinesGeoJsonSource(currentState);
        tilePipeline.setSeismicSources(cachedSeismicZonesSource, cachedFaultLinesSource);
        seismicOverlayEnabledGen = gen;
        for (const slot of poolSlots) {
          if (slot.ready && slot.worldGen === gen) {
            const setSeis: TileWorkerRequest = {
              type: 'setSeismicSources',
              worldGen: gen,
              zones: cachedSeismicZonesSource,
              faults: cachedFaultLinesSource,
            };
            slot.worker.postMessage(setSeis);
          }
        }
      }
      clearSeismicPatchTimer();
      const coords = msg.coords;
      const BATCH_SIZE = 16;
      const emitBatch = (startIdx: number): void => {
        if (gen !== worldGeneration || !tilePipeline || msg.epoch < minActiveEpoch) return;
        const end = Math.min(coords.length, startIdx + BATCH_SIZE);
        for (let i = startIdx; i < end; i++) {
          const coord = coords[i]!;
          const { zones, faults } = tilePipeline.compileSeismicTile(coord);
          const zTransfer: ArrayBuffer[] = [];
          if (zones.vertices.byteLength > 0) zTransfer.push(zones.vertices.buffer as ArrayBuffer);
          if (zones.indices.byteLength > 0) zTransfer.push(zones.indices.buffer as ArrayBuffer);
          const zPatch: WorkerResponse = {
            type: 'tilePolygonPatch',
            epoch: msg.epoch,
            coord,
            source: 'seismic-zones',
            buffer: zones,
          };
          (self as unknown as DedicatedWorkerGlobalScope).postMessage(zPatch, zTransfer);

          const fTransfer: ArrayBuffer[] = [];
          if (faults.vertices.byteLength > 0) fTransfer.push(faults.vertices.buffer as ArrayBuffer);
          if (faults.indices.byteLength > 0) fTransfer.push(faults.indices.buffer as ArrayBuffer);
          const fPatch: WorkerResponse = {
            type: 'tileLinePatch',
            epoch: msg.epoch,
            coord,
            source: 'fault-lines',
            buffer: faults,
          };
          (self as unknown as DedicatedWorkerGlobalScope).postMessage(fPatch, fTransfer);
        }
        if (end < coords.length) {
          pendingSeismicPatchTimer = setTimeout(() => {
            pendingSeismicPatchTimer = null;
            emitBatch(end);
          }, 0);
        }
      };
      if (coords.length > 0) emitBatch(0);
      return;
    }

    if (msg.type === 'enableCellsOverlay') {
      if (!tilePipeline || !currentState || msg.epoch < minActiveEpoch) return;
      cellsOverlayActive = true;
      const gen = worldGeneration;
      if (cellsOverlayEnabledGen !== gen || !cachedCellsSource) {
        cachedCellsSource = buildCellsGeoJsonSource(currentState);
        tilePipeline.setCellsSource(cachedCellsSource);
        cellsOverlayEnabledGen = gen;
        for (const slot of poolSlots) {
          if (slot.ready && slot.worldGen === gen) {
            const setCells: TileWorkerRequest = {
              type: 'setCellsSource',
              worldGen: gen,
              source: cachedCellsSource,
            };
            slot.worker.postMessage(setCells);
          }
        }
      }
      clearCellsPatchTimer();
      const coords = msg.coords;
      const BATCH_SIZE = 16;
      const emitBatch = (startIdx: number): void => {
        if (gen !== worldGeneration || !tilePipeline || msg.epoch < minActiveEpoch) return;
        const end = Math.min(coords.length, startIdx + BATCH_SIZE);
        for (let i = startIdx; i < end; i++) {
          const coord = coords[i]!;
          const { buffer, transferables } = tilePipeline.compileCellsTile(coord);
          const patch: WorkerResponse = {
            type: 'tileLinePatch',
            epoch: msg.epoch,
            coord,
            source: 'cells',
            buffer,
          };
          (self as unknown as DedicatedWorkerGlobalScope).postMessage(patch, transferables);
        }
        if (end < coords.length) {
          pendingCellsPatchTimer = setTimeout(() => {
            pendingCellsPatchTimer = null;
            emitBatch(end);
          }, 0);
        }
      };
      if (coords.length > 0) emitBatch(0);
      return;
    }

    if (msg.type === 'enableLandUseOverlay') {
      if (!tilePipeline || !currentState || msg.epoch < minActiveEpoch) return;
      landUseOverlayActive = true;
      const gen = worldGeneration;
      if (landUseOverlayEnabledGen !== gen || !cachedLandUseSource) {
        const topo = getOrBuildVoronoiTopology(currentState, gen);
        cachedLandUseSource = buildLandUseGeoJsonSource(currentState, topo);
        cachedRuralSitesSource = buildRuralSitesGeoJsonSource(currentState);
        tilePipeline.setLandUseSources(cachedLandUseSource, cachedRuralSitesSource);
        landUseOverlayEnabledGen = gen;
        for (const slot of poolSlots) {
          if (slot.ready && slot.worldGen === gen) {
            const setLu: TileWorkerRequest = {
              type: 'setLandUseSources',
              worldGen: gen,
              landUse: cachedLandUseSource,
              ruralSites: cachedRuralSitesSource,
            };
            slot.worker.postMessage(setLu);
          }
        }
      }
      clearLandUsePatchTimer();
      const coords = msg.coords;
      const BATCH_SIZE = 16;
      const emitBatch = (startIdx: number): void => {
        if (gen !== worldGeneration || !tilePipeline || msg.epoch < minActiveEpoch) return;
        const end = Math.min(coords.length, startIdx + BATCH_SIZE);
        for (let i = startIdx; i < end; i++) {
          const coord = coords[i]!;
          const { landUse, ruralSites } = tilePipeline.compileLandUseTile(coord);
          const luTransfer: ArrayBuffer[] = [];
          if (landUse.vertices.byteLength > 0) luTransfer.push(landUse.vertices.buffer as ArrayBuffer);
          if (landUse.indices.byteLength > 0) luTransfer.push(landUse.indices.buffer as ArrayBuffer);
          const luPatch: WorkerResponse = {
            type: 'tilePolygonPatch',
            epoch: msg.epoch,
            coord,
            source: 'land-use',
            buffer: landUse,
          };
          (self as unknown as DedicatedWorkerGlobalScope).postMessage(luPatch, luTransfer);

          const rsTransfer: ArrayBuffer[] = [];
          if (ruralSites.vertices.byteLength > 0) rsTransfer.push(ruralSites.vertices.buffer as ArrayBuffer);
          if (ruralSites.indices.byteLength > 0) rsTransfer.push(ruralSites.indices.buffer as ArrayBuffer);
          const rsPatch: WorkerResponse = {
            type: 'tileSymbolPatch',
            epoch: msg.epoch,
            coord,
            source: 'rural-sites',
            buffer: ruralSites,
          };
          (self as unknown as DedicatedWorkerGlobalScope).postMessage(rsPatch, rsTransfer);
        }
        if (end < coords.length) {
          pendingLandUsePatchTimer = setTimeout(() => {
            pendingLandUsePatchTimer = null;
            emitBatch(end);
          }, 0);
        }
      };
      if (coords.length > 0) emitBatch(0);
      return;
    }

    if (msg.type === 'hitTest') {
      if (!spatialIndex) return;
      const result = spatialIndex.queryFeaturesAt(msg.lon, msg.lat, msg.zoom);
      const response: WorkerResponse = {
        type: 'hitResult',
        requestId: msg.requestId,
        result,
      };
      self.postMessage(response);
      return;
    }

    if (msg.type === 'requestCityA11y') {
      if (!currentState || msg.epoch < minActiveEpoch) return;
      const settlement = currentState.settlements.find((s) => s.id === msg.settlementId);
      if (!settlement) return;
      const geom = resolveSettlementGeometry(currentState, settlement);
      const { wards, landmarks } = extractCityA11yDetails(
        settlement,
        geom,
        currentState.meta.planetRadiusMeters,
      );
      const response: WorkerResponse = {
        type: 'cityA11y',
        requestId: msg.requestId,
        epoch: msg.epoch,
        settlementId: msg.settlementId,
        wards,
        landmarks,
      };
      self.postMessage(response);
      return;
    }
  } catch (err) {
    const reqId = 'requestId' in msg ? msg.requestId : 0;
    const response: WorkerResponse = {
      type: 'error',
      requestId: reqId,
      message: err instanceof Error ? err.message : String(err),
    };
    self.postMessage(response);
  }
};
