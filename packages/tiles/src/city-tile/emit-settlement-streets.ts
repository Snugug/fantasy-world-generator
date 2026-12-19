import type { VtLikeFeature } from '../polygon-buffer.js';
import { projectQuantizedPairs } from './clip-polyline-to-rect.js';
import { clipRunsToTileWithPhase } from './clip-runs-with-phase.js';
import type { SettlementTileFrame } from './settlement-tile-frame.js';
import {
  BUFFER_STOP_LINE_KIND,
  CROSSING_RAILS_LINE_KIND,
  LEVEL_CROSSING_LINE_KIND,
  RAIL_BRIDGE_DECK_LINE_KIND,
  RAIL_BRIDGE_LINE_KIND,
  RAIL_BRIDGE_SHADOW_SCALE,
} from './split-at-throat.js';
import { getSettlementBufferStops } from './station-buffer-stops.js';
import { emitStationTrackworkFeatures } from './station-trackwork-emit.js';
import { CITY_LINE_KIND, type RealizedSettlementGeometry } from '@fantasy-maps/core';

type CityStreet = RealizedSettlementGeometry['streets'][number];

/** A street where it crosses the railway (by bridge, on the level, or its rails alone), drawn above the rail layers. */
function railCrossingFeature(
  st: CityStreet, runs: VtLikeFeature['geometry'], runStartDists: readonly number[], streetStyleIdx: number, tileUnitsPerMeter: number,
): VtLikeFeature {
  const tierKey = st.tier === 'secondary' || st.tier === 'alley' || st.tier === 'canopy-walk' ? st.tier : 'arterial';
  const bridge = st.railCrossing === 'bridge';
  return {
    id: st.id,
    type: 2,
    tags: {
      category: streetStyleIdx,
      scalarA: st.widthMeters * tileUnitsPerMeter * (bridge ? RAIL_BRIDGE_SHADOW_SCALE : 1),
      scalarB: bridge
        ? RAIL_BRIDGE_LINE_KIND[tierKey]
        : st.railCrossing === 'level'
          ? LEVEL_CROSSING_LINE_KIND[tierKey]
          : CROSSING_RAILS_LINE_KIND,
      runStartDists,
    },
    geometry: runs,
  };
}

/** A street's line of kind `lineKind`, at its own width. */
function streetFeature(
  st: CityStreet, runs: VtLikeFeature['geometry'], runStartDists: readonly number[], streetStyleIdx: number, tileUnitsPerMeter: number,
  lineKind: number,
): VtLikeFeature {
  return {
    id: st.id,
    type: 2,
    tags: {
      category: streetStyleIdx,
      scalarA: st.widthMeters * tileUnitsPerMeter,
      scalarB: lineKind,
      runStartDists,
    },
    geometry: runs,
  };
}

/**
 * A settlement's streets: rail crossings go to the rail details, railway bridge decks to the rail
 * tracks, and the rest to the streets. Freight tracks and rail spurs are left to the station trackwork.
 */
export function emitSettlementStreets(frame: SettlementTileFrame): void {
  const { geom, q, qBoxes, sink } = frame;
  const { lineClipMax, lineClipMin, originX, originY, tileUnitsPerMeter } = frame.place;
  const { streetStyleIdx } = frame.styles;
  for (let sti = 0; sti < geom.streets.length; sti++) {
    const st = geom.streets[sti]!;
    if (st.minZoom > sink.zoomMax) continue;
    const bb = sti * 4;
    if (
      qBoxes.streets[bb + 2]! < q.lineMinX ||
      qBoxes.streets[bb]! > q.lineMaxX ||
      qBoxes.streets[bb + 3]! < q.lineMinY ||
      qBoxes.streets[bb + 1]! > q.lineMaxY
    ) {
      continue;
    }
    const proj = projectQuantizedPairs(st.coords, originX, originY, tileUnitsPerMeter);
    const clipped = clipRunsToTileWithPhase([proj], lineClipMin, lineClipMax);
    const runs = clipped.geometry;
    if (runs.length > 0 && st.railCrossing && sink.coord.z >= 10) {
      // Over the railway: drawn above the rail layers (city-rail-details), the street running on beneath.
      sink.railDetailFeats.push(railCrossingFeature(st, runs, clipped.runStartDists, streetStyleIdx, tileUnitsPerMeter));
    } else if (runs.length > 0 && st.railBridge) {
      // Railway bridge deck beneath freight tracks: Rail-toggle-gated.
      sink.railTrackFeats.push(
        streetFeature(st, runs, clipped.runStartDists, streetStyleIdx, tileUnitsPerMeter, RAIL_BRIDGE_DECK_LINE_KIND),
      );
    } else if (st.freight || st.tier === 'rail-spur') {
      // Handled cohesively by `emitStationTrackworkFeatures` (unified switch timbers, check rails, throat continuity).
    } else if (runs.length > 0) {
      sink.streetFeats.push(streetFeature(st, runs, clipped.runStartDists, streetStyleIdx, tileUnitsPerMeter, CITY_LINE_KIND[st.tier]));
    }
  }
}

/** A settlement's station trackwork and, from zoom 14, the buffer stops at its track ends. */
export function emitSettlementRailTracks(frame: SettlementTileFrame): void {
  const { geom, sink } = frame;
  const { lineClipMax, lineClipMin, originX, originY, tileUnitsPerMeter } = frame.place;
  const { streetStyleIdx } = frame.styles;
  emitStationTrackworkFeatures(
    geom,
    sink.zoomMax,
    sink.coord.z,
    originX,
    originY,
    tileUnitsPerMeter,
    lineClipMin,
    lineClipMax,
    streetStyleIdx,
    sink.railTrackFeats,
  );
  if (sink.coord.z < 14) return;
  const bufferStops = getSettlementBufferStops(geom);
  for (let bi = 0; bi < bufferStops.length; bi++) {
    const stop = bufferStops[bi]!;
    const p0: [number, number] = [
      originX + stop.bar[0][0] * tileUnitsPerMeter,
      originY - stop.bar[0][1] * tileUnitsPerMeter,
    ];
    const p1: [number, number] = [
      originX + stop.bar[1][0] * tileUnitsPerMeter,
      originY - stop.bar[1][1] * tileUnitsPerMeter,
    ];
    if (
      Math.max(p0[0], p1[0]) < lineClipMin ||
      Math.min(p0[0], p1[0]) > lineClipMax ||
      Math.max(p0[1], p1[1]) < lineClipMin ||
      Math.min(p0[1], p1[1]) > lineClipMax
    ) {
      continue;
    }
    sink.railTrackFeats.push({
      id: 1_950_000 + bi,
      type: 2,
      tags: {
        category: streetStyleIdx,
        scalarA: 0.9 * tileUnitsPerMeter,
        scalarB: BUFFER_STOP_LINE_KIND,
      },
      geometry: [[p0, p1]],
    });
  }
}
