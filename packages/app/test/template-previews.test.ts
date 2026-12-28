import { inflateSync } from 'node:zlib';
import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_TARGET_CELL_COUNT } from '@fantasy-maps/core';
import { createIndexedDbPreviewStore } from '../src/lib/template-preview-cache';
import { encodeRgbaToPngBytes, renderTemplatePreviewUrl } from '../src/lib/template-preview-render';
import {
  clearTemplatePreviewCache,
  getCachedTemplatePreviews,
  loadTemplatePreviews,
  loadTemplatePreviewsForSpec,
  previewDimensionsFor,
  previewSpecKey,
  TEMPLATE_PREVIEW_SEED,
  templatePreviewSpecFor,
  type PersistentPreviewStore,
  type PreviewLoaderDeps,
} from '../src/lib/template-previews';
import type { TemplatePreviewSheetSpec } from '../src/worker/protocol';

function fakeDeps() {
  const tasks: Array<() => void> = [];
  const rendered: string[] = [];
  let loads = 0;
  const deps: PreviewLoaderDeps = {
    loadRenderer: async () => {
      loads++;
      return (id, w, h, seed) => {
        rendered.push(id);
        return `data:${id}:${w}x${h}:${seed}`;
      };
    },
    scheduleIdle: (task) => {
      tasks.push(task);
      return () => {
        const i = tasks.indexOf(task);
        if (i >= 0) tasks.splice(i, 1);
      };
    },
  };
  /** Runs the next idle task and lets the renderer promise settle. */
  const runIdle = async () => {
    tasks.shift()?.();
    await Promise.resolve();
    await Promise.resolve();
  };
  return { deps, tasks, rendered, runIdle, loads: () => loads };
}

describe('loadTemplatePreviews', () => {
  beforeEach(() => clearTemplatePreviewCache());

  it('renders nothing until the main thread is idle', () => {
    const f = fakeDeps();
    const ready: string[] = [];
    loadTemplatePreviews(['continents', 'pangea'], (id) => ready.push(id), f.deps);
    expect(f.loads()).toBe(0);
    expect(f.rendered).toEqual([]);
    expect(ready).toEqual([]);
    expect(f.tasks).toHaveLength(1);
  });

  it('renders one preview per idle callback, in the order given, at 96x54 seed 2026', async () => {
    const f = fakeDeps();
    const ready: Array<[string, string]> = [];
    loadTemplatePreviews(['pangea', 'continents', 'atoll'], (id, url) => ready.push([id, url]), f.deps);
    await f.runIdle();
    expect(f.rendered).toEqual(['pangea']);
    await f.runIdle();
    await f.runIdle();
    expect(f.rendered).toEqual(['pangea', 'continents', 'atoll']);
    expect(ready).toEqual([
      ['pangea', 'data:pangea:96x54:2026'],
      ['continents', 'data:continents:96x54:2026'],
      ['atoll', 'data:atoll:96x54:2026'],
    ]);
    expect(f.tasks).toHaveLength(0);
  });

  it('reports cached previews at once and never renders a template twice', async () => {
    const first = fakeDeps();
    loadTemplatePreviews(['pangea'], () => {}, first.deps);
    await first.runIdle();

    const second = fakeDeps();
    const ready: string[] = [];
    loadTemplatePreviews(['pangea', 'pangea', 'atoll'], (id) => ready.push(id), second.deps);
    expect(ready).toEqual(['pangea']);
    await second.runIdle();
    expect(second.rendered).toEqual(['atoll']);
    expect(ready).toEqual(['pangea', 'atoll']);
  });

  it('skips a preview whose render throws, warns once, and renders the rest', async () => {
    const tasks: Array<() => void> = [];
    const ready: string[] = [];
    const warnings: unknown[][] = [];
    const warn = console.warn;
    console.warn = (...args: unknown[]) => void warnings.push(args);
    try {
      loadTemplatePreviews(['pangea', 'atoll', 'volcano'], (id) => ready.push(id), {
        loadRenderer: async () => (id) => {
          if (id !== 'volcano') throw new Error(`boom ${id}`);
          return `data:${id}`;
        },
        scheduleIdle: (task) => {
          tasks.push(task);
          return () => {};
        },
      });
      for (let i = 0; i < 5 && tasks.length > 0; i++) {
        tasks.shift()!();
        await Promise.resolve();
        await Promise.resolve();
      }
    } finally {
      console.warn = warn;
    }
    expect(ready).toEqual(['volcano']);
    expect(warnings).toHaveLength(1);
  });

  it('stops rendering once cancelled', async () => {
    const f = fakeDeps();
    const stop = loadTemplatePreviews(['pangea', 'atoll', 'volcano'], () => {}, f.deps);
    await f.runIdle();
    stop();
    expect(f.tasks).toHaveLength(0);
    expect(f.rendered).toEqual(['pangea']);
  });
});

