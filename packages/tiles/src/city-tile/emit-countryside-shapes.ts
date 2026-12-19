import { type CityFeatureSink, pushClippedPoly, pushClippedProjectedPoly, pushClosedOutline } from './city-feature-sink.js';
import { CLIP_MAX, CLIP_MIN } from './clip-polygon-to-rect.js';
import { buildingRoleCode, projectQuantizedPairs, shiftProjectedRing } from './clip-polyline-to-rect.js';
import { clipRunsToTileWithPhase } from './clip-runs-with-phase.js';
import { buildingOutlineWidth } from './emit-settlement-buildings.js';
import type { SettlementPlacement } from './settlement-tile-frame.js';
import {
  CITY_LINE_KIND,
  CITY_POLY_ROLE,
  type CityBuildingFootprint,
  type CityGroundArea,
  type CityMicroLabel,
  type CityStreetSegment,
  type CityWallSegment,
  type CityWaterLine,
} from '@fantasy-maps/core';

// The shapes of the countryside (a town's peri-urban belt, a rural site): fields, ditches, dirt
// tracks, field enclosures and farm buildings. `idBase` keeps each group's feature ids apart.

/** Unpaved haul tracks, cart lanes and farm lanes: the rural dirt track line kind. */
const DIRT_TRACK_LINE_KIND = 39;

/** Fields, orchards, pastures and yards. */
export function emitCountrysideGroundAreas(
  sink: CityFeatureSink, place: SettlementPlacement, areas: readonly CityGroundArea[], idBase: number, defaultStyleIdx: number,
): void {
  for (const g of areas) {
    if (g.minZoom > sink.zoomMax) continue;
    pushClippedPoly(
      sink.groundFeats,
      idBase + g.id,
      g.ring,
      g.holes,
      place.originX,
      place.originY,
      place.tileUnitsPerMeter,
      g.styleIndex ?? defaultStyleIdx,
      CITY_POLY_ROLE[g.kind],
      g.minZoom * 10 + (g.tone & 3),
    );
  }
}

/** Ditches, leats and canals, never drawn thinner than 1.2 tile units. */
export function emitCountrysideWaterLines(
  sink: CityFeatureSink, place: SettlementPlacement, lines: readonly CityWaterLine[], idBase: number, styleIdx: number,
): void {
  const { lineClipMax, lineClipMin, originX, originY, tileUnitsPerMeter } = place;
  for (const wl of lines) {
    if (wl.minZoom > sink.zoomMax) continue;
    const proj = projectQuantizedPairs(wl.coords, originX, originY, tileUnitsPerMeter);
    const clipped = clipRunsToTileWithPhase([proj], lineClipMin, lineClipMax);
    if (clipped.geometry.length === 0) continue;
    sink.streetFeats.push({
      id: idBase + wl.id,
      type: 2,
      tags: {
        category: styleIdx,
        scalarA: Math.max(1.2, wl.widthMeters * tileUnitsPerMeter),
        scalarB: CITY_LINE_KIND['water-line'],
        runStartDists: clipped.runStartDists,
      },
      geometry: clipped.geometry,
    });
  }
}

/**
 * Lanes drawn as unpaved dirt tracks (matching incoming trails and cart roads, not paved urban
 * streets), never thinner than `minWidthTileUnits`.
 */
export function emitDirtTracks(
  sink: CityFeatureSink, place: SettlementPlacement, streets: readonly CityStreetSegment[], idBase: number, styleIdx: number,
  minWidthTileUnits: number,
): void {
  const { lineClipMax, lineClipMin, originX, originY, tileUnitsPerMeter } = place;
  for (const st of streets) {
    if (st.minZoom > sink.zoomMax) continue;
    const proj = projectQuantizedPairs(st.coords, originX, originY, tileUnitsPerMeter);
    const clipped = clipRunsToTileWithPhase([proj], lineClipMin, lineClipMax);
    if (clipped.geometry.length === 0) continue;
    sink.streetFeats.push({
      id: idBase + st.id,
      type: 2,
      tags: {
        category: styleIdx,
        scalarA: Math.max(minWidthTileUnits, st.widthMeters * tileUnitsPerMeter),
        scalarB: DIRT_TRACK_LINE_KIND,
        runStartDists: clipped.runStartDists,
      },
      geometry: clipped.geometry,
    });
  }
}

/**
 * The line kind of an enclosure. Field enclosures (enclosureRank 0) use dedicated physical-width
 * line kinds (36 hedgerow, 37 dry-stone field wall, 38 timber/earthen fence) so they scale smoothly
 * like a real map.
 */
