import {
  CLIMATE_BAND_IDS,
  MAX_MAP_WIDTH_KM,
  MIN_MAP_WIDTH_KM,
  isWorldEdits,
  type ClimateBandId,
  type WorldEdit,
} from '@fantasy-maps/core';
import { defineSlice, type SliceDefinition } from '../registry';
import { isWorldSettings, migrateWorldSettings, type WorldSettings } from './world-settings';

/** An in-place edit a v7 recipe recorded, with the payload of its old worker request. Read only to migrate. */
export type V7RecipeEdit =
  | { type: 'recomputeClimate'; climateBand: ClimateBandId; temperatureOffsetC: number }
  | { type: 'rescale'; mapWidthKm: number }
  | { type: 'rotate'; quarterTurnsCw: 1 | 2 | 3 };

/** A v7 recipe: one full generate, then in-place edits in order. */
export interface V7WorldRecipe {
  base: WorldSettings;
  edits: V7RecipeEdit[];
}

/**
 * How the on-screen world is made: the settings it is built with and the hand edits made to it (a
 * canonical list, see `isWorldEdits`). Identical settings and edits make the identical world.
 */
export interface WorldRecipe {
  base: WorldSettings;
  edits: WorldEdit[];
}

/** A v7 recipe with more edits than this was never recorded, so it is not read. */
export const MAX_V7_RECIPE_EDITS = 64;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

export function isV7RecipeEdit(v: unknown): v is V7RecipeEdit {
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

export function isV7WorldRecipe(v: unknown): v is V7WorldRecipe {
  return (
    isObject(v) &&
    isWorldSettings(v.base) &&
    Array.isArray(v.edits) &&
    v.edits.length <= MAX_V7_RECIPE_EDITS &&
    v.edits.every(isV7RecipeEdit)
  );
}

export function isWorldRecipe(v: unknown): v is WorldRecipe {
  return isObject(v) && isWorldSettings(v.base) && isWorldEdits(v.edits);
}

/** The settings a v7 recipe's world was built with: its base after its edits, in order. */
export function settingsAfterV7Edits(recipe: V7WorldRecipe): WorldSettings {
  const s = { ...recipe.base };
  for (const e of recipe.edits) {
    if (e.type === 'recomputeClimate') {
      s.climateBand = e.climateBand;
      s.temperatureOffsetC = e.temperatureOffsetC;
    } else if (e.type === 'rescale') {
      s.mapWidthKm = e.mapWidthKm;
    } else {
      s.rotationQuarterTurns = ((s.rotationQuarterTurns + e.quarterTurnsCw) % 4) as 0 | 1 | 2 | 3;
      s.orientation = s.rotationQuarterTurns % 2 === 1 ? 'portrait' : 'landscape';
      if (!s.landmassLocked && s.landmassOrientation !== s.orientation) {
        s.landmassLocked = true;
      }
    }
  }
  return s;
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
 * v8 (branch): Plate-tectonic continents, Wilson-cycle templates, volcanoes and seismic hazard overlays;
 * also settings-only on the world-saves branch.
 * v9 (main): Merge of Group 1B subdivisions and plate-tectonic continents.
 * v9 (world-saves): Fixed route from settings (base, Width, Latitude/Regime).
 * v10 (main): Group 1C cultures & architecture overhaul (worldTone, architectural spheres, multi-culture shares, substrates & city palimpsests).
 * v11: Merge of Group 1C (`main` v10) with settings-only fixed-route world saves (`world-saves` v9).
 * v12: Agriculture, livestock, orchards, mining, rural/peri-urban industry, land use belts, and craft institutions.
 * v13: Gemstone deposits, mine access routes, olive oil & cider trade goods, single-crop cadastral fields, peri-urban mines/quarries.
 * v14: First-class rural routes, always-visible mines/quarries, mine-adjacent smelters, peri-urban industrial quarters, intramural gardens, full contiguous orchards/vineyards.
 * v15: Systemic label/type audit, ward-aware artisanal quarters & buildings, economy-aligned farmland & trade ranking, proximity-grounded rural siting, and minimum parcel size floors.
 * v16: Expanded urban craft institutions (carpenter, tailor, jeweler, distillery, general-store, glassworks, stonemason), support-building clustering, diamond diversity, unpaved rural lanes, and streamlined rural inspector/legend.
 * v17: Plain-English craft/rural labels, expanded historic gemstones (turquoise, sapphire, opal, aquamarine, carnelian, onyx, peridot, malachite, moonstone, tourmaline), inland mill-granary-bakery placement, craft wares inspector, and full Economy legend.
 * v18: Urban & countryside Paper Mills and plain-English Factory / Printing House / Scribe Hall labels.
 * v19: Plain-English rural site and ward labels (removing archaic Sheepfold, Grange, Croft, Colliery, Fulling, Byre terms).
 * v20: Orientation-aware landmass generation and landmass lock (`landmassLocked`, `landmassOrientation`).
 * v21: Screen-space East/West and North/South flip controls (`flipHorizontal`, `flipVertical`).
 * Stored `null` ("no recipe") always migrates cleanly to `null`; v7..v20 records fold any recorded
 * in-place edits into their final settings (filling `worldTone` / landmass lock / flip fields where absent).
 * Older or corrupt records fail hydrate (`unusableStoredFailsHydrate`), so the boot prompt asks the user.
 * From v21 a record's `edits` are hand edits (`WorldEdit[]`), not the v7 in-place edits read here:
 * the next version bump must carry a v21+ record's `edits` through `isWorldEdits`, not fold them.
 */
export function migrateWorldRecipe(stored: unknown, fromVersion: number): WorldRecipe | null | undefined {
  if (stored === null) return null;
  if (fromVersion < 7 || fromVersion > 20 || !isObject(stored)) return undefined;
  const rawBase = stored.base;
  const settingsVer = fromVersion < 10 ? 3 : fromVersion < 20 ? 5 : 6;
  const base = isWorldSettings(rawBase)
    ? rawBase
    : migrateWorldSettings(rawBase, settingsVer, { preserveMapWidth: true });
  if (!base) return undefined;
  const candidate = { base, edits: stored.edits };
  if (!isV7WorldRecipe(candidate)) return undefined;
  return { base: settingsAfterV7Edits(candidate), edits: [] };
}

export const WORLD_RECIPE_VERSION = 21;

export const worldRecipeSliceDef: SliceDefinition<WorldRecipe | null> = {
  key: 'world.recipe',
  version: WORLD_RECIPE_VERSION,
  defaults: () => null,
  migrate: migrateWorldRecipe,
  validate: (v): v is WorldRecipe | null => v === null || isWorldRecipe(v),
  // A stored recipe that cannot be used must not quietly become a fresh world (owner 2026-11-27).
  unusableStoredFailsHydrate: true,
};

export const worldRecipeSlice = defineSlice(worldRecipeSliceDef);
