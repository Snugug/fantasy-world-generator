import { pushClippedPoly, pushClosedOutline } from './city-feature-sink.js';
import { projectQuantizedPairs } from './clip-polyline-to-rect.js';
import { clipRunsToTileWithPhase } from './clip-runs-with-phase.js';
import type { SettlementTileFrame } from './settlement-tile-frame.js';
import { PLATFORM_EDGE_LINE_KIND, PLATFORM_EDGE_WIDTH_M } from './split-at-throat.js';
import { CITY_LINE_KIND, CITY_POLY_ROLE } from '@fantasy-maps/core';

/** A settlement's ground areas; station platforms and railway land go to the rail ground layer, platforms with their edge. */
export function emitSettlementGroundAreas(frame: SettlementTileFrame): void {
  const { geom, q, qBoxes, sink } = frame;
  const { originX, originY, tileUnitsPerMeter } = frame.place;
  const { styleIndex, wardStyleIndexById } = frame.styles;
  for (let gi = 0; gi < geom.groundAreas.length; gi++) {
    const g = geom.groundAreas[gi]!;
    if (g.minZoom > sink.zoomMax) continue;
    const bb = gi * 4;
    if (
      qBoxes.groundAreas[bb + 2]! < q.tileMinX ||
      qBoxes.groundAreas[bb]! > q.tileMaxX ||
      qBoxes.groundAreas[bb + 3]! < q.tileMinY ||
      qBoxes.groundAreas[bb + 1]! > q.tileMaxY
    ) {
      continue;
    }
    const gStyleIdx = g.styleIndex ?? wardStyleIndexById.get(g.wardId) ?? styleIndex;
    const isRailGround =
      g.kind === 'platform' ||
      (g.kind === 'park' && g.tone === 2 && g.minZoom <= 9) ||
      (g.kind === 'canopy-zone' && g.tone === 3 && g.styleIndex === undefined);
    const projOuter = pushClippedPoly(
      isRailGround ? sink.railGroundFeats : sink.groundFeats,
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
      pushClosedOutline(sink.railDetailFeats, g.id, projOuter, gStyleIdx, PLATFORM_EDGE_WIDTH_M * tileUnitsPerMeter, PLATFORM_EDGE_LINE_KIND);
    }
  }
}

/** A settlement's water areas. */
export function emitSettlementWaterAreas(frame: SettlementTileFrame): void {
  const { geom, q, qBoxes, sink } = frame;
  const { originX, originY, tileUnitsPerMeter } = frame.place;
  for (let wi = 0; wi < geom.waterAreas.length; wi++) {
    const w = geom.waterAreas[wi]!;
    if (w.minZoom > sink.zoomMax) continue;
    const bb = wi * 4;
    if (
      qBoxes.waterAreas[bb + 2]! < q.tileMinX ||
      qBoxes.waterAreas[bb]! > q.tileMaxX ||
      qBoxes.waterAreas[bb + 3]! < q.tileMinY ||
      qBoxes.waterAreas[bb + 1]! > q.tileMaxY
    ) {
      continue;
    }
    pushClippedPoly(
      sink.waterFeats,
      w.id,
      w.ring,
      w.holes,
      originX,
      originY,
      tileUnitsPerMeter,
      frame.styles.wallStyleIdx,
      CITY_POLY_ROLE[w.kind],
      w.minZoom * 10,
    );
  }
}

/** A settlement's water lines (canals, streams), drawn with its streets. */
export function emitSettlementWaterLines(frame: SettlementTileFrame): void {
  const { geom, q, qBoxes, sink } = frame;
  const { lineClipMax, lineClipMin, originX, originY, tileUnitsPerMeter } = frame.place;
  for (let wli = 0; wli < geom.waterLines.length; wli++) {
    const wl = geom.waterLines[wli]!;
    if (wl.minZoom > sink.zoomMax) continue;
    const bb = wli * 4;
    if (
      qBoxes.waterLines[bb + 2]! < q.lineMinX ||
      qBoxes.waterLines[bb]! > q.lineMaxX ||
      qBoxes.waterLines[bb + 3]! < q.lineMinY ||
      qBoxes.waterLines[bb + 1]! > q.lineMaxY
    ) {
      continue;
    }
    const proj = projectQuantizedPairs(wl.coords, originX, originY, tileUnitsPerMeter);
    const clipped = clipRunsToTileWithPhase([proj], lineClipMin, lineClipMax);
    if (clipped.geometry.length > 0) {
      sink.streetFeats.push({
        id: wl.id,
        type: 2,
        tags: {
          category: frame.styles.wallStyleIdx,
          scalarA: wl.widthMeters * tileUnitsPerMeter,
          scalarB: CITY_LINE_KIND['water-line'],
          runStartDists: clipped.runStartDists,
        },
        geometry: clipped.geometry,
      });
    }
  }
}
