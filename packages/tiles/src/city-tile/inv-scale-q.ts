import type { CityTileLayersGeomBMinX } from './b-min-x.js';
import type { CityTileLayersGeomBuildingFeats } from './building-feats.js';
import { CLIP_MAX, CLIP_MIN } from './clip-polygon-to-rect.js';
import { getCityQuantizedBBoxes, projectQuantizedPairs } from './clip-polyline-to-rect.js';
import { clipRunsToTileWithPhase } from './clip-runs-with-phase.js';
import {
  BUFFER_STOP_LINE_KIND,
  CROSSING_RAILS_LINE_KIND,
  LEVEL_CROSSING_LINE_KIND,
  PLATFORM_EDGE_LINE_KIND,
  PLATFORM_EDGE_WIDTH_M,
  RAIL_BRIDGE_DECK_LINE_KIND,
  RAIL_BRIDGE_LINE_KIND,
  RAIL_BRIDGE_SHADOW_SCALE,
} from './split-at-throat.js';
import { getSettlementBufferStops } from './station-buffer-stops.js';
import { emitStationTrackworkFeatures } from './station-trackwork-emit.js';
import { CITY_LINE_KIND, CITY_METER_SCALE, CITY_POLY_ROLE } from '@fantasy-maps/core';

/**
 * Part of `cityTileLayersGeom`: `invScaleQ`, `qTileMinX`, `qTileMaxX`, `qTileMinY`, `qTileMaxY`, `qStrictMinX` and what goes with them.
 */
