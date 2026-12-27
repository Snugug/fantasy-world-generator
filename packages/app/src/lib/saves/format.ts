import { isWorldEdits, MAX_MERCATOR_LAT, type WorldEdit } from '@fantasy-maps/core';
import pkg from '../../../package.json';
import {
  isV7WorldRecipe,
  settingsAfterV7Edits,
  WORLD_RECIPE_VERSION,
  type WorldRecipe,
} from '../persistence/slices/world-recipe';
import {
  isWorldSettings,
  migrateWorldSettings,
  WORLD_SETTINGS_VERSION,
  type WorldSettings,
} from '../persistence/slices/world-settings';
import { isViewStyle, type ViewStyle } from '../persistence/slices/view-style';
import { hasPaint, packEdits, unpackEdits } from './packed-edits';

export const SAVE_FORMAT = 'fantasy-maps-world';
/**
 * The newest file version read. 2: a recipe's `edits` are hand edits (`WorldEdit[]`); in a version
 * 1 file the list is always empty. 3: biome paint is packed (`packed-edits`). A save is written as
 * version 3 only when it holds paint, so a save without it still opens in a build that reads 2.
 */
export const SAVE_FORMAT_VERSION = 3;
const PACKED_PAINT_VERSION = 3;
const versionFor = (edits: readonly WorldEdit[]): 2 | 3 => (hasPaint(edits) ? PACKED_PAINT_VERSION : 2);

export const NEWER_SAVE_MESSAGE = 'This world was saved with a newer version of Fantasy Maps.';

export interface WorldSave {
  format: typeof SAVE_FORMAT;
  formatVersion: 1 | 2 | 3;
  name: string;
  savedAt: string;
  generator: { fingerprint: string; appVersion: string; recipeVersion: number; settingsVersion: number };
  recipe: WorldRecipe;
  view?: { camera?: { lon: number; lat: number; zoom: number }; style?: ViewStyle };
}

export type ParseResult =
  | {
      ok: true;
      save: WorldSave;
      differentGenerator: boolean;
      /** The save recorded in-place edits (recipe v7), now folded into its settings. */
      versionNotice: boolean;
    }
  | { ok: false; message: string };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const inRange = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
const isVersion = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 1;

export function buildSave(input: {
  name: string;
  recipe: WorldRecipe;
  fingerprint: string;
  view?: WorldSave['view'];
  now?: Date;
}): WorldSave {
  const save: WorldSave = {
    format: SAVE_FORMAT,
    formatVersion: versionFor(input.recipe.edits),
    name: input.name,
    savedAt: (input.now ?? new Date()).toISOString(),
    generator: {
      fingerprint: input.fingerprint,
      appVersion: pkg.version,
      recipeVersion: WORLD_RECIPE_VERSION,
      settingsVersion: WORLD_SETTINGS_VERSION,
    },
    recipe: input.recipe,
  };
  if (input.view) save.view = input.view;
  return save;
}

export function serializeSave(save: WorldSave): string {
  const edits = save.recipe.edits;
  const file = { ...save, formatVersion: versionFor(edits), recipe: { base: save.recipe.base, edits: packEdits(edits) } };
  return JSON.stringify(file, null, 2) + '\n';
}

function parseView(v: unknown): WorldSave['view'] | undefined {
  if (!isObject(v)) return undefined;
  const view: NonNullable<WorldSave['view']> = {};
  const c = v.camera;
  if (
    isObject(c) &&
    inRange(c.lon, -180, 180) &&
    inRange(c.lat, -MAX_MERCATOR_LAT, MAX_MERCATOR_LAT) &&
    inRange(c.zoom, 1, 20)
  ) {
    view.camera = { lon: c.lon, lat: c.lat, zoom: c.zoom };
  }
  if (isViewStyle(v.style)) view.style = v.style;
  return view;
}

type ParsedHeader =
  | {
      ok: true;
      name: string;
      savedAt: string;
      generator: WorldSave['generator'];
      formatVersion: number;
      raw: Record<string, unknown>;
    }
  | { ok: false; message: string };

function parseSaveHeader(text: string): ParsedHeader {
  const fail = (message: string): ParsedHeader => ({ ok: false, message });
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return fail('This file is not a Fantasy Maps world: it is not valid JSON.');
  }
  if (!isObject(raw) || raw.format !== SAVE_FORMAT) {
    return fail('This file is not a Fantasy Maps world.');
  }
  if (!isVersion(raw.formatVersion)) return fail('This world file is damaged: its format version is missing.');
  if (raw.formatVersion > SAVE_FORMAT_VERSION) return fail(NEWER_SAVE_MESSAGE);

  const gen = raw.generator;
  if (
    !isObject(gen) ||
    typeof gen.fingerprint !== 'string' ||
    typeof gen.appVersion !== 'string' ||
    !isVersion(gen.recipeVersion) ||
    !isVersion(gen.settingsVersion)
  ) {
    return fail('This world file is damaged: its generator details are missing or invalid.');
  }
  if (gen.recipeVersion > WORLD_RECIPE_VERSION || gen.settingsVersion > WORLD_SETTINGS_VERSION) {
    return fail(NEWER_SAVE_MESSAGE);
  }
  if (typeof raw.name !== 'string' || typeof raw.savedAt !== 'string') {
    return fail('This world file is damaged: its name or date is missing.');
  }
  if (Number.isNaN(Date.parse(raw.savedAt))) {
    return fail('This world file is damaged: its save date is invalid.');
  }
  return {
    ok: true,
    name: raw.name,
    savedAt: raw.savedAt,
    generator: {
      fingerprint: gen.fingerprint,
      appVersion: gen.appVersion,
      recipeVersion: gen.recipeVersion,
      settingsVersion: gen.settingsVersion,
    },
    formatVersion: raw.formatVersion,
    raw,
  };
}