describe('encodeRgbaToPngBytes', () => {
  it('encodes RGBA pixels into a valid lossless PNG that inflates back byte-identically', () => {
    const w = 96;
    const h = 54;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < rgba.length; i++) rgba[i] = (i * 37 + 13) & 0xff;
    const png = encodeRgbaToPngBytes(rgba, w, h);
    expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    const dv = new DataView(png.buffer, png.byteOffset, png.byteLength);
    // IHDR starts at byte 8 (4 len, 4 'IHDR', 13 payload, 4 crc)
    expect(dv.getUint32(16)).toBe(w);
    expect(dv.getUint32(20)).toBe(h);
    // IDAT starts at byte 33
    const idatLen = dv.getUint32(33);
    const idatData = png.subarray(41, 41 + idatLen);
    const inflated = inflateSync(idatData);
    expect(inflated.length).toBe(h * (1 + w * 4));
    for (let y = 0; y < h; y++) {
      expect(inflated[y * (1 + w * 4)]).toBe(0);
      const row = inflated.subarray(y * (1 + w * 4) + 1, (y + 1) * (1 + w * 4));
      expect(Buffer.from(row).equals(Buffer.from(rgba.subarray(y * w * 4, (y + 1) * w * 4)))).toBe(
        true,
      );
    }
    const url = renderTemplatePreviewUrl('continents', w, h, 2026);
    expect(url.startsWith('data:image/png;base64,')).toBe(true);
  });
});

function baseSpec(overrides: Partial<TemplatePreviewSheetSpec> = {}): TemplatePreviewSheetSpec {
  return {
    seed: 2026,
    formatId: '16:9',
    orientation: 'landscape',
    landmassOrientation: 'landscape',
    rotationQuarterTurns: 0,
    flipHorizontal: false,
    flipVertical: false,
    targetCellCount: 32_000,
    ...overrides,
  };
}

function fakeRgbaBatch(count: number, w: number, h: number, fillByte: number): Uint8Array {
  const bytes = new Uint8Array(count * w * h * 4);
  bytes.fill(fillByte);
  return bytes;
}

