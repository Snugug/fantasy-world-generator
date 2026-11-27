import { describe, expect, it } from 'vitest';
import { crashProgress, retryPlan, routePipelineReply, type PipelineRouting } from '../src/lib/pipeline-replies.js';
import { startProgress } from '../src/lib/loading-progress.js';
import type { WorldSummary } from '@fantasy-maps/generator';

const summary = {} as WorldSummary;
const generated = (requestId: number, complete = true) =>
  ({ type: 'generated', requestId, summary, mode: 'generate', complete }) as const;
const replayed = (requestId: number) => ({ type: 'replayed', requestId, mode: 'recomputeClimate' }) as const;
const error = (requestId: number) => ({ type: 'error', requestId, message: 'boom' }) as const;

const routing = (s: Partial<PipelineRouting> = {}): PipelineRouting => ({
  activeRequestId: 8,
  incompleteRequestId: null,
  replayRequestIds: [],
  isGenerating: true,
  ...s,
});

describe('pipeline reply routing', () => {
  it('a reply to a superseded request is ignored', () => {
    const s = routing({ activeRequestId: 8 });
    expect(routePipelineReply(generated(7), s)).toBe('ignore');
    expect(routePipelineReply(replayed(7), s)).toBe('ignore');
    expect(routePipelineReply(error(7), s)).toBe('ignore');
    // Even while a replay is under way, an older request cannot advance it.
    expect(routePipelineReply(generated(7), routing({ replayRequestIds: [9] }))).toBe('ignore');
  });

  it('an intermediate replay step advances to the next replay id', () => {
    const s = routing({ activeRequestId: 8, replayRequestIds: [9, 10] });
    expect(routePipelineReply(replayed(8), s)).toBe('advanceReplay');
    // The base generate of a replay also hands on to the first edit.
    expect(routePipelineReply(generated(8, true), s)).toBe('advanceReplay');
  });

  it('the final step of a run applies its world', () => {
    expect(routePipelineReply(generated(8), routing())).toBe('apply');
    // A deferred-build reply with nothing left to replay has no world to show.
    expect(routePipelineReply(replayed(8), routing())).toBe('ignore');
  });

  it('an error for the running request fails it', () => {
    expect(routePipelineReply(error(8), routing())).toBe('fail');
  });

  it('an error for the incomplete world frees the studio without failing the shown world', () => {
    const s = routing({ activeRequestId: 8, incompleteRequestId: 8, isGenerating: false });
    expect(routePipelineReply(error(8), s)).toBe('failIncomplete');
  });
});

describe('retry', () => {
  it('retry after a failed replay edit replays the recipe', () => {
    const base = { type: 'generate', requestId: 3 } as unknown as Parameters<typeof retryPlan>[1];
    expect(retryPlan(true, base)).toBe('restore');
    expect(retryPlan(true, null)).toBe('restore');
  });

  it('retry after a failed recorded generate generates from the settings', () => {
    const gen = { type: 'generate', requestId: 3 } as unknown as Parameters<typeof retryPlan>[1];
    expect(retryPlan(false, gen)).toBe('generate');
    expect(retryPlan(false, null)).toBe('generate');
  });

  it('retry after a failed recorded edit re-posts that edit', () => {
    const edit = { type: 'rescale', requestId: 4, mapWidthKm: 900 } as unknown as Parameters<typeof retryPlan>[1];
    expect(retryPlan(false, edit)).toEqual({ req: { type: 'rescale', mapWidthKm: 900 } });
  });
});

describe('a worker crash', () => {
  const weights = {} as Parameters<typeof startProgress>[2];
  it('while idle still shows a failed run, so Retry is offered', () => {
    const p = crashProgress(null, 'The world worker crashed: x', () => startProgress(5, 'generate', weights, 0));
    expect(p.error).toBe('The world worker crashed: x');
    expect(p.requestId).toBe(5);
  });

  it('during a run fails that run', () => {
    const running = startProgress(9, 'rescale', weights, 0);
    const p = crashProgress(running, 'gone', () => startProgress(5, 'generate', weights, 0));
    expect(p.error).toBe('gone');
    expect(p.requestId).toBe(9);
    expect(p.mode).toBe('rescale');
  });
});
