/**
 * Hand edits (`WorldEdit`, the recipe's `edits`) on a world held in WASM. Finish edits are the
 * edits applied to a finished world (country renames); a world records the ones it carries in
 * `meta.finishEdits`.
 */
import type { WorldEdit, WorldState } from '@fantasy-maps/core';
import { getWasm, type WasmRendererEngine } from './init-wasm.js';
import { decodeJsb, encodeJsb } from './jsb.js';
import { handleOf, handles, worldJsbBytes } from './tile-accel.js';

/** The JSB of `edits` for a WASM call, or undefined for none (the call then does what it did without edits). */
export function editsJsb(edits: readonly WorldEdit[] | undefined): Uint8Array | undefined {
  return edits && edits.length > 0 ? encodeJsb(edits) : undefined;
}

/** The finish edits `state` carries. */
export function finishEditsOf(state: WorldState): WorldEdit[] {
  return state.meta.finishEdits ?? [];
}

/** Indexes, in the edit list last given to `state`'s world, of the edits that did not apply. */
export function orphanedEditsOf(state: WorldState): number[] {
  const handle = handles.get(state);
  return handle ? Array.from(handle.orphaned_edits()) : [];
}

interface NamesPatch {
  orphaned: number[];
  meta: WorldState['meta'];
  polities: WorldState['polities'];
}

/** Takes what a change of finish edits changed in Rust into the JS copy, whose cached bytes are now stale. */
export function applyNamesPatch(state: WorldState, patchJsb: Uint8Array): number[] {
  const patch = decodeJsb(patchJsb) as NamesPatch;
  state.meta = patch.meta;
  state.polities = patch.polities;
  worldJsbBytes.delete(state);
  return patch.orphaned;
}

/**
 * Moves `state` (and its world in WASM) to the finish edits `edits`: countries whose generated
 * name matches a rename take its name, every other country has its generated name. The world must
 * not be attached to a renderer.
 */
export function setFinishEdits(state: WorldState, edits: readonly WorldEdit[]): { orphaned: number[] } {
  const handle = handleOf(state);
  const patch = handle.set_finish_edits(encodeJsb(edits));
  // No bytes: the world already carried these edits, and nothing changed.
  if (patch.length === 0) return { orphaned: Array.from(handle.orphaned_edits()) };
  return { orphaned: applyNamesPatch(state, patch) };
}

/** Why `edits` is not a valid canonical edit list, by the Rust validator; null when it is. */
export function validateEditsWasm(edits: readonly WorldEdit[]): string | null {
  try {
    getWasm().WorldHandle.validate_edits(encodeJsb(edits));
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/**
 * `setFinishEdits` for a world attached to `engine`: where only labels change, they alone are
 * rebuilt and the map stays as drawn; names with characters the world's glyph atlas lacks attach
 * the world afresh (`reattached`), after which the caller restores the engine's camera and style.
 */
export function renameWorldOnRenderer(
  state: WorldState,
  engine: WasmRendererEngine,
  edits: readonly WorldEdit[],
): { orphaned: number[]; reattached: boolean } {
  const handle = handleOf(state);
  const patch = handle.rename_on_renderer(engine, encodeJsb(edits));
  if (patch.length === 0) return { orphaned: Array.from(handle.orphaned_edits()), reattached: false };
  return { orphaned: applyNamesPatch(state, patch), reattached: handle.reattached_by_rename() };
}

/**
 * The fingerprint of `state`'s land: what a paint record made for this world carries as `land`.
 * The world must be resident in WASM.
 */
export function landFingerprintOf(state: WorldState): string {
  return handleOf(state).land_fingerprint();
}
