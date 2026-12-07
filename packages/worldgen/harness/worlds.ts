/**
 * The worlds the Rust port is checked on: the repository's golden worlds plus a spread of templates
 * and settings so every code path of the generator is exercised. A world with `base` is an
 * operation (rescale, climate, rotate) applied to the finished world named `base`.
 */
import type { WorldGenerationOverrides, WorldState } from '@fantasy-maps/core';
import { recomputeWorldClimate, rescaleWorldState, rotateWorldState } from '../../generator/src/world/recompute-world-climate.js';

export interface WorldSpec {
  name: string;
  params: WorldGenerationOverrides & { worldSeed: number };
  base?: string;
  op?: (s: WorldState) => void;
}

export const WORLDS: WorldSpec[] = [
  // Golden worlds (packages/generator/test/helpers/golden-worlds.ts).
  { name: 'continents-2026', params: { worldSeed: 2026, template: 'continents' } },
  { name: 'archipelago-7', params: { worldSeed: 7, template: 'archipelago' } },
  {
    name: 'mediterranean-424242-a4-portrait',
    params: { worldSeed: 424242, template: 'mediterranean', formatId: 'a4', orientation: 'portrait' },
  },
  { name: 'rescale-2026-6000km', params: { worldSeed: 2026, template: 'continents' }, base: 'continents-2026', op: (s) => void rescaleWorldState(s, 6000) },
  {
    name: 'climate-2026-subarctic-minus5',
    params: { worldSeed: 2026, template: 'continents' },
    base: 'continents-2026',
    op: (s) => void recomputeWorldClimate(s, { climateBand: 'subarctic', temperatureOffsetC: -5 }),
  },
  { name: 'rotate-2026-1', params: { worldSeed: 2026, template: 'continents' }, base: 'continents-2026', op: (s) => void rotateWorldState(s, 1) },
  // Coverage worlds: other templates and settings.
  { name: 'pangea-11', params: { worldSeed: 11, template: 'pangea' } },
  { name: 'old-world-99', params: { worldSeed: 99, template: 'old-world', formatId: '4:3' } },
  { name: 'shattered-5', params: { worldSeed: 5, template: 'shattered' } },
  { name: 'volcano-31', params: { worldSeed: 31, template: 'volcano' } },
  { name: 'atoll-8', params: { worldSeed: 8, template: 'atoll' } },
  { name: 'taklamakan-3', params: { worldSeed: 3, template: 'taklamakan' } },
  { name: 'isthmus-42', params: { worldSeed: 42, template: 'isthmus' } },
  { name: 'rescale-isthmus-1500km', params: { worldSeed: 42, template: 'isthmus' }, base: 'isthmus-42', op: (s) => void rescaleWorldState(s, 1500) },
  { name: 'peninsula-17-norail', params: { worldSeed: 17, template: 'peninsula', transportTech: { rail: false, airship: false, teleportation: false, railTunnels: false, railMaturity: 0.5 } } },
  { name: 'fractious-23-small', params: { worldSeed: 23, template: 'fractious', targetCellCount: 8000 } },
  { name: 'inland-sea-64-tropical', params: { worldSeed: 64, template: 'inland-sea', climateBand: 'tropical' } },
];
