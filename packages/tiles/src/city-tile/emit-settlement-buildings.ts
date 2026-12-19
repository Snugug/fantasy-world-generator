import { pushClippedProjectedPoly, pushClosedOutline } from './city-feature-sink.js';
import { CLIP_MAX, CLIP_MIN, type Pt2 } from './clip-polygon-to-rect.js';
import {
  buildingRoleCode,
  landmarkRoleCode,
  projectQuantizedPairs,
  shiftProjectedRing,
} from './clip-polyline-to-rect.js';
import type { SettlementTileFrame } from './settlement-tile-frame.js';
import { CITY_LINE_KIND, CITY_METER_SCALE, CITY_POLY_ROLE, type RealizedSettlementGeometry } from '@fantasy-maps/core';

type CityBuilding = RealizedSettlementGeometry['buildings'][number];
type CityLandmark = RealizedSettlementGeometry['landmarks'][number];
type CityLandmarkPart = CityLandmark['parts'][number];

/** Width in tile units of a building's outline. */
export function buildingOutlineWidth(tileUnitsPerMeter: number): number {
  return Math.max(0.6, 0.7 * tileUnitsPerMeter);
}

/** The outlines of a drawn building and of its courtyards. */
function pushBuildingOutlines(
  frame: SettlementTileFrame, b: CityBuilding, projOuter: Pt2[], projHoles: Pt2[][] | null, bStyleIdx: number, strictlyInside: boolean,
): void {
  const { detailFeats } = frame.sink;
  const outlineWidth = buildingOutlineWidth(frame.place.tileUnitsPerMeter);
  pushClosedOutline(detailFeats, b.id, projOuter, bStyleIdx, outlineWidth, CITY_LINE_KIND['building-outline'], strictlyInside);
  if (projHoles) {
    for (let hi = 0; hi < projHoles.length; hi++) {
      pushClosedOutline(
        detailFeats,
        b.id,
        projHoles[hi]!,
        bStyleIdx,
        outlineWidth * 0.85,
        CITY_LINE_KIND['courtyard-outline'],
        strictlyInside,
      );
    }
  }
}

/** A settlement's buildings, each with its shadow and (from zoom 10) its outlines. */
export function emitSettlementBuildings(frame: SettlementTileFrame): void {
  const { geom, q, qBoxes, sink } = frame;
  const { originX, originY, tileUnitsPerMeter } = frame.place;
  const { styleIndex, wardStyleIndexById } = frame.styles;
  // Max shadow shift in quantized city meters: 1.8 * heightClass(<=3) * CITY_METER_SCALE + 2
  const maxShQ = 1.8 * 3 * CITY_METER_SCALE + 2;
  for (let bi = 0; bi < geom.buildings.length; bi++) {
    const b = geom.buildings[bi]!;
    if (b.minZoom > sink.zoomMax) continue;
    const bb = bi * 4;
    const bx0 = qBoxes.buildings[bb]!;
    const by0 = qBoxes.buildings[bb + 1]!;
    const bx1 = qBoxes.buildings[bb + 2]!;
    const by1 = qBoxes.buildings[bb + 3]!;
    // Shadow shifts +shOff in tile X (+qX) and +shOff in tile Y (-qY)
    if (
      bx1 + maxShQ < q.tileMinX ||
      bx0 > q.tileMaxX ||
      by1 < q.tileMinY ||
      by0 - maxShQ > q.tileMaxY
    ) {
      continue;
    }

    const bStyleIdx = b.styleIndex ?? wardStyleIndexById.get(b.wardId) ?? styleIndex;
    const shOff = 1.8 * b.heightClass * tileUnitsPerMeter;
    const projOuter = projectQuantizedPairs(b.ring, originX, originY, tileUnitsPerMeter);
    const projHoles = b.holes
      ? b.holes.map((h) => projectQuantizedPairs(h, originX, originY, tileUnitsPerMeter))
      : null;

    // Shadow reuses projected coordinates shifted by (+shOff, +shOff)
    pushClippedProjectedPoly(
      sink.shadowFeats,
      b.id,
      shiftProjectedRing(projOuter, shOff, shOff),
      projHoles ? projHoles.map((h) => shiftProjectedRing(h, shOff, shOff)) : null,
      bStyleIdx,
      CITY_POLY_ROLE.shadow,
      b.minZoom * 10 + b.heightClass,
    );

    const emittedBuilding = pushClippedProjectedPoly(
      sink.buildingFeats,
      b.id,
      projOuter,
      projHoles,
      bStyleIdx,
      buildingRoleCode(b.kind),
      b.minZoom * 10 + (b.roofTone & 3),
    );
    if (emittedBuilding && sink.coord.z >= 10) {
      const strictlyInside =
        bx0 >= q.strictMinX && bx1 <= q.strictMaxX && by0 >= q.strictMinY && by1 <= q.strictMaxY;
      pushBuildingOutlines(frame, b, projOuter, projHoles, bStyleIdx, strictlyInside);
    }
  }
}

