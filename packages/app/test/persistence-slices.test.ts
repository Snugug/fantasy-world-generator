import { describe, expect, it } from 'vitest';
import { CLEAN_ATLAS_STYLE } from '../src/lib/map-style/index.js';
import {
  isStageTimings,
  isUiPanels,
  isUiUnits,
  isViewCamera,
  isViewStyle,
  isWorldSettings,
  isTravelSpeeds,
  applyStyleOverrides,
  perfStageTimingsSlice,
  uiPanelsSlice,
  uiPanelsSliceDef,
  uiTravelSpeedsSlice,
  uiUnitsSlice,
  viewCameraSlice,
  viewStyleSlice,
  worldFingerprint,
  worldSettingsSlice,
  worldSettingsSliceDef,
  worldNameSliceDef,
  ATLAS_TABS,
  type WorldSettings,
} from '../src/lib/persistence/slices/index';
import { MemoryBackend, SliceRegistry } from '../src/lib/persistence/index';

// Session persistence design, section 5.2: a stored record that is corrupt or out of range is
// rejected, so the app falls back to defaults instead of breaking. Atlas tabs design: the
// migrations for world.settings (v1, v2 -> v3) and ui.panels (v1 -> v2).
type Case = [name: string, patch: Record<string, unknown>];

function table(
  label: string,
  validate: (v: unknown) => boolean,
  defaults: () => object,
  cases: Case[],
) {
  describe(label, () => {
    it('accepts defaults', () => {
      expect(validate(defaults())).toBe(true);
    });
    it('rejects non-objects', () => {
      expect(validate(null)).toBe(false);
      expect(validate('x')).toBe(false);
      expect(validate(undefined)).toBe(false);
    });
    it.each(cases)('rejects %s', (_name, patch) => {
      expect(validate({ ...defaults(), ...patch })).toBe(false);
    });
  });
}

table(
  'world.settings',
  isWorldSettings,
  () => worldSettingsSlice.value,
  [
    ['seed negative', { seed: -1 }],
    ['seed above uint32', { seed: 0x1_0000_0000 }],
    ['seed fractional', { seed: 1.5 }],
    ['unknown template', { template: 'nope' }],
    ['unknown format', { formatId: '7:3' }],
    ['unknown orientation', { orientation: 'diagonal' }],
    ['rotation out of range', { rotationQuarterTurns: 4 }],
    ['orientation inconsistent with rotation', { orientation: 'portrait', rotationQuarterTurns: 0 }],
    ['landmassLocked non-boolean', { landmassLocked: 'yes' }],
    ['unknown landmassOrientation', { landmassOrientation: 'diagonal' }],
    [
      'unlocked portrait with landscape landmassOrientation',
      { landmassLocked: false, orientation: 'portrait', rotationQuarterTurns: 1, landmassOrientation: 'landscape' },
    ],
    [
      'unlocked landscape with portrait landmassOrientation',
      { landmassLocked: false, orientation: 'landscape', rotationQuarterTurns: 0, landmassOrientation: 'portrait' },
    ],
    ['flipHorizontal non-boolean', { flipHorizontal: 1 }],
    ['flipVertical non-boolean', { flipVertical: 'yes' }],
    ['width below min', { mapWidthKm: 1 }],
    ['width above max', { mapWidthKm: 1e9 }],
    ['width NaN', { mapWidthKm: NaN }],
    ['unknown climate', { climateBand: 'swamp' }],
    ['temp offset below -20', { temperatureOffsetC: -21 }],
    ['temp offset above 20', { temperatureOffsetC: 21 }],
    ['temp offset NaN', { temperatureOffsetC: NaN }],
    ['cells below 1000', { targetCellCount: 999 }],
    ['cells above 200000', { targetCellCount: 200_001 }],
    ['cells fractional', { targetCellCount: 1500.5 }],
    ['polityCount zero', { polityCount: 0 }],
    ['polityCount fractional', { polityCount: 2.5 }],
    ['settlementCount zero', { settlementCount: 0 }],
    ['settlementCount fractional', { settlementCount: 2.5 }],
    ['settlementCount unknown string', { settlementCount: 'many' }],
    ['transportTech missing', { transportTech: undefined }],
    ['transportTech non-boolean', { transportTech: { rail: 1, airship: true, teleportation: true } }],
    ['unknown worldTone', { worldTone: 'grimdark' }],
  ],
);

