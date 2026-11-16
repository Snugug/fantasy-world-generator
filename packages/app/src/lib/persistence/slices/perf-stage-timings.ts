import { defineSlice } from '../registry';

export interface StageTimings {
  /** cell bucket -> stage -> most recent samples in ms (last 5). */
  samples: Record<string, Record<string, number[]>>;
}

export function isStageTimings(v: unknown): v is StageTimings {
  if (typeof v !== 'object' || v === null) return false;
  const s = (v as Record<string, unknown>).samples;
  if (typeof s !== 'object' || s === null) return false;
  return Object.values(s).every(
    (stages) =>
      typeof stages === 'object' &&
      stages !== null &&
      Object.values(stages).every(
        (arr) =>
          Array.isArray(arr) &&
          arr.every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0),
      ),
  );
}

export const perfStageTimingsSlice = defineSlice<StageTimings>({
  key: 'perf.stageTimings',
  version: 1,
  defaults: () => ({ samples: {} }),
  validate: isStageTimings,
});