function enclosureLineKind(enc: CityWallSegment): number {
  return enc.enclosureRank === 0
    ? enc.material === 'living-thorn'
      ? 36
      : enc.material === 'dry-stone' || enc.material === 'ashlar-masonry'
        ? 37
        : 38
    : enc.material === 'none'
      ? CITY_LINE_KIND['earthwork']
      : CITY_LINE_KIND[enc.material];
}

/** Hedgerows, field walls, fences and yard walls. */
export function emitEnclosures(
  sink: CityFeatureSink, place: SettlementPlacement, enclosures: readonly CityWallSegment[], idBase: number, defaultStyleIdx: number,
): void {
  const { lineClipMax, lineClipMin, originX, originY, tileUnitsPerMeter } = place;
  for (const enc of enclosures) {
    if (enc.minZoom > sink.zoomMax) continue;
    const proj = projectQuantizedPairs(enc.coords, originX, originY, tileUnitsPerMeter);
    const clipped = clipRunsToTileWithPhase([proj], lineClipMin, lineClipMax);
    if (clipped.geometry.length === 0) continue;
    sink.wallFeats.push({
      id: idBase + enc.id,
      type: 2,
      tags: {
        category: enc.styleIndex ?? defaultStyleIdx,
        scalarA: enc.thicknessMeters * tileUnitsPerMeter,
        scalarB: enclosureLineKind(enc),
        runStartDists: clipped.runStartDists,
      },
      geometry: clipped.geometry,
    });
  }
}

/**
 * Farm and craft buildings, each with its shadow and (from zoom 10) its outline. Courtyards are
 * cut out only `withCourtyards`.
 */
export function emitCountrysideBuildings(
  sink: CityFeatureSink, place: SettlementPlacement, buildings: readonly CityBuildingFootprint[], idBase: number, defaultStyleIdx: number,
  withCourtyards: boolean,
): void {
  const { originX, originY, tileUnitsPerMeter } = place;
  const outlineWidth = buildingOutlineWidth(tileUnitsPerMeter);
  for (const b of buildings) {
    if (b.minZoom > sink.zoomMax) continue;
    const bStyleIdx = b.styleIndex ?? defaultStyleIdx;
    const shOff = 1.8 * b.heightClass * tileUnitsPerMeter;
    const projOuter = projectQuantizedPairs(b.ring, originX, originY, tileUnitsPerMeter);
    const projHoles =
      withCourtyards && b.holes ? b.holes.map((h) => projectQuantizedPairs(h, originX, originY, tileUnitsPerMeter)) : null;
    pushClippedProjectedPoly(
      sink.shadowFeats,
      idBase + b.id,
      shiftProjectedRing(projOuter, shOff, shOff),
      projHoles ? projHoles.map((h) => shiftProjectedRing(h, shOff, shOff)) : null,
      bStyleIdx,
      CITY_POLY_ROLE.shadow,
      b.minZoom * 10 + b.heightClass,
    );
    const emitted = pushClippedProjectedPoly(
      sink.buildingFeats,
      idBase + b.id,
      projOuter,
      projHoles,
      bStyleIdx,
      buildingRoleCode(b.kind),
      b.minZoom * 10 + (b.roofTone & 3),
    );
    if (emitted && sink.coord.z >= 10) {
      pushClosedOutline(sink.detailFeats, idBase + b.id, projOuter, bStyleIdx, outlineWidth, CITY_LINE_KIND['building-outline']);
    }
  }
}

/** Micro-labels inside the tile; `categoryOf` gives each label's symbol category. */
export function emitMicroLabels(
  sink: CityFeatureSink, place: SettlementPlacement, labels: readonly CityMicroLabel[], idBase: number,
  categoryOf: (label: CityMicroLabel) => number,
): void {
  for (const lbl of labels) {
    if (lbl.minZoom > sink.coord.z) continue;
    const lx = place.originX + lbl.xMeters * place.tileUnitsPerMeter;
    const ly = place.originY - lbl.yMeters * place.tileUnitsPerMeter;
    if (lx < CLIP_MIN || lx > CLIP_MAX || ly < CLIP_MIN || ly > CLIP_MAX) continue;
    sink.microLabelFeats.push({
      id: idBase + lbl.id,
      type: 1,
      tags: {
        name: lbl.text,
        category: categoryOf(lbl),
        minZoom: lbl.minZoom,
        priority: lbl.priority,
      },
      geometry: [[lx, ly]],
    });
  }
}
