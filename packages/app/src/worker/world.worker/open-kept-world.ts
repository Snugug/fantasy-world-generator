import { releaseWorld, waitForWasmThreadPool } from '@fantasy-maps/worldgen';
import {
  buildSdfGlyphAtlas,
  collectWorldAtlasCharset,
} from '../../lib/renderer/sdf-glyph-atlas.js';
import { loadCachedGlyphAtlas, saveCachedGlyphAtlas } from '../glyph-atlas-cache.js';
import type { GenerateParams, WorkerGenerationMode, WorkerResponse } from '../protocol.js';
import { loadCachedWorld } from '../world-cache.js';
import {
  buildingRequestId,
  cacheKeyOf,
  cityGeometryCache,
  getNaturalLandmarksBundle,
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
    .then(loadCachedWorld)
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
        const nat = getNaturalLandmarksBundle(state);
        const charsetKey = collectWorldAtlasCharset(state, nat.extraChars);
        const [cachedAtlas] = await Promise.all([
          loadCachedGlyphAtlas(charsetKey),
          waitForWasmThreadPool(),
        ]);
        if (requestId !== latestWorldRequestId.now) {
          releaseWorld(state);
          return;
        }
        const glyphAtlas = timed(
          requestId,
          'tile-pipeline',
          () => cachedAtlas ?? buildSdfGlyphAtlas(charsetKey),
        );
        if (!cachedAtlas) {
          void saveCachedGlyphAtlas(charsetKey, glyphAtlas);
        }
        installActiveWorld(state, glyphAtlas);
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
  const nat = getNaturalLandmarksBundle(state);
  const atlasCharset = collectWorldAtlasCharset(state, nat.extraChars);
  // Skip cold IndexedDB lookup on fresh generation: prewarmed glyphs in memory pack in < 5 ms.
  const glyphAtlas = timed(requestId, 'tile-pipeline', () => buildSdfGlyphAtlas(atlasCharset));
  installActiveWorld(state, glyphAtlas);
  postGenerated(requestId, mode, state, glyphAtlas);
  keepWorld(requestId, cacheKey, state);
  setTimeout(() => {
    if (requestId === latestWorldRequestId.now) {
      stages.keep(worldSeed, params, state);
      void saveCachedGlyphAtlas(atlasCharset, glyphAtlas);
    }
  }, 1500);
}
