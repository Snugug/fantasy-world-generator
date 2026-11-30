import type { HydrologyCellRunoff } from './cell-runoff.js';
import { extractContourPolygons } from './extract-contour-polygons.js';
import type { GenerateHydrologyArgs } from './generate-hydrology-args.js';
import type { HydrologyMajorBasins } from './major-basins.js';
import { deriveSeed } from '@fantasy-maps/core';

/** Part of `generateHydrology`: Set-up. */
export function hydrologyStep4(args: GenerateHydrologyArgs, majorBasinsPart: HydrologyMajorBasins, cellRunoffPart: HydrologyCellRunoff) {
  const { state } = args;
  const { cells, hydroSeed, waterbodies } = majorBasinsPart;
  const { rivers } = cellRunoffPart;
  state.waterbodies = waterbodies;
  state.rivers = rivers;
  state.landmassPolygons = extractContourPolygons(
    state,
    (id) => cells.waterbodyId[id] !== 0,
    deriveSeed(hydroSeed, 'landmass'),
  );
}

export type HydrologyStep4 = ReturnType<typeof hydrologyStep4>;