describe('world.settings extras', () => {
  it('uses settings version 7', () => {
    expect(worldSettingsSliceDef.version).toBe(7);
  });
  it('accepts a consistent unlocked portrait rotation', () => {
    expect(
      isWorldSettings({
        ...worldSettingsSlice.value,
        orientation: 'portrait',
        rotationQuarterTurns: 1,
        landmassLocked: false,
        landmassOrientation: 'portrait',
      }),
    ).toBe(true);
  });
  it('accepts a locked portrait rotation with landscape landmassOrientation', () => {
    expect(
      isWorldSettings({
        ...worldSettingsSlice.value,
        orientation: 'portrait',
        rotationQuarterTurns: 1,
        landmassLocked: true,
        landmassOrientation: 'landscape',
      }),
    ).toBe(true);
  });
  it('accepts auto or a positive integer settlement count', () => {
    expect(isWorldSettings({ ...worldSettingsSlice.value, settlementCount: 'auto' })).toBe(true);
    expect(isWorldSettings({ ...worldSettingsSlice.value, settlementCount: 120 })).toBe(true);
  });
  const allTech = { rail: true, airship: true, teleportation: true, railTunnels: true, railMaturity: 0.5 };
  const withoutFlips = (): Record<string, unknown> => {
    const { flipHorizontal: _fh, flipVertical: _fv, ...rest } = worldSettingsSlice.value;
    return rest;
  };
  const withoutLandmassLock = (): Record<string, unknown> => {
    const { landmassLocked: _omitLocked, landmassOrientation: _omitOri, ...rest } = withoutFlips();
    return rest;
  };
  const withoutTechAndTone = (): Record<string, unknown> => {
    const { transportTech: _omitTech, worldTone: _omitTone, ...rest } = withoutLandmassLock();
    return rest;
  };
  const withoutTone = (): Record<string, unknown> => {
    const { worldTone: _omitTone, ...rest } = withoutLandmassLock();
    return rest;
  };
  it('v1 settings keep every field but switch to auto settlements, gain all transport technology and default tone, and lose the old seed lock', async () => {
    const backend = new MemoryBackend();
    const v1Base = { ...withoutTechAndTone(), seed: 77, polityCount: 5, settlementCount: 80 };
    backend.records.set('world.settings', {
      version: 1,
      savedAt: 1,
      value: { ...v1Base, seedLocked: true },
    });
    const reg = new SliceRegistry(backend);
    const slice = reg.define(worldSettingsSliceDef);
    await reg.hydrate();
    expect(slice.value).toEqual({
      ...v1Base,
      settlementCount: 'auto',
      transportTech: allTech,
      worldTone: 'high-fantasy',
      landmassLocked: false,
      landmassOrientation: 'landscape',
      flipHorizontal: false,
      flipVertical: false,
    });
  });
  it('v2 settings keep every field, gain all transport technology and default tone, and lose the old seed lock', async () => {
    const backend = new MemoryBackend();
    const v2Base = { ...withoutTechAndTone(), seed: 91, polityCount: 4, settlementCount: 120 };
    backend.records.set('world.settings', {
      version: 2,
      savedAt: 1,
      value: { ...v2Base, seedLocked: true },
    });
    const reg = new SliceRegistry(backend);
    const slice = reg.define(worldSettingsSliceDef);
    await reg.hydrate();
    expect(slice.value).toEqual({
      ...v2Base,
      transportTech: allTech,
      worldTone: 'high-fantasy',
      landmassLocked: false,
      landmassOrientation: 'landscape',
      flipHorizontal: false,
      flipVertical: false,
    });
  });
  it('v3 settings preserve stored transportTech and gain default worldTone', async () => {
    const backend = new MemoryBackend();
    const customTech = { rail: false, airship: true, teleportation: false, railTunnels: false, railMaturity: 0.2 };
    const v3Base = { ...withoutTone(), seed: 103, transportTech: customTech };
    backend.records.set('world.settings', {
      version: 3,
      savedAt: 1,
      value: v3Base,
    });
    const reg = new SliceRegistry(backend);
    const slice = reg.define(worldSettingsSliceDef);
    await reg.hydrate();
    expect(slice.value).toEqual({
      ...v3Base,
      worldTone: 'high-fantasy',
      landmassLocked: false,
      landmassOrientation: 'landscape',
      flipHorizontal: false,
      flipVertical: false,
    });
  });
  it('v4 settings snap mapWidthKm to the automatic width for their template', async () => {
    const backend = new MemoryBackend();
    const v4Base = { ...withoutLandmassLock(), template: 'pangea' as const, mapWidthKm: 3200 };
    backend.records.set('world.settings', {
      version: 4,
      savedAt: 1,
      value: v4Base,
    });
    const reg = new SliceRegistry(backend);
    const slice = reg.define(worldSettingsSliceDef);
    await reg.hydrate();
    expect(slice.value).toEqual({
      ...v4Base,
      mapWidthKm: 9600,
      landmassLocked: false,
      landmassOrientation: 'landscape',
      flipHorizontal: false,
      flipVertical: false,
    });
  });
  it('v5 landscape settings migrate to unlocked landscape landmass and preserve mapWidthKm', async () => {
    const backend = new MemoryBackend();
    const v5Base = { ...withoutLandmassLock(), mapWidthKm: 6000, orientation: 'landscape', rotationQuarterTurns: 0 };
    backend.records.set('world.settings', {
      version: 5,
      savedAt: 1,
      value: v5Base,
    });
    const reg = new SliceRegistry(backend);
    const slice = reg.define(worldSettingsSliceDef);
    await reg.hydrate();
    expect(slice.value).toEqual({
      ...v5Base,
      landmassLocked: false,
      landmassOrientation: 'landscape',
      flipHorizontal: false,
      flipVertical: false,
    });
  });
  it('v5 portrait settings migrate to locked landscape landmass to preserve legacy rotated landmass', async () => {
    const backend = new MemoryBackend();
    const v5Base = { ...withoutLandmassLock(), mapWidthKm: 5400, orientation: 'portrait', rotationQuarterTurns: 1 };
    backend.records.set('world.settings', {
      version: 5,
      savedAt: 1,
      value: v5Base,
    });
    const reg = new SliceRegistry(backend);
    const slice = reg.define(worldSettingsSliceDef);
    await reg.hydrate();
    expect(slice.value).toEqual({
      ...v5Base,
      landmassLocked: true,
      landmassOrientation: 'landscape',
      flipHorizontal: false,
      flipVertical: false,
    });
  });
  it('v6 settings migrate to v7 with unflipped axes and preserve mapWidthKm', async () => {
    const backend = new MemoryBackend();
    const v6Base = { ...withoutFlips(), mapWidthKm: 6400 };
    backend.records.set('world.settings', {
      version: 6,
      savedAt: 1,
      value: v6Base,
    });
    const reg = new SliceRegistry(backend);
    const slice = reg.define(worldSettingsSliceDef);
    await reg.hydrate();
    expect(slice.value).toEqual({
      ...v6Base,
      flipHorizontal: false,
      flipVertical: false,
    });
  });
  it('v1 settings that are out of range are dropped, leaving the defaults', async () => {
    const backend = new MemoryBackend();
    backend.records.set('world.settings', {
      version: 1,
      savedAt: 1,
      value: { ...worldSettingsSlice.value, seed: -1, settlementCount: 80 },
    });
    const reg = new SliceRegistry(backend);
    const slice = reg.define(worldSettingsSliceDef);
    await reg.hydrate();
    expect(slice.value).toEqual(worldSettingsSliceDef.defaults());
  });
});

