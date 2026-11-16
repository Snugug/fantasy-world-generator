import { describe, expect, it } from 'vitest';
import {
  applyProgress,
  cellBucket,
  DEFAULT_STAGE_WEIGHTS_MS,
  failProgress,
  recordTimings,
  startProgress,
  stagesForMode,
  tickProgress,
  weightsFromTimings,
} from '../src/lib/loading-progress';

const GEN = [
  'mesh',
  'topology',
  'climate-hydrology',
  'biomes',
  'settlements-polities',
  'routes-economies',
];
const TAIL = ['tile-pipeline', 'spatial-index', 'first-tiles'];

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
  it('stagesForMode lists stages per mode', () => {
    expect(stagesForMode('generate')).toEqual([...GEN, ...TAIL]);
    expect(stagesForMode('rescale')).toEqual(['remap', ...TAIL]);
    expect(stagesForMode('rotate')).toEqual(['remap', ...TAIL]);
    expect(stagesForMode('recomputeClimate')).toEqual(['climate', ...TAIL]);
  });

  it('percent is monotonic across a full event sequence', () => {
    const seen = run(startProgress(1, 'generate', DEFAULT_STAGE_WEIGHTS_MS, 0));
    for (let i = 1; i < seen.length; i++) {
      expect(seen[i].percent).toBeGreaterThanOrEqual(seen[i - 1].percent);
    }
    expect(seen.at(-1)!.percent).toBeCloseTo(100);
  });

  it('ignores progress for stale requestId', () => {
    const s = startProgress(2, 'generate', DEFAULT_STAGE_WEIGHTS_MS, 0);
    const next = applyProgress(s, { requestId: 1, stage: 'mesh', phase: 'end', elapsedMs: 5 }, 0);
    expect(next).toBe(s);
  });

  it('etaMs null without history, positive and decreasing with history', () => {
    const none = run(startProgress(1, 'generate', DEFAULT_STAGE_WEIGHTS_MS, 0, false));
    expect(none.every((p) => p.etaMs === null)).toBe(true);

    const seen = run(startProgress(1, 'generate', DEFAULT_STAGE_WEIGHTS_MS, 0, true));
    const etas = seen.slice(1, -1).map((p) => p.etaMs as number);
    for (const e of etas) expect(e).toBeGreaterThan(0);
    for (let i = 1; i < etas.length; i++) expect(etas[i]).toBeLessThanOrEqual(etas[i - 1]);
    expect(etas.at(-1)!).toBeLessThan(etas[0]);
  });

  it('weightsFromTimings uses median and fills gaps with defaults', () => {
    const t = { samples: { '32k': { mesh: [100, 300, 200], topology: [10, 20] } } };
    const { weights, hasHistory } = weightsFromTimings(t, '32k');
    expect(hasHistory).toBe(true);
    expect(weights.mesh).toBe(200);
    expect(weights.topology).toBe(15);
    expect(weights.biomes).toBe(DEFAULT_STAGE_WEIGHTS_MS.biomes);
    expect(weightsFromTimings(t, '8k').hasHistory).toBe(false);
  });

  it('recordTimings keeps last 5', () => {
    let t = { samples: {} } as ReturnType<typeof recordTimings>;
    for (let i = 1; i <= 7; i++) t = recordTimings(t, '32k', { mesh: i });
    expect(t.samples['32k'].mesh).toEqual([3, 4, 5, 6, 7]);
  });

  it('failProgress sets error and keeps percent', () => {
    const mid = run(startProgress(1, 'generate', DEFAULT_STAGE_WEIGHTS_MS, 0), 2).at(-1)!;
    const failed = failProgress(mid, 'boom');
    expect(failed.error).toBe('boom');
    expect(failed.percent).toBe(mid.percent);
  });

  it('cellBucket rounds to power-of-two thousands', () => {
    expect(cellBucket(32000)).toBe('32k');
    expect(cellBucket(30000)).toBe('32k');
    expect(cellBucket(8000)).toBe('8k');
    expect(cellBucket(500)).toBe('1k');
  });

  const W = DEFAULT_STAGE_WEIGHTS_MS;
  const ev = (requestId: number, stage: any, phase: 'start' | 'end', elapsedMs = 0) => ({
    requestId,
    stage,
    phase,
    elapsedMs,
  });

  it('tickProgress advances percent within a stage and caps at 0.95 of the stage', () => {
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

  it('tickProgress moves etaMs down between events when history exists', () => {
    let s = startProgress(1, 'generate', W, 0, true);
    s = applyProgress(s, ev(1, 'mesh', 'start'), 1000);
    const later = tickProgress(s, 1000 + W.mesh / 2);
    expect(later.etaMs!).toBeLessThan(s.etaMs!);
  });

  it('tickProgress returns the same object when nothing changes', () => {
    const idle = startProgress(1, 'generate', W, 0, true);
    expect(tickProgress(idle, 500)).toBe(idle);
    const failed = failProgress(applyProgress(idle, ev(1, 'mesh', 'start'), 0), 'x');
    expect(tickProgress(failed, 900)).toBe(failed);
  });

  it('percent never decreases', () => {
    let s = startProgress(1, 'generate', W, 0);
    s = applyProgress(s, ev(1, 'mesh', 'start'), 0);
    const high = tickProgress(s, W.mesh * 10);
    const resent = applyProgress(high, ev(1, 'mesh', 'start'), W.mesh * 10);
    expect(resent.percent).toBeGreaterThanOrEqual(high.percent);
    const back = tickProgress(resent, 0);
    expect(back.percent).toBeGreaterThanOrEqual(high.percent);
  });

  it('zero-weight stages never produce NaN', () => {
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

  it('ETA scales by actual/expected ratio', () => {
    const base = startProgress(1, 'generate', W, 0, true);
    const eta = (factor: number) => {
      let s = applyProgress(base, ev(1, 'mesh', 'start'), 0);
      s = applyProgress(s, ev(1, 'mesh', 'end', W.mesh * factor), 0);
      return s.etaMs!;
    };
    expect(eta(2) / eta(1)).toBeCloseTo(2);
  });
});