describe('loadTemplatePreviewsForSpec & previewDimensionsFor', () => {
  beforeEach(() => clearTemplatePreviewCache());

  it('computes exact even aspect-preserving pixel dimensions for every format and orientation', () => {
    const l16 = previewDimensionsFor('16:9', 'landscape');
    const p16 = previewDimensionsFor('16:9', 'portrait');
    expect(l16).toMatchObject({ width: 192, height: 108 });
    expect(p16).toMatchObject({ width: 108, height: 192 });
    const l43 = previewDimensionsFor('4:3', 'landscape');
    const p43 = previewDimensionsFor('4:3', 'portrait');
    expect(l43.width).toBeGreaterThan(l43.height);
    expect(p43.height).toBeGreaterThan(p43.width);
    expect(Math.abs(l43.width / l43.height - 4 / 3)).toBeLessThan(0.02);
    expect(l43.width % 2).toBe(0);
    expect(l43.height % 2).toBe(0);
  });

  it('keys cache distinctly across seed, format, orientation, rotation, and flips', () => {
    const a = baseSpec();
    expect(previewSpecKey(a)).not.toBe(previewSpecKey(baseSpec({ seed: 9999 })));
    expect(previewSpecKey(a)).not.toBe(previewSpecKey(baseSpec({ formatId: '4:3' })));
    expect(previewSpecKey(a)).not.toBe(previewSpecKey(baseSpec({ orientation: 'portrait' })));
    expect(previewSpecKey(a)).not.toBe(previewSpecKey(baseSpec({ landmassOrientation: 'portrait' })));
    expect(previewSpecKey(a)).not.toBe(previewSpecKey(baseSpec({ rotationQuarterTurns: 2 })));
    expect(previewSpecKey(a)).not.toBe(previewSpecKey(baseSpec({ flipHorizontal: true })));
    expect(previewSpecKey(a)).not.toBe(previewSpecKey(baseSpec({ flipVertical: true })));
  });

  it('renders active template first then chunks of 4, promotes idle to eager, and caches by spec', async () => {
    const idleTasks: Array<() => void> = [];
    const yieldResolvers: Array<() => void> = [];
    const calls: string[][] = [];
    const ready: string[] = [];
    const spec = baseSpec({ seed: 4242, formatId: '4:3', orientation: 'portrait' });

    const handle = loadTemplatePreviewsForSpec(
      ['volcano', 'continents', 'pangea', 'shattered', 'archipelago', 'atoll'],
      spec,
      (id, url) => {
        expect(url.startsWith('data:image/png;base64,')).toBe(true);
        ready.push(id);
      },
      {
        priority: 'idle',
        scheduleIdle: (task) => {
          idleTasks.push(task);
          return () => {
            const idx = idleTasks.indexOf(task);
            if (idx >= 0) idleTasks.splice(idx, 1);
          };
        },
        yieldStep: () => new Promise<void>((r) => yieldResolvers.push(r)),
        renderBatch: async (templates, width, height) => {
          calls.push([...templates]);
          return { width, height, rgba: fakeRgbaBatch(templates.length, width, height, 120) };
        },
      },
    );

    expect(calls).toEqual([]);
    expect(idleTasks).toHaveLength(1);
    // Run first idle batch: active template alone.
    idleTasks.shift()!();
    await Promise.resolve();
    await Promise.resolve();
    expect(calls).toEqual([['volcano']]);
    expect(ready).toEqual(['volcano']);

    // Promote to eager: cancels idle wait and uses yieldStep for remaining chunks of 4 + 1.
    handle.promoteToEager();
    expect(idleTasks).toHaveLength(0);
    expect(yieldResolvers).toHaveLength(1);
    yieldResolvers.shift()!();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(calls).toEqual([['volcano'], ['continents', 'pangea', 'shattered', 'archipelago']]);

    yieldResolvers.shift()!();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(calls).toEqual([['volcano'], ['continents', 'pangea', 'shattered', 'archipelago'], ['atoll']]);
    expect(ready).toEqual(['volcano', 'continents', 'pangea', 'shattered', 'archipelago', 'atoll']);

    // Cache hit for same spec; cache miss for flipped spec.
    expect(Object.keys(getCachedTemplatePreviews(['volcano', 'atoll'], spec))).toEqual(['volcano', 'atoll']);
    expect(
      getCachedTemplatePreviews(['volcano', 'atoll'], baseSpec({ ...spec, flipHorizontal: true })),
    ).toEqual({});
  });

  it('drops late worker results after cancel()', async () => {
    let resolveBatch!: (val: { width: number; height: number; rgba: Uint8Array }) => void;
    const ready: string[] = [];
    const handle = loadTemplatePreviewsForSpec(
      ['continents', 'pangea'],
      baseSpec(),
      (id) => ready.push(id),
      {
        priority: 'eager',
        yieldStep: () => Promise.resolve(),
        renderBatch: () => new Promise((r) => (resolveBatch = r)),
      },
    );
    await Promise.resolve();
    await Promise.resolve();
    handle.cancel();
    resolveBatch({ width: 16, height: 16, rgba: fakeRgbaBatch(1, 16, 16, 42) });
    await Promise.resolve();
    await Promise.resolve();
    expect(ready).toEqual([]);
  });
});

function makeFakeIdbReq<T>(getResult: () => T) {
  const req = { result: undefined as T, onsuccess: null as (() => void) | null, onerror: null };
  queueMicrotask(() => {
    req.result = getResult();
    req.onsuccess?.();
  });
  return req;
}

function makeFakeIdbCursor(records: Map<string, unknown>, txDone: () => void) {
  const entries = [...records.entries()].sort(
    (a, b) => ((b[1] as { savedAt: number }).savedAt ?? 0) - ((a[1] as { savedAt: number }).savedAt ?? 0),
  );
  let idx = 0;
  const req = { result: null as unknown, onsuccess: null as (() => void) | null };
  const step = () => {
    if (idx >= entries.length) {
      req.result = null;
      req.onsuccess?.();
      txDone();
      return;
    }
    const [key, value] = entries[idx++]!;
    req.result = {
      value,
      delete: () => records.delete(key),
      continue: () => queueMicrotask(step),
    };
    req.onsuccess?.();
  };
  queueMicrotask(step);
  return req;
}

