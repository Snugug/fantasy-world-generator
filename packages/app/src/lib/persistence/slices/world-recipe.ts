import {
  CLIMATE_BAND_IDS,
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
 * v3: generator output changed again (Wave 2A traffic-driven roads and trade economy). As with v2, an
 * older recipe cannot replay to the world it recorded, so it has no migration and hydrates to `null`.
 * v4: generator output changed again (Wave 2A road rework: whole-link upgrades, graded road cost,
 * paving from the seats, post roads). Same handling as v2 and v3.
 */
export const worldRecipeSliceDef: SliceDefinition<WorldRecipe | null> = {
  key: 'world.recipe',
  version: 4,
  defaults: () => null,
  validate: (v): v is WorldRecipe | null => v === null || isWorldRecipe(v),
};

export const worldRecipeSlice = defineSlice(worldRecipeSliceDef);
