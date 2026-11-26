import type {
  RealizedSettlementGeometry,
  Settlement,
  WorldState,
} from '@fantasy-maps/core';
import {
  completeTransportNetworks,
  generateWorld,
  recomputeWorldClimate,
  rescaleWorldState,
  rotateWorldState,
  synthesizeSettlementGeometry,
} from '@fantasy-maps/generator';
import {
  invalidateWorldTerrainCache,
  SpatialQueryEngine,
  TilePipeline,
} from '@fantasy-maps/tiles';
import type { LoadStage, WorkerGenerationMode, WorkerRequest, WorkerResponse } from './protocol.js';
import {
  computePolityGeoSummaries,
  extractCityA11yDetails,
} from '../lib/map-a11y/worker-helpers.js';
import type { TransportJob, TransportJobResult } from './transport.worker.js';
import worldVersion from 'virtual:world-cache-version';
import { loadCachedWorld, saveCachedWorld } from './world-cache.js';

const MAX_CACHED_CITIES = 24;
const cityGeometryCache = new Map<number, RealizedSettlementGeometry>();

function resolveSettlementGeometry(
  state: WorldState,
  settlement: Settlement,
): RealizedSettlementGeometry {
  if (settlement.realizedGeometry) return settlement.realizedGeometry;
  const cached = cityGeometryCache.get(settlement.id);
  if (cached) {
    cityGeometryCache.delete(settlement.id);
    cityGeometryCache.set(settlement.id, cached);
    return cached;
  }
  const synthesized = synthesizeSettlementGeometry(state, settlement);
  cityGeometryCache.set(settlement.id, synthesized);
  if (cityGeometryCache.size > MAX_CACHED_CITIES) {
    const oldestKey = cityGeometryCache.keys().next().value as number;
    cityGeometryCache.delete(oldestKey);
  }
  return synthesized;
}

let currentState: WorldState | null = null;
let tilePipeline: TilePipeline | null = null;
let spatialIndex: SpatialQueryEngine | null = null;
let minActiveEpoch = 0;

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

function postGenerated(
  requestId: number,
  mode: WorkerGenerationMode,
  state: WorldState,
  pipeline: TilePipeline,
  complete = true,
): void {
  const response: WorkerResponse = {
    type: 'generated',
    requestId,
    mode,
    complete,
    summary: {
      meta: state.meta,
      polities: state.polities,
      polityGeo: computePolityGeoSummaries(state),
      cultures: state.cultures,
      settlements: state.settlements,
      riverCount: state.rivers.length,
      routeCount: state.routes.length,
      glyphAtlas: pipeline.glyphAtlas,
    },
  };
  self.postMessage(response);
}

/**
 * A restore-replay step whose world is not shown: skip the tile pipeline and the
 * spatial index (the last step builds them) and drop any built for an older world.
 */
function postReplayed(requestId: number, mode: WorkerGenerationMode): void {
  cityGeometryCache.clear();
  tilePipeline = null;
  spatialIndex = null;
  const response: WorkerResponse = { type: 'replayed', requestId, mode };
  self.postMessage(response);
}

/** The generate request whose transport networks are being planned; a finished world for any other is dropped. */
let transportJobId = -1;
/** The key that request's finished world is to be kept under, if any. */
let transportCacheKey: string | undefined;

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

/** Swaps in the finished world of generate request `requestId` and builds it for display. */
function adoptCompleteWorld(requestId: number, state: WorldState, planningMs: number): void {
  if (requestId !== transportJobId) return;
  transportJobId = -1;
  postProgress(requestId, 'transport-networks', 'end', planningMs);
  const reusableAtlas = tilePipeline?.glyphAtlas;
  cityGeometryCache.clear();
  currentState = state;
  tilePipeline = timed(requestId, 'tile-pipeline', () => new TilePipeline(state, reusableAtlas, resolveSettlementGeometry));
  spatialIndex = timed(requestId, 'spatial-index', () => new SpatialQueryEngine(state, resolveSettlementGeometry));
  postGenerated(requestId, 'generate', state, tilePipeline, true);
  keepWorld(requestId, transportCacheKey, state);
}

/**
 * Plans the transport networks of the world just shown, on a second worker so this one keeps
 * serving tiles; where no second worker can be made, here.
 */
function planTransport(requestId: number, state: WorldState): void {
  transportJobId = requestId;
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
  transportWorker?.terminate();
  transportWorker = null;
}

/**
 * Opens the finished world kept under `recipeKey` as the answer to request `requestId`, if one is
 * kept; otherwise (or with no key) calls `otherwise`, unless a newer world request has come in.
 */
