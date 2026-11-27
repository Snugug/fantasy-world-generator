/**
 * The store's decisions about pipeline replies (`generated`, `replayed`, `error`), about what
 * Retry does, and about the overlay a worker crash leaves. Kept pure so the decisions are tested
 * without a worker or a canvas.
 */
import type { WorkerGenerationMode, WorkerRequest, WorkerResponse } from '../worker/protocol.js';
import { failProgress, type ProgressState } from './loading-progress.js';
import { retryRequest, type PipelineRequestBody } from './persistence/recipe.js';

export type PipelineRequest = Extract<WorkerRequest, { type: WorkerGenerationMode }>;

export type PipelineReply = Extract<WorkerResponse, { type: 'generated' | 'replayed' | 'error' }>;

export interface PipelineRouting {
  /** The pipeline request the studio is waiting on or last showed. */
  activeRequestId: number;
  /** The request whose world is shown but not yet finished, or null. */
  incompleteRequestId: number | null;
  /** Restore-replay edits still to come after the active one, in order. */
  replayRequestIds: readonly number[];
  isGenerating: boolean;
}

export type ReplyRoute =
  /** Stale (superseded request) or carries nothing to show. */
  | 'ignore'
  /** An intermediate replay step finished: the run continues with the next replay id. */
  | 'advanceReplay'
  /** A world for the active request: hand it to `generatedAction`. */
  | 'apply'
  /** An error the studio reports (the running request's, or one while idle). */
  | 'fail'
  /** Finishing the world shown failed: it stays shown, and the studio is free again. */
  | 'failIncomplete';

export function routePipelineReply(msg: PipelineReply, s: PipelineRouting): ReplyRoute {
  if (msg.type === 'error') {
    // A superseded pipeline request failing must not end the one still running.
    if (s.isGenerating && msg.requestId !== s.activeRequestId) return 'ignore';
    return msg.requestId === s.incompleteRequestId ? 'failIncomplete' : 'fail';
  }
  if (msg.requestId !== s.activeRequestId) return 'ignore';
  if (s.replayRequestIds.length > 0) return 'advanceReplay';
  // Only non-final replay steps defer their build, so a final step always sends `generated`.
  if (msg.type === 'replayed') return 'ignore';
  return 'apply';
}

/**
 * What Retry runs. A failed replay is rebuilt from its recipe, which already holds every edit
 * (the failed one too); a recorded edit is re-posted; anything else generates from the settings.
 */
export function retryPlan(
  lastRunWasReplay: boolean,
  last: PipelineRequest | null,
): 'restore' | 'generate' | { req: PipelineRequestBody } {
  if (lastRunWasReplay) return 'restore';
  const retry = retryRequest(last);
  return retry ? { req: retry.req } : 'generate';
}

/**
 * A world-changing request made while the world shown is unfinished, sent once it is finished:
 * a pipeline request, or loading a save.
 */
export type HeldRequest =
  | { kind: 'pipeline'; req: PipelineRequestBody; record: boolean }
  | { kind: 'load'; id: string };

/** The held slot after `incoming` is held: there is one slot, and the latest request wins. */
export function nextHeld(_held: HeldRequest | null, incoming: HeldRequest): HeldRequest {
  return incoming;
}

/**
 * The overlay after a worker crash: the running run fails, and a crash while idle starts a failed
 * run (`idle`) so the overlay's Retry is offered either way.
 */
export function crashProgress(
  progress: ProgressState | null,
  message: string,
  idle: () => ProgressState,
): ProgressState {
  return failProgress(progress ?? idle(), message);
}
