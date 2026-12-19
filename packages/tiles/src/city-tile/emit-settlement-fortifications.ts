import { pushClippedPoly } from './city-feature-sink.js';
import { projectQuantizedPairs } from './clip-polyline-to-rect.js';
import { clipRunsToTileWithPhase } from './clip-runs-with-phase.js';
import type { SettlementTileFrame } from './settlement-tile-frame.js';
import { CITY_LINE_KIND, CITY_POLY_ROLE } from '@fantasy-maps/core';

/** A settlement's walls, each in its material (or as a ruin). */
export function emitSettlementWalls(frame: SettlementTileFrame): void {
  const { geom, q, qBoxes, sink } = frame;
  const { lineClipMax, lineClipMin, originX, originY, tileUnitsPerMeter } = frame.place;
  for (let wi = 0; wi < geom.walls.length; wi++) {
    const wall = geom.walls[wi]!;
    if (wall.minZoom > sink.zoomMax) continue;
    const bb = wi * 4;
    if (
      qBoxes.walls[bb + 2]! < q.lineMinX ||
      qBoxes.walls[bb]! > q.lineMaxX ||
      qBoxes.walls[bb + 3]! < q.lineMinY ||
      qBoxes.walls[bb + 1]! > q.lineMaxY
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
      sink.wallFeats.push({
        id: wall.id,
        type: 2,
        tags: {
          category: wall.styleIndex ?? frame.styles.wallStyleIdx,
          scalarA: wall.thicknessMeters * tileUnitsPerMeter,
          scalarB: lineKind,
          runStartDists: clipped.runStartDists,
        },
        geometry: clipped.geometry,
      });
    }
  }
}

/** A settlement's towers, gatehouses and bastions, drawn with its buildings. */
export function emitSettlementFortNodes(frame: SettlementTileFrame): void {
  const { geom, q, qBoxes, sink } = frame;
  const { originX, originY, tileUnitsPerMeter } = frame.place;
  for (let fi = 0; fi < geom.fortNodes.length; fi++) {
    const fn = geom.fortNodes[fi]!;
    if (fn.minZoom > sink.zoomMax) continue;
    const bb = fi * 4;
    if (
      qBoxes.fortNodes[bb + 2]! < q.tileMinX ||
      qBoxes.fortNodes[bb]! > q.tileMaxX ||
      qBoxes.fortNodes[bb + 3]! < q.tileMinY ||
      qBoxes.fortNodes[bb + 1]! > q.tileMaxY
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
      sink.buildingFeats,
      100_000 + fn.id,
      fn.ring,
      undefined,
      originX,
      originY,
      tileUnitsPerMeter,
      fn.styleIndex ?? frame.styles.wallStyleIdx,
      role,
      fn.minZoom * 10 + (fn.ruined ? 3 : 0),
    );
  }
}
