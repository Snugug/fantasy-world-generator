import { describe, expect, it, vi } from 'vitest';
import { WorkerHost, type WorkerLike } from '../src/lib/worker-host';
import type { WorkerRequest, WorkerResponse } from '../src/worker/protocol';

class FakeWorker implements WorkerLike {
  onmessage: ((ev: MessageEvent<WorkerResponse>) => void) | null = null;
  onerror: ((ev: ErrorEvent) => void) | null = null;
  onmessageerror: ((ev: MessageEvent) => void) | null = null;
  posted: Array<{ req: WorkerRequest; transfer?: Transferable[] }> = [];
  terminated = false;
  postMessage(req: WorkerRequest, transfer?: Transferable[]): void {
    this.posted.push(transfer ? { req, transfer } : { req });
  }
  terminate(): void {
    this.terminated = true;
  }
  reply(msg: WorkerResponse): void {
    this.onmessage?.({ data: msg } as MessageEvent<WorkerResponse>);
  }
  fail(ev: Partial<ErrorEvent> = {}): Event {
    const event = { preventDefault: vi.fn(), ...ev } as unknown as ErrorEvent;
    this.onerror?.(event);
    return event;
  }
}

const hit: WorkerRequest = { type: 'hitTest', requestId: 1, lon: 0, lat: 0, zoom: 1 };
const reply: WorkerResponse = { type: 'error', requestId: 1, message: 'x' };

function setup() {
  const workers: FakeWorker[] = [];
  const onMessage = vi.fn();
  const onCrash = vi.fn();
  const host = new WorkerHost(
    () => {
      const w = new FakeWorker();
      workers.push(w);
      return w;
    },
    { onMessage, onCrash },
  );
  return { host, workers, onMessage, onCrash };
}

describe('WorkerHost', () => {
  it('requests reach the worker and its replies reach the app', () => {
    const { host, workers, onMessage } = setup();
    expect(workers).toHaveLength(1);
    host.post(hit);
    expect(workers[0]!.posted).toEqual([{ req: hit }]);
    const buf = new Float64Array([1, 2]).buffer;
    host.post(hit, [buf]);
    expect(workers[0]!.posted[1]).toEqual({ req: hit, transfer: [buf] });
    workers[0]!.reply(reply);
    expect(onMessage).toHaveBeenCalledWith(reply);
  });

  it('reports a crash once, with the error message, and handles the event', () => {
    const { host, workers, onCrash } = setup();
    const ev = workers[0]!.fail({ message: 'out of memory' });
    workers[0]!.fail();
    expect(onCrash).toHaveBeenCalledTimes(1);
    expect(onCrash.mock.calls[0]![0]).toContain('out of memory');
    expect(ev.preventDefault).toHaveBeenCalled();
    expect(host.crashed).toBe(true);
  });

  it('reports a script load failure (a plain error event) as a crash', () => {
    const { workers, onCrash } = setup();
    workers[0]!.fail();
    expect(onCrash).toHaveBeenCalledWith(expect.stringMatching(/world worker/i));
  });

  it('treats an unreadable message as a crash', () => {
    const { workers, onCrash } = setup();
    workers[0]!.onmessageerror?.({} as MessageEvent);
    expect(onCrash).toHaveBeenCalledTimes(1);
  });

  it('drops posts while crashed', () => {
    const { host, workers } = setup();
    workers[0]!.fail();
    host.post(hit);
    expect(workers[0]!.posted).toEqual([]);
  });

  it('a worker that has not crashed is not restarted', () => {
    const { host, workers } = setup();
    expect(host.restartIfCrashed()).toBe(false);
    expect(workers).toHaveLength(1);
    expect(workers[0]!.terminated).toBe(false);
  });

  it('restarting after a crash ends the dead worker and puts a working one in its place', () => {
    const { host, workers, onMessage, onCrash } = setup();
    workers[0]!.fail();
    expect(host.restartIfCrashed()).toBe(true);
    expect(workers).toHaveLength(2);
    expect(workers[0]!.terminated).toBe(true);
    expect(host.crashed).toBe(false);

    host.post(hit);
    expect(workers[1]!.posted).toEqual([{ req: hit }]);
    workers[1]!.reply(reply);
    expect(onMessage).toHaveBeenCalledTimes(1);

    // The fresh worker's own crash is reported again.
    workers[1]!.fail();
    expect(onCrash).toHaveBeenCalledTimes(2);
  });

  it('ignores late events from a replaced worker', () => {
    const { host, workers, onMessage, onCrash } = setup();
    workers[0]!.fail();
    host.restartIfCrashed();
    workers[0]!.reply(reply);
    workers[0]!.fail();
    expect(onMessage).not.toHaveBeenCalled();
    expect(onCrash).toHaveBeenCalledTimes(1);
  });

  it('replies after a crash are dropped', () => {
    const { workers, onMessage } = setup();
    workers[0]!.fail();
    workers[0]!.reply(reply);
    expect(onMessage).not.toHaveBeenCalled();
  });

  it('a throwing Worker constructor reports a crash', async () => {
    const onCrash = vi.fn();
    const host = new WorkerHost(
      () => {
        throw new Error('no workers here');
      },
      { onMessage: vi.fn(), onCrash },
    );
    expect(host.crashed).toBe(true);
    expect(onCrash).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(onCrash).toHaveBeenCalledTimes(1);
    expect(onCrash.mock.calls[0]![0]).toContain('no workers here');
    host.post(hit);
  });

  it('a start failure is not reported if the host recovered before the report', async () => {
    let failing = true;
    const onCrash = vi.fn();
    const host = new WorkerHost(
      () => {
        if (failing) throw new Error('boom');
        return new FakeWorker();
      },
      { onMessage: vi.fn(), onCrash },
    );
    failing = false;
    expect(host.restartIfCrashed()).toBe(true);
    await Promise.resolve();
    expect(onCrash).not.toHaveBeenCalled();
  });

  it('restart after a throwing constructor retries create', async () => {
    const workers: FakeWorker[] = [];
    let failing = true;
    const onCrash = vi.fn();
    const host = new WorkerHost(
      () => {
        if (failing) throw new Error('boom');
        const w = new FakeWorker();
        workers.push(w);
        return w;
      },
      { onMessage: vi.fn(), onCrash },
    );
    await Promise.resolve();
    expect(host.restartIfCrashed()).toBe(false);
    expect(host.crashed).toBe(true);
    expect(onCrash).toHaveBeenCalledTimes(1);
    failing = false;
    expect(host.restartIfCrashed()).toBe(true);
    expect(host.crashed).toBe(false);
    host.post(hit);
    expect(workers[0]!.posted).toEqual([{ req: hit }]);
  });
});
