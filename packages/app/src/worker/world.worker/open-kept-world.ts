// `planTransport`, `dropTransportJob`, `openKeptWorld`, `buildWorld`.
import { loadCachedGlyphAtlas, saveCachedGlyphAtlas } from '../glyph-atlas-cache.js';
import type { GenerateParams, WorkerGenerationMode, WorkerResponse } from '../protocol.js';
import type { TransportJob, TransportJobResult } from '../transport.worker.js';
import { loadCachedWorld } from '../world-cache.js';
import {
  buildingRequestId,
  cacheKeyOf,
  getNaturalLandmarksBundle,
  latestWorldRequestId,
  type PipelineRequest,
  postGenerated,
  resolvedTileVersion,
  stages,
  tileVersionNow,
  timed,
  transportBuild,
  transportJobId,
} from './handle-tile-request.js';
import {
  adoptCompleteWorld,
  installActiveWorldPipeline,
  keepWorld,
  postError,
  postProgress,
  transportWorker,
} from './install-active-world-pipeline.js';
import { cityGeometryCache, resolveRuralSiteGeometry, resolveSettlementGeometry, spatialIndex } from './resolve-rural-site-geometry.js';
import type { WorldState } from '@fantasy-maps/core';
import { completeTransportNetworks } from '@fantasy-maps/generator';
import { collectWorldAtlasCharset, invalidateWorldTerrainCache, SpatialQueryEngine, TilePipeline } from '@fantasy-maps/tiles';

/**
 * Plans the transport networks of the world just shown, on a second worker so this one keeps
 * serving tiles; where no second worker can be made, here.
 */
function planTransport(requestId: number, state: WorldState, build: NonNullable<typeof transportBuild.now>): void {
  transportJobId.now = requestId;
  transportBuild.now = build;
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
    transportWorker.now?.terminate();
    const worker = new Worker(new URL('../transport.worker.ts', import.meta.url), { type: 'module' });
    transportWorker.now = worker;
    worker.onmessage = (event: MessageEvent<TransportJobResult>) => {
      const result = event.data;
      if (transportWorker.now === worker) transportWorker.now = null;
      worker.terminate();
      try {
        if ('error' in result) postError(result.jobId, result.error);
        else adoptCompleteWorld(result.jobId, result.state, result.elapsedMs);
      } catch (err) {
        postError(requestId, err);
      }
    };
    worker.onerror = () => {
      if (transportWorker.now === worker) transportWorker.now = null;
      worker.terminate();
      // The second worker failed to load or crashed: plan here instead.
      if (requestId === transportJobId.now) inline();
    };
    const job: TransportJob = { jobId: requestId, state };
    worker.postMessage(job);
  } catch {
    transportWorker.now = null;
    inline();
  }
}

/** Forgets any transport job under way: the world it was for is being replaced or edited. */
export function dropTransportJob(): void {
  transportJobId.now = -1;
  transportBuild.now = null;
  transportWorker.now?.terminate();
  transportWorker.now = null;
}

/**
 * Opens the finished world kept under `recipeKey` (the world of `world`'s settings) as the answer
 * to request `requestId`, if one is kept; otherwise (or with no key) calls `otherwise`, unless a
 * newer world request has come in.
 */
export function openKeptWorld(
  requestId: number,
  recipeKey: string | undefined,
  mode: WorkerGenerationMode,
  world: { worldSeed: number; params: GenerateParams },
  otherwise: () => void,
): void {
  const fallBack = (): void => {
    if (requestId !== latestWorldRequestId.now) return;
    try {
      otherwise();
    } catch (err) {
      postError(requestId, err);
    }
  };
  if (recipeKey === undefined) return fallBack();
  void Promise.all([cacheKeyOf(recipeKey).then(loadCachedWorld), tileVersionNow]).then(async ([state, tv]) => {
    resolvedTileVersion.now = tv;
    if (requestId !== latestWorldRequestId.now) return;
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
      if (requestId !== latestWorldRequestId.now) return;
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
      spatialIndex.now = timed(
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
export function buildWorld(msg: PipelineRequest): void {
  const { requestId, worldSeed, params, cacheKey, type: mode } = msg;
  buildingRequestId.now = requestId;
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
  spatialIndex.now = timed(
    requestId,
    'spatial-index',
    () => new SpatialQueryEngine(state, resolveSettlementGeometry, resolveRuralSiteGeometry),
  );
  installActiveWorldPipeline(state, nextPipeline, cacheKey, !unfinished);
  postGenerated(requestId, mode, state, nextPipeline, !unfinished);
  if (unfinished) planTransport(requestId, state, { worldSeed, params, type: mode, cacheKey });
  else keepWorld(requestId, cacheKey, state);
}
