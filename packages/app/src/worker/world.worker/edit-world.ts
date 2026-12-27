import { splitEdits, type WorldEdit, type WorldState } from '@fantasy-maps/core';
import {
  type GlyphAtlasMetrics,
  renameWorldOnRenderer,
  setFinishEdits,
  worldGlyphAtlas,
} from '@fantasy-maps/worldgen';
import type { WorkerRequest, WorkerResponse } from '../protocol.js';
import { orphanedFinishEdits } from '../world-names.js';
import { host as renderer, scheduleRenderFrame } from './renderer-host.js';
import { applyCachedEngineState, syncCameraAndViewport } from './renderer-host-state.js';
import { currentState, editRevision, shownKey } from './world-state.js';

/** What renaming the shown world needs of the worker; tests pass a stand-in. */
export interface EditHost {
  /** The generation key of the world shown, or null. */
  shownKey: string | null;
  state: WorldState | null;
  /** Brings `state`, on screen, to the renames `finish`; false when it cannot be done where it is. */
  rename(state: WorldState, finish: readonly WorldEdit[]): boolean;
  glyphAtlas(state: WorldState): GlyphAtlasMetrics;
  post(reply: WorkerResponse): void;
  redraw(): void;
}

/**
 * An `editInPlace` request: when the world shown is the one generated under the request's key,
 * its names are changed where it is (the same world object, so everything that holds it still
 * holds the world shown) and `edited` is posted. Otherwise posts `editRefused` and returns false.
 */
export function editShownWorld(msg: Extract<WorkerRequest, { type: 'editInPlace' }>, h: EditHost): boolean {
  const state = h.state;
  const { finish } = splitEdits(msg.edits);
  if (!state || h.shownKey !== msg.cacheKey || !h.rename(state, finish)) {
    h.post({ type: 'editRefused', requestId: msg.requestId });
    return false;
  }
  h.redraw();
  h.post({
    type: 'edited',
    requestId: msg.requestId,
    summary: {
      meta: state.meta,
      polities: state.polities,
      glyphAtlas: h.glyphAtlas(state),
      orphanedEdits: orphanedFinishEdits(state, msg.edits),
    },
  });
  return true;
}

/** Renames `state` on the renderer it is attached to, or on its own when it is not attached. */
function renameShown(state: WorldState, finish: readonly WorldEdit[]): boolean {
  const engine = renderer.engine;
  try {
    if (!engine || renderer.attachedState !== state) {
      setFinishEdits(state, finish);
      return true;
    }
    if (renameWorldOnRenderer(state, engine, finish).reattached) {
      // Names with new characters: the world was attached afresh, as a new world is.
      renderer.firstPaint = 'stale-camera';
      applyCachedEngineState(renderer, engine, state);
      if (renderer.lastCamera !== null) syncCameraAndViewport(renderer, engine, renderer.lastCamera);
    }
    return true;
  } catch {
    return false;
  }
}

/** The worker's own `EditHost`. */
export function workerEditHost(): EditHost {
  return {
    shownKey: shownKey.now,
    state: currentState.now,
    rename: renameShown,
    glyphAtlas: worldGlyphAtlas,
    post: (reply) => self.postMessage(reply),
    redraw: () => {
      editRevision.now++;
      scheduleRenderFrame();
    },
  };
}
