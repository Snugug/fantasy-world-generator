// Per-stage generation timings for a default (32k-cell) world.
// Run: pnpm vitest bench --run packages/generator/test/bench
// Not part of `pnpm test` (which only includes *.test.ts).
import { bench, describe } from 'vitest';
import {
  GENERATION_STAGES,
  generateWorld,
  type GenerationStage,
} from '../../src/index.js';

const RUNS = 5;
const samples = new Map<GenerationStage | 'total', number[]>();

function record(key: GenerationStage | 'total', ms: number): void {
  const list = samples.get(key) ?? [];
  list.push(ms);
  samples.set(key, list);
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function printSummary(): void {
  const rows = [...GENERATION_STAGES, 'total' as const].map((stage) => {
    // tinybench calls fn once extra (async probe) before the measured loop; keep the measured RUNS.
    const values = (samples.get(stage) ?? []).slice(-RUNS);
    return {
      stage,
      runs: values.length,
      medianMs: Math.round(median(values)),
      minMs: Math.round(Math.min(...values)),
      maxMs: Math.round(Math.max(...values)),
    };
  });
  console.table(rows);
}

describe('generateWorld stage timings', () => {
  bench(
    'generateWorld({ worldSeed: 2026 })',
    () => {
      const starts = new Map<GenerationStage, number>();
      const t0 = performance.now();
      generateWorld(
        { worldSeed: 2026 },
        {
          onProgress: (e) => {
            if (e.phase === 'start') starts.set(e.stage, performance.now());
            else record(e.stage, performance.now() - starts.get(e.stage)!);
          },
        },
      );
      record('total', performance.now() - t0);
    },
    {
      iterations: RUNS,
      time: 0,
      warmupIterations: 0,
      warmupTime: 0,
      // Only the measured phase counts: drop any warmup samples, report after the run.
      setup: (_task, mode) => {
        if (mode === 'run') samples.clear();
      },
      teardown: (_task, mode) => {
        if (mode === 'run') printSummary();
      },
    },
  );
});
