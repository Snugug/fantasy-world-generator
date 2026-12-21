import type { WorkerRequest, WorkerResponse } from '../worker/protocol.js';

/** The part of `Worker` the host uses; lets tests drive it with a fake. */
export interface WorkerLike {
  onmessage: ((ev: MessageEvent<WorkerResponse>) => void) | null;
  /** A script load failure delivers a plain Event despite the ErrorEvent type. */
  onerror: ((ev: ErrorEvent) => void) | null;
  onmessageerror: ((ev: MessageEvent) => void) | null;
  postMessage(req: WorkerRequest, transfer?: Transferable[]): void;
  terminate(): void;
}

export interface WorkerHostHandlers {
  onMessage(msg: WorkerResponse): void;
  /** The worker died (failed to load, uncaught error, unreadable message). Fires once per worker. */
  onCrash(message: string): void;
}

function crashMessage(ev: ErrorEvent): string {
  const detail = typeof ev.message === 'string' ? ev.message : '';
  return detail
    ? `The world worker crashed: ${detail}`
    : 'The world worker stopped unexpectedly.';
}

/**
 * Owns the world worker. The worker answers request failures with `error` replies, so
 * an `error` event means the worker itself is gone and its in-flight work is lost:
 * the host reports it and keeps the dead worker until `restartIfCrashed`.
 */
export class WorkerHost {
  /** Null only when `create` threw; the host is then crashed. */
  private worker: WorkerLike | null = null;
  crashed = false;

  constructor(
    private readonly create: () => WorkerLike,
    private readonly handlers: WorkerHostHandlers,
  ) {
    if (!this.spawn()) {
      // Deferred so the owner has finished constructing before it hears about the crash.
      // Not sent if a restart has recovered the host by then.
      queueMicrotask(() => {
        if (this.crashed && this.worker === null) this.handlers.onCrash(this.spawnFailure);
      });
    }
  }

  private spawnFailure = '';

  /** Creates and wires a worker. False (host left crashed) when `create` throws. */
  private spawn(): boolean {
    let w: WorkerLike;
    try {
      w = this.create();
    } catch (err) {
      this.worker = null;
      this.crashed = true;
      const detail = err instanceof Error ? err.message : '';
      this.spawnFailure = detail
        ? `The world worker could not start: ${detail}`
        : 'The world worker could not start.';
      return false;
    }
    this.worker = w;
    this.crashed = false;
    w.onmessage = (ev) => {
      if (w === this.worker && !this.crashed) this.handlers.onMessage(ev.data);
    };
    w.onerror = (ev) => {
      ev.preventDefault();
      this.crash(w, crashMessage(ev));
    };
    w.onmessageerror = () => this.crash(w, 'The world worker sent an unreadable reply.');
    return true;
  }

  private crash(w: WorkerLike, message: string): void {
    if (w !== this.worker || this.crashed) return;
    this.crashed = true;
    this.handlers.onCrash(message);
  }

  /** Posts to the live worker; dropped while crashed. */
  post(req: WorkerRequest, transfer?: Transferable[]): void {
    if (this.crashed) return;
    if (transfer && transfer.length > 0) {
      this.worker?.postMessage(req, transfer);
    } else {
      this.worker?.postMessage(req);
    }
  }

  /**
   * Replaces a crashed worker with a fresh one. True when it did; the new worker has no
   * world. False when nothing was crashed, or when `create` threw again (still crashed).
   */
  restartIfCrashed(): boolean {
    if (!this.crashed) return false;
    this.worker?.terminate();
    return this.spawn();
  }
}
