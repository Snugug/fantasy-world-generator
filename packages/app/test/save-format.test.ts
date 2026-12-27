import { describe, expect, it } from 'vitest';
import {
  buildSave,
  freeSaveId,
  parseSave,
  saveFileName,
  serializeSave,
  worldSlug,
  SAVE_FORMAT_VERSION,
} from '../src/lib/saves/format';
import {
  WORLD_SETTINGS_VERSION,
  worldSettingsSliceDef,
} from '../src/lib/persistence/slices/world-settings';
import { WORLD_RECIPE_VERSION, type WorldRecipe } from '../src/lib/persistence/slices/world-recipe';

const recipe = (): WorldRecipe => ({
  base: worldSettingsSliceDef.defaults(),
  edits: [],
});
const FP = 'fp-1';
const edit = (fn: (o: any) => void): string => {
  const o = JSON.parse(serializeSave(buildSave({ name: 'W', recipe: recipe(), fingerprint: FP })));
  fn(o);
  return JSON.stringify(o);
};

describe('save format', () => {
  it('round-trips a save', () => {
    const save = buildSave({
      name: 'My World',
      recipe: recipe(),
      fingerprint: FP,
      view: { camera: { lon: 1, lat: 2, zoom: 5 } },
      now: new Date('2026-01-02T03:04:05Z'),
    });
    const text = serializeSave(save);
    expect(text.endsWith('\n')).toBe(true);
    expect(save.savedAt).toBe('2026-01-02T03:04:05.000Z');
    expect(save.generator.recipeVersion).toBe(WORLD_RECIPE_VERSION);
    expect(parseSave(text, FP)).toEqual({ ok: true, save, differentGenerator: false, versionNotice: false });
  });

  it('flags a different generator', () => {
    const r = parseSave(serializeSave(buildSave({ name: 'W', recipe: recipe(), fingerprint: FP })), 'other');
    expect(r.ok && r.differentGenerator).toBe(true);
  });

  it('flags an older recipe version as different', () => {
    const r = parseSave(edit((o) => (o.generator.recipeVersion = WORLD_RECIPE_VERSION - 1)), FP);
    expect(r.ok && r.differentGenerator).toBe(true);
  });

  // A save made earlier on this branch recorded in-place edits; it is opened as the settings they led to.
  it('a v7 save with edits loads as its final settings, with the version notice', () => {
    const r = parseSave(
      edit((o) => {
        o.formatVersion = 1;
        o.generator.recipeVersion = 7;
        o.recipe.edits = [
          { type: 'rescale', mapWidthKm: 6000 },
          { type: 'recomputeClimate', climateBand: 'polar', temperatureOffsetC: -4 },
          { type: 'rotate', quarterTurnsCw: 1 },
        ];
      }),
      FP,
    );
    const base = worldSettingsSliceDef.defaults();
    const turns = (base.rotationQuarterTurns + 1) % 4;
    expect(r.ok && r.save.recipe).toEqual({
      base: {
        ...base,
        mapWidthKm: 6000,
        climateBand: 'polar',
        temperatureOffsetC: -4,
        rotationQuarterTurns: turns,
        orientation: turns % 2 === 1 ? 'portrait' : 'landscape',
        landmassLocked: true,
        landmassOrientation: 'landscape',
      },
      edits: [],
    });
    expect(r.ok && r.versionNotice).toBe(true);
  });

  it('rejects a newer save with the newer-version message', () => {
    const msg = 'This world was saved with a newer version of Fantasy Maps.';
    for (const fn of [
      (o: any) => (o.formatVersion = SAVE_FORMAT_VERSION + 1),
      (o: any) => (o.generator.recipeVersion = WORLD_RECIPE_VERSION + 1),
      (o: any) => (o.generator.settingsVersion = WORLD_SETTINGS_VERSION + 1),
    ]) {
      expect(parseSave(edit(fn), FP)).toEqual({ ok: false, message: msg });
    }
  });

  it('migrates an older settings shape', () => {
    const r = parseSave(
      edit((o) => {
        o.generator.settingsVersion = 2;
        delete o.recipe.base.transportTech;
        delete o.recipe.base.landmassLocked;
        delete o.recipe.base.landmassOrientation;
        delete o.recipe.base.flipHorizontal;
        delete o.recipe.base.flipVertical;
      }),
      FP,
    );
    expect(r.ok && r.save.recipe.base.transportTech).toEqual(worldSettingsSliceDef.defaults().transportTech);
    expect(r.ok && r.save.recipe.base.landmassLocked).toBe(false);
    expect(r.ok && r.save.recipe.base.landmassOrientation).toBe('landscape');
  });

  it('migrates v5 portrait and landscape saves cleanly while preserving mapWidthKm', () => {
    const portrait = parseSave(
      edit((o) => {
        o.generator.settingsVersion = 5;
        o.generator.recipeVersion = 19;
        o.recipe.base.orientation = 'portrait';
        o.recipe.base.rotationQuarterTurns = 1;
        o.recipe.base.mapWidthKm = 5400;
        delete o.recipe.base.landmassLocked;
        delete o.recipe.base.landmassOrientation;
        delete o.recipe.base.flipHorizontal;
        delete o.recipe.base.flipVertical;
      }),
      FP,
    );
    expect(portrait.ok).toBe(true);
    if (portrait.ok) {
      expect(portrait.save.recipe.base.landmassLocked).toBe(true);
      expect(portrait.save.recipe.base.landmassOrientation).toBe('landscape');
      expect(portrait.save.recipe.base.flipHorizontal).toBe(false);
      expect(portrait.save.recipe.base.flipVertical).toBe(false);
      expect(portrait.save.recipe.base.mapWidthKm).toBe(5400);
    }

    const landscape = parseSave(
      edit((o) => {
        o.generator.settingsVersion = 5;
        o.generator.recipeVersion = 19;
        o.recipe.base.mapWidthKm = 5400;
        delete o.recipe.base.landmassLocked;
        delete o.recipe.base.landmassOrientation;
        delete o.recipe.base.flipHorizontal;
        delete o.recipe.base.flipVertical;
      }),
      FP,
    );
    expect(landscape.ok).toBe(true);
    if (landscape.ok) {
      expect(landscape.save.recipe.base.landmassLocked).toBe(false);
      expect(landscape.save.recipe.base.landmassOrientation).toBe('landscape');
      expect(landscape.save.recipe.base.flipHorizontal).toBe(false);
      expect(landscape.save.recipe.base.flipVertical).toBe(false);
      expect(landscape.save.recipe.base.mapWidthKm).toBe(5400);
    }
  });

  it('rejects truncated JSON and wrong types without throwing', () => {
    const good = edit(() => {});
    const bad = [
      good.slice(0, good.length / 2),
      '',
      'null',
      '[]',
      '42',
      edit((o) => (o.format = 'other')),
      edit((o) => delete o.format),
      edit((o) => (o.recipe = 'x')),
      edit((o) => (o.recipe.base.seed = 'x')),
      edit((o) => (o.recipe.edits = [{ type: 'bogus' }])),
      edit((o) => (o.recipe.edits = [{ type: 'rescale', mapWidthKm: 6000 }])),
      edit((o) => {
        o.generator.recipeVersion = 7;
        o.recipe.edits = [{ type: 'rescale', mapWidthKm: 'wide' }];
      }),
      edit((o) => (o.name = 5)),
      edit((o) => (o.generator = null)),
      edit((o) => (o.generator.fingerprint = 5)),
    ];
    for (const text of bad) {
      const r = parseSave(text, FP);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.message.length).toBeGreaterThan(0);
    }
  });

  it('rejects a savedAt that is not a date, so the saves list can always show it', () => {
    const r = parseSave(edit((o) => (o.savedAt = 'yesterday')), FP);
    expect(r).toEqual({ ok: false, message: 'This world file is damaged: its save date is invalid.' });
  });

  it('drops an invalid view and keeps the world', () => {
    const r = parseSave(
      edit((o) => (o.view = { camera: { lon: 999, lat: 0, zoom: 5 }, style: { activeStyleId: 'nope' } })),
      FP,
    );
    expect(r.ok && r.save.view).toEqual({});
    const r2 = parseSave(edit((o) => (o.view = 'junk')), FP);
    expect(r2.ok && r2.save.view).toBeUndefined();
  });

  it('saveFileName slugs and falls back', () => {
    expect(saveFileName('My  World! 2')).toBe('my-world-2.fantasymap.json');
    expect(saveFileName('!!!')).toBe('world.fantasymap.json');
    expect(saveFileName('')).toBe('world.fantasymap.json');
  });

  it('a world slug is lowercase ASCII words joined by hyphens', () => {
    expect(worldSlug('Élan Vital')).toBe('elan-vital');
    expect(worldSlug('  The Ærsk Isles — 2nd Age ')).toBe('the-rsk-isles-2nd-age');
    expect(worldSlug('世界')).toBe('world');
    for (const name of ['Ünïcode Ëverywhere!', 'a'.repeat(200), '--x--', 'Q']) {
      expect(worldSlug(name)).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    }
  });

  it('a clash takes the next free suffix; a save keeps its own file', () => {
    expect(freeSaveId('alpha', new Set())).toBe('alpha');
    expect(freeSaveId('alpha', new Set(['alpha']))).toBe('alpha-2');
    expect(freeSaveId('alpha', new Set(['alpha', 'alpha-2', 'alpha-4']))).toBe('alpha-3');
    // A save already at a free spot for its slug stays there.
    expect(freeSaveId('alpha', new Set(['alpha', 'alpha-2']), 'alpha-2')).toBe('alpha-2');
    expect(freeSaveId('alpha', new Set(['alpha']), 'alpha')).toBe('alpha');
    // Renamed: it moves to the new slug's first free spot.
    expect(freeSaveId('beta', new Set(['alpha', 'beta']), 'alpha')).toBe('beta-2');
  });
});
