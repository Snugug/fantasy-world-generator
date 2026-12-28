import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { computeWorldBounds, resolveAspectId, type WorldState } from '@fantasy-maps/core';
import { generateWorld } from '@fantasy-maps/worldgen';
import { cachedWorld } from '../../worldgen/test/helpers/world-cache.js';
import type { GenerateParams, WorkerRequest, WorkerResponse } from '../src/worker/protocol.js';

// A world opened from the kept worlds draws its labels with a glyph atlas made for its own names,
// as a world built afresh does (owner, 2026-11-27: after a reload every label of the reopened world
// was garbled). The world worker is driven through its messages; its kept worlds are stand-ins.

vi.mock('virtual:world-cache-version', () => ({ default: 'test-world-version' }));
vi.mock('virtual:tile-cache-version', () => ({ default: 'test-tile-version' }));
// WASM is already initialized in Node by vitest setupFiles; skip the worker's browser URL init.
vi.mock('../src/worker/init-worldgen.js', () => ({}));

const kept = new Map<string, WorldState>();
vi.mock('../src/worker/world-cache.js', () => ({
  loadCachedWorld: async (key: string) => kept.get(key.slice(key.indexOf('|') + 1)) ?? null,
  saveCachedWorld: async () => {},
}));

const aspectPreset = resolveAspectId('16:9', 'landscape');
const params = {
  template: 'continents',
  aspectPreset,
  formatId: '16:9',
  orientation: 'landscape',
  rotationQuarterTurns: 0,
  mapWidthKm: 3200,
  climateBand: 'temperate',
  temperatureOffsetC: 0,
  bounds: computeWorldBounds({ aspect: aspectPreset, mapWidthKm: 3200, climateBand: 'temperate' }),
  targetCellCount: 2000,
  polityCount: 6,
  settlementCount: 'auto',
} as GenerateParams;

/** Every character the map draws in `state`'s labels. */
function labelChars(state: WorldState): Set<string> {
  const names = [
    ...state.settlements.flatMap((s) => [s.name, ...s.wards.map((w) => w.name)]),
    ...state.polities.map((p) => p.name),
    ...state.rivers.map((r) => r.name),
  ];
  return new Set(names.join(''));
}

const replies: WorkerResponse[] = [];
let send: (msg: WorkerRequest) => void;

beforeAll(async () => {
  const scope = {
    onmessage: null as ((event: MessageEvent<WorkerRequest>) => void) | null,
    postMessage: (msg: WorkerResponse) => void replies.push(msg),
  };
  vi.stubGlobal('self', scope);
  await import('../src/worker/world.worker.js');
  send = (msg) => scope.onmessage!({ data: msg } as MessageEvent<WorkerRequest>);
});

afterAll(() => {
  // Test files share a Vitest fork (`isolate: false`): restore `self` and purge worker modules
  // bound to the stand-in `init-worldgen.js` / `world-cache.js` mocks.
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function open(requestId: number, cacheKey: string): Promise<Extract<WorkerResponse, { type: 'generated' }>> {
  send({ type: 'generate', requestId, worldSeed: 1, params, cacheKey } as WorkerRequest);
  await vi.waitFor(
    () => {
      if (!replies.some((r) => r.type === 'generated' && r.requestId === requestId)) throw new Error('not yet');
    },
    { timeout: 30_000 },
  );
  return replies.find((r) => r.type === 'generated' && r.requestId === requestId) as Extract<
    WorkerResponse,
    { type: 'generated' }
  >;
}

describe('a kept world reopened', () => {
  it("is drawn with a glyph atlas holding every character of its own labels, whatever world was shown before", async () => {
    const shown = cachedWorld('app-kept-world-labels', () => generateWorld({ worldSeed: 2031, ...params }));
    // The kept world has names the world shown before does not: characters its atlas never held.
    const other = structuredClone(shown);
    other.settlements[0]!.name = 'Ærøskøbing';
    other.polities[0]!.name = 'Łódzkie Ðal';
    kept.set('shown', shown);
    kept.set('other', other);

    await open(1, 'shown');
    const reply = await open(2, 'other');

    const glyphs = reply.summary.glyphAtlas.glyphs;
    const missing = [...labelChars(other)].filter((ch) => !glyphs[ch]);
    expect(missing).toEqual([]);
  });
});
