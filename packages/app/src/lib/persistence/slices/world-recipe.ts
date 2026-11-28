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
 * v3 on main: base gained transportTech; generator output unchanged, so v2 recipes migrated.
 * v3 and v4 on the Wave 2A branch: generator output changed (traffic-driven roads and trade economy,
 * then the road rework). Both lines of v3 exist in stored data and mean different things.
 * v5: the merge of the two. Base has transportTech and generator output changed (Wave 2A roads and
 * rail), so no older recipe can replay to the world it recorded: none migrates, all hydrate to `null`.
 * v6: Wave 2B religions, multi-faith settlement shares, faith-tagged institutions and pilgrimage.
 * v7: Group 1A first-class languages, sociolinguistic roles, official/co-official faiths, and spoken language shares.
 * v8 (main): Group 1B nested provinces & municipalities subdivisions and overlays.
 * v8 (branch): Plate-tectonic continents, Wilson-cycle templates, volcanoes and seismic hazard overlays.
 * v9: Merge of Group 1B subdivisions and plate-tectonic continents; older recipes hydrate to `null`.
 * v10: Group 1C cultures & architecture overhaul (worldTone, architectural spheres, multi-culture shares, substrates & city palimpsests).
 */
export function migrateWorldRecipe(_stored: unknown, _fromVersion: number): WorldRecipe | null | undefined {
  return undefined;
}

export const worldRecipeSliceDef: SliceDefinition<WorldRecipe | null> = {
  key: 'world.recipe',
  version: 10,
  defaults: () => null,
  migrate: migrateWorldRecipe,
  validate: (v): v is WorldRecipe | null => v === null || isWorldRecipe(v),
};

export const worldRecipeSlice = defineSlice(worldRecipeSliceDef);
