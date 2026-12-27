/**
 * Claims about edits crossing the WASM boundary (issue #44): the worker's JS copy of a world and
 * the Rust world stay the same world through a rename, and a world generated with its edits is the
 * world generated and then edited.
 *
 * Worlds: one 2,000-cell world from the shared store, plus one generation in the last test.
 */
import { describe, expect, it } from 'vitest';
import type { WorldEdit, WorldState } from '@fantasy-maps/core';
import {
  decodeWorldFromJsb,
  finishEditsOf,
  generateWorld,
  getWorldJsbBytes,
  orphanedEditsOf,
  setFinishEdits,
} from '../src/index.js';
import { hashWorldState } from './helpers/hash-world.js';
import { cachedWorld } from './helpers/world-cache.js';

const OPTIONS = { worldSeed: 4401, targetCellCount: 2000 };
const build = (): WorldState => generateWorld(OPTIONS);
/** A copy of the shared world: these tests change it. */
const world = (): WorldState => structuredClone(cachedWorld('world-edits-4401', build));

const renameFirst = (state: WorldState, name: string): WorldEdit => {
  const p = state.polities[0]!;
  return { kind: 'rename', entity: 'polity', id: p.id, was: p.name, name };
};
const rustCopy = (state: WorldState): WorldState => decodeWorldFromJsb(getWorldJsbBytes(state));

describe('finish edits on a world in WASM', () => {
  it('keeps the JS copy and the Rust world the same through a rename and its removal', () => {
    const state = world();
    const unedited = hashWorldState(state);
    setFinishEdits(state, [renameFirst(state, 'Aldmoor')]);
    expect(state.polities[0]!.name).toBe('Aldmoor');
    expect(hashWorldState(state)).toBe(hashWorldState(rustCopy(state)));
    expect(hashWorldState(state)).not.toBe(unedited);
    setFinishEdits(state, []);
    expect(hashWorldState(state)).toBe(hashWorldState(rustCopy(state)));
    expect(hashWorldState(state)).toBe(unedited);
  });

  it('gives a snapshot taken after a rename the new name, though one was cached before it', () => {
    const state = world();
    getWorldJsbBytes(state);
    const edit = renameFirst(state, 'Aldmoor');
    setFinishEdits(state, [edit]);
    const snapshot = rustCopy(state);
    expect(snapshot.polities[0]!.name).toBe('Aldmoor');
    expect(finishEditsOf(snapshot)).toEqual([edit]);
  });

  it('reports a rename whose generated name does not match, and leaves the world as it was', () => {
    const state = world();
    const unedited = hashWorldState(state);
    const id = state.polities[0]!.id;
    const { orphaned } = setFinishEdits(state, [{ kind: 'rename', entity: 'polity', id, was: 'No Such Realm', name: 'Aldmoor' }]);
    expect(orphaned).toEqual([0]);
    expect(orphanedEditsOf(state)).toEqual([0]);
    expect(hashWorldState(state)).toBe(unedited);
  });

  it('asked for the edits it was generated with, orphan included, a world is left as it is', () => {
    const first = world().polities[0]!;
    const edits: WorldEdit[] = [
      { kind: 'rename', entity: 'polity', id: first.id, was: first.name, name: 'Aldmoor' },
      { kind: 'rename', entity: 'polity', id: 99_999, was: 'Nobody', name: 'Nowhere' },
    ];
    const state = structuredClone(world());
    setFinishEdits(state, edits);
    const polities = state.polities;
    expect(setFinishEdits(state, edits)).toEqual({ orphaned: [1] });
    expect(state.polities).toBe(polities);
  });

  it('generates a world with its edits as the world generated and then edited', () => {
    const edited = world();
    const edit = renameFirst(edited, 'Aldmoor');
    setFinishEdits(edited, [edit]);
    const generated = generateWorld(OPTIONS, { edits: [edit] });
    expect(orphanedEditsOf(generated)).toEqual([]);
    expect(hashWorldState(generated)).toBe(hashWorldState(edited));
  });
});
