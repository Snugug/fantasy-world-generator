// `rescaleWorldState`, `recomputeWorldClimate`, `rotateWorldState`.
import { generateBiomes } from '../biomes.js';
import { generateClimate } from '../climate.js';
import { generateSettlementsAndPolities } from '../polities.js';
import { polylineLengthMeters } from '../routes.js';
import { generateRuralEconomy } from '../rural-economy.js';
import { generateRoutesAndEconomies } from '../settlement-ontology.js';
import { boundsEqual, remapWorldGeometry } from './remap-world-geometry.js';
import {
  type ClimateBandId,
  computeWorldBounds,
  decomposeAspectId,
  DEFAULT_MAP_WIDTH_KM,
  type GeoBounds,
  type MapOrientation,
  MAX_MAP_WIDTH_KM,
  MIN_MAP_WIDTH_KM,
  resolveAspectId,
  type WorldState,
} from '@fantasy-maps/core';

/**
 * Non-destructively rescales `state` to a new physical `mapWidthKm`, remapping all geometry
 * into the new Mercator bounds and recomputing route lengths while preserving 100% of
 * elevations, landmasses, biomes, polities, settlements, rivers, and routes.
 */
export function rescaleWorldState(state: WorldState, mapWidthKm: number): WorldState {
  const oldBounds: GeoBounds = { ...state.meta.bounds };
  const prevWidthKm = state.meta.params.mapWidthKm ?? DEFAULT_MAP_WIDTH_KM;
  const clampedWidthKm = Math.max(MIN_MAP_WIDTH_KM, Math.min(MAX_MAP_WIDTH_KM, mapWidthKm));
  const formatId =
    state.meta.params.formatId ??
    decomposeAspectId(state.meta.params.aspectPreset ?? '16:9').format;
  const orientation =
    state.meta.params.orientation ??
    decomposeAspectId(state.meta.params.aspectPreset ?? '16:9').orientation;
  const aspectPreset =
    state.meta.params.aspectPreset ?? resolveAspectId(formatId, orientation);
  const climateBand = state.meta.params.climateBand ?? 'temperate';

  const newBounds = computeWorldBounds({
    aspect: aspectPreset,
    mapWidthKm: clampedWidthKm,
    climateBand,
    planetRadiusMeters: state.meta.planetRadiusMeters,
  });

  state.meta.params.mapWidthKm = clampedWidthKm;
  state.meta.params.aspectPreset = aspectPreset;
  state.meta.params.bounds = { ...newBounds };
  state.meta.bounds = { ...newBounds };

  if (!boundsEqual(oldBounds, newBounds)) {
    remapWorldGeometry(state, oldBounds, newBounds, 0);
  } else {
    for (const route of state.routes) {
      route.lengthMeters = polylineLengthMeters(route.coordinates, state.meta.planetRadiusMeters);
    }
  }

  if (state.meta.params.settlementCount === 'auto' && Math.abs(clampedWidthKm - prevWidthKm) >= 1) {
    generateSettlementsAndPolities(state);
    generateRoutesAndEconomies(state);
  }
  return state;
}

/**
 * Non-destructively updates `climateBand` and/or `temperatureOffsetC`, remapping all geometry
 * to the new latitude band's Mercator box and recomputing ONLY climate and Whittaker biomes
 * while preserving 100% of landmass shapes, elevations, lakes, rivers, polities, settlements, and routes.
 */
export function recomputeWorldClimate(
  state: WorldState,
  updates: { climateBand?: ClimateBandId; temperatureOffsetC?: number },
): WorldState {
  const oldBounds: GeoBounds = { ...state.meta.bounds };
  if (updates.climateBand !== undefined) {
    state.meta.params.climateBand = updates.climateBand;
  }
  if (updates.temperatureOffsetC !== undefined) {
    state.meta.params.temperatureOffsetC = updates.temperatureOffsetC;
  }

  const formatId =
    state.meta.params.formatId ??
    decomposeAspectId(state.meta.params.aspectPreset ?? '16:9').format;
  const orientation =
    state.meta.params.orientation ??
    decomposeAspectId(state.meta.params.aspectPreset ?? '16:9').orientation;
  const aspectPreset =
    state.meta.params.aspectPreset ?? resolveAspectId(formatId, orientation);
  const mapWidthKm = state.meta.params.mapWidthKm ?? DEFAULT_MAP_WIDTH_KM;
  const climateBand = state.meta.params.climateBand ?? 'temperate';

  const newBounds = computeWorldBounds({
    aspect: aspectPreset,
    mapWidthKm,
    climateBand,
    planetRadiusMeters: state.meta.planetRadiusMeters,
  });

  state.meta.params.aspectPreset = aspectPreset;
  state.meta.params.bounds = { ...newBounds };
  state.meta.bounds = { ...newBounds };

  if (!boundsEqual(oldBounds, newBounds)) {
    remapWorldGeometry(state, oldBounds, newBounds, 0);
  } else {
    for (const route of state.routes) {
      if (route.lengthMeters === undefined) {
        route.lengthMeters = polylineLengthMeters(route.coordinates, state.meta.planetRadiusMeters);
      }
    }
  }

  generateClimate(state);
  generateBiomes(state);
  generateRuralEconomy(state);
  return state;
}

/**
 * Non-destructively rotates `state` by `quarterTurnsCw` 90° clockwise turns in Mercator sheet space,
 * flipping `orientation` and `aspectPreset` between landscape and portrait as needed while leaving
 * elevations, waterbodies, biomes, climate, polities, settlements, rivers, and routes intact.
 */
export function rotateWorldState(
  state: WorldState,
  quarterTurnsCw: 1 | 2 | 3 = 1,
): WorldState {
  const oldBounds: GeoBounds = { ...state.meta.bounds };
  const prevRot =
    state.meta.params.rotationQuarterTurns ??
    (state.meta.params.orientation === 'portrait' ? 1 : 0);
  const turns = (((quarterTurnsCw % 4) + 4) % 4) as 0 | 1 | 2 | 3;
  const rot = ((prevRot + turns) % 4) as 0 | 1 | 2 | 3;

  const formatId =
    state.meta.params.formatId ??
    decomposeAspectId(state.meta.params.aspectPreset ?? '16:9').format;
  const orientation: MapOrientation = rot % 2 === 1 ? 'portrait' : 'landscape';
  const aspectPreset = resolveAspectId(formatId, orientation);
  const mapWidthKm = state.meta.params.mapWidthKm ?? DEFAULT_MAP_WIDTH_KM;
  const climateBand = state.meta.params.climateBand ?? 'temperate';

  const newBounds = computeWorldBounds({
    aspect: aspectPreset,
    mapWidthKm,
    climateBand,
    planetRadiusMeters: state.meta.planetRadiusMeters,
  });

  state.meta.params.formatId = formatId;
  state.meta.params.rotationQuarterTurns = rot;
  state.meta.params.orientation = orientation;
  state.meta.params.aspectPreset = aspectPreset;
  state.meta.params.bounds = { ...newBounds };
  state.meta.bounds = { ...newBounds };

  remapWorldGeometry(state, oldBounds, newBounds, turns);
  return state;
}