export function cityTileLayersGeomInvScaleQ(buildingFeatsPart: CityTileLayersGeomBuildingFeats, bMinXPart: CityTileLayersGeomBMinX) {
  const {
    buildingFeats, coord, geom, groundFeats, pushClippedPoly, pushClosedOutline, railDetailFeats, railGroundFeats, railTrackFeats,
    streetFeats, wallFeats, waterFeats, zoomMax,
  } = buildingFeatsPart;
  const { lineClipMax, lineClipMin, originX, originY, tileUnitsPerMeter } = bMinXPart;
  // Tile clip rect in quantized city coordinates (with 1-unit rounding slack for exactness)
  const invScaleQ = CITY_METER_SCALE / tileUnitsPerMeter;
  const qTileMinX = (CLIP_MIN - originX) * invScaleQ - 1;
  const qTileMaxX = (CLIP_MAX - originX) * invScaleQ + 1;
  const qTileMinY = (originY - CLIP_MAX) * invScaleQ - 1;
  const qTileMaxY = (originY - CLIP_MIN) * invScaleQ + 1;
  const qLineMinX = (lineClipMin - originX) * invScaleQ - 1;
  const qLineMaxX = (lineClipMax - originX) * invScaleQ + 1;
  const qLineMinY = (originY - lineClipMax) * invScaleQ - 1;
  const qLineMaxY = (originY - lineClipMin) * invScaleQ + 1;
  // Strict interior bounds (no clipping needed when inside)
  const qStrictMinX = (CLIP_MIN - originX) * invScaleQ + 1;
  const qStrictMaxX = (CLIP_MAX - originX) * invScaleQ - 1;
  const qStrictMinY = (originY - CLIP_MAX) * invScaleQ + 1;
  const qStrictMaxY = (originY - CLIP_MIN) * invScaleQ - 1;
  const qBoxes = getCityQuantizedBBoxes(geom!);
  const styleIndex = geom!.styleIndex;
  const streetStyleIdx = geom!.streetStyleIndex ?? styleIndex;
  const wallStyleIdx = geom!.wallStyleIndex ?? styleIndex;
  const wardStyleIndexById = new Map<string, number>();
  for (let wi = 0; wi < geom!.wards.length; wi++) {
    const w = geom!.wards[wi]!;
    wardStyleIndexById.set(w.wardId, w.styleIndex ?? styleIndex);
  }
  // 1. Ground areas
  for (let gi = 0; gi < geom!.groundAreas.length; gi++) {
    const g = geom!.groundAreas[gi]!;
    if (g.minZoom > zoomMax) continue;
    const bb = gi * 4;
    if (
      qBoxes.groundAreas[bb + 2]! < qTileMinX ||
      qBoxes.groundAreas[bb]! > qTileMaxX ||
      qBoxes.groundAreas[bb + 3]! < qTileMinY ||
      qBoxes.groundAreas[bb + 1]! > qTileMaxY
    ) {
      continue;
    }
    const gStyleIdx = g.styleIndex ?? wardStyleIndexById.get(g.wardId) ?? styleIndex;
    const isRailGround =
      g.kind === 'platform' ||
      (g.kind === 'park' && g.tone === 2 && g.minZoom <= 9) ||
      (g.kind === 'canopy-zone' && g.tone === 3 && g.styleIndex === undefined);
    const projOuter = pushClippedPoly(
      isRailGround ? railGroundFeats : groundFeats,
      g.id,
      g.ring,
      g.holes,
      originX,
      originY,
      tileUnitsPerMeter,
      gStyleIdx,
      CITY_POLY_ROLE[g.kind],
      g.minZoom * 10 + (g.tone & 3),
    );
    // A platform's edge: its coping, emitted into Rail-toggle-gated city-rail-details.
    if (projOuter && g.kind === 'platform') {
      pushClosedOutline(g.id, projOuter, gStyleIdx, PLATFORM_EDGE_WIDTH_M * tileUnitsPerMeter, PLATFORM_EDGE_LINE_KIND, railDetailFeats);
    }
  }
  // 2. Water areas
  for (let wi = 0; wi < geom!.waterAreas.length; wi++) {
    const w = geom!.waterAreas[wi]!;
    if (w.minZoom > zoomMax) continue;
    const bb = wi * 4;
    if (
      qBoxes.waterAreas[bb + 2]! < qTileMinX ||
      qBoxes.waterAreas[bb]! > qTileMaxX ||
      qBoxes.waterAreas[bb + 3]! < qTileMinY ||
      qBoxes.waterAreas[bb + 1]! > qTileMaxY
    ) {
      continue;
    }
    pushClippedPoly(
      waterFeats,
      w.id,
      w.ring,
      w.holes,
      originX,
      originY,
      tileUnitsPerMeter,
      wallStyleIdx,
      CITY_POLY_ROLE[w.kind],
      w.minZoom * 10,
    );
  }
  // 3. Water lines & Streets
  for (let wli = 0; wli < geom!.waterLines.length; wli++) {
    const wl = geom!.waterLines[wli]!;
    if (wl.minZoom > zoomMax) continue;
    const bb = wli * 4;
    if (
      qBoxes.waterLines[bb + 2]! < qLineMinX ||
      qBoxes.waterLines[bb]! > qLineMaxX ||
      qBoxes.waterLines[bb + 3]! < qLineMinY ||
      qBoxes.waterLines[bb + 1]! > qLineMaxY
    ) {
      continue;
    }
    const proj = projectQuantizedPairs(wl.coords, originX, originY, tileUnitsPerMeter);
    const clipped = clipRunsToTileWithPhase([proj], lineClipMin, lineClipMax);
    if (clipped.geometry.length > 0) {
      streetFeats.push({
        id: wl.id,
        type: 2,
        tags: {
          category: wallStyleIdx,
          scalarA: wl.widthMeters * tileUnitsPerMeter,
          scalarB: CITY_LINE_KIND['water-line'],
          runStartDists: clipped.runStartDists,
        },
        geometry: clipped.geometry,
      });
    }
  }
  for (let sti = 0; sti < geom!.streets.length; sti++) {
    const st = geom!.streets[sti]!;
    if (st.minZoom > zoomMax) continue;
    const bb = sti * 4;
    if (
      qBoxes.streets[bb + 2]! < qLineMinX ||
      qBoxes.streets[bb]! > qLineMaxX ||
      qBoxes.streets[bb + 3]! < qLineMinY ||
      qBoxes.streets[bb + 1]! > qLineMaxY
    ) {
      continue;
    }
    const proj = projectQuantizedPairs(st.coords, originX, originY, tileUnitsPerMeter);
    const clipped = clipRunsToTileWithPhase([proj], lineClipMin, lineClipMax);
    const runs = clipped.geometry;
    if (runs.length > 0 && st.railCrossing && coord.z >= 10) {
      // Over the railway: drawn above the rail layers (city-rail-details), the street running on beneath.
      const tierKey = st.tier === 'secondary' || st.tier === 'alley' || st.tier === 'canopy-walk' ? st.tier : 'arterial';
      const bridge = st.railCrossing === 'bridge';
      railDetailFeats.push({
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
          runStartDists: clipped.runStartDists,
        },
        geometry: runs,
      });
    } else if (runs.length > 0 && st.railBridge) {
      // Railway bridge deck beneath freight tracks: Rail-toggle-gated.
      railTrackFeats.push({
        id: st.id,
        type: 2,
        tags: {
          category: streetStyleIdx,
          scalarA: st.widthMeters * tileUnitsPerMeter,
          scalarB: RAIL_BRIDGE_DECK_LINE_KIND,
          runStartDists: clipped.runStartDists,
        },
        geometry: runs,
      });
    } else if (st.freight || st.tier === 'rail-spur') {
      // Handled cohesively by `emitStationTrackworkFeatures` (unified switch timbers, check rails, throat continuity).
    } else if (runs.length > 0) {
      streetFeats.push({
        id: st.id,
        type: 2,
        tags: {
          category: streetStyleIdx,
          scalarA: st.widthMeters * tileUnitsPerMeter,
          scalarB: CITY_LINE_KIND[st.tier],
          runStartDists: clipped.runStartDists,
        },
        geometry: runs,
      });
    }
  }
  emitStationTrackworkFeatures(
    geom!,
    zoomMax,
    coord.z,
    originX,
    originY,
    tileUnitsPerMeter,
    lineClipMin,
    lineClipMax,
    streetStyleIdx,
    railTrackFeats,
  );
  if (coord.z >= 14) {
    const bufferStops = getSettlementBufferStops(geom!);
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
      railTrackFeats.push({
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
  // 4. Walls & Fort nodes
  for (let wi = 0; wi < geom!.walls.length; wi++) {
    const wall = geom!.walls[wi]!;
    if (wall.minZoom > zoomMax) continue;
    const bb = wi * 4;
    if (
      qBoxes.walls[bb + 2]! < qLineMinX ||
      qBoxes.walls[bb]! > qLineMaxX ||
      qBoxes.walls[bb + 3]! < qLineMinY ||
      qBoxes.walls[bb + 1]! > qLineMaxY
    ) {
      continue;
    }
    const proj = projectQuantizedPairs(wall.coords, originX, originY, tileUnitsPerMeter);
    const clipped = clipRunsToTileWithPhase([proj], lineClipMin, lineClipMax);
    if (clipped.geometry.length > 0) {
      const lineKind = wall.ruined
        ? CITY_LINE_KIND['ruined-wall']
        : wall.material === 'none'
          ? CITY_LINE_KIND['ashlar-masonry']
          : CITY_LINE_KIND[wall.material];
      wallFeats.push({
        id: wall.id,
        type: 2,
        tags: {
          category: wall.styleIndex ?? wallStyleIdx,
          scalarA: wall.thicknessMeters * tileUnitsPerMeter,
          scalarB: lineKind,
          runStartDists: clipped.runStartDists,
        },
        geometry: clipped.geometry,
      });
    }
  }
  for (let fi = 0; fi < geom!.fortNodes.length; fi++) {
    const fn = geom!.fortNodes[fi]!;
    if (fn.minZoom > zoomMax) continue;
    const bb = fi * 4;
    if (
      qBoxes.fortNodes[bb + 2]! < qTileMinX ||
      qBoxes.fortNodes[bb]! > qTileMaxX ||
      qBoxes.fortNodes[bb + 3]! < qTileMinY ||
      qBoxes.fortNodes[bb + 1]! > qTileMaxY
    ) {
      continue;
    }
    const role = fn.ruined
      ? CITY_POLY_ROLE['ruin-masonry']
      : fn.kind === 'gatehouse'
        ? CITY_POLY_ROLE['fort-gatehouse']
        : fn.kind === 'bastion'
          ? CITY_POLY_ROLE['fort-bastion']
          : CITY_POLY_ROLE['fort-tower'];
    pushClippedPoly(
      buildingFeats,
      100_000 + fn.id,
      fn.ring,
      undefined,
      originX,
      originY,
      tileUnitsPerMeter,
      fn.styleIndex ?? wallStyleIdx,
      role,
      fn.minZoom * 10 + (fn.ruined ? 3 : 0),
    );
  }
  // 5. Buildings + shadows + crisp outlines
  const outlineWidth = Math.max(0.6, 0.7 * tileUnitsPerMeter);
  const lmOutlineWidth = Math.max(0.8, 0.95 * tileUnitsPerMeter);
  // Max shadow shift in quantized city meters: 1.8 * heightClass(<=3) * CITY_METER_SCALE + 2
  const maxShQ = 1.8 * 3 * CITY_METER_SCALE + 2;
  return {
    lmOutlineWidth, maxShQ, outlineWidth, qBoxes, qStrictMaxX, qStrictMaxY, qStrictMinX, qStrictMinY, qTileMaxX, qTileMaxY, qTileMinX,
    qTileMinY, styleIndex, wardStyleIndexById,
  };
}

export type CityTileLayersGeomInvScaleQ = ReturnType<typeof cityTileLayersGeomInvScaleQ>;
