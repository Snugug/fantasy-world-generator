import { splitEdits, type WorldEdit, type WorldState } from '@fantasy-maps/core';
import { setFinishEdits } from '@fantasy-maps/worldgen';
import { canonicalJson } from './world-stages.js';

/**
 * Brings `state` to the names the recipe's `edits` give it. A world reaches the worker with other
 * names when it was kept under other renames, or has just left the Width or Climate stage, which
 * start from the generated names. Does nothing when the world already carries these names, so an
 * unedited world is never touched. Call before the world is attached to the renderer.
 */
export function showNames(state: WorldState, edits: readonly WorldEdit[] | undefined): void {
  const { finish } = splitEdits(edits ?? []);
  if (canonicalJson(state.meta.finishEdits ?? []) === canonicalJson(finish)) return;
  setFinishEdits(state, finish);
}

/** Indexes in `edits` of the renames `state` does not carry: the country is gone or was generated under another name. */
export function orphanedFinishEdits(state: WorldState, edits: readonly WorldEdit[] | undefined): number[] {
  if (!edits || edits.length === 0) return [];
  const carried = new Set((state.meta.finishEdits ?? []).map((e) => canonicalJson(e)));
  return edits.flatMap((e, i) => (e.kind === 'rename' && !carried.has(canonicalJson(e)) ? [i] : []));
}
