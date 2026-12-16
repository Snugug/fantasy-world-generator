/**
 * The store's decisions about pipeline replies (`generated`, `error`), about what
 * Retry does, and about the overlay a worker crash leaves. Kept pure so the decisions are tested
 * without a worker or a canvas.
 */
import type { WorkerGenerationMode, WorkerRequest, WorkerResponse } from '../worker/protocol.js';
import { failProgress, type ProgressState } from './loading-progress.js';
import { retryRequest, type PipelineRequestBody } from './persistence/recipe.js';

export type PipelineRequest = Extract<WorkerRequest, { type: WorkerGenerationMode }>;

export type PipelineReply = Extract<WorkerResponse, { type: 'generated' | 'error' }>;

export interface PipelineRouting {
  /** The pipeline request the studio is waiting on or last showed. */
  activeRequestId: number;
  isGenerating: boolean;
}

export type ReplyRoute =
  /** Stale (superseded request) or carries nothing to show. */
  | 'ignore'
  /** A world for the active request: show it. */
  | 'apply'
  /** An error the studio reports (the running request's, or one while idle). */
  | 'fail';

export function routePipelineReply(msg: PipelineReply, s: PipelineRouting): ReplyRoute {
  if (msg.type === 'error') {
    // A superseded pipeline request failing must not end the one still running.
    if (s.isGenerating && msg.requestId !== s.activeRequestId) return 'ignore';
    return 'fail';
  }
  if (msg.requestId !== s.activeRequestId) return 'ignore';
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
