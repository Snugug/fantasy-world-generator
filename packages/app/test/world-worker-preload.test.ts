import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkerHost } from '../src/lib/worker-host';

/** A stand-in for the browser `Worker` whose script load can be failed on demand. */
class LoadingWorker extends EventTarget {
  static last: LoadingWorker | null = null;
  onmessage = null;
  onerror: ((ev: ErrorEvent) => void) | null = null;
  onmessageerror = null;
  constructor() {
    super();
    LoadingWorker.last = this;
  }
  postMessage(): void {}
  terminate(): void {}
  failToLoad(): void {
    const ev = new Event('error') as ErrorEvent;
    this.dispatchEvent(ev);
    this.onerror?.(ev);
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('preloaded world worker', () => {
  it('reports a script load failure that came before the worker was claimed', async () => {
    vi.stubGlobal('Worker', LoadingWorker);
    const { preloadWorldWorker, takeOrCreateWorldWorker } = await import('../src/lib/world-worker-preload');
    preloadWorldWorker();
    LoadingWorker.last!.failToLoad();

    const onCrash = vi.fn();
    new WorkerHost(takeOrCreateWorldWorker, { onMessage: vi.fn(), onCrash });
    await Promise.resolve();

    expect(onCrash).toHaveBeenCalledTimes(1);
    expect(onCrash.mock.calls[0]![0]).toContain('world worker');
  });
});
