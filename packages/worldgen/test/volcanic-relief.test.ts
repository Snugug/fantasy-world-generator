import { describe, expect, it } from 'vitest';
import { type LandmassTemplate, lonLatToTileXY, type WorldState } from '@fantasy-maps/core';
import { compileTileBundleWasm, generateWorld } from '../src/index.js';

const terrainOf = (state: WorldState, coord: { z: number; x: number; y: number }) => compileTileBundleWasm(state, coord)!.terrainField;

describe('volcanic relief worldgen invariants', () => {
  it.each<LandmassTemplate>(['continents', 'pangea', 'shattered', 'fractious', 'volcano'])(
    '%s generates volcanoes whose relief raises the drawn terrain',
    (template) => {
      // Terrain claims only: no rail, airships or teleportation to plan.
      const transportTech = { rail: false, airship: false, teleportation: false };
      const state = generateWorld({ worldSeed: 2026, template, targetCellCount: 2500, transportTech });
      expect(state.volcanoes.length).toBeGreaterThan(0);
      // The same world with no volcanoes: terrain tiles show only the ground surface.
      const bare: WorldState = { ...state, volcanoes: [] };
      let maxRise = 0;
      for (const v of state.volcanoes) {
        const coord = lonLatToTileXY(v.lon, v.lat, 10);
        const withRelief = terrainOf(state, coord);
        const without = terrainOf(bare, coord);
        for (let i = 0; i < withRelief.length; i += 4) maxRise = Math.max(maxRise, withRelief[i]! - without[i]!);
      }
      expect(maxRise).toBeGreaterThan(100);
    },
  );
});
