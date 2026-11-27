import { computeWorldBounds, resolveAspectId } from '@fantasy-maps/core';
import type { WorkerGenerationMode, WorkerRequest } from '../../worker/protocol';
import {
  isWorldRecipe,
  MAX_RECIPE_EDITS,
  type RecipeEdit,
  type WorldRecipe,
} from './slices/world-recipe';
import { worldFingerprint, type WorldSettings } from './slices/world-settings';

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
/** A pipeline request as the store builds it, before it gets a requestId. */
export type PipelineRequestBody = DistributiveOmit<
  Extract<WorkerRequest, { type: WorkerGenerationMode }>,
  'requestId'
>;
type GenerateRequest = Extract<PipelineRequestBody, { type: 'generate' }>;

/** The full generate request for `s`. */
export function generateRequestFor(s: WorldSettings): GenerateRequest {
  const aspectPreset = resolveAspectId(s.formatId, s.orientation);
  return {
    type: 'generate',
    worldSeed: s.seed,
    params: {
      template: s.template,
      aspectPreset,
      formatId: s.formatId,
      orientation: s.orientation,
      rotationQuarterTurns: s.rotationQuarterTurns,
      mapWidthKm: s.mapWidthKm,
      climateBand: s.climateBand,
      temperatureOffsetC: s.temperatureOffsetC,
      bounds: computeWorldBounds({
        aspect: aspectPreset,
        mapWidthKm: s.mapWidthKm,
        climateBand: s.climateBand,
      }),
      targetCellCount: s.targetCellCount,
      polityCount: s.polityCount,
      settlementCount: s.settlementCount,
      transportTech: { ...s.transportTech },
      worldTone: s.worldTone,
    },
  };
}

function toEdit(req: Exclude<PipelineRequestBody, { type: 'generate' }>): RecipeEdit {
  switch (req.type) {
    case 'recomputeClimate':
      return {
        type: 'recomputeClimate',
        climateBand: req.climateBand,
        temperatureOffsetC: req.temperatureOffsetC,
      };
    case 'rescale':
      return { type: 'rescale', mapWidthKm: req.mapWidthKm };
    case 'rotate':
      return { type: 'rotate', quarterTurnsCw: req.quarterTurnsCw ?? 1 };
  }
}

/**
 * The recipe after `req` is posted. A generate starts a new recipe from `settings`
 * (the settings it was built from). Edits are appended unmerged: the generator's
 * in-place edits are not bit-exact when combined (e.g. rotate 1 + rotate 1 differs
 * from rotate 2), so merging would restore a different world. Past
 * MAX_RECIPE_EDITS, or with no known base, there is no recipe.
 */
export function recordPipelineRequest(
  recipe: WorldRecipe | null,
  req: PipelineRequestBody,
  settings: WorldSettings,
): WorldRecipe | null {
  if (req.type === 'generate') return { base: structuredClone(settings), edits: [] };
  if (!recipe || recipe.edits.length >= MAX_RECIPE_EDITS) return null;
  return { base: recipe.base, edits: [...recipe.edits, toEdit(req)] };
}

/**
 * What retrying the failed request `last` posts. A failed edit is reposted as is and
 * not recorded again: it joined the recipe when it was first posted. Null means retry
 * with a full generate (nothing to retry, a failed generate, or a rotate, which is
 * relative and so is retried as a generate with the target settings).
 */
export function retryRequest(
  last: Extract<WorkerRequest, { type: WorkerGenerationMode }> | null,
): { req: PipelineRequestBody; record: false } | null {
  if (!last || last.type === 'generate' || last.type === 'rotate') return null;
  const { requestId: _ignored, ...req } = last;
  return { req, record: false };
}

/**
 * The key the finished world of `recipe` is kept under (with the generator's fingerprint, added by
 * the worker): the same base and the same edits in the same order, and nothing else, give the same key.
 */
export function recipeCacheKey(recipe: WorldRecipe): string {
  return JSON.stringify([recipe.base, recipe.edits]);
}

/** The settings the world has after applying `edits` to `base`. */
function settingsAfter(base: WorldSettings, edits: readonly RecipeEdit[]): WorldSettings {
  const s = { ...base };
  for (const e of edits) {
    if (e.type === 'recomputeClimate') {
      s.climateBand = e.climateBand;
      s.temperatureOffsetC = e.temperatureOffsetC;
    } else if (e.type === 'rescale') {
      s.mapWidthKm = e.mapWidthKm;
    } else {
      s.rotationQuarterTurns = ((s.rotationQuarterTurns + e.quarterTurnsCw) % 4) as 0 | 1 | 2 | 3;
      s.orientation = s.rotationQuarterTurns % 2 === 1 ? 'portrait' : 'landscape';
    }
  }
  return s;
}

/** The settings the saved world was built with (its base after its edits), or null without a usable recipe. */
export function builtSettingsOf(recipe: WorldRecipe | null): WorldSettings | null {
  return isWorldRecipe(recipe) ? settingsAfter(recipe.base, recipe.edits) : null;
}

/**
 * The one request that takes the world built with `built` to `wanted`, or null when they make the
 * same world. Where only the width, only the climate or only the rotation changed it is that
 * in-place edit; anything else is a full generate from `wanted`.
 */
export function pendingRequestFor(built: WorldSettings, wanted: WorldSettings): PipelineRequestBody | null {
  if (worldFingerprint(built) === worldFingerprint(wanted)) return null;
  const changed = (Object.keys(wanted) as (keyof WorldSettings)[]).filter(
    (k) => JSON.stringify(built[k]) !== JSON.stringify(wanted[k]),
  );
  const only = (...keys: (keyof WorldSettings)[]) => changed.every((k) => keys.includes(k));
  if (only('mapWidthKm')) return { type: 'rescale', mapWidthKm: wanted.mapWidthKm };
  if (only('climateBand', 'temperatureOffsetC')) {
    return { type: 'recomputeClimate', climateBand: wanted.climateBand, temperatureOffsetC: wanted.temperatureOffsetC };
  }
  if (only('rotationQuarterTurns', 'orientation')) {
    const turns = (wanted.rotationQuarterTurns - built.rotationQuarterTurns + 4) % 4;
    if (turns !== 0) return { type: 'rotate', quarterTurnsCw: turns as 1 | 2 | 3 };
  }
  return generateRequestFor(wanted);
}
