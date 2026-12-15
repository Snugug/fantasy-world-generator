import type { VtLikeFeature } from '../polygon-buffer.js';
import { CLIP_MAX, CLIP_MIN, clipPolygonToRect, type Pt2 } from './clip-polygon-to-rect.js';
import { clipPolylineToRect, projectQuantizedPairs } from './clip-polyline-to-rect.js';
import type { CompileCityTileLayersArgs } from './compile-city-tile-layers-args.js';

/**
 * Part of `compileCityTileLayers`: `groundFeats`, `waterFeats`, `shadowFeats`, `buildingFeats`, `streetFeats`, `wallFeats` and what goes with them.
 */
export function cityTileLayersPushClippedPoly(args: CompileCityTileLayersArgs) {
  const { coord, state } = args;
  const groundFeats: VtLikeFeature[] = [];
  const railGroundFeats: VtLikeFeature[] = [];
  const waterFeats: VtLikeFeature[] = [];
  const shadowFeats: VtLikeFeature[] = [];
  const buildingFeats: VtLikeFeature[] = [];
  const streetFeats: VtLikeFeature[] = [];
  const railTrackFeats: VtLikeFeature[] = [];
  const wallFeats: VtLikeFeature[] = [];
  const detailFeats: VtLikeFeature[] = [];
  const railDetailFeats: VtLikeFeature[] = [];
  const microLabelFeats: VtLikeFeature[] = [];
  const radiusM = state.meta.planetRadiusMeters;
  const zoomMax = coord.z + 1;
  const pushClippedPoly = (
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
  ): Pt2[] | null => {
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
  };
  const pushClippedProjectedPoly = (
    target: VtLikeFeature[],
    id: number,
    projOuter: Pt2[],
    projHoles: ReadonlyArray<Pt2[]> | null,
    category: number,
    scalarA: number,
    scalarB: number,
  ): boolean => {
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
  };
  const pushClosedOutline = (
    id: number,
    rawRing: ReadonlyArray<Pt2>,
    styleIndex: number,
    widthTileUnits: number,
    lineKind: number,
    target: VtLikeFeature[] = detailFeats,
    strictlyInside = false,
  ): void => {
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
  };
  return {
    buildingFeats, detailFeats, groundFeats, microLabelFeats, pushClippedPoly, pushClippedProjectedPoly, pushClosedOutline, radiusM,
    railDetailFeats, railGroundFeats, railTrackFeats, shadowFeats, streetFeats, wallFeats, waterFeats, zoomMax,
  };
}

export type CityTileLayersPushClippedPoly = ReturnType<typeof cityTileLayersPushClippedPoly>;
