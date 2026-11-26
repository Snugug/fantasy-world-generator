import { describe, expect, it } from 'vitest';
import { generatedAction, incompleteAfter, mustHoldRequest } from '../src/lib/staged-world.js';

// Expected values are the design's (docs/superpowers/specs/2026-11-24-staged-world-reveal-design.md),
// not the code's: a wrong implementation must fail these, not have them rewritten to match it.
describe('a world shown before its rail is planned', () => {
  it('the first reply for a staged world shows the map and leaves the world unfinished', () => {
    const s = { activeRequestId: 7, incompleteRequestId: null };
    const reply = { requestId: 7, complete: false };
    expect(generatedAction(reply, s)).toBe('show');
    expect(incompleteAfter(reply, 'show', s)).toBe(7);
  });

  it('the complete reply for the world shown finishes it rather than showing it afresh', () => {
    const s = { activeRequestId: 7, incompleteRequestId: 7 };
    const reply = { requestId: 7, complete: true };
    expect(generatedAction(reply, s)).toBe('finish');
    expect(incompleteAfter(reply, 'finish', s)).toBeNull();
  });

  it('a world that arrives complete (an edit, or a restored session) is shown and is finished', () => {
    const s = { activeRequestId: 9, incompleteRequestId: null };
    const reply = { requestId: 9, complete: true };
    expect(generatedAction(reply, s)).toBe('show');
    expect(incompleteAfter(reply, 'show', s)).toBeNull();
  });

  it('a finished world for a superseded request is ignored', () => {
    const s = { activeRequestId: 8, incompleteRequestId: null };
    expect(generatedAction({ requestId: 7, complete: true }, s)).toBe('ignore');
  });

  it('a request that changes the world is held while the world shown is unfinished, and not once it is finished', () => {
    expect(mustHoldRequest({ activeRequestId: 7, incompleteRequestId: 7 })).toBe(true);
    expect(mustHoldRequest({ activeRequestId: 7, incompleteRequestId: null })).toBe(false);
  });
});
