/**
 * A generated world is shown before its rail, airships and teleportation are planned, and finished
 * afterwards (docs/superpowers/specs/2026-11-24-staged-world-reveal-design.md). These are the
 * store's decisions about the two replies and about what may be asked for in between.
 */

/** What to do with a `generated` reply. */
export type GeneratedAction =
  /** A world to show: fit the camera, start tiles, end the loading overlay. */
  | 'show'
  /** The finished form of the world already shown: swap its tiles in where the camera stands. */
  | 'finish'
  /** Not for the request the studio is waiting on. */
  | 'ignore';

export interface StagedWorldState {
  /** The pipeline request the studio is waiting on or last showed. */
  activeRequestId: number;
  /** The request whose world is shown but not yet finished, or null. */
  incompleteRequestId: number | null;
}

export function generatedAction(reply: { requestId: number; complete: boolean }, s: StagedWorldState): GeneratedAction {
  if (reply.requestId !== s.activeRequestId) return 'ignore';
  if (s.incompleteRequestId === reply.requestId) return reply.complete ? 'finish' : 'ignore';
  return 'show';
}

/** The request left unfinished after `action` on `reply`. */
export function incompleteAfter(reply: { requestId: number; complete: boolean }, action: GeneratedAction, s: StagedWorldState): number | null {
  if (action === 'show') return reply.complete ? null : reply.requestId;
  if (action === 'finish') return null;
  return s.incompleteRequestId;
}

/**
 * Whether a request that changes the world (generate, resize, climate, rotate) must wait: while the
 * world shown is unfinished, an edit would act on a world without its rail, and a new world would
 * race the old one's planning.
 */
export function mustHoldRequest(s: StagedWorldState): boolean {
  return s.incompleteRequestId !== null;
}
