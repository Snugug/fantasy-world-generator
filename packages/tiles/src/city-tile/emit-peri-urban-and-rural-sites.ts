import type { CityFeatureSink } from './city-feature-sink.js';
import { lineClipMargin } from './clip-polygon-to-rect.js';
import type { CompileCityTileLayersArgs } from './compile-city-tile-layers-args.js';
import {
  emitCountrysideBuildings,
  emitCountrysideGroundAreas,
  emitCountrysideWaterLines,
  emitDirtTracks,
  emitEnclosures,
  emitMicroLabels,
} from './emit-countryside-shapes.js';
import { pushClippedPoly } from './city-feature-sink.js';
import type { SettlementPlacement, SettlementTileFrame } from './settlement-tile-frame.js';
import {
  CITY_POLY_ROLE,
  type CityMicroLabel,
  degToRad,
  lonLatToTileLocal,
  type RealizedRuralSiteGeometry,
  type RuralSite,
} from '@fantasy-maps/core';

/** A settlement's peri-urban belt: fields, orchards, pastures, enclosures, canals and rural craft buildings. */
export function emitSettlementPeriUrbanBelt(frame: SettlementTileFrame): void {
  const pu = frame.geom.periUrban;
  if (!pu) return;
  const { place, sink } = frame;
  const { lineClipMax, lineClipMin, originX, originY, tileUnitsPerMeter } = place;
  const { styleIndex } = frame.styles;
  const [pMinX, pMinY, pMaxX, pMaxY] = pu.boundsMeters;
  const ptMinX = originX + pMinX * tileUnitsPerMeter;
  const ptMaxX = originX + pMaxX * tileUnitsPerMeter;
  const ptMinY = originY - pMaxY * tileUnitsPerMeter;
  const ptMaxY = originY - pMinY * tileUnitsPerMeter;
  if (ptMaxX < lineClipMin || ptMinX > lineClipMax || ptMaxY < lineClipMin || ptMinY > lineClipMax) return;
  emitCountrysideGroundAreas(sink, place, pu.groundAreas, 0, styleIndex);
  emitCountrysideWaterLines(sink, place, pu.waterLines, 0, styleIndex);
  emitDirtTracks(sink, place, pu.streets ?? [], 1_500_000, styleIndex, 1.2);
  emitEnclosures(sink, place, pu.enclosures, 0, styleIndex);
  emitCountrysideBuildings(sink, place, pu.buildings, 0, styleIndex, false);
}

const wardOrLandmarkLabelCategory = (lbl: CityMicroLabel): number => (lbl.kind === 'ward' ? 20 : 21);

/** A settlement's ward and landmark micro-labels. */
export function emitSettlementMicroLabels(frame: SettlementTileFrame): void {
  emitMicroLabels(frame.sink, frame.place, frame.geom.labels, frame.s.id * 1000, wardOrLandmarkLabelCategory);
}

/** Where rural site `site` falls in the sink's tile, or null when its bounds miss the tile. */
function placeRuralSiteInTile(sink: CityFeatureSink, site: RuralSite, rGeom: RealizedRuralSiteGeometry): SettlementPlacement | null {
  const { coord, radiusM } = sink;
  const [originX, originY] = lonLatToTileLocal(site.lon, site.lat, coord, 4096);
  const cosLat = Math.max(1e-4, Math.cos(degToRad(site.lat)));
  const tileUnitsPerMeter = (4096 * 2 ** coord.z) / (2 * Math.PI * radiusM * cosLat);
  const ruralLinePad = lineClipMargin(tileUnitsPerMeter, 8);
  const lineClipMin = -ruralLinePad;
  const lineClipMax = 4096 + ruralLinePad;
  const [rMinX, rMinY, rMaxX, rMaxY] = rGeom.boundsMeters;
  const rtMinX = originX + rMinX * tileUnitsPerMeter;
  const rtMaxX = originX + rMaxX * tileUnitsPerMeter;
  const rtMinY = originY - rMaxY * tileUnitsPerMeter;
  const rtMaxY = originY - rMinY * tileUnitsPerMeter;
  if (rtMaxX < lineClipMin || rtMinX > lineClipMax || rtMaxY < lineClipMin || rtMinY > lineClipMax) {
    return null;
  }
  return { originX, originY, tileUnitsPerMeter, lineClipMin, lineClipMax };
}

const ruralLabelCategory = (): number => 20;

/**
 * Countryside rural site complexes (farms, orchards, pastures, mines, quarries, saltworks, mills,
 * kilns, smelters, tanneries) near the tile.
 */
export function emitRuralSites(args: CompileCityTileLayersArgs, sink: CityFeatureSink, ruralCandidates: readonly RuralSite[]): void {
  for (const site of ruralCandidates) {
    const rGeom: RealizedRuralSiteGeometry | null = args.resolveRuralSiteGeometry?.(args.state, site) ?? null;
    if (!rGeom) continue;
    const place = placeRuralSiteInTile(sink, site, rGeom);
    if (!place) continue;
    const rStyleIdx = rGeom.styleIndex;
    emitCountrysideGroundAreas(sink, place, rGeom.groundAreas, 2_000_000, rStyleIdx);
    for (const wa of rGeom.waterAreas) {
      if (wa.minZoom > sink.zoomMax) continue;
      pushClippedPoly(
        sink.waterFeats,
        2_100_000 + wa.id,
        wa.ring,
        wa.holes,
        place.originX,
        place.originY,
        place.tileUnitsPerMeter,
        rStyleIdx,
        CITY_POLY_ROLE[wa.kind],
        wa.minZoom * 10,
      );
    }
    emitCountrysideWaterLines(sink, place, rGeom.waterLines, 2_200_000, rStyleIdx);
    emitDirtTracks(sink, place, rGeom.streets, 2_300_000, rStyleIdx, 0.8);
    emitEnclosures(sink, place, rGeom.walls, 2_400_000, rStyleIdx);
    emitCountrysideBuildings(sink, place, rGeom.buildings, 2_500_000, rStyleIdx, true);
    emitMicroLabels(sink, place, rGeom.labels, 2_600_000, ruralLabelCategory);
  }
}
