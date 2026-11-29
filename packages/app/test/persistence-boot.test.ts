import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bootSession, type BootStatus, type BootView } from '../src/lib/persistence/boot';
import type { HydrateOutcome } from '../src/lib/persistence/registry';

type Actions = { startNew(): void; retry(): void };

function setup() {
  let resolve!: (o: HydrateOutcome) => void;
  const pending = new Promise<HydrateOutcome>((r) => (resolve = r));
  const registry = {
    hydrate: vi.fn(() => pending),
    abandonHydrate: vi.fn(() => resolve({ ok: true })),
    setWritable: vi.fn(),
  };
  const shown: BootStatus[] = [];
  let actions!: Actions;
  const view: BootView = {
    show(status, a) {
      shown.push(status);
      actions = a;
    },
  };
  const onReady = vi.fn();
  void bootSession({ registry, view, onReady });
  return {
    registry,
    shown,
    onReady,
    resolve,
    actions: () => actions,
    last: () => shown[shown.length - 1],
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

// Owner ruling: there is no path where defaults appear without the user being told.
describe('bootSession', () => {
  it('success mounts without showing a button', async () => {
    const t = setup();
    expect(t.last()).toEqual({ kind: 'waiting' });
    t.resolve({ ok: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(t.onReady).toHaveBeenCalledTimes(1);
    expect(t.shown.map((s) => s.kind)).toEqual(['waiting', 'done']);
  });

  it('slow read shows the new-world choice after slowMs and still mounts on late success', async () => {
    const t = setup();
    await vi.advanceTimersByTimeAsync(2999);
    expect(t.last()!.kind).toBe('waiting');
    await vi.advanceTimersByTimeAsync(1);
    expect(t.last()!.kind).toBe('slow');
    expect(t.onReady).not.toHaveBeenCalled();
    t.resolve({ ok: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(t.onReady).toHaveBeenCalledTimes(1);
    expect(t.last()!.kind).toBe('done');
  });

  it('choosing new world while slow abandons the read and mounts once', async () => {
    const t = setup();
    await vi.advanceTimersByTimeAsync(3000);
    t.actions().startNew();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.registry.abandonHydrate).toHaveBeenCalledTimes(1);
    expect(t.onReady).toHaveBeenCalledTimes(1);
    t.resolve({ ok: true });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(t.onReady).toHaveBeenCalledTimes(1);
  });

  it('failure shows the error and mounts only on explicit choice', async () => {
    const t = setup();
    t.resolve({ ok: false, error: new Error('disk on fire') });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(t.last()).toEqual({ kind: 'failed', message: 'disk on fire' });
    expect(t.onReady).not.toHaveBeenCalled();
    expect(t.registry.setWritable).not.toHaveBeenCalled();
    t.actions().startNew();
    expect(t.registry.setWritable).toHaveBeenCalledWith(true);
    expect(t.onReady).toHaveBeenCalledTimes(1);
  });
});

describe('bootSession synchronous failure', () => {
  it('a synchronous throw from hydrate is treated as a failed read', async () => {
    const registry = {
      hydrate: vi.fn((): Promise<HydrateOutcome> => {
        throw new Error('no idb');
      }),
      abandonHydrate: vi.fn(),
      setWritable: vi.fn(),
    };
    const shown: BootStatus[] = [];
    const onReady = vi.fn();
    void bootSession({ registry, view: { show: (s) => void shown.push(s) }, onReady });
    await vi.advanceTimersByTimeAsync(0);
    expect(shown[shown.length - 1]).toEqual({ kind: 'failed', message: 'no idb' });
    expect(onReady).not.toHaveBeenCalled();
  });
});
