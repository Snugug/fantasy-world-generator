import {
  CLIMATE_BAND_IDS,
  DEFAULT_TRANSPORT_TECH,
  MAX_MAP_WIDTH_KM,
  MIN_MAP_WIDTH_KM,
  type ClimateBandId,
} from '@fantasy-maps/core';
import { defineSlice, type SliceDefinition } from '../registry';
import { isWorldSettings, type WorldSettings } from './world-settings';

/** An in-place edit, with the same payload as its worker request. */
export type RecipeEdit =
  | { type: 'recomputeClimate'; climateBand: ClimateBandId; temperatureOffsetC: number }
  | { type: 'rescale'; mapWidthKm: number }
  | { type: 'rotate'; quarterTurnsCw: 1 | 2 | 3 };

/** How the on-screen world was made: one full generate, then in-place edits in order. */
export interface WorldRecipe {
  /** Settings of the last full generate. */
  base: WorldSettings;
  edits: RecipeEdit[];
}

/** Longer edit histories are dropped; restore then regenerates from world.settings. */
export const MAX_RECIPE_EDITS = 64;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

export function isRecipeEdit(v: unknown): v is RecipeEdit {
  if (!isObject(v)) return false;
  switch (v.type) {
    case 'recomputeClimate':
      return (
        (CLIMATE_BAND_IDS as readonly unknown[]).includes(v.climateBand) &&
        typeof v.temperatureOffsetC === 'number' &&
        Number.isFinite(v.temperatureOffsetC) &&
        v.temperatureOffsetC >= -20 &&
        v.temperatureOffsetC <= 20
      );
    case 'rescale':
      return (
        typeof v.mapWidthKm === 'number' &&
        Number.isFinite(v.mapWidthKm) &&
        v.mapWidthKm >= MIN_MAP_WIDTH_KM &&
        v.mapWidthKm <= MAX_MAP_WIDTH_KM
      );
    case 'rotate':
      return v.quarterTurnsCw === 1 || v.quarterTurnsCw === 2 || v.quarterTurnsCw === 3;
    default:
      return false;
  }
}

export function isWorldRecipe(v: unknown): v is WorldRecipe {
  return (
    isObject(v) &&
    isWorldSettings(v.base) &&
    Array.isArray(v.edits) &&
    v.edits.length <= MAX_RECIPE_EDITS &&
    v.edits.every(isRecipeEdit)
  );
}

/**
 * `null` means "no recipe": restore regenerates from world.settings.
 * v2: generator output changed (Wave 1) and settlementCount gained 'auto'. A v1 recipe can no longer
 * replay to the world it recorded, so it has no migration and hydrates to `null`.
 * v3: base gained transportTech; generator output unchanged, so v2 recipes migrate (their base gains
 * the default transportTech).
 */
export function migrateWorldRecipe(stored: unknown, fromVersion: number): WorldRecipe | null | undefined {
  if (fromVersion !== 2) return undefined;
  if (stored === null) return null;
  if (!isObject(stored) || !isObject(stored.base)) return undefined;
  const { seedLocked: _omitSeedLocked, ...baseRest } = stored.base;
  const next = { ...stored, base: { ...baseRest, transportTech: { ...DEFAULT_TRANSPORT_TECH } } };
  return isWorldRecipe(next) ? next : undefined;
}

export const worldRecipeSliceDef: SliceDefinition<WorldRecipe | null> = {
  key: 'world.recipe',
  version: 3,
  defaults: () => null,
  migrate: migrateWorldRecipe,
  validate: (v): v is WorldRecipe | null => v === null || isWorldRecipe(v),
};

export const worldRecipeSlice = defineSlice(worldRecipeSliceDef);