function createFakeIndexedDb(): { factory: IDBFactory; records: Map<string, unknown> } {
  const records = new Map<string, unknown>();
  const db = {
    onversionchange: null as (() => void) | null,
    close: () => {},
    createObjectStore: () => ({ createIndex: () => {} }),
    transaction: (_name: string, mode: string) => {
      const tx = { oncomplete: null as (() => void) | null, onerror: null, onabort: null };
      let hasCursor = false;
      const finish = () => queueMicrotask(() => tx.oncomplete?.());
      const store = {
        get: (key: string) => makeFakeIdbReq(() => records.get(key)),
        put: (val: unknown, key: string) => void records.set(key, val),
        index: () => ({
          openCursor: () => {
            hasCursor = true;
            return makeFakeIdbCursor(records, finish);
          },
        }),
      };
      if (mode === 'readonly') queueMicrotask(() => queueMicrotask(() => tx.oncomplete?.()));
      else queueMicrotask(() => { if (!hasCursor) finish(); });
      return { ...tx, set oncomplete(fn: (() => void) | null) { tx.oncomplete = fn; }, objectStore: () => store };
    },
  };
  const factory = {
    open: () => {
      const req = {
        result: db,
        error: null,
        onupgradeneeded: null as (() => void) | null,
        onsuccess: null as (() => void) | null,
        onerror: null,
        onblocked: null,
      };
      queueMicrotask(() => {
        req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    },
  } as unknown as IDBFactory;
  return { factory, records };
}

describe('seed-stable canonical spec & persistent fingerprint cache (#64)', () => {
  beforeEach(() => clearTemplatePreviewCache());

  it('decouples template previews from worldSeed so rolling seeds triggers 0 regenerations', async () => {
    const framing = {
      formatId: '16:9' as const,
      orientation: 'landscape' as const,
      landmassOrientation: 'landscape' as const,
      rotationQuarterTurns: 0 as const,
      flipHorizontal: false,
      flipVertical: false,
    };
    const templates = ['continents', 'pangea', 'atoll', 'volcano', 'shattered'] as const;
    let workerCalls = 0;
    const renderBatch = async (batch: readonly string[], width: number, height: number) => {
      workerCalls++;
      return { width, height, rgba: fakeRgbaBatch(batch.length, width, height, 88) };
    };

    const initialSpec = templatePreviewSpecFor(framing);
    expect(initialSpec.seed).toBe(TEMPLATE_PREVIEW_SEED);
    expect(initialSpec.targetCellCount).toBe(DEFAULT_TARGET_CELL_COUNT);

    const readyInitial: string[] = [];
    loadTemplatePreviewsForSpec(templates, initialSpec, (id) => readyInitial.push(id), {
      priority: 'eager',
      yieldStep: () => Promise.resolve(),
      renderBatch,
    });
    await new Promise((r) => setTimeout(r, 15));
    expect(readyInitial).toHaveLength(templates.length);
    expect(workerCalls).toBe(2); // [active] + [4 remaining]

    // Simulate rolling/typing 5 distinct world seeds: spec and cache stay identical -> 0 worker calls.
    for (const worldSeed of [1001, 4242, 77777, 999999, 314159]) {
      const nextSpec = templatePreviewSpecFor({ ...framing });
      expect(nextSpec.seed).toBe(TEMPLATE_PREVIEW_SEED);
      expect(nextSpec.seed).not.toBe(worldSeed);
      expect(previewSpecKey(nextSpec)).toBe(previewSpecKey(initialSpec));
      const readyAfterRoll: string[] = [];
      loadTemplatePreviewsForSpec(templates, nextSpec, (id) => readyAfterRoll.push(id), {
        priority: 'eager',
        yieldStep: () => Promise.resolve(),
        renderBatch,
      });
      expect(readyAfterRoll).toEqual([...templates]);
    }
    expect(workerCalls).toBe(2);
  });

  it('hydrates from persistent cache across reloads with 0 worker calls and invalidates on code change', async () => {
    const { factory, records } = createFakeIndexedDb();
    let fingerprint = 'fp-worldgen-v1';
    const storeV1 = createIndexedDbPreviewStore(() => Promise.resolve(fingerprint), factory)!;
    const spec = templatePreviewSpecFor({
      formatId: '16:9',
      orientation: 'landscape',
      landmassOrientation: 'landscape',
      rotationQuarterTurns: 0,
      flipHorizontal: false,
      flipVertical: false,
    });
    const templates = ['continents', 'atoll', 'volcano'] as const;
    let workerCalls = 0;
    const renderBatch = async (batch: readonly string[], width: number, height: number) => {
      workerCalls++;
      return { width, height, rgba: fakeRgbaBatch(batch.length, width, height, 64) };
    };

    // First run on fp-worldgen-v1: generates via worker and persists.
    const firstReady: Record<string, string> = {};
    loadTemplatePreviewsForSpec(templates, spec, (id, url) => (firstReady[id] = url), {
      priority: 'eager',
      yieldStep: () => Promise.resolve(),
      persistentStore: storeV1,
      renderBatch,
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(Object.keys(firstReady)).toHaveLength(3);
    expect(workerCalls).toBe(2);
    expect(records.size).toBe(3);

    // Simulated page reload on SAME worldgen fingerprint: clears memory cache -> 0 worker calls!
    clearTemplatePreviewCache();
    const reloadReady: Record<string, string> = {};
    loadTemplatePreviewsForSpec(templates, spec, (id, url) => (reloadReady[id] = url), {
      priority: 'eager',
      yieldStep: () => Promise.resolve(),
      persistentStore: storeV1,
      renderBatch,
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(reloadReady).toEqual(firstReady);
    expect(workerCalls).toBe(2);

    // Worldgen code changes -> new fingerprint invalidates stale entries, regenerates once, and prunes old fp.
    clearTemplatePreviewCache();
    fingerprint = 'fp-worldgen-v2';
    const storeV2 = createIndexedDbPreviewStore(() => Promise.resolve(fingerprint), factory)!;
    const upgradedReady: Record<string, string> = {};
    loadTemplatePreviewsForSpec(templates, spec, (id, url) => (upgradedReady[id] = url), {
      priority: 'eager',
      yieldStep: () => Promise.resolve(),
      persistentStore: storeV2,
      renderBatch,
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(Object.keys(upgradedReady)).toHaveLength(3);
    expect(workerCalls).toBe(4);
    expect([...records.keys()].every((k) => k.startsWith('fp-worldgen-v2|'))).toBe(true);
  });

  it('drops late persistent-cache hydration after cancel() and only renders persistent misses', async () => {
    let resolveLoad!: (v: Partial<Record<'continents' | 'atoll', string>>) => void;
    const slowStore: PersistentPreviewStore = {
      load: () => new Promise((r) => (resolveLoad = r)),
      save: async () => {},
    };
    const spec = baseSpec();
    const cancelledReady: string[] = [];
    const handle = loadTemplatePreviewsForSpec(['continents', 'atoll'], spec, (id) => cancelledReady.push(id), {
      priority: 'eager',
      yieldStep: () => Promise.resolve(),
      persistentStore: slowStore,
      renderBatch: async () => {
        throw new Error('should not invoke worker when cancelled during hydration');
      },
    });
    handle.cancel();
    resolveLoad({ continents: 'data:image/png;base64,AAA' });
    await Promise.resolve();
    await Promise.resolve();
    expect(cancelledReady).toEqual([]);

    const saved: string[] = [];
    const workerTemplates: string[][] = [];
    const partialStore: PersistentPreviewStore = {
      load: async () => ({ continents: 'data:image/png;base64,CACHED' }),
      save: async (entries) => void saved.push(...entries.map((e) => e.id)),
    };
    const ready: Record<string, string> = {};
    loadTemplatePreviewsForSpec(['continents', 'atoll'], spec, (id, url) => (ready[id] = url), {
      priority: 'eager',
      yieldStep: () => Promise.resolve(),
      persistentStore: partialStore,
      renderBatch: async (batch, width, height) => {
        workerTemplates.push([...batch]);
        return { width, height, rgba: fakeRgbaBatch(batch.length, width, height, 99) };
      },
    });
    await new Promise((r) => setTimeout(r, 15));
    expect(ready.continents).toBe('data:image/png;base64,CACHED');
    expect(ready.atoll?.startsWith('data:image/png;base64,')).toBe(true);
    expect(workerTemplates).toEqual([['atoll']]);
    expect(saved).toEqual(['atoll']);
  });
});
