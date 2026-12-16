import {
  computeWorldBounds,
  DEFAULT_TARGET_CELL_COUNT,
  DEFAULT_TRANSPORT_TECH,
  DEFAULT_WORLD_TONE,
  EARTH_RADIUS_METERS,
  getDefaultMapWidthKmForTemplate,
  type WorldGenerationParams,
  type WorldMeta,
} from '../../src/index.js';

/**
 * Meta for a hand-built test world: a 16:9 landscape continents map at the default size and
 * temperate climate. World generation builds the real meta in Rust; tests that assemble a world by
 * hand only need a plausible frame for it.
 */
export function fixtureWorldMeta(worldSeed: number, params: Partial<WorldGenerationParams> = {}): WorldMeta {
  const mapWidthKm = getDefaultMapWidthKmForTemplate('continents');
  const bounds = computeWorldBounds({ aspect: '16:9', mapWidthKm, climateBand: 'temperate', planetRadiusMeters: EARTH_RADIUS_METERS });
  const full: WorldGenerationParams = {
    targetCellCount: DEFAULT_TARGET_CELL_COUNT,
    template: 'continents',
    polityCount: 8,
    settlementCount: 'auto',
    seaLevelOffsetMeters: 0,
    rainfallMultiplier: 1.0,
    worldTone: DEFAULT_WORLD_TONE,
    transportTech: { ...DEFAULT_TRANSPORT_TECH },
    aspectPreset: '16:9',
    formatId: '16:9',
    orientation: 'landscape',
    rotationQuarterTurns: 0,
    mapWidthKm,
    climateBand: 'temperate',
    temperatureOffsetC: 0,
    bounds,
    ...params,
  };
  return { worldSeed: worldSeed >>> 0, generatorVersion: 'test-fixture', planetRadiusMeters: EARTH_RADIUS_METERS, bounds: { ...full.bounds }, params: full };
}
