import { computeWorldBounds, resolveAspectId, splitEdits, type WorldEdit } from '@fantasy-maps/core';
import { canonicalJson } from '../../worker/world-stages';
import type { WorkerGenerationMode, WorkerRequest } from '../../worker/protocol';
import {
  isV7WorldRecipe,
  isWorldRecipe,
  settingsAfterV7Edits,
  WORLD_RECIPE_VERSION,
  type V7WorldRecipe,
  type WorldRecipe,
} from './slices/world-recipe';
import { worldFingerprint, type WorldSettings } from './slices/world-settings';

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
/** A pipeline request as the store builds it, before it gets a requestId. */
export type PipelineRequestBody = DistributiveOmit<
  Extract<WorkerRequest, { type: WorkerGenerationMode }>,
  'requestId'
>;

/**
 * The pipeline request that builds the world of `s`, shown in progress as `type`. Every type
 * carries the same body: the whole settings and the hand edits, never a change relative to the
 * world shown. With no edits the request has no `edits` field.
 */
export function requestFor(
  type: WorkerGenerationMode,
  s: WorldSettings,
  edits: readonly WorldEdit[] = [],
): PipelineRequestBody {
  const aspectPreset = resolveAspectId(s.formatId, s.orientation);
  return {
    type,
    worldSeed: s.seed,
    params: {
      template: s.template,
      aspectPreset,
      formatId: s.formatId,
      orientation: s.orientation,
      landmassOrientation: s.landmassOrientation,
      rotationQuarterTurns: s.rotationQuarterTurns,
      ...(s.flipHorizontal ? { flipHorizontal: true } : {}),
      ...(s.flipVertical ? { flipVertical: true } : {}),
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
    ...(edits.length > 0 ? { edits: [...edits] } : {}),
  };
}

/** The full generate request for `s` with the hand edits `edits`. */
export function generateRequestFor(s: WorldSettings, edits: readonly WorldEdit[] = []): PipelineRequestBody {
  return requestFor('generate', s, edits);
}

/**
 * The recipe after a request is posted: the settings it builds (`settings`), whatever the request,
 * with the hand edits the recipe had. How the settings were reached is not recorded.
 */
export function recordPipelineRequest(
  recipe: WorldRecipe | null,
  _req: PipelineRequestBody,
  settings: WorldSettings,
): WorldRecipe {
  return { base: structuredClone(settings), edits: structuredClone(recipe?.edits ?? []) };
}

/**
 * What retrying the failed request `last` posts: the same request, not recorded again (it joined
 * the recipe when it was first posted). Null when nothing was posted: retry generates.
 */
export function retryRequest(
  last: Extract<WorkerRequest, { type: WorkerGenerationMode }> | null,
): { req: PipelineRequestBody; record: false } | null {
  if (!last) return null;
  // The key it is kept under is decided again when it is posted (`keptWorldKey`).
  const { requestId: _ignored, cacheKey: _key, ...req } = last;
  return { req, record: false };
}

/**
 * The key the world `req` makes is kept under, or undefined with no recipe. Every request builds
 * its world by one fixed route from its settings, so whatever its label, the world it makes is
 * the world of the recipe's settings. The kept world carries its own finish edits (renames) and is
 * moved to the recipe's when it is opened, so the key leaves them out.
 */
export function keptWorldKey(_req: PipelineRequestBody, recipe: WorldRecipe | null): string | undefined {
  return recipe ? generationKey(recipe) : undefined;
}

/**
 * What decides the generated world of `recipe`: its settings and the edits generation reads
 * (paint), under the recipe version. Renames are applied to the finished world, so two recipes
 * that differ only in renames share it.
 */
export function generationKey(recipe: WorldRecipe): string {
  return canonicalJson([WORLD_RECIPE_VERSION, recipe.base, splitEdits(recipe.edits).generation]);
}

/**
 * The identity of the world of `recipe`: the same settings and edits under the same recipe
 * version, and nothing else, give the same key. It decides whether the world shown is the saved
 * one. Bumping `WORLD_RECIPE_VERSION` changes every key, so no older kept world opens.
 */
export function recipeCacheKey(recipe: WorldRecipe): string {
  return canonicalJson([WORLD_RECIPE_VERSION, recipe.base, recipe.edits]);
}

/**
 * The settings the recipe's world is built with, or null without a usable recipe. A v7 recipe
 * (in-place edits after its generate) gives its base after its edits, in order.
 */
export function builtSettingsOf(recipe: WorldRecipe | V7WorldRecipe | null): WorldSettings | null {
  if (isWorldRecipe(recipe)) return recipe.base;
  return isV7WorldRecipe(recipe) ? settingsAfterV7Edits(recipe) : null;
}

/**
 * The request that takes the world built with `built` to `wanted`, or null when they make the
 * same world. It always builds `wanted`, with the recipe's hand edits `edits`; it is labelled as the width or climate change where only
 * that changed, else as a full generate (a rotation is a generation input, owner 2026-11-27).
 */
export function pendingRequestFor(
  built: WorldSettings,
  wanted: WorldSettings,
  edits: readonly WorldEdit[] = [],
): PipelineRequestBody | null {
  if (worldFingerprint(built) === worldFingerprint(wanted)) return null;
  const changed = (Object.keys(wanted) as (keyof WorldSettings)[]).filter(
    (k) => k !== 'landmassLocked' && JSON.stringify(built[k]) !== JSON.stringify(wanted[k]),
  );
  const only = (...keys: (keyof WorldSettings)[]) => changed.every((k) => keys.includes(k));
  if (only('mapWidthKm')) return requestFor('rescale', wanted, edits);
  if (only('climateBand', 'temperatureOffsetC')) return requestFor('recomputeClimate', wanted, edits);
  return requestFor('generate', wanted, edits);
}