/** The tone of a landmark part: its roof's, or for a ruin one that tells its parts apart. */
function landmarkPartTone(lm: CityLandmark, part: CityLandmarkPart): number {
  return lm.ruined
    ? part.role === 'precinct' || part.role === 'plinth'
      ? 0
      : part.role === 'courtyard'
        ? 1
        : part.role === 'tower' || part.role === 'dome'
          ? 3
          : 2
    : part.roofTone & 3;
}

/** One part of a landmark, with its shadow (where it casts one) and, from zoom 10, its outline. */
function emitLandmarkPart(frame: SettlementTileFrame, lm: CityLandmark, pi: number, lmStyleIdx: number): void {
  const { sink } = frame;
  const { originX, originY, tileUnitsPerMeter } = frame.place;
  const part = lm.parts[pi]!;
  const fid = 50_000 + lm.id * 16 + pi;
  const castsShadow =
    part.role !== 'courtyard' &&
    part.role !== 'water' &&
    part.role !== 'track' &&
    part.role !== 'subterranean' &&
    part.role !== 'precinct';

  const projOuter = projectQuantizedPairs(part.ring, originX, originY, tileUnitsPerMeter);
  const projHoles = part.holes
    ? part.holes.map((h) => projectQuantizedPairs(h, originX, originY, tileUnitsPerMeter))
    : null;

  if (castsShadow) {
    const shOff = 1.8 * part.heightClass * tileUnitsPerMeter;
    pushClippedProjectedPoly(
      sink.shadowFeats,
      fid,
      shiftProjectedRing(projOuter, shOff, shOff),
      projHoles ? projHoles.map((h) => shiftProjectedRing(h, shOff, shOff)) : null,
      lmStyleIdx,
      CITY_POLY_ROLE.shadow,
      lm.minZoom * 10 + part.heightClass,
    );
  }

  const partRoleCode = lm.ruined
    ? CITY_POLY_ROLE['ruin-masonry']
    : landmarkRoleCode(part.role);
  const emittedPart = pushClippedProjectedPoly(
    sink.buildingFeats,
    fid,
    projOuter,
    projHoles,
    lmStyleIdx,
    partRoleCode,
    lm.minZoom * 10 + landmarkPartTone(lm, part),
  );

  if (emittedPart && sink.coord.z >= 10) {
    pushClosedOutline(
      sink.detailFeats,
      fid,
      projOuter,
      lmStyleIdx,
      Math.max(0.8, 0.95 * tileUnitsPerMeter),
      lm.ruined || part.role === 'subterranean'
        ? CITY_LINE_KIND['subterranean-outline']
        : CITY_LINE_KIND['landmark-outline'],
    );
  }
}

/** A settlement's landmarks, part by part. */
export function emitSettlementLandmarks(frame: SettlementTileFrame): void {
  const { geom, sink } = frame;
  const { originX, originY, tileUnitsPerMeter } = frame.place;
  const { styleIndex, wardStyleIndexById } = frame.styles;
  for (let li = 0; li < geom.landmarks.length; li++) {
    const lm = geom.landmarks[li]!;
    if (lm.minZoom > sink.zoomMax) continue;
    const [lMinX, lMinY, lMaxX, lMaxY] = lm.boundsMeters;
    const ltMinX = originX + lMinX * tileUnitsPerMeter;
    const ltMaxX = originX + lMaxX * tileUnitsPerMeter + 8 * tileUnitsPerMeter;
    const ltMinY = originY - lMaxY * tileUnitsPerMeter;
    const ltMaxY = originY - lMinY * tileUnitsPerMeter + 8 * tileUnitsPerMeter;
    if (ltMaxX < CLIP_MIN || ltMinX > CLIP_MAX || ltMaxY < CLIP_MIN || ltMinY > CLIP_MAX) {
      continue;
    }
    const lmStyleIdx = lm.styleIndex ?? wardStyleIndexById.get(lm.wardId) ?? styleIndex;
    for (let pi = 0; pi < lm.parts.length; pi++) emitLandmarkPart(frame, lm, pi, lmStyleIdx);
  }
}
