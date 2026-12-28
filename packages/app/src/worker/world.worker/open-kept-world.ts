import {
  GenerationCancelledError,
  prewarmDefaultGlyphs,
  releaseWorld,
  waitForWasmThreadPool,
  worldGlyphAtlas,
} from '@fantasy-maps/worldgen';
import type { WorldEdit } from '@fantasy-maps/core';
import type { GenerateParams, WorkerGenerationMode, WorkerResponse } from '../protocol.js';
import { loadCachedWorld } from '../world-cache.js';
import { showNames } from '../world-names.js';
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
  shownKey,
  stages,
  timed,
} from './world-state.js';

let buildInFlight = false;
let queuedBuild: PipelineRequest | null = null;
let onBuildIdle: (() => void) | null = null;

/** True while a world build is executing or queued behind an active build. */
export function isWorldBuildActive(): boolean {
  return buildInFlight || queuedBuild !== null;
}

/** Registers a callback invoked when the serialized world-build queue drains to idle. */
export function setOnBuildIdle(cb: (() => void) | null): void {
  onBuildIdle = cb;
}

/**
 * Opens the finished world kept under `recipeKey` (the world of `world`'s settings) as the answer
 * to request `requestId`, if one is kept; otherwise (or with no key) calls `otherwise`, unless a
 * newer world request has come in. The kept world may carry other names than the recipe's
 * (`world.edits`): it is brought to them before it is shown.
 */
export function openKeptWorld(
  requestId: number,
  recipeKey: string | undefined,
  mode: WorkerGenerationMode,
  world: { worldSeed: number; params: GenerateParams; edits?: readonly WorldEdit[] },
  otherwise: () => void | Promise<void>,
): void {
  const fallBack = (): void => {
    if (requestId !== latestWorldRequestId.now) return;
    try {
      const res = otherwise();
      if (res && typeof (res as Promise<void>).catch === 'function') {
        void (res as Promise<void>).catch((err) => {
          if (err instanceof GenerationCancelledError) return;
          if (requestId === latestWorldRequestId.now) postError(requestId, err);
        });
      }
    } catch (err) {
      if (err instanceof GenerationCancelledError) return;
      if (requestId === latestWorldRequestId.now) postError(requestId, err);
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
      const kept: WorkerResponse = { type: 'madeBefore', requestId };
      self.postMessage(kept);
      cityGeometryCache.clear();
      await waitForWasmThreadPool();
      if (requestId !== latestWorldRequestId.now) {
        releaseWorld(state);
        return;
      }
      showNames(state, world.edits);
      const glyphAtlas = timed(requestId, 'tile-pipeline', () => worldGlyphAtlas(state));
      installActiveWorld(state);
      shownKey.now = recipeKey;
      postGenerated(requestId, mode, state, glyphAtlas, world.edits);
      setTimeout(() => {
        if (requestId === latestWorldRequestId.now) {
          stages.keep(world.worldSeed, world.params, state, world.edits);
        }
      }, 600);
    })
    .catch((err) => {
      if (err instanceof GenerationCancelledError) return;
      if (requestId === latestWorldRequestId.now) postError(requestId, err);
    });
}

async function runSingleBuild(msg: PipelineRequest): Promise<void> {
  const { requestId, worldSeed, params, cacheKey, type: mode, edits } = msg;
  if (requestId !== latestWorldRequestId.now) return;
  buildingRequestId.now = requestId;
  const { state } = await stages.buildAsync(worldSeed, params, { deferKeepLast: true }, edits);
  if (requestId !== latestWorldRequestId.now) {
    releaseWorld(state);
    return;
  }
  // A fresh base is born with its names; one resumed from a kept stage, or out of the Width or
  // Climate stage, is brought to them here.
  showNames(state, edits);
  const glyphAtlas = timed(requestId, 'tile-pipeline', () => worldGlyphAtlas(state));
  installActiveWorld(state);
  shownKey.now = cacheKey ?? null;
  postGenerated(requestId, mode, state, glyphAtlas, edits);
  keepWorld(requestId, cacheKey, state);
  setTimeout(() => {
    if (requestId === latestWorldRequestId.now) {
      stages.keep(worldSeed, params, state, edits);
    }
  }, 1500);
}

/**
 * Builds the complete world (including railways, sea lanes, airships, and teleportation) in a
 * single serialized latest-wins queue before uploading GPU world buffers and revealing the map.
 */
export async function buildWorld(msg: PipelineRequest): Promise<void> {
  if (buildInFlight) {
    queuedBuild = msg;
    return;
  }
  buildInFlight = true;
  let next: PipelineRequest | null = msg;
  try {
    while (next !== null) {
      const current = next;
      next = null;
      try {
        await runSingleBuild(current);
      } catch (err) {
        if (!(err instanceof GenerationCancelledError) && current.requestId === latestWorldRequestId.now) {
          postError(current.requestId, err);
        }
      }
      if (queuedBuild !== null) {
        next = queuedBuild;
        queuedBuild = null;
      }
    }
  } finally {
    buildInFlight = false;
    onBuildIdle?.();
  }
}
