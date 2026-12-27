/** Claims about the worker renaming the world it shows, in place (#44). */
import { describe, expect, it, vi } from 'vitest';
vi.mock('virtual:world-cache-version', () => ({ default: 'test-world-version' }));
import type { WorldEdit, WorldState } from '@fantasy-maps/core';
import type { WorkerResponse } from '../src/worker/protocol.js';
import { EDIT_TRIES, editShownWorld, type EditHost } from '../src/worker/world.worker/edit-world.js';

const rename: WorldEdit = { kind: 'rename', entity: 'polity', id: 1, was: 'Aldor', name: 'Aldmoor' };
const paint: WorldEdit = { kind: 'paintBiome', land: '0'.repeat(16), cells: [1], biomes: [2] };

function host(over: Partial<EditHost> = {}) {
  // A world generated with `paint`, not yet renamed.
  const state = { meta: { paintedLand: '0'.repeat(16) }, polities: [{ id: 1, name: 'Aldor' }] } as unknown as WorldState;
  const posted: WorkerResponse[] = [];
  const renamed: (readonly WorldEdit[])[] = [];
  let redrawn = 0;
  const h: EditHost = {
    shownKey: 'key-a',
    state,
    rename: (s, finish) => {
      renamed.push(finish);
      (s.meta as { finishEdits?: WorldEdit[] }).finishEdits = [...finish];
      s.polities[0]!.name = 'Aldmoor';
      return true;
    },
    glyphAtlas: () => ({ baseFontSize: 24, buffer: 3, glyphs: {} }) as never,
    post: (r) => void posted.push(r),
    redraw: () => void redrawn++,
    later: () => {
      throw new Error('no retry expected');
    },
    ...over,
  };
  return { h, state, posted, renamed, redrawn: () => redrawn };
}

const request = (cacheKey: string, edits: WorldEdit[]) => ({ type: 'editInPlace' as const, requestId: 9, cacheKey, edits });

describe('renaming the world the worker shows', () => {
  it('renames the same world object with the renames only, redraws, and replies with its names', () => {
    const { h, state, posted, renamed, redrawn } = host();
    expect(editShownWorld(request('key-a', [paint, rename]), h)).toBe(true);
    expect(renamed).toEqual([[rename]]);
    expect(h.state).toBe(state);
    expect(redrawn()).toBe(1);
    expect(posted).toEqual([
      {
        type: 'edited',
        requestId: 9,
        summary: { meta: state.meta, polities: state.polities, glyphAtlas: expect.anything(), orphanedEdits: [] },
      },
    ]);
  });

  it('reports a rename the world could not take', () => {
    const { h, posted } = host({ rename: () => true });
    editShownWorld(request('key-a', [rename]), h);
    expect(posted[0]).toMatchObject({ type: 'edited', summary: { orphanedEdits: [0] } });
  });

  it.each([
    ['another world is shown', { shownKey: 'key-b' }],
    ['no world is shown', { state: null }],
    ['the world cannot be renamed where it is', { rename: () => false, later: (run: () => void) => run() }],
  ] as [string, Partial<EditHost>][])('refuses when %s, so the studio builds it', (_why, over) => {
    const { h, posted, redrawn } = host(over);
    expect(editShownWorld(request('key-a', [rename]), h)).toBe(false);
    expect(posted).toEqual([{ type: 'editRefused', requestId: 9 }]);
    expect(redrawn()).toBe(0);
  });
});

describe('renaming while the world is in use', () => {
  /** A host whose world is busy for the first `busy` attempts, with the waits it was asked for. */
  function busyHost(busy: number, over: Partial<EditHost> = {}) {
    const waits: (() => void)[] = [];
    let attempts = 0;
    const made = host({
      rename: (s) => {
        attempts++;
        if (attempts <= busy) return false;
        s.polities[0]!.name = 'Aldmoor';
        return true;
      },
      later: (run) => void waits.push(run),
      ...over,
    });
    return { ...made, waits, attempts: () => attempts };
  }

  it('tries again once the world is free, and answers once', () => {
    const { h, posted, waits, attempts } = busyHost(2);
    editShownWorld(request('key-a', [rename]), h);
    expect(posted).toEqual([]);
    waits.shift()!();
    waits.shift()!();
    expect(attempts()).toBe(3);
    expect(posted.map((r) => r.type)).toEqual(['edited']);
    expect(waits).toEqual([]);
  });

  it('gives up after its last try, so the studio builds the world', () => {
    const { h, posted, waits, attempts } = busyHost(Infinity);
    editShownWorld(request('key-a', [rename]), h);
    while (waits.length > 0) waits.shift()!();
    expect(attempts()).toBe(EDIT_TRIES);
    expect(posted).toEqual([{ type: 'editRefused', requestId: 9 }]);
  });

  it('is refused when another world is shown by the time it tries again', () => {
    const { h, posted, waits, attempts } = busyHost(1);
    editShownWorld(request('key-a', [rename]), h);
    h.shownKey = 'key-b';
    waits.shift()!();
    expect(attempts()).toBe(1);
    expect(posted).toEqual([{ type: 'editRefused', requestId: 9 }]);
  });
});
