import { inflateSync } from 'node:zlib';
import { beforeEach, describe, expect, it } from 'vitest';
import { encodeRgbaToPngBytes, renderTemplatePreviewUrl } from '../src/lib/template-preview-render';
import {
  clearTemplatePreviewCache,
  getCachedTemplatePreviews,
  loadTemplatePreviews,
  loadTemplatePreviewsForSpec,
  previewDimensionsFor,
  previewSpecKey,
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
