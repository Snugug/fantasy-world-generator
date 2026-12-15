import { describe, expect, it } from 'vitest';
import {
  buildVolcanoReliefField,
  evaluateVolcanicReliefAtLonLat,
  type LandmassTemplate,
} from '@fantasy-maps/core';
import { generateWorld } from '../src/index.js';

describe('volcanic relief worldgen invariants', () => {
  it.each<LandmassTemplate>(['continents', 'pangea', 'shattered', 'fractious'])(
    '%s generates volcanoes with analytical volcanic relief applied to cell elevations',
    (template) => {
      const state = generateWorld(
        { worldSeed: 2026, template, targetCellCount: 2500 },
        { stopBeforeTransport: true },
      );

      expect(state.volcanoes.length).toBeGreaterThan(0);
      const field = buildVolcanoReliefField(state);
      expect(field.specs.length).toBe(state.volcanoes.length);
      let anyPositiveDelta = false;
      for (const v of state.volcanoes) {
        const delta = evaluateVolcanicReliefAtLonLat(field, v.lon, v.lat);
        if (delta > 0) anyPositiveDelta = true;
      }
      expect(anyPositiveDelta).toBe(true);
    },
  );
});
