import type { VtLikeFeature } from '../polygon-buffer.js';
import type { ActiveCityHub } from './active-city-hub.js';
import type { MacroTransitSource } from './clip-polyline-outside-convex.js';
import { macroLineClipMargin, type PhysicalPhaseWrapOptions, RAIL_PHASE_WRAP_METERS } from './clip-runs-with-phase.js';
import type { CompileCityAdjustedMacroLinesArgs } from './compile-city-adjusted-macro-lines-args.js';
import { type RailStations, railStationsOf } from './push-station-service-pieces.js';
import type { TileCoord, WorldState } from '@fantasy-maps/core';

/** What adjusting one macro transit source's lines to the cities of one tile works with. */
export interface MacroLineAdjustment {
  source: MacroTransitSource;
  coord: TileCoord;
  state: WorldState;
  activeCities: readonly ActiveCityHub[];
  activeById: ReadonlyMap<number, ActiveCityHub>;
  /** The tile's adjusted features, as they are made. */
  out: VtLikeFeature[];
  /** The stations of each stretch of track and each service (rail sources only). */
  railStations: RailStations | null;
  /** The stations each feature of the source is drawn for (rail sources only). */
  drawnFor: Map<number, number[]> | null;
  /** Each service's tags (colour, look), for its pieces along station tracks. */
  serviceTags: Map<number, Record<string, unknown>>;
  clipMin: number;
  clipMax: number;
  /** Rail's sleeper phase, kept continuous over tiles. */
  railWrap: PhysicalPhaseWrapOptions | undefined;
  /** Tiles across the world at this zoom. */
  tileScale: number;
  /** The tile's clip rectangle grown to hold every active city's influence, in normalized Mercator. */
  keepMinNx: number;
  keepMaxNx: number;
  keepMinNy: number;
  keepMaxNy: number;
}

/** Sets up the adjustment of `args.source` in tile `args.coord` to the cities `activeCities`. */
export function createMacroLineAdjustment(
  args: CompileCityAdjustedMacroLinesArgs, activeCities: readonly ActiveCityHub[], activeById: ReadonlyMap<number, ActiveCityHub>,
): MacroLineAdjustment {
  const { coord, source, state } = args;
  const isRail = source === 'rails' || source === 'rail-services';
  const railStations = isRail ? railStationsOf(state) : null;
  const drawnFor = source === 'rails' ? railStations!.rails : source === 'rail-services' ? railStations!.services : null;
  const { clipMin, clipMax, tileUnitsPerMeter } = macroLineClipMargin(
    coord,
    state.meta.planetRadiusMeters,
    source,
  );
  const railWrap = isRail
    ? {
        coord,
        planetRadiusMeters: state.meta.planetRadiusMeters,
        tileUnitsPerMeter,
        wrapPeriodMeters: RAIL_PHASE_WRAP_METERS,
      }
    : undefined;
  let keepMinX = clipMin;
  let keepMinY = clipMin;
  let keepMaxX = clipMax;
  let keepMaxY = clipMax;
  for (let ci = 0; ci < activeCities.length; ci++) {
    const c = activeCities[ci]!;
    if (c.originX - c.maxInfluence < keepMinX) keepMinX = c.originX - c.maxInfluence;
    if (c.originY - c.maxInfluence < keepMinY) keepMinY = c.originY - c.maxInfluence;
    if (c.originX + c.maxInfluence > keepMaxX) keepMaxX = c.originX + c.maxInfluence;
    if (c.originY + c.maxInfluence > keepMaxY) keepMaxY = c.originY + c.maxInfluence;
  }
  const tileScale = 2 ** coord.z;
  return {
    source,
    coord,
    state,
    activeCities,
    activeById,
    out: [],
    railStations,
    drawnFor,
    serviceTags: new Map(),
    clipMin,
    clipMax,
    railWrap,
    tileScale,
    keepMinNx: (coord.x + (keepMinX - 2) / 4096) / tileScale,
    keepMaxNx: (coord.x + (keepMaxX + 2) / 4096) / tileScale,
    keepMinNy: (coord.y + (keepMinY - 2) / 4096) / tileScale,
    keepMaxNy: (coord.y + (keepMaxY + 2) / 4096) / tileScale,
  };
}
