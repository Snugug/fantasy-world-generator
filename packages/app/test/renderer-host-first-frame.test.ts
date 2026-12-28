import type { WorldState } from '@fantasy-maps/core';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkerRequest, WorkerResponse } from '../src/worker/protocol.js';

/** What the stand-in engine was asked to draw, and what it answers. */
const engine = {
  budgets: [] as number[],
  gpuDone: true,
  pendingTiles: 0,
};

function createWorldgenMock() {
  const fake = new Proxy(
    {},
    {
      get: (_t, name) => {
        if (name === 'render_frame') {
          return (budget: number) => {
            engine.budgets.push(budget);
            return engine.pendingTiles;
          };
        }
        if (name === 'poll_gpu_fence') return () => engine.gpuDone;
        if (name === 'visible_symbols_snapshot') return () => new Float32Array(0);
        return () => undefined;
      },
    },
  );
  return {
    attachWorldToRendererWasm: vi.fn(),
    getWasm: () => ({ BakeoffWebGl2GpuEngine: { new_context: () => fake } }),
    initWorldgen: () => Promise.resolve(),
  };
}

type Frame = Extract<WorkerRequest, { type: 'renderFrame' }>;
type Rendered = Extract<WorkerResponse, { type: 'frameRendered' }>;

const frame = (frameSeq: number, extra: Partial<Frame> = {}): Frame => ({
  type: 'renderFrame',
  frameSeq,
  centerLon: 0,
  centerLat: 0,
  zoom: 2,
  widthCssPx: 800,
  heightCssPx: 600,
  dpr: 1,
  ...extra,
});

describe("a new world's first frame", () => {
  let posted: Rendered[];
  let frames: Array<() => void>;

  beforeEach(async () => {
    // Test files share a Vitest fork (`isolate: false`): register the worldgen mock dynamically
    // and purge cached worker modules on teardown so later tests never inherit mocked bindings.
    vi.resetModules();
    vi.doMock('@fantasy-maps/worldgen', createWorldgenMock);
    vi.useFakeTimers();
    engine.budgets = [];
    engine.gpuDone = true;
    engine.pendingTiles = 0;
    posted = [];
    frames = [];
    vi.stubGlobal('self', { postMessage: (m: Rendered) => posted.push(m) });
    vi.stubGlobal('requestAnimationFrame', (cb: () => void) => frames.push(cb));
    vi.stubGlobal('cancelAnimationFrame', () => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.doUnmock('@fantasy-maps/worldgen');
    vi.resetModules();
  });

  afterAll(() => {
    vi.doUnmock('@fantasy-maps/worldgen');
    vi.resetModules();
  });

  async function hostWithWorld() {
    const host = await import('../src/worker/world.worker/renderer-host.js');
    host.handleAttachCanvas({
      type: 'attachCanvas',
      canvas: {} as OffscreenCanvas,
      widthCssPx: 800,
      heightCssPx: 600,
      dpr: 1,
      styleId: 'clean-atlas',
      visibilityMaskLo: 0,
      visibilityMaskHi: 0,
    } as Extract<WorkerRequest, { type: 'attachCanvas' }>);
    await Promise.resolve();
    host.attachWorldToRenderer({ meta: { planetRadiusMeters: 6_371_000 } } as WorldState);
    return host;
  }

  it('is drawn when the page asks for it, whole, without waiting for an animation frame', async () => {
    const host = await hostWithWorld();
    host.handleRenderFrame(frame(1, { firstOfWorld: true }));
    expect(engine.budgets).toEqual([0]);
    expect(posted.at(-1)).toMatchObject({ frameSeq: 1, pendingTiles: 0 });
  });

  it('does not wait on a frame of the old camera that is still with the GPU', async () => {
    const host = await hostWithWorld();
    engine.gpuDone = false;
    engine.pendingTiles = 2;
    host.handleRenderFrame(frame(1));
    frames.shift()?.();
    expect(engine.budgets).toHaveLength(1);
    expect(engine.budgets[0]).toBeGreaterThan(0);

    engine.pendingTiles = 0;
    host.handleRenderFrame(frame(2, { firstOfWorld: true }));
    expect(engine.budgets).toHaveLength(2);
    expect(engine.budgets[1]).toBe(0);
  });

  it('a frame not marked as the first is drawn on the next animation frame, a few tiles at a time', async () => {
    const host = await hostWithWorld();
    host.handleRenderFrame(frame(1));
    expect(engine.budgets).toEqual([]);
    frames.shift()?.();
    expect(engine.budgets).toHaveLength(1);
    expect(engine.budgets[0]).toBeGreaterThan(0);
  });
});