// Session persistence design, camera rule: the fingerprint tells which world a saved camera is for.
describe('world fingerprint', () => {
  const base: WorldSettings = worldSettingsSlice.value;
  const changes: Record<string, Partial<WorldSettings>> = {
    seed: { seed: 1 },
    template: { template: 'archipelago' },
    formatId: { formatId: '4:3' },
    rotationQuarterTurns: { rotationQuarterTurns: 2 },
    landmassOrientation: { landmassOrientation: 'portrait' },
    flipHorizontal: { flipHorizontal: true },
    flipVertical: { flipVertical: true },
    mapWidthKm: { mapWidthKm: base.mapWidthKm + 1 },
    climateBand: { climateBand: 'polar' },
    temperatureOffsetC: { temperatureOffsetC: 3 },
    targetCellCount: { targetCellCount: 5000 },
    polityCount: { polityCount: 3 },
    settlementCount: { settlementCount: 5 },
    transportTech: { transportTech: { ...base.transportTech, rail: !base.transportTech.rail } },
    worldTone: { worldTone: 'historical' },
  };
  it.each(Object.entries(changes))('differs when %s changes', (_k, patch) => {
    expect(worldFingerprint({ ...base, ...patch })).not.toBe(worldFingerprint(base));
  });
  it('ignores orientation and landmassLocked when landmassOrientation is unchanged', () => {
    expect(worldFingerprint({ ...base, orientation: 'portrait' })).toBe(worldFingerprint(base));
    expect(worldFingerprint({ ...base, landmassLocked: true })).toBe(worldFingerprint(base));
  });
});

