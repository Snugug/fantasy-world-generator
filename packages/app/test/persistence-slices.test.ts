import { describe, expect, it } from 'vitest';
import { CLEAN_ATLAS_STYLE } from '@fantasy-maps/renderer';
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
  ATLAS_TABS,
  type WorldSettings,
} from '../src/lib/persistence/slices/index';
import { DEFAULT_TRAVEL_SPEEDS_KMH } from '../src/lib/studioHelpers';
import { MemoryBackend, SliceRegistry } from '../src/lib/persistence/index';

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
  ],
);

describe('world.settings extras', () => {
  it('accepts a consistent portrait rotation', () => {
    expect(
      isWorldSettings({ ...worldSettingsSlice.value, orientation: 'portrait', rotationQuarterTurns: 1 }),
    ).toBe(true);
  });
  it('has the store defaults', () => {
    expect(worldSettingsSlice.value).toMatchObject({
      seed: 2026,
      template: 'continents',
      formatId: '16:9',
      orientation: 'landscape',
      rotationQuarterTurns: 0,
      climateBand: 'temperate',
      temperatureOffsetC: 0,
      polityCount: 8,
      settlementCount: 'auto',
    });
  });
  it('accepts auto or a positive integer settlement count', () => {
    expect(isWorldSettings({ ...worldSettingsSlice.value, settlementCount: 'auto' })).toBe(true);
    expect(isWorldSettings({ ...worldSettingsSlice.value, settlementCount: 120 })).toBe(true);
  });
  const allTech = { rail: true, airship: true, teleportation: true, railTunnels: true, railMaturity: 0.5 };
  const withoutTech = (): Record<string, unknown> => {
    const { transportTech: _omit, ...rest } = worldSettingsSlice.value;
    return rest;
  };
  it('migrates v1 settings to auto settlements and default transport tech, stripping legacy seedLocked', async () => {
    const backend = new MemoryBackend();
    const v1Base = { ...withoutTech(), seed: 77, polityCount: 5, settlementCount: 80 };
    backend.records.set('world.settings', {
      version: 1,
      savedAt: 1,
      value: { ...v1Base, seedLocked: true },
    });
    const reg = new SliceRegistry(backend);
    const slice = reg.define(worldSettingsSliceDef);
    await reg.hydrate();
    expect(slice.value).toEqual({ ...v1Base, settlementCount: 'auto', transportTech: allTech });
    expect('seedLocked' in slice.value).toBe(false);
  });
  it('migrates v2 settings to default transport tech, stripping legacy seedLocked', async () => {
    const backend = new MemoryBackend();
    const v2Base = { ...withoutTech(), seed: 91, polityCount: 4, settlementCount: 120 };
    backend.records.set('world.settings', {
      version: 2,
      savedAt: 1,
      value: { ...v2Base, seedLocked: true },
    });
    const reg = new SliceRegistry(backend);
    const slice = reg.define(worldSettingsSliceDef);
    await reg.hydrate();
    expect(worldSettingsSliceDef.version).toBe(3);
    expect(slice.value).toEqual({ ...v2Base, transportTech: allTech });
    expect('seedLocked' in slice.value).toBe(false);
  });
  it('defaults transport tech to all enabled', () => {
    expect(worldSettingsSlice.value.transportTech).toEqual(allTech);
  });
  it('drops an invalid v1 record to defaults', async () => {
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

describe('worldFingerprint', () => {
  const base: WorldSettings = worldSettingsSlice.value;
  const changes: Record<string, Partial<WorldSettings>> = {
    seed: { seed: 1 },
    template: { template: 'archipelago' },
    formatId: { formatId: '4:3' },
    rotationQuarterTurns: { rotationQuarterTurns: 2 },
    mapWidthKm: { mapWidthKm: base.mapWidthKm + 1 },
    climateBand: { climateBand: 'arctic' },
    temperatureOffsetC: { temperatureOffsetC: 3 },
    targetCellCount: { targetCellCount: 5000 },
    polityCount: { polityCount: 3 },
    settlementCount: { settlementCount: 5 },
    transportTech: { transportTech: { ...base.transportTech, rail: !base.transportTech.rail } },
  };
  it.each(Object.entries(changes))('differs when %s changes', (_k, patch) => {
    expect(worldFingerprint({ ...base, ...patch })).not.toBe(worldFingerprint(base));
  });
  it('ignores orientation', () => {
    expect(worldFingerprint({ ...base, orientation: 'portrait' })).toBe(worldFingerprint(base));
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
  it('accepts atlasExpanded true/false/null', () => {
    for (const atlasExpanded of [true, false, null]) {
      expect(isUiPanels({ ...uiPanelsSlice.value, atlasExpanded })).toBe(true);
    }
  });
  it('defaults to the geography tab and accepts every atlas tab', () => {
    expect(uiPanelsSlice.value.atlasTab).toBe('geography');
    expect(ATLAS_TABS).toEqual(['geography', 'realms', 'units']);
    for (const atlasTab of ATLAS_TABS) {
      expect(isUiPanels({ ...uiPanelsSlice.value, atlasTab })).toBe(true);
    }
  });
  it('migrates a v1 record to the geography tab, keeping everything else', async () => {
    const backend = new MemoryBackend();
    const v1 = { atlasExpanded: false, layersExpanded: true, biomeGuideOpen: false, templatePickerOpen: false };
    backend.records.set('ui.panels', { version: 1, savedAt: 1, value: v1 });
    const reg = new SliceRegistry(backend);
    const slice = reg.define(uiPanelsSliceDef);
    await reg.hydrate();
    expect(uiPanelsSliceDef.version).toBe(2);
    expect(slice.value).toEqual({ ...v1, atlasTab: 'geography' });
  });
});

table('ui.travelSpeeds', isTravelSpeeds, () => uiTravelSpeedsSlice.value, [
  ['sea zero', { sea: 0 }],
  ['rail too fast', { rail: 5000 }],
  ['airship NaN', { airship: Number.NaN }],
  ['missing trail', { trail: undefined }],
]);

describe('ui.travelSpeeds extras', () => {
  it('defaults to the default travel speeds', () => {
    expect(uiTravelSpeedsSlice.value).toEqual(DEFAULT_TRAVEL_SPEEDS_KMH);
  });
});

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

describe('applyStyleOverrides', () => {
  const layerA = CLEAN_ATLAS_STYLE.layers[0];
  const layerB = CLEAN_ATLAS_STYLE.layers[1];

  it('applies known ids and prunes unknown ones', () => {
    const { style, pruned } = applyStyleOverrides(CLEAN_ATLAS_STYLE, {
      [layerA.id]: !layerA.visible,
      'no-such-layer': false,
    });
    expect(style.layers.find((l) => l.id === layerA.id)?.visible).toBe(!layerA.visible);
    expect(style.layers.find((l) => l.id === layerB.id)?.visible).toBe(layerB.visible);
    expect(pruned).toEqual({ [layerA.id]: !layerA.visible });
  });

  it('does not mutate the input style or overrides', () => {
    const before = structuredClone(CLEAN_ATLAS_STYLE);
    const overrides = { [layerA.id]: !layerA.visible, ghost: true };
    const overridesBefore = { ...overrides };
    const { style } = applyStyleOverrides(CLEAN_ATLAS_STYLE, overrides);
    expect(CLEAN_ATLAS_STYLE).toEqual(before);
    expect(overrides).toEqual(overridesBefore);
    expect(style).not.toBe(CLEAN_ATLAS_STYLE);
  });

  it('returns an unchanged clone for undefined overrides', () => {
    const { style, pruned } = applyStyleOverrides(CLEAN_ATLAS_STYLE, undefined);
    expect(style).toEqual(CLEAN_ATLAS_STYLE);
    expect(style).not.toBe(CLEAN_ATLAS_STYLE);
    expect(pruned).toEqual({});
  });
});
