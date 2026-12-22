import {
  CANONICAL_LANDMASS_TEMPLATES,
  CLIMATE_BAND_IDS,
  DEFAULT_TARGET_CELL_COUNT,
  DEFAULT_TRANSPORT_TECH,
  DEFAULT_WORLD_TONE,
  getDefaultMapWidthKmForTemplate,
  MAP_FORMAT_IDS,
  MAP_ORIENTATIONS,
  MAX_MAP_WIDTH_KM,
  MIN_MAP_WIDTH_KM,
  WORLD_TONES,
  type ClimateBandId,
  type LandmassTemplate,
  type MapFormatId,
  type MapOrientation,
  type SettlementCountParam,
  type TransportTechParams,
  type WorldTone,
} from '@fantasy-maps/core';
import { defineSlice, type SliceDefinition } from '../registry';

export interface WorldSettings {
  seed: number;
  template: LandmassTemplate;
  formatId: MapFormatId;
  orientation: MapOrientation;
  rotationQuarterTurns: 0 | 1 | 2 | 3;
  landmassLocked: boolean;
  landmassOrientation: MapOrientation;
  flipHorizontal: boolean;
  flipVertical: boolean;
  mapWidthKm: number;
  climateBand: ClimateBandId;
  temperatureOffsetC: number;
  targetCellCount: number;
  polityCount: number;
  settlementCount: SettlementCountParam;
  transportTech: TransportTechParams;
  worldTone: WorldTone;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const isInt = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
const isPositiveInt = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const isTransportTech = (v: unknown): v is TransportTechParams =>
  isObject(v) &&
  typeof v.rail === 'boolean' &&
  typeof v.airship === 'boolean' &&
  typeof v.teleportation === 'boolean';

export function isWorldSettings(v: unknown): v is WorldSettings {
  if (!isObject(v)) return false;
  if (!isInt(v.seed, 0, 0xffffffff)) return false;
  if (!(CANONICAL_LANDMASS_TEMPLATES as readonly unknown[]).includes(v.template)) return false;
  if (!(MAP_FORMAT_IDS as readonly unknown[]).includes(v.formatId)) return false;
  if (!(MAP_ORIENTATIONS as readonly unknown[]).includes(v.orientation)) return false;
  if (!isInt(v.rotationQuarterTurns, 0, 3)) return false;
  if (v.orientation !== (v.rotationQuarterTurns % 2 === 1 ? 'portrait' : 'landscape')) return false;
  if (typeof v.landmassLocked !== 'boolean') return false;
  if (!(MAP_ORIENTATIONS as readonly unknown[]).includes(v.landmassOrientation)) return false;
  if (!v.landmassLocked && v.landmassOrientation !== v.orientation) return false;
  if (typeof v.flipHorizontal !== 'boolean') return false;
  if (typeof v.flipVertical !== 'boolean') return false;
  if (
    typeof v.mapWidthKm !== 'number' ||
    !Number.isFinite(v.mapWidthKm) ||
    v.mapWidthKm < MIN_MAP_WIDTH_KM ||
    v.mapWidthKm > MAX_MAP_WIDTH_KM
  ) {
    return false;
  }
  if (!(CLIMATE_BAND_IDS as readonly unknown[]).includes(v.climateBand)) return false;
  if (
    typeof v.temperatureOffsetC !== 'number' ||
    !Number.isFinite(v.temperatureOffsetC) ||
    v.temperatureOffsetC < -20 ||
    v.temperatureOffsetC > 20
  ) {
    return false;
  }
  if (!isInt(v.targetCellCount, 1000, 200_000)) return false;
  if (!isTransportTech(v.transportTech)) return false;
  if (!(WORLD_TONES as readonly unknown[]).includes(v.worldTone)) return false;
  return isPositiveInt(v.polityCount) && (v.settlementCount === 'auto' || isPositiveInt(v.settlementCount));
}

/**
 * v2: v1 stored a numeric settlementCount that could only ever be the old fixed default (80); the
 * generator now defaults to 'auto', so v1 records keep every other field and switch to 'auto'.
 * v3: added transportTech; v1 and v2 records gain the default (everything enabled).
 * v4: added worldTone; v3 records keep their stored transportTech and gain DEFAULT_WORLD_TONE,
 * while v1 and v2 records gain both defaults.
 * v5: map width is chosen automatically from the landmass template; v1..v4 settings snap their
 * mapWidthKm to the template default (saved recipes pass `preserveMapWidth` to keep their width).
 * v6: added landmassLocked & landmassOrientation; v1..v5 portrait settings lock to 'landscape' to
 * preserve the legacy rotated-landscape landmass, while landscape settings unlock in 'landscape'.
 * v7: added screen-space flipHorizontal & flipVertical (defaulting false for v1..v6).
 */
export function migrateWorldSettings(
  stored: unknown,
  fromVersion: number,
  options: { preserveMapWidth?: boolean } = {},
): WorldSettings | undefined {
  if (!isObject(stored) || fromVersion < 1 || fromVersion > 6) return undefined;
  const { seedLocked: _omitSeedLocked, ...rest } = stored;
  const next: Record<string, unknown> = { ...rest };
  if (fromVersion <= 3) {
    next.worldTone = DEFAULT_WORLD_TONE;
  }
  if (fromVersion === 1 || fromVersion === 2) {
    next.transportTech = { ...DEFAULT_TRANSPORT_TECH };
  }
  if (fromVersion === 1) next.settlementCount = 'auto';
  if (
    fromVersion <= 4 &&
    !options.preserveMapWidth &&
    (CANONICAL_LANDMASS_TEMPLATES as readonly unknown[]).includes(next.template)
  ) {
    next.mapWidthKm = getDefaultMapWidthKmForTemplate(next.template as LandmassTemplate);
  }
  if (fromVersion <= 5) {
    next.landmassOrientation = 'landscape';
    next.landmassLocked = next.orientation === 'portrait';
  }
  if (fromVersion <= 6) {
    next.flipHorizontal = false;
    next.flipVertical = false;
  }
  return isWorldSettings(next) ? next : undefined;
}

export const WORLD_SETTINGS_VERSION = 7;

export const worldSettingsSliceDef: SliceDefinition<WorldSettings> = {
  key: 'world.settings',
  version: WORLD_SETTINGS_VERSION,
  defaults: () => ({
    seed: 2026,
    template: 'continents',
    formatId: '16:9',
    orientation: 'landscape',
    rotationQuarterTurns: 0,
    landmassLocked: false,
    landmassOrientation: 'landscape',
    flipHorizontal: false,
    flipVertical: false,
    mapWidthKm: getDefaultMapWidthKmForTemplate('continents'),
    climateBand: 'temperate',
    temperatureOffsetC: 0,
    targetCellCount: DEFAULT_TARGET_CELL_COUNT,
    polityCount: 8,
    settlementCount: 'auto',
    transportTech: { ...DEFAULT_TRANSPORT_TECH },
    worldTone: DEFAULT_WORLD_TONE,
  }),
  migrate: migrateWorldSettings,
  validate: isWorldSettings,
};

export const worldSettingsSlice = defineSlice(worldSettingsSliceDef);

/** Identifies the world a saved camera belongs to; excludes fields that do not change geometry. */
export function worldFingerprint(s: WorldSettings): string {
  return JSON.stringify([
    s.seed,
    s.template,
    s.formatId,
    s.rotationQuarterTurns,
    s.landmassOrientation,
    s.flipHorizontal,
    s.flipVertical,
    s.mapWidthKm,
    s.climateBand,
    s.temperatureOffsetC,
    s.targetCellCount,
    s.polityCount,
    s.settlementCount,
    s.transportTech.rail,
    s.transportTech.airship,
    s.transportTech.teleportation,
    s.worldTone,
  ]);
}
