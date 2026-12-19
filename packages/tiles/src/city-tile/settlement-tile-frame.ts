import type { CityFeatureSink } from './city-feature-sink.js';
import { CLIP_MAX, CLIP_MIN, lineClipMargin } from './clip-polygon-to-rect.js';
import { type CityQuantizedBBoxes, getCityQuantizedBBoxes } from './clip-polyline-to-rect.js';
import type { CompileCityTileLayersArgs } from './compile-city-tile-layers-args.js';
import {
  CITY_METER_SCALE,
  degToRad,
  lonLatToTileLocal,
  type RealizedSettlementGeometry,
  type Settlement,
} from '@fantasy-maps/core';

/** Where a settlement's local metres fall in a tile, and how far outside the tile its lines are kept. */
export interface SettlementPlacement {
  originX: number;
  originY: number;
  tileUnitsPerMeter: number;
  lineClipMin: number;
  lineClipMax: number;
}

/** The tile's clip rectangles in a settlement's quantized city coordinates. */
export interface QuantizedTileBounds {
  /** The polygon clip rectangle, with one unit of rounding slack. */
  tileMinX: number;
  tileMaxX: number;
  tileMinY: number;
  tileMaxY: number;
  /** The line clip rectangle, with one unit of rounding slack. */
  lineMinX: number;
  lineMaxX: number;
  lineMinY: number;
  lineMaxY: number;
  /** Strictly inside the polygon clip rectangle: a shape within these needs no clipping. */
  strictMinX: number;
  strictMaxX: number;
  strictMinY: number;
  strictMaxY: number;
}

/** A settlement's style indices: its own, its streets', its walls' and each ward's. */
export interface SettlementStyles {
  styleIndex: number;
  streetStyleIdx: number;
  wallStyleIdx: number;
  wardStyleIndexById: Map<string, number>;
}

/** Everything the layers of one settlement need to be put into one tile. */
export interface SettlementTileFrame {
  sink: CityFeatureSink;
  s: Settlement;
  geom: RealizedSettlementGeometry;
  place: SettlementPlacement;
  q: QuantizedTileBounds;
  qBoxes: CityQuantizedBBoxes;
  styles: SettlementStyles;
}

/** Where `s` falls in the sink's tile, or null when its realized (urban and peri-urban) bounds miss the tile. */
function placeSettlementInTile(sink: CityFeatureSink, s: Settlement, geom: RealizedSettlementGeometry): SettlementPlacement | null {
  const { coord, radiusM } = sink;
  const [originX, originY] = lonLatToTileLocal(s.lon, s.lat, coord, 4096);
  const cosLat = Math.max(1e-4, Math.cos(degToRad(s.lat)));
  const tileUnitsPerMeter = (4096 * 2 ** coord.z) / (2 * Math.PI * radiusM * cosLat);
  const linePad = lineClipMargin(tileUnitsPerMeter, 11);
  const lineClipMin = -linePad;
  const lineClipMax = 4096 + linePad;
  // Quick tile rejection using union of realized urban + peri-urban boundsMeters
  let [bMinX, bMinY, bMaxX, bMaxY] = geom.boundsMeters;
  if (geom.periUrban) {
    const pb = geom.periUrban.boundsMeters;
    if (pb[0] < bMinX) bMinX = pb[0];
    if (pb[1] < bMinY) bMinY = pb[1];
    if (pb[2] > bMaxX) bMaxX = pb[2];
    if (pb[3] > bMaxY) bMaxY = pb[3];
  }
  const tMinX = originX + bMinX * tileUnitsPerMeter;
  const tMaxX = originX + bMaxX * tileUnitsPerMeter;
  const tMinY = originY - bMaxY * tileUnitsPerMeter;
  const tMaxY = originY - bMinY * tileUnitsPerMeter;
  if (tMaxX < lineClipMin || tMinX > lineClipMax || tMaxY < lineClipMin || tMinY > lineClipMax) {
    return null;
  }
  return { originX, originY, tileUnitsPerMeter, lineClipMin, lineClipMax };
}

/** The tile's clip rectangles in quantized city coordinates of a settlement placed at `place`. */
function quantizedTileBounds(place: SettlementPlacement): QuantizedTileBounds {
  const { lineClipMax, lineClipMin, originX, originY, tileUnitsPerMeter } = place;
  const invScaleQ = CITY_METER_SCALE / tileUnitsPerMeter;
  return {
    tileMinX: (CLIP_MIN - originX) * invScaleQ - 1,
    tileMaxX: (CLIP_MAX - originX) * invScaleQ + 1,
    tileMinY: (originY - CLIP_MAX) * invScaleQ - 1,
    tileMaxY: (originY - CLIP_MIN) * invScaleQ + 1,
    lineMinX: (lineClipMin - originX) * invScaleQ - 1,
    lineMaxX: (lineClipMax - originX) * invScaleQ + 1,
    lineMinY: (originY - lineClipMax) * invScaleQ - 1,
    lineMaxY: (originY - lineClipMin) * invScaleQ + 1,
    strictMinX: (CLIP_MIN - originX) * invScaleQ + 1,
    strictMaxX: (CLIP_MAX - originX) * invScaleQ - 1,
    strictMinY: (originY - CLIP_MAX) * invScaleQ + 1,
    strictMaxY: (originY - CLIP_MIN) * invScaleQ - 1,
  };
}

/** The style indices of a settlement's geometry. */
function settlementStyles(geom: RealizedSettlementGeometry): SettlementStyles {
  const styleIndex = geom.styleIndex;
  const wardStyleIndexById = new Map<string, number>();
  for (let wi = 0; wi < geom.wards.length; wi++) {
    const w = geom.wards[wi]!;
    wardStyleIndexById.set(w.wardId, w.styleIndex ?? styleIndex);
  }
  return {
    styleIndex,
    streetStyleIdx: geom.streetStyleIndex ?? styleIndex,
    wallStyleIdx: geom.wallStyleIndex ?? styleIndex,
    wardStyleIndexById,
  };
}

/**
 * The frame for putting settlement `s` into the sink's tile; null when it has no realized geometry
 * or its geometry misses the tile.
 */
export function settlementTileFrame(args: CompileCityTileLayersArgs, sink: CityFeatureSink, s: Settlement): SettlementTileFrame | null {
  const geom: RealizedSettlementGeometry | null =
    s.realizedGeometry ?? args.resolveSettlementGeometry?.(args.state, s) ?? null;
  if (!geom) return null;
  const place = placeSettlementInTile(sink, s, geom);
  if (!place) return null;
  return {
    sink,
    s,
    geom,
    place,
    q: quantizedTileBounds(place),
    qBoxes: getCityQuantizedBBoxes(geom),
    styles: settlementStyles(geom),
  };
}
