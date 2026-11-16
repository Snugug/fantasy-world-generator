import { describe, expect, it } from 'vitest';
import {
  applyProgress,
  cellBucket,
  DEFAULT_STAGE_WEIGHTS_MS,
  failProgress,
  recordTimings,
  startProgress,
  stagesForMode,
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
});
