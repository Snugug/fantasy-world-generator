import { describe, expect, it } from 'vitest';
import type { WorldMeta } from '@fantasy-maps/core';
import { renderedWorldFingerprint, resolveInitialCamera } from '../src/lib/persistence/camera-restore';
import {
  worldFingerprint,
  worldSettingsSlice,
  type ViewCamera,
  type WorldSettings,
} from '../src/lib/persistence/slices/index';

const settings = (): WorldSettings => worldSettingsSlice.value;

// Session persistence design, camera rule: a saved camera is restored only for the world it was
// saved for; for any other world the view fits the world bounds (null here).
describe('restoring the saved camera', () => {
  it('restores the saved camera when the fingerprint matches the world settings', () => {
    const s = settings();
    const saved: ViewCamera = { lon: 12.5, lat: -8, zoom: 7.25, worldFingerprint: worldFingerprint(s) };
    expect(resolveInitialCamera(saved, s)).toEqual({ lon: 12.5, lat: -8, zoom: 7.25 });
  });

  it('a camera saved for a different world is not restored', () => {
    const s = settings();
    const saved: ViewCamera = {
      lon: 12.5,
      lat: -8,
      zoom: 7.25,
      worldFingerprint: worldFingerprint({ ...s, seed: s.seed + 1 }),
    };
    expect(resolveInitialCamera(saved, s)).toBeNull();
  });

  it('with no camera saved yet, none is restored', () => {
    const saved: ViewCamera = { lon: 0, lat: 41, zoom: 5, worldFingerprint: '' };
    expect(resolveInitialCamera(saved, settings())).toBeNull();
  });
});

describe('which world a camera is saved for', () => {
  const bounds = { minLon: -10, maxLon: 10, minLat: 30, maxLat: 50 };
  const meta = (s: WorldSettings): WorldMeta => ({
    worldSeed: s.seed,
    generatorVersion: 'test',
    planetRadiusMeters: 6_371_000,
    bounds,
    params: {
      template: s.template,
      formatId: s.formatId,
      orientation: s.orientation,
      landmassOrientation: s.landmassOrientation,
      rotationQuarterTurns: s.rotationQuarterTurns,
      flipHorizontal: s.flipHorizontal,
      flipVertical: s.flipVertical,
      mapWidthKm: s.mapWidthKm,
      climateBand: s.climateBand,
      temperatureOffsetC: s.temperatureOffsetC,
      targetCellCount: s.targetCellCount,
      polityCount: s.polityCount,
      settlementCount: s.settlementCount,
      transportTech: { ...s.transportTech },
      worldTone: s.worldTone,
      bounds,
      seaLevelOffsetMeters: 0,
      rainfallMultiplier: 1,
    },
  });

  it('fingerprints the world that was generated, not newer store settings', () => {
    const generated = settings();
    const storeNow: WorldSettings = {
      ...generated,
      climateBand: 'subantarctic',
      seed: 99,
      transportTech: { ...generated.transportTech, airship: !generated.transportTech.airship },
      worldTone: 'historical',
    };
    expect(renderedWorldFingerprint(meta(generated), storeNow)).toBe(worldFingerprint(generated));
    expect(renderedWorldFingerprint(meta({ ...generated, worldTone: 'low-fantasy' }), generated)).not.toBe(
      worldFingerprint(generated),
    );
  });

  it('matches the store fingerprint when the store describes the rendered world', () => {
    const s: WorldSettings = {
      ...settings(),
      climateBand: 'polar',
      rotationQuarterTurns: 1,
      orientation: 'portrait',
      landmassLocked: false,
      landmassOrientation: 'portrait',
    };
    expect(renderedWorldFingerprint(meta(s), s)).toBe(worldFingerprint(s));
    const lockedLandscape: WorldSettings = {
      ...s,
      landmassLocked: true,
      landmassOrientation: 'landscape',
    };
    expect(renderedWorldFingerprint(meta(lockedLandscape), s)).toBe(worldFingerprint(lockedLandscape));
    expect(renderedWorldFingerprint(meta(lockedLandscape), s)).not.toBe(worldFingerprint(s));
    const flipped: WorldSettings = { ...s, flipHorizontal: true };
    expect(renderedWorldFingerprint(meta(flipped), s)).toBe(worldFingerprint(flipped));
    expect(renderedWorldFingerprint(meta(flipped), s)).not.toBe(worldFingerprint(s));
  });
});