table(
  'view.camera',
  isViewCamera,
  () => viewCameraSlice.value,
  [
    ['lon below -180', { lon: -181 }],
    ['lon above 180', { lon: 181 }],
    ['lat above max mercator', { lat: 89 }],
    ['lat below min mercator', { lat: -89 }],
    ['zoom below 1', { zoom: 0.5 }],
    ['zoom above 20', { zoom: 21 }],
    ['zoom NaN', { zoom: NaN }],
    ['fingerprint non-string', { worldFingerprint: 3 }],
  ],
);

table(
  'view.style',
  isViewStyle,
  () => viewStyleSlice.value,
  [
    ['unknown style id', { activeStyleId: 'nope' }],
    ['visibility not an object', { layerVisibility: 'x' }],
    ['visibility per-style not an object', { layerVisibility: { a: 1 } }],
    ['visibility non-boolean', { layerVisibility: { a: { b: 'yes' } } }],
  ],
);

table(
  'ui.panels',
  isUiPanels,
  () => uiPanelsSlice.value,
  [
    ['atlasExpanded string', { atlasExpanded: 'yes' }],
    ['layersExpanded non-boolean', { layersExpanded: 0 }],
    ['biomeGuideOpen non-boolean', { biomeGuideOpen: null }],
    ['templatePickerOpen non-boolean', { templatePickerOpen: 'x' }],
    ['unknown atlasTab', { atlasTab: 'politics' }],
  ],
);

describe('ui.panels extras', () => {
  // null means "not chosen yet: follow the screen size".
  it.each([true, false, null])('accepts the atlas panel state %s', (atlasExpanded) => {
    expect(isUiPanels({ ...uiPanelsSlice.value, atlasExpanded })).toBe(true);
  });
  it.each(ATLAS_TABS)('accepts the %s tab as the open atlas tab', (atlasTab) => {
    expect(isUiPanels({ ...uiPanelsSlice.value, atlasTab })).toBe(true);
  });
  it('a v1 record opens on the geography tab and keeps everything else', async () => {
    const backend = new MemoryBackend();
    const v1 = { atlasExpanded: false, layersExpanded: true, biomeGuideOpen: false, templatePickerOpen: false };
    backend.records.set('ui.panels', { version: 1, savedAt: 1, value: v1 });
    const reg = new SliceRegistry(backend);
    const slice = reg.define(uiPanelsSliceDef);
    await reg.hydrate();
    expect(slice.value).toEqual({ ...v1, atlasTab: 'geography' });
  });
});

