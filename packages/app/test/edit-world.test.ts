/** Claims about the worker renaming the world it shows, in place (#44). */
import { describe, expect, it, vi } from 'vitest';
vi.mock('virtual:world-cache-version', () => ({ default: 'test-world-version' }));
import type { WorldEdit, WorldState } from '@fantasy-maps/core';
import type { WorkerResponse } from '../src/worker/protocol.js';
import { editShownWorld, type EditHost } from '../src/worker/world.worker/edit-world.js';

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
    ['the world cannot be renamed where it is', { rename: () => false }],
  ] as [string, Partial<EditHost>][])('refuses when %s, so the studio builds it', (_why, over) => {
    const { h, posted, redrawn } = host(over);
    expect(editShownWorld(request('key-a', [rename]), h)).toBe(false);
    expect(posted).toEqual([{ type: 'editRefused', requestId: 9 }]);
    expect(redrawn()).toBe(0);
  });
});
