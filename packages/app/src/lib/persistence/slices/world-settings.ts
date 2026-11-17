import {
  CANONICAL_LANDMASS_TEMPLATES,
  CLIMATE_BAND_IDS,
  DEFAULT_MAP_WIDTH_KM,
  DEFAULT_TARGET_CELL_COUNT,
  MAP_FORMAT_IDS,
  MAP_ORIENTATIONS,
  MAX_MAP_WIDTH_KM,
  MIN_MAP_WIDTH_KM,
  type ClimateBandId,
  type LandmassTemplate,
  type MapFormatId,
  type MapOrientation,
  type SettlementCountParam,
} from '@fantasy-maps/core';
import { defineSlice, type SliceDefinition } from '../registry';

export interface WorldSettings {
  seed: number;
  seedLocked: boolean;
  template: LandmassTemplate;
  formatId: MapFormatId;
  orientation: MapOrientation;
  rotationQuarterTurns: 0 | 1 | 2 | 3;
  mapWidthKm: number;
  climateBand: ClimateBandId;
  temperatureOffsetC: number;
  targetCellCount: number;
  polityCount: number;
  settlementCount: SettlementCountParam;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const isInt = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
const isPositiveInt = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

export function isWorldSettings(v: unknown): v is WorldSettings {
  if (!isObject(v)) return false;
  if (!isInt(v.seed, 0, 0xffffffff)) return false;
  if (typeof v.seedLocked !== 'boolean') return false;
  if (!(CANONICAL_LANDMASS_TEMPLATES as readonly unknown[]).includes(v.template)) return false;
  if (!(MAP_FORMAT_IDS as readonly unknown[]).includes(v.formatId)) return false;
  if (!(MAP_ORIENTATIONS as readonly unknown[]).includes(v.orientation)) return false;
  if (!isInt(v.rotationQuarterTurns, 0, 3)) return false;
  if (v.orientation !== (v.rotationQuarterTurns % 2 === 1 ? 'portrait' : 'landscape')) return false;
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
  return isPositiveInt(v.polityCount) && (v.settlementCount === 'auto' || isPositiveInt(v.settlementCount));
}

/**
 * v1 stored a numeric settlementCount that could only ever be the old fixed default (80); the
 * generator now defaults to 'auto', so v1 records keep every other field and switch to 'auto'.
 */
function migrateWorldSettings(stored: unknown, fromVersion: number): WorldSettings | undefined {
  if (fromVersion !== 1 || typeof stored !== 'object' || stored === null) return undefined;
  const next = { ...(stored as Record<string, unknown>), settlementCount: 'auto' };
  return isWorldSettings(next) ? next : undefined;
}

export const worldSettingsSliceDef: SliceDefinition<WorldSettings> = {
  key: 'world.settings',
  version: 2,
  defaults: () => ({
    seed: 2026,
    seedLocked: false,
    template: 'continents',
    formatId: '16:9',
    orientation: 'landscape',
    rotationQuarterTurns: 0,
    mapWidthKm: DEFAULT_MAP_WIDTH_KM,
    climateBand: 'temperate',
    temperatureOffsetC: 0,
    targetCellCount: DEFAULT_TARGET_CELL_COUNT,
    polityCount: 8,
    settlementCount: 'auto',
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
    s.mapWidthKm,
    s.climateBand,
    s.temperatureOffsetC,
    s.targetCellCount,
    s.polityCount,
    s.settlementCount,
  ]);
}
