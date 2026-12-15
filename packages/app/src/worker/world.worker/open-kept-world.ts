// `dropTransportJob`, `openKeptWorld`, `buildWorld`.
import { loadCachedGlyphAtlas, saveCachedGlyphAtlas } from '../glyph-atlas-cache.js';
import type { GenerateParams, WorkerGenerationMode, WorkerResponse } from '../protocol.js';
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
  installActiveWorldPipeline,
  keepWorld,
  postError,
  transportWorker,
} from './install-active-world-pipeline.js';
import { cityGeometryCache, resolveRuralSiteGeometry, resolveSettlementGeometry } from './resolve-rural-site-geometry.js';
import { collectWorldAtlasCharset, invalidateWorldTerrainCache, TilePipeline } from '@fantasy-maps/tiles';
import { waitForWasmThreadPool } from '@fantasy-maps/worldgen';

/** Cancels any lingering transport job state when a world is replaced or edited. */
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
  otherwise: () => void | Promise<void>,
): void {
  const fallBack = (): void => {
    if (requestId !== latestWorldRequestId.now) return;
    try {
      const res = otherwise();
      if (res && typeof (res as Promise<void>).catch === 'function') {
        void (res as Promise<void>).catch((err) => postError(requestId, err));
      }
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
      const charsetKey = collectWorldAtlasCharset(state, nat.extraChars);
      const [cachedAtlas] = await Promise.all([loadCachedGlyphAtlas(charsetKey), waitForWasmThreadPool()]);
      if (requestId !== latestWorldRequestId.now) return;
      const nextPipeline = timed(requestId, 'tile-pipeline', () =>
        new TilePipeline(state, cachedAtlas ?? undefined, resolveSettlementGeometry, {
          naturalLandmarksSource: nat.source,
          extraAtlasChars: nat.extraChars,
          resolveRuralSiteGeometry,
        }),
      );
      if (!cachedAtlas) {
        void saveCachedGlyphAtlas(charsetKey, nextPipeline.glyphAtlas);
      }
      installActiveWorldPipeline(
        state,
        nextPipeline,
        recipeKey,
        true,
        false,
        false,
        false,
        false,
        false,
        false,
        false,
        false,
        true,
      );
      postGenerated(requestId, mode, state, nextPipeline, true);
      setTimeout(() => {
        if (requestId === latestWorldRequestId.now) stages.keep(world.worldSeed, world.params, state);
      }, 600);
    } catch (err) {
      postError(requestId, err);
    }
  });
}

/**
 * Builds the complete world (including railways, sea lanes, airships, and teleportation) in a
 * single pass before revealing the map — no secondary post-reveal generation.
 */
export async function buildWorld(msg: PipelineRequest): Promise<void> {
  const { requestId, worldSeed, params, cacheKey, type: mode } = msg;
  buildingRequestId.now = requestId;
  const { state } = await stages.buildAsync(worldSeed, params, { deferKeepLast: true });
  if (requestId !== latestWorldRequestId.now) return;
  invalidateWorldTerrainCache(state);
  const nat = getNaturalLandmarksBundle(state);
  const atlasCharset = collectWorldAtlasCharset(state, nat.extraChars);
  // Skip cold IndexedDB lookup for the glyph atlas on fresh generation: prewarmed glyphs in
  // memory pack in < 5 ms, whereas opening a cold IDB database just to get a cache miss costs ~45 ms.
  const nextPipeline = timed(requestId, 'tile-pipeline', () =>
    new TilePipeline(state, undefined, resolveSettlementGeometry, {
      naturalLandmarksSource: nat.source,
      extraAtlasChars: nat.extraChars,
      resolveRuralSiteGeometry,
    }),
  );
  installActiveWorldPipeline(state, nextPipeline, cacheKey, true);
  postGenerated(requestId, mode, state, nextPipeline, true);
  keepWorld(requestId, cacheKey, state);
  const atlasToSave = nextPipeline.glyphAtlas;
  setTimeout(() => {
    if (requestId === latestWorldRequestId.now) {
      stages.keep(worldSeed, params, state);
      void saveCachedGlyphAtlas(atlasCharset, atlasToSave);
    }
  }, 1500);
}
