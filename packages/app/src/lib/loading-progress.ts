import { GENERATION_STAGES } from '@fantasy-maps/generator';
import type { LoadStage, WorkerGenerationMode } from '../worker/protocol';
import type { StageTimings } from './persistence/slices/perf-stage-timings';

export const STAGE_LABELS: Record<LoadStage, string> = {
  mesh: 'Laying the mesh',
  topology: 'Raising terrain',
  'climate-hydrology': 'Running climate & rivers',
  biomes: 'Painting biomes',
  'settlements-polities': 'Founding realms',
  'routes-economies': 'Building roads & trade',
  remap: 'Reshaping the map',
  climate: 'Recomputing climate',
  'tile-pipeline': 'Preparing map tiles',
  'spatial-index': 'Indexing features',
  'first-tiles': 'Drawing the map',
};

const TAIL_STAGES: LoadStage[] = ['tile-pipeline', 'spatial-index', 'first-tiles'];

export function stagesForMode(mode: WorkerGenerationMode): LoadStage[] {
  const head: LoadStage[] =
    mode === 'generate'
      ? [...GENERATION_STAGES]
      : mode === 'recomputeClimate'
        ? ['climate']
        : ['remap'];
  return [...head, ...TAIL_STAGES];
}

// Measured medians (ms) of 5 cold loads of the default 32k-cell world, production build,
// desktop Chrome (docs/perf/2026-11-16-load-audit.md). climate/remap: medians of in-app edits.
// Generator stages (mesh … routes-economies) are those browser medians scaled by the node bench
// ratio after/before Task 12 per stage ("After Task 12" in the audit); app stages are unchanged.
export const DEFAULT_STAGE_WEIGHTS_MS: Record<LoadStage, number> = {
  mesh: 372,
  topology: 338,
  'climate-hydrology': 374,
  biomes: 21,
  'settlements-polities': 132,
  'routes-economies': 3267,
  remap: 54,
  climate: 181,
  'tile-pipeline': 552,
  'spatial-index': 166,
  'first-tiles': 822,
};

// Round to the nearest power-of-two thousand (1k, 2k, 4k, ... 32k, 64k).
export function cellBucket(targetCellCount: number): string {
  const thousands = Math.max(1, targetCellCount / 1000);
  return `${2 ** Math.round(Math.log2(thousands))}k`;
}

export interface ProgressState {
  requestId: number;
  mode: WorkerGenerationMode;
  stages: LoadStage[];
  current: LoadStage | null;
  /** Clock time the current stage started; null when no stage is running. */
  currentStartedAt: number | null;
  done: Set<LoadStage>;
  percent: number;
  etaMs: number | null;
  error: string | null;
  startedAt: number;
  /** Expected duration per stage. */
  weights: Record<LoadStage, number>;
  /** Measured duration of each completed stage. */
  actualMs: Partial<Record<LoadStage, number>>;
  /** Whether weights come from recorded history (ETA is only shown then). */
  hasHistory: boolean;
}

export function startProgress(
  requestId: number,
  mode: WorkerGenerationMode,
  weights: Record<LoadStage, number>,
  now: number,
  hasHistory = false,
): ProgressState {
  return {
    requestId,
    mode,
    stages: stagesForMode(mode),
    current: null,
    currentStartedAt: null,
    done: new Set(),
    percent: 0,
    etaMs: null,
    error: null,
    startedAt: now,
    weights,
    actualMs: {},
    hasHistory,
  };
}

function computeProgress(s: ProgressState, now: number): ProgressState {
  const weightOf = (st: LoadStage) => Math.max(1, s.weights[st]);
  const total = s.stages.reduce((sum, st) => sum + weightOf(st), 0);
  let doneWeight = 0;
  let doneActual = 0;
  for (const st of s.done) {
    doneWeight += weightOf(st);
    doneActual += s.actualMs[st] ?? weightOf(st);
  }
  const currentWeight = s.current ? weightOf(s.current) : 0;
  const elapsedInStage =
    s.current && s.currentStartedAt !== null ? Math.max(0, now - s.currentStartedAt) : 0;
  const currentFraction = s.current ? Math.min(0.95, elapsedInStage / currentWeight) : 0;
  const percent = Math.max(
    s.percent,
    Math.min(100, ((doneWeight + currentWeight * currentFraction) / total) * 100),
  );

  let etaMs: number | null = null;
  if (s.hasHistory) {
    const ratio = doneWeight > 0 ? doneActual / doneWeight : 1;
    const remaining = total - doneWeight - currentWeight * currentFraction;
    etaMs = Math.max(0, remaining * ratio);
  }
  if (percent === s.percent && etaMs === s.etaMs) return s;
  return { ...s, percent, etaMs };
}

export function applyProgress(
  s: ProgressState,
  ev: { requestId: number; stage: LoadStage; phase: 'start' | 'end'; elapsedMs: number },
  now: number,
): ProgressState {
  if (ev.requestId !== s.requestId || !s.stages.includes(ev.stage)) return s;

  const done = new Set(s.done);
  const actualMs = { ...s.actualMs };
  let current: LoadStage | null = null;
  let currentStartedAt: number | null = null;
  if (ev.phase === 'start') {
    current = ev.stage;
    currentStartedAt = now;
  } else {
    done.add(ev.stage);
    actualMs[ev.stage] = ev.elapsedMs;
  }
  return computeProgress({ ...s, current, currentStartedAt, done, actualMs }, now);
}

/** Advance percent/ETA with the clock between worker events. Returns `s` when nothing changes. */
export function tickProgress(s: ProgressState, now: number): ProgressState {
  if (s.error !== null || s.current === null) return s;
  return computeProgress(s, now);
}

export function failProgress(s: ProgressState, message: string): ProgressState {
  return { ...s, error: message, etaMs: null };
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export function weightsFromTimings(
  t: StageTimings,
  bucket: string,
): { weights: Record<LoadStage, number>; hasHistory: boolean } {
  const weights = { ...DEFAULT_STAGE_WEIGHTS_MS };
  const stages = t.samples[bucket] ?? {};
  let hasHistory = false;
  for (const stage of Object.keys(weights) as LoadStage[]) {
    const samples = stages[stage];
    if (samples && samples.length > 0) {
      weights[stage] = Math.max(1, median(samples));
      hasHistory = true;
    }
  }
  return { weights, hasHistory };
}

export function recordTimings(
  t: StageTimings,
  bucket: string,
  durations: Partial<Record<LoadStage, number>>,
): StageTimings {
  const stages = { ...(t.samples[bucket] ?? {}) };
  for (const [stage, ms] of Object.entries(durations)) {
    if (ms === undefined) continue;
    stages[stage] = [...(stages[stage] ?? []), ms].slice(-5);
  }
  return { samples: { ...t.samples, [bucket]: stages } };
}
