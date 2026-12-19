import type { VtLikeFeature } from '../polygon-buffer.js';
import { CLIP_MAX, CLIP_MIN, clipPolygonToRect, type Pt2 } from './clip-polygon-to-rect.js';
import { clipPolylineToRect, projectQuantizedPairs } from './clip-polyline-to-rect.js';
import type { TileCoord, WorldState } from '@fantasy-maps/core';

/** The features of one city tile, gathered per layer before they are turned into buffers. */
export interface CityFeatureSink {
  coord: TileCoord;
  radiusM: number;
  /** Shapes whose `minZoom` is above this are left out of the tile. */
  zoomMax: number;
  groundFeats: VtLikeFeature[];
  railGroundFeats: VtLikeFeature[];
  waterFeats: VtLikeFeature[];
  shadowFeats: VtLikeFeature[];
  buildingFeats: VtLikeFeature[];
  streetFeats: VtLikeFeature[];
  railTrackFeats: VtLikeFeature[];
  wallFeats: VtLikeFeature[];
  detailFeats: VtLikeFeature[];
  railDetailFeats: VtLikeFeature[];
  microLabelFeats: VtLikeFeature[];
}

/** An empty sink for tile `coord` of `state`. */
export function createCityFeatureSink(state: WorldState, coord: TileCoord): CityFeatureSink {
  return {
    coord,
    radiusM: state.meta.planetRadiusMeters,
    zoomMax: coord.z + 1,
    groundFeats: [],
    railGroundFeats: [],
    waterFeats: [],
    shadowFeats: [],
    buildingFeats: [],
    streetFeats: [],
    railTrackFeats: [],
    wallFeats: [],
    detailFeats: [],
    railDetailFeats: [],
    microLabelFeats: [],
  };
}

/**
 * Projects a quantized polygon into the tile, clips it and adds it to `target`. Returns the
 * projected (unclipped) outer ring, or null when the polygon is outside the tile.
 */
export function pushClippedPoly(
  target: VtLikeFeature[],
  id: number,
  outerCoords: Int16Array,
  holes: readonly Int16Array[] | undefined,
  originX: number,
  originY: number,
  scale: number,
  category: number,
  scalarA: number,
  scalarB: number,
  offsetX = 0,
  offsetY = 0,
): Pt2[] | null {
  const projOuter = projectQuantizedPairs(outerCoords, originX + offsetX, originY + offsetY, scale);
  const clippedOuter = clipPolygonToRect(projOuter, CLIP_MIN, CLIP_MIN, CLIP_MAX, CLIP_MAX, true);
  if (!clippedOuter) return null;

  const rings: Pt2[][] = [clippedOuter];
  if (holes) {
    for (const h of holes) {
      const projHole = projectQuantizedPairs(h, originX + offsetX, originY + offsetY, scale);
      const clippedHole = clipPolygonToRect(projHole, CLIP_MIN, CLIP_MIN, CLIP_MAX, CLIP_MAX, false);
      if (clippedHole) rings.push(clippedHole);
    }
  }
  target.push({
    id,
    type: 3,
    tags: { category, scalarA, scalarB },
    geometry: rings,
  });
  return projOuter;
}

/** Clips an already projected polygon to the tile and adds it to `target`; false when it is outside. */
export function pushClippedProjectedPoly(
  target: VtLikeFeature[],
  id: number,
  projOuter: Pt2[],
  projHoles: ReadonlyArray<Pt2[]> | null,
  category: number,
  scalarA: number,
  scalarB: number,
): boolean {
  const clippedOuter = clipPolygonToRect(projOuter, CLIP_MIN, CLIP_MIN, CLIP_MAX, CLIP_MAX, true);
  if (!clippedOuter) return false;
  const rings: Pt2[][] = [clippedOuter];
  if (projHoles) {
    for (let hi = 0; hi < projHoles.length; hi++) {
      const clippedHole = clipPolygonToRect(projHoles[hi]!, CLIP_MIN, CLIP_MIN, CLIP_MAX, CLIP_MAX, false);
      if (clippedHole) rings.push(clippedHole);
    }
  }
  target.push({
    id,
    type: 3,
    tags: { category, scalarA, scalarB },
    geometry: rings,
  });
  return true;
}

/**
 * Adds a ring's outline, closed, to `target` as a line. A ring known to lie `strictlyInside` the
 * tile is not clipped.
 */
export function pushClosedOutline(
  target: VtLikeFeature[],
  id: number,
  rawRing: ReadonlyArray<Pt2>,
  styleIndex: number,
  widthTileUnits: number,
  lineKind: number,
  strictlyInside = false,
): void {
  if (rawRing.length < 3) return;
  if (strictlyInside) {
    const closed: Pt2[] = new Array(rawRing.length + 1);
    for (let i = 0; i < rawRing.length; i++) closed[i] = rawRing[i]!;
    closed[rawRing.length] = rawRing[0]!;
    target.push({
      id,
      type: 2,
      tags: { category: styleIndex, scalarA: widthTileUnits, scalarB: lineKind },
      geometry: [closed],
    });
    return;
  }
  const closed = [...rawRing, rawRing[0]!];
  const runs = clipPolylineToRect(closed, CLIP_MIN, CLIP_MIN, CLIP_MAX, CLIP_MAX);
  if (runs.length === 0) return;
  target.push({
    id,
    type: 2,
    tags: { category: styleIndex, scalarA: widthTileUnits, scalarB: lineKind },
    geometry: runs,
  });
}
