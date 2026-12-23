import { describe, expect, it } from 'vitest';
import {
  applyProgress,
  cellBucket,
  DEFAULT_STAGE_WEIGHTS_MS,
  failProgress,
  markMadeBefore,
  recordTimings,
  startProgress,
  tickProgress,
  weightsFromTimings,
} from '../src/lib/loading-progress';

// Session persistence design, section 5.5: the bar never goes backwards; each stage is weighted
// by its median time from earlier runs; an estimate is shown only when there is such history.

function run(s: ReturnType<typeof startProgress>, upTo = Infinity) {
  const seen = [s];
  let cur = s;
  for (const stage of cur.stages.slice(0, upTo)) {
    cur = applyProgress(cur, { requestId: cur.requestId, stage, phase: 'start', elapsedMs: 0 }, 0);
    seen.push(cur);
    cur = applyProgress(
      cur,
      { requestId: cur.requestId, stage, phase: 'end', elapsedMs: DEFAULT_STAGE_WEIGHTS_MS[stage] },
      0,
    );
    seen.push(cur);
  }
  return seen;
}

describe('loading-progress', () => {
  it('the bar never goes down across a whole run, and ends at 100%', () => {
    const seen = run(startProgress(1, 'generate', DEFAULT_STAGE_WEIGHTS_MS, 0));
    for (let i = 1; i < seen.length; i++) {
      expect(seen[i]!.percent).toBeGreaterThanOrEqual(seen[i - 1]!.percent);
    }
    expect(seen.at(-1)!.percent).toBeCloseTo(100);
  });

  it('progress reported for an older request does not move the bar', () => {
    const s = startProgress(2, 'generate', DEFAULT_STAGE_WEIGHTS_MS, 0);
    const next = applyProgress(s, { requestId: 1, stage: 'mesh', phase: 'end', elapsedMs: 5 }, 0);
    expect(next).toBe(s);
  });

  it('there is no time estimate without earlier runs; with them it is positive and only shrinks', () => {
    const none = run(startProgress(1, 'generate', DEFAULT_STAGE_WEIGHTS_MS, 0, false));
    expect(none.every((p) => p.etaMs === null)).toBe(true);

    const seen = run(startProgress(1, 'generate', DEFAULT_STAGE_WEIGHTS_MS, 0, true));
    const etas = seen.slice(1, -1).map((p) => p.etaMs as number);
    for (const e of etas) expect(e).toBeGreaterThan(0);
    for (let i = 1; i < etas.length; i++) expect(etas[i]!).toBeLessThanOrEqual(etas[i - 1]!);
    expect(etas.at(-1)!).toBeLessThan(etas[0]!);
  });

  it('a stage is weighted by the median of its earlier times; a stage never timed keeps its default', () => {
    const t = { samples: { '32k': { mesh: [100, 300, 200], topology: [10, 20] } } };
    const { weights, hasHistory } = weightsFromTimings(t, '32k');
    expect(hasHistory).toBe(true);
    expect(weights.mesh).toBe(200);
    expect(weights.topology).toBe(15);
    expect(weights.biomes).toBe(DEFAULT_STAGE_WEIGHTS_MS.biomes);
    expect(weightsFromTimings(t, '8k').hasHistory).toBe(false);
  });

  it('only the last five times of a stage are kept', () => {
    let t = { samples: {} } as ReturnType<typeof recordTimings>;
    for (let i = 1; i <= 7; i++) t = recordTimings(t, '32k', { mesh: i });
    expect(t.samples['32k']!.mesh).toEqual([3, 4, 5, 6, 7]);
  });

  it('a failure shows its message and leaves the bar where it was', () => {
    const mid = run(startProgress(1, 'generate', DEFAULT_STAGE_WEIGHTS_MS, 0), 2).at(-1)!;
    const failed = failProgress(mid, 'boom');
    expect(failed.error).toBe('boom');
    expect(failed.percent).toBe(mid.percent);
  });

  it('timings are grouped by cell count rounded to the nearest power-of-two thousand', () => {
    expect(cellBucket(32000)).toBe('32k');
    expect(cellBucket(30000)).toBe('32k');
    expect(cellBucket(8000)).toBe('8k');
    expect(cellBucket(500)).toBe('1k');
  });

  const W = DEFAULT_STAGE_WEIGHTS_MS;
  type Stage = ReturnType<typeof startProgress>['stages'][number];
  const ev = (requestId: number, stage: Stage, phase: 'start' | 'end', elapsedMs = 0) => ({
    requestId,
    stage,
    phase,
    elapsedMs,
  });

  it('within a stage the bar creeps forward with the clock, but stops at 95% of that stage until it ends', () => {
    let s = startProgress(1, 'generate', W, 0);
    s = applyProgress(s, ev(1, 'mesh', 'start'), 1000);
    const base = s.percent;
    const half = tickProgress(s, 1000 + W.mesh / 2);
    const capped = tickProgress(s, 1000 + W.mesh * 10);
    const total = s.stages.reduce((a, st) => a + W[st], 0);
    expect(half.percent).toBeGreaterThan(base);
    expect(half.percent).toBeLessThan(capped.percent);
    expect(capped.percent).toBeCloseTo(((W.mesh * 0.95) / total) * 100);
  });

  it('the time estimate counts down between stage events', () => {
    let s = startProgress(1, 'generate', W, 0, true);
    s = applyProgress(s, ev(1, 'mesh', 'start'), 1000);
    const later = tickProgress(s, 1000 + W.mesh / 2);
    expect(later.etaMs!).toBeLessThan(s.etaMs!);
  });

  it('a clock tick with no stage running, or after a failure, changes nothing', () => {
    const idle = startProgress(1, 'generate', W, 0, true);
    expect(tickProgress(idle, 500)).toBe(idle);
    const failed = failProgress(applyProgress(idle, ev(1, 'mesh', 'start'), 0), 'x');
    expect(tickProgress(failed, 900)).toBe(failed);
  });

  it('a repeated start event or a clock that runs backwards does not move the bar back', () => {
    let s = startProgress(1, 'generate', W, 0);
    s = applyProgress(s, ev(1, 'mesh', 'start'), 0);
    const high = tickProgress(s, W.mesh * 10);
    const resent = applyProgress(high, ev(1, 'mesh', 'start'), W.mesh * 10);
    expect(resent.percent).toBeGreaterThanOrEqual(high.percent);
    const back = tickProgress(resent, 0);
    expect(back.percent).toBeGreaterThanOrEqual(high.percent);
  });

  it('stages that took no time at all still give a finite bar and estimate', () => {
    const t = { samples: { '32k': { mesh: [0, 0, 0], topology: [0] } } };
    const { weights } = weightsFromTimings(t, '32k');
    let s = startProgress(1, 'generate', weights, 0, true);
    s = applyProgress(s, ev(1, 'mesh', 'start'), 0);
    s = tickProgress(s, 50);
    expect(Number.isFinite(s.percent)).toBe(true);
    s = applyProgress(s, ev(1, 'mesh', 'end', 0), 60);
    s = applyProgress(s, ev(1, 'topology', 'start'), 60);
    s = tickProgress(s, 100);
    expect(Number.isFinite(s.percent)).toBe(true);
    expect(Number.isFinite(s.etaMs!)).toBe(true);
    const zeros = Object.fromEntries(Object.keys(W).map((k) => [k, 0])) as typeof W;
    const z = tickProgress(
      applyProgress(startProgress(1, 'generate', zeros, 0, true), ev(1, 'mesh', 'start'), 0),
      10,
    );
    expect(Number.isFinite(z.percent)).toBe(true);
  });

  it('a first stage that took twice as long as expected doubles the time estimate', () => {
    const base = startProgress(1, 'generate', W, 0, true);
    const eta = (factor: number) => {
      let s = applyProgress(base, ev(1, 'mesh', 'start'), 0);
      s = applyProgress(s, ev(1, 'mesh', 'end', W.mesh * factor), 0);
      return s.etaMs!;
    };
    expect(eta(2) / eta(1)).toBeCloseTo(2);
  });

  it('the time estimate ticks down at 1:1 wall-clock speed even when prior stages ran slower or faster than median', () => {
    for (const factor of [0.5, 2.0]) {
      let s = startProgress(1, 'generate', W, 0, true);
      s = applyProgress(s, ev(1, 'mesh', 'start'), 0);
      s = applyProgress(s, ev(1, 'mesh', 'end', W.mesh * factor), W.mesh * factor);
      const t0 = 1000;
      s = applyProgress(s, ev(1, 'routes-economies', 'start'), t0);
      const dt = 500;
      const later = tickProgress(s, t0 + dt);
      expect(s.etaMs! - later.etaMs!).toBeCloseTo(dt, 4);
    }
  });

  // Owner, 2026-11-25: on the loading screen of a world opened from the kept worlds, "the things
  // that are already done should have green checkboxes".
  it('opening a kept world shows every stage that makes the world as done, and none of the stages that draw it', () => {
    const s = markMadeBefore(startProgress(1, 'generate', W, 0, true), 1, 0);
    for (const stage of ['mesh', 'topology', 'climate-hydrology', 'biomes', 'settlements-polities', 'routes-economies'] as const) {
      expect(s.done.has(stage), stage).toBe(true);
    }
    for (const stage of ['tile-pipeline', 'first-tiles'] as const) expect(s.done.has(stage), stage).toBe(false);
    // Nothing was measured, so nothing reaches the timing history.
    expect(s.actualMs).toEqual({});
  });

  it('a kept-world notice for another request changes nothing', () => {
    const s = startProgress(2, 'generate', W, 0, true);
    expect(markMadeBefore(s, 1, 0)).toBe(s);
  });
});