function openKeptWorld(requestId: number, recipeKey: string | undefined, mode: WorkerGenerationMode, otherwise: () => void): void {
  const fallBack = (): void => {
    if (requestId !== latestWorldRequestId) return;
    try {
      otherwise();
    } catch (err) {
      postError(requestId, err);
    }
  };
  if (recipeKey === undefined) return fallBack();
  void cacheKeyOf(recipeKey)
    .then(loadCachedWorld)
    .then((state) => {
      if (requestId !== latestWorldRequestId) return;
      if (!state) return fallBack();
      try {
        const kept: WorkerResponse = { type: 'madeBefore', requestId };
        self.postMessage(kept);
        const reusableAtlas = tilePipeline?.glyphAtlas;
        cityGeometryCache.clear();
        currentState = state;
        tilePipeline = timed(requestId, 'tile-pipeline', () => new TilePipeline(state, reusableAtlas, resolveSettlementGeometry));
        spatialIndex = timed(requestId, 'spatial-index', () => new SpatialQueryEngine(state, resolveSettlementGeometry));
        postGenerated(requestId, mode, state, tilePipeline, true);
      } catch (err) {
        postError(requestId, err);
      }
    });
}

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const msg = event.data;
  try {
    if (msg.type === 'cancelBelowZoom') {
      minActiveEpoch = Math.max(minActiveEpoch, msg.minEpoch);
      return;
    }

    if (msg.type === 'restore') {
      beginWorldRequest(msg.requestId);
      dropTransportJob();
      const { requestId } = msg;
      openKeptWorld(requestId, msg.cacheKey, 'generate', () => {
        const miss: WorkerResponse = { type: 'cacheMiss', requestId };
        self.postMessage(miss);
      });
      return;
    }

    if (msg.type === 'generate') {
      beginWorldRequest(msg.requestId);
      cityGeometryCache.clear();
      dropTransportJob();
      transportCacheKey = msg.deferBuild ? undefined : msg.cacheKey;
      // A world to be shown is shown before its rail is planned; a replay step (never shown) is finished at once.
      const staged = !msg.deferBuild;
      const make = (): void => {
        const state = generateWithProgress(msg.requestId, { worldSeed: msg.worldSeed, ...msg.params }, staged);
        currentState = state;
        if (msg.deferBuild) return postReplayed(msg.requestId, msg.type);
        tilePipeline = timed(
          msg.requestId,
          'tile-pipeline',
          () => new TilePipeline(state, undefined, resolveSettlementGeometry),
        );
        spatialIndex = timed(
          msg.requestId,
          'spatial-index',
          () => new SpatialQueryEngine(state, resolveSettlementGeometry),
        );
        postGenerated(msg.requestId, 'generate', currentState, tilePipeline, false);
        planTransport(msg.requestId, state);
      };
      // A replay step is made in order with the steps after it; a world to be shown is opened from
      // the kept worlds where these settings were built before (going back to a seed or template).
      if (msg.deferBuild) make();
      else openKeptWorld(msg.requestId, msg.cacheKey, 'generate', make);
      return;
    }

    if (msg.type === 'rescale' || msg.type === 'recomputeClimate' || msg.type === 'rotate') {
      beginWorldRequest(msg.requestId);
      cityGeometryCache.clear();
      // The store sends no edit while a world's transport is being planned; if one arrives all the
      // same, the edit is of the world as shown and the unfinished plan is dropped.
      dropTransportJob();
      if (!currentState) {
        if (msg.type === 'rescale') {
          currentState = generateWorld({ worldSeed: 2026, mapWidthKm: msg.mapWidthKm });
        } else if (msg.type === 'recomputeClimate') {
          currentState = generateWorld({
            worldSeed: 2026,
            climateBand: msg.climateBand,
            temperatureOffsetC: msg.temperatureOffsetC,
          });
        } else {
          currentState = generateWorld({
            worldSeed: 2026,
            rotationQuarterTurns: msg.quarterTurnsCw ?? 1,
          });
        }
        tilePipeline = new TilePipeline(currentState, undefined, resolveSettlementGeometry);
        spatialIndex = new SpatialQueryEngine(currentState, resolveSettlementGeometry);
        postGenerated(msg.requestId, msg.type, currentState, tilePipeline);
        return;
      }

      const state = currentState;
      const edit = (): void => {
        const reusableAtlas = tilePipeline?.glyphAtlas;
        timed(msg.requestId, msg.type === 'recomputeClimate' ? 'climate' : 'remap', () => {
          if (msg.type === 'rescale') {
            rescaleWorldState(state, msg.mapWidthKm);
          } else if (msg.type === 'recomputeClimate') {
            recomputeWorldClimate(state, {
              climateBand: msg.climateBand,
              temperatureOffsetC: msg.temperatureOffsetC,
            });
          } else {
            rotateWorldState(state, msg.quarterTurnsCw ?? 1);
          }
        });
        invalidateWorldTerrainCache(state);
        if (msg.deferBuild) return postReplayed(msg.requestId, msg.type);

        tilePipeline = timed(
          msg.requestId,
          'tile-pipeline',
          () => new TilePipeline(state, reusableAtlas, resolveSettlementGeometry),
        );
        spatialIndex = timed(
          msg.requestId,
          'spatial-index',
          () => new SpatialQueryEngine(state, resolveSettlementGeometry),
        );
        postGenerated(msg.requestId, msg.type, state, tilePipeline);
        keepWorld(msg.requestId, msg.cacheKey, state);
      };
      // As with a generate: an edit that leads to a world built before opens that world.
      if (msg.deferBuild) edit();
      else openKeptWorld(msg.requestId, msg.cacheKey, msg.type, edit);
      return;
    }

    if (msg.type === 'requestTile') {
      if (!tilePipeline || msg.epoch < minActiveEpoch) return;
      const { payload, transferables } = tilePipeline.getTile(msg.coord);
      const response: WorkerResponse = {
        type: 'tile',
        requestId: msg.requestId,
        epoch: msg.epoch,
        payload,
      };
      (self as unknown as DedicatedWorkerGlobalScope).postMessage(response, transferables);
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