table('ui.travelSpeeds', isTravelSpeeds, () => uiTravelSpeedsSlice.value, [
  ['sea zero', { sea: 0 }],
  ['rail too fast', { rail: 5000 }],
  ['airship NaN', { airship: Number.NaN }],
  ['missing trail', { trail: undefined }],
]);

table(
  'ui.units',
  isUiUnits,
  () => uiUnitsSlice.value,
  [
    ['unknown distance unit', { distanceUnit: 'furlong' }],
    ['unknown temp unit', { tempUnit: 'kelvin' }],
  ],
);

table(
  'perf.stageTimings',
  isStageTimings,
  () => perfStageTimingsSlice.value,
  [
    ['samples missing', { samples: undefined }],
    ['stage map not an object', { samples: { '32000': 5 } }],
    ['samples not arrays', { samples: { '32000': { terrain: 5 } } }],
    ['non-numeric sample', { samples: { '32000': { terrain: ['a'] } } }],
    ['negative sample', { samples: { '32000': { terrain: [-1] } } }],
  ],
);

describe('perf.stageTimings extras', () => {
  it('accepts populated samples', () => {
    expect(isStageTimings({ samples: { '32000': { terrain: [1, 2.5] } } })).toBe(true);
  });
});

// Session persistence design, view.style: saved layer switches for layers a style no longer has
// are dropped on load.
describe('saved layer switches applied to a style', () => {
  const layerA = CLEAN_ATLAS_STYLE.layers[0]!;
  const layerB = CLEAN_ATLAS_STYLE.layers[1]!;

  it('a saved switch for a layer the style has is applied; one for a layer it lacks is dropped', () => {
    const { style, pruned } = applyStyleOverrides(CLEAN_ATLAS_STYLE, {
      [layerA.id]: !layerA.visible,
      'no-such-layer': false,
    });
    expect(style.layers.find((l) => l.id === layerA.id)?.visible).toBe(!layerA.visible);
    expect(style.layers.find((l) => l.id === layerB.id)?.visible).toBe(layerB.visible);
    expect(pruned).toEqual({ [layerA.id]: !layerA.visible });
  });

  it('neither the built-in style nor the saved switches are changed', () => {
    const before = structuredClone(CLEAN_ATLAS_STYLE);
    const overrides = { [layerA.id]: !layerA.visible, ghost: true };
    const overridesBefore = { ...overrides };
    const { style } = applyStyleOverrides(CLEAN_ATLAS_STYLE, overrides);
    expect(CLEAN_ATLAS_STYLE).toEqual(before);
    expect(overrides).toEqual(overridesBefore);
    expect(style).not.toBe(CLEAN_ATLAS_STYLE);
  });

  it('with nothing saved the result is an unchanged copy of the style', () => {
    const { style, pruned } = applyStyleOverrides(CLEAN_ATLAS_STYLE, undefined);
    expect(style).toEqual(CLEAN_ATLAS_STYLE);
    expect(style).not.toBe(CLEAN_ATLAS_STYLE);
    expect(pruned).toEqual({});
  });
});

// The world's name (the Atlas title) is part of the session: it survives a reload.
describe('world.name', () => {
  it('a stored name, and a name cleared on purpose, come back after a reload', async () => {
    const backend = new MemoryBackend();
    const first = new SliceRegistry(backend);
    const name = first.define(worldNameSliceDef);
    await first.hydrate();
    // Never stored: null, told apart from a cleared name.
    expect(name.value).toBeNull();
    for (const value of [{ name: 'Élan Vital' }, { name: null }]) {
      name.set(value);
      await name.flush();
      const next = new SliceRegistry(backend);
      const restored = next.define(worldNameSliceDef);
      await next.hydrate();
      expect(restored.value).toEqual(value);
    }
  });

  it.each([
    [''],
    ['x'],
    [{ name: '' }],
    [{ name: '   ' }],
    [{ name: 5 }],
    [{}],
    [{ name: 'x'.repeat(121) }],
  ])('rejects %j', (v) => {
    expect(worldNameSliceDef.validate!(v)).toBe(false);
  });
});