function parseSaveRecipe(
  rawRecipe: unknown,
  generator: WorldSave['generator'],
  formatVersion: number,
): { ok: true; base: WorldSettings; edits: WorldEdit[]; versionNotice: boolean } | { ok: false; message: string } {
  const fail = (message: string) => ({ ok: false as const, message });
  if (!isObject(rawRecipe) || !Array.isArray(rawRecipe.edits)) {
    return fail('This world file is damaged: its world recipe is missing or invalid.');
  }
  const DAMAGED_EDITS = 'This world file is damaged: its edit history is invalid or uses an edit this version does not know.';
  const rawEdits = formatVersion >= PACKED_PAINT_VERSION ? unpackEdits(rawRecipe.edits) : rawRecipe.edits;
  if (!rawEdits) return fail(DAMAGED_EDITS);
  let base: WorldSettings | undefined;
  try {
    base =
      generator.settingsVersion < WORLD_SETTINGS_VERSION
        ? migrateWorldSettings(rawRecipe.base, generator.settingsVersion, { preserveMapWidth: true })
        : isWorldSettings(rawRecipe.base)
          ? rawRecipe.base
          : undefined;
  } catch {
    base = undefined;
  }
  if (!base) return fail('This world file is damaged: its world settings are invalid.');
  // Before v8 a recipe recorded in-place edits after its generate: the world is the settings they led to.
  const recorded = { base, edits: rawEdits };
  // A version 2 file's edits are hand edits whatever generator wrote it; they are guarded by the
  // names and land they were made for, so a file from an older generator keeps them.
  const handEdits = formatVersion >= 2;
  const legacy = !handEdits && generator.recipeVersion < WORLD_RECIPE_VERSION;
  const valid = handEdits ? isWorldEdits(rawEdits) : legacy ? isV7WorldRecipe(recorded) : rawEdits.length === 0;
  if (!valid) {
    return fail(DAMAGED_EDITS);
  }
  if (legacy && isV7WorldRecipe(recorded)) base = settingsAfterV7Edits(recorded);
  const edits = handEdits && isWorldEdits(rawEdits) ? rawEdits : [];
  const older = generator.recipeVersion < WORLD_RECIPE_VERSION;
  return { ok: true, base, edits, versionNotice: older && rawEdits.length > 0 };
}

/** Never throws: any unreadable or invalid file becomes `{ ok: false }` with a plain message. */
export function parseSave(text: string, runningFingerprint: string): ParseResult {
  const header = parseSaveHeader(text);
  if (!header.ok) return header;

  const recipe = parseSaveRecipe(header.raw.recipe, header.generator, header.formatVersion);
  if (!recipe.ok) return recipe;

  const save: WorldSave = {
    format: SAVE_FORMAT,
    formatVersion: versionFor(recipe.edits),
    name: header.name,
    savedAt: header.savedAt,
    generator: header.generator,
    recipe: { base: recipe.base, edits: recipe.edits },
  };
  const view = parseView(header.raw.view);
  if (view) save.view = view;
  return {
    ok: true,
    save,
    differentGenerator:
      header.generator.fingerprint !== runningFingerprint ||
      header.generator.recipeVersion < WORLD_RECIPE_VERSION,
    versionNotice: recipe.versionNotice,
  };
}

/** The longest slug a save's file is named with. */
const MAX_SLUG = 64;

/**
 * A world's name as a file name: lowercase ASCII letters and digits joined by single hyphens
 * (accents dropped, so "Élan Vital" is `elan-vital`); `world` when nothing is left.
 */
export function worldSlug(name: string): string {
  const slug = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, MAX_SLUG)
    .replace(/^-+|-+$/g, '');
  return slug || 'world';
}

/** The file a world named `name` downloads as. */
export function saveFileName(name: string): string {
  return `${worldSlug(name)}.fantasymap.json`;
}

/**
 * The id (file name stem) for a save whose slug is `slug`: the slug, or the first of `slug-2`,
 * `slug-3`, … not `taken` by another save. A save already at that place (`own`) keeps it.
 */
export function freeSaveId(slug: string, taken: ReadonlySet<string>, own?: string): string {
  for (let n = 1; ; n++) {
    const id = n === 1 ? slug : `${slug}-${n}`;
    if (id === own || !taken.has(id)) return id;
  }
}

/** A uuid, as `crypto.randomUUID()` makes them: the form a save's identity takes. */
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * The identity a save file carries in its `uuid` field: given to it when it is first stored and
 * kept through every overwrite, rename and move, so a save is told apart from another that later
 * takes its file. Null when the file has none (or the text is not JSON).
 */
export function saveIdentity(text: string): string | null {
  try {
    const raw: unknown = JSON.parse(text);
    const uuid = isObject(raw) ? raw.uuid : undefined;
    return typeof uuid === 'string' && UUID_PATTERN.test(uuid) ? uuid : null;
  } catch {
    return null;
  }
}

/**
 * The save `text` with its identity set to `uuid` (or removed, for null); every other field is
 * kept as it is, in its order. A file written by `serializeSave` comes back byte for byte once
 * the identity it was given is removed again.
 */
export function withSaveIdentity(text: string, uuid: string | null): string {
  const raw = JSON.parse(text) as Record<string, unknown>;
  if (uuid === null) delete raw.uuid;
  else raw.uuid = uuid;
  return JSON.stringify(raw, null, 2) + '\n';
}
