import type { WorkerRequest, WorkerResponse } from '../worker/protocol.js';

/** The part of `Worker` the host uses; lets tests drive it with a fake. */
export interface WorkerLike {
  onmessage: ((ev: MessageEvent<WorkerResponse>) => void) | null;
  /** A script load failure delivers a plain Event despite the ErrorEvent type. */
  onerror: ((ev: ErrorEvent) => void) | null;
  onmessageerror: ((ev: MessageEvent) => void) | null;
  postMessage(req: WorkerRequest): void;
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
  private worker: WorkerLike;
  crashed = false;

  constructor(
    private readonly create: () => WorkerLike,
    private readonly handlers: WorkerHostHandlers,
  ) {
    this.worker = this.spawn();
  }

  private spawn(): WorkerLike {
    const w = this.create();
    w.onmessage = (ev) => {
      if (w === this.worker) this.handlers.onMessage(ev.data);
    };
    w.onerror = (ev) => {
      ev.preventDefault();
      this.crash(w, crashMessage(ev));
    };
    w.onmessageerror = () => this.crash(w, 'The world worker sent an unreadable reply.');
    return w;
  }

  private crash(w: WorkerLike, message: string): void {
    if (w !== this.worker || this.crashed) return;
    this.crashed = true;
    this.handlers.onCrash(message);
  }

  /** Posts to the live worker; dropped while crashed. */
  post(req: WorkerRequest): void {
    if (!this.crashed) this.worker.postMessage(req);
  }

  /** Replaces a crashed worker with a fresh one. True when it did; the new worker has no world. */
  restartIfCrashed(): boolean {
    if (!this.crashed) return false;
    this.worker.terminate();
    this.crashed = false;
    this.worker = this.spawn();
    return true;
  }
}
