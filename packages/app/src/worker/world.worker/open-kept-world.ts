import {
  prewarmDefaultGlyphs,
  releaseWorld,
  waitForWasmThreadPool,
  worldGlyphAtlas,
} from '@fantasy-maps/worldgen';
import type { GenerateParams, WorkerGenerationMode, WorkerResponse } from '../protocol.js';
import { loadCachedWorld } from '../world-cache.js';
import {
  buildingRequestId,
  cacheKeyOf,
  cityGeometryCache,
  installActiveWorld,
  keepWorld,
  latestWorldRequestId,
  type PipelineRequest,
  postError,
  postGenerated,
  stages,
  timed,
} from './world-state.js';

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
  void cacheKeyOf(recipeKey)
    .then((key) => {
      const kept = loadCachedWorld(key);
      // The default glyphs are drawn while the kept world is read.
      prewarmDefaultGlyphs();
      return kept;
    })
    .then(async (state) => {
      if (requestId !== latestWorldRequestId.now) {
        if (state) releaseWorld(state);
        return;
      }
      if (!state) return fallBack();
      try {
        const kept: WorkerResponse = { type: 'madeBefore', requestId };
        self.postMessage(kept);
        cityGeometryCache.clear();
        await waitForWasmThreadPool();
        if (requestId !== latestWorldRequestId.now) {
          releaseWorld(state);
          return;
        }
        const glyphAtlas = timed(requestId, 'tile-pipeline', () => worldGlyphAtlas(state));
        installActiveWorld(state);
        postGenerated(requestId, mode, state, glyphAtlas);
        setTimeout(() => {
          if (requestId === latestWorldRequestId.now) {
            stages.keep(world.worldSeed, world.params, state);
          }
        }, 600);
      } catch (err) {
        postError(requestId, err);
      }
    });
}

/**
 * Builds the complete world (including railways, sea lanes, airships, and teleportation) in a
 * single pass before uploading GPU world buffers and revealing the map.
 */
export async function buildWorld(msg: PipelineRequest): Promise<void> {
  const { requestId, worldSeed, params, cacheKey, type: mode } = msg;
  buildingRequestId.now = requestId;
  const { state } = await stages.buildAsync(worldSeed, params, { deferKeepLast: true });
  if (requestId !== latestWorldRequestId.now) {
    releaseWorld(state);
    return;
  }
  const glyphAtlas = timed(requestId, 'tile-pipeline', () => worldGlyphAtlas(state));
  installActiveWorld(state);
  postGenerated(requestId, mode, state, glyphAtlas);
  keepWorld(requestId, cacheKey, state);
  setTimeout(() => {
    if (requestId === latestWorldRequestId.now) {
      stages.keep(worldSeed, params, state);
    }
  }, 1500);
}
