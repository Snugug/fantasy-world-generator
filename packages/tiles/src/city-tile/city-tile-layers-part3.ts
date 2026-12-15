import { CLIP_MAX, CLIP_MIN, lineClipMargin } from './clip-polygon-to-rect.js';
import { buildingRoleCode, projectQuantizedPairs, shiftProjectedRing } from './clip-polyline-to-rect.js';
import { clipRunsToTileWithPhase } from './clip-runs-with-phase.js';
import type { CompileCityTileLayersArgs } from './compile-city-tile-layers-args.js';
import type { CityTileLayersPushClippedPoly } from './push-clipped-poly.js';
import type { CityTileLayersRuralCandidates } from './rural-candidates.js';
import {
  BUFFER_STOP_LINE_KIND,
  CHECK_RAIL_LINE_KIND,
  RAIL_BRIDGE_DECK_LINE_KIND,
  SWITCH_TIMBER_LINE_KIND,
} from './split-at-throat.js';
import { CITY_LINE_KIND, CITY_POLY_ROLE, degToRad, lonLatToTileLocal, type RealizedRuralSiteGeometry } from '@fantasy-maps/core';

/** Part of `compileCityTileLayers`: Set-up. */
export function cityTileLayersCityTileLayersPart3(
  args: CompileCityTileLayersArgs, ruralCandidatesPart: CityTileLayersRuralCandidates,
  pushClippedPolyPart: CityTileLayersPushClippedPoly,
) {
  const { coord, resolveRuralSiteGeometry, state } = args;
  const { ruralCandidates } = ruralCandidatesPart;
  const {
    buildingFeats, groundFeats, microLabelFeats, pushClippedPoly, pushClippedProjectedPoly, pushClosedOutline, radiusM, railTrackFeats,
    shadowFeats, streetFeats, wallFeats, waterFeats, zoomMax,
  } = pushClippedPolyPart;
  // Countryside RuralSite complexes (farms, orchards, pastures, mines, quarries, saltworks, mills, kilns, smelters, tanneries)
  for (const site of ruralCandidates) {
    const rGeom: RealizedRuralSiteGeometry | null = resolveRuralSiteGeometry?.(state, site) ?? null;
    if (!rGeom) continue;

    const [originX, originY] = lonLatToTileLocal(site.lon, site.lat, coord, 4096);
    const cosLat = Math.max(1e-4, Math.cos(degToRad(site.lat)));
    const tileUnitsPerMeter = (4096 * 2 ** coord.z) / (2 * Math.PI * radiusM * cosLat);
    const ruralLinePad = lineClipMargin(tileUnitsPerMeter, 8);
    const ruralLineMin = -ruralLinePad;
    const ruralLineMax = 4096 + ruralLinePad;
    const [rMinX, rMinY, rMaxX, rMaxY] = rGeom.boundsMeters;
    const rtMinX = originX + rMinX * tileUnitsPerMeter;
    const rtMaxX = originX + rMaxX * tileUnitsPerMeter;
    const rtMinY = originY - rMaxY * tileUnitsPerMeter;
    const rtMaxY = originY - rMinY * tileUnitsPerMeter;
    if (rtMaxX < ruralLineMin || rtMinX > ruralLineMax || rtMaxY < ruralLineMin || rtMinY > ruralLineMax) {
      continue;
    }

    const rStyleIdx = rGeom.styleIndex;
    const rOutlineW = Math.max(0.6, 0.7 * tileUnitsPerMeter);

    for (const g of rGeom.groundAreas) {
      if (g.minZoom > zoomMax) continue;
      pushClippedPoly(
        groundFeats,
        2_000_000 + g.id,
        g.ring,
        g.holes,
        originX,
        originY,
        tileUnitsPerMeter,
        g.styleIndex ?? rStyleIdx,
        CITY_POLY_ROLE[g.kind],
        g.minZoom * 10 + (g.tone & 3),
      );
    }
    for (const wa of rGeom.waterAreas) {
      if (wa.minZoom > zoomMax) continue;
      pushClippedPoly(
        waterFeats,
        2_100_000 + wa.id,
        wa.ring,
        wa.holes,
        originX,
        originY,
        tileUnitsPerMeter,
        rStyleIdx,
        CITY_POLY_ROLE[wa.kind],
        wa.minZoom * 10,
      );
    }
    for (const wl of rGeom.waterLines) {
      if (wl.minZoom > zoomMax) continue;
      const proj = projectQuantizedPairs(wl.coords, originX, originY, tileUnitsPerMeter);
      const clipped = clipRunsToTileWithPhase([proj], ruralLineMin, ruralLineMax);
      if (clipped.geometry.length === 0) continue;
      streetFeats.push({
        id: 2_200_000 + wl.id,
        type: 2,
        tags: {
          category: rStyleIdx,
          scalarA: Math.max(1.2, wl.widthMeters * tileUnitsPerMeter),
          scalarB: CITY_LINE_KIND['water-line'],
          runStartDists: clipped.runStartDists,
        },
        geometry: clipped.geometry,
      });
    }
    for (const st of rGeom.streets) {
      if (st.minZoom > zoomMax) continue;
      const proj = projectQuantizedPairs(st.coords, originX, originY, tileUnitsPerMeter);
      const clipped = clipRunsToTileWithPhase([proj], ruralLineMin, ruralLineMax);
      if (clipped.geometry.length === 0) continue;
      streetFeats.push({
        id: 2_300_000 + st.id,
        type: 2,
        tags: {
          category: rStyleIdx,
          scalarA: Math.max(0.8, st.widthMeters * tileUnitsPerMeter),
          // Render countryside internal farm/mine/ranch lanes as unpaved dirt tracks (lineKind 39)
          // matching incoming trails & cart roads instead of bright paved urban streets!
          scalarB: 39,
          runStartDists: clipped.runStartDists,
        },
        geometry: clipped.geometry,
      });
    }
    for (const w of rGeom.walls) {
      if (w.minZoom > zoomMax) continue;
      const proj = projectQuantizedPairs(w.coords, originX, originY, tileUnitsPerMeter);
      const clipped = clipRunsToTileWithPhase([proj], ruralLineMin, ruralLineMax);
      if (clipped.geometry.length === 0) continue;
      const matKind =
        w.enclosureRank === 0
          ? w.material === 'living-thorn'
            ? 36
            : w.material === 'dry-stone' || w.material === 'ashlar-masonry'
              ? 37
              : 38
          : w.material === 'none'
            ? CITY_LINE_KIND['earthwork']
            : CITY_LINE_KIND[w.material];
      wallFeats.push({
        id: 2_400_000 + w.id,
        type: 2,
        tags: {
          category: w.styleIndex ?? rStyleIdx,
          scalarA: w.thicknessMeters * tileUnitsPerMeter,
          scalarB: matKind,
          runStartDists: clipped.runStartDists,
        },
        geometry: clipped.geometry,
      });
    }
    for (const b of rGeom.buildings) {
      if (b.minZoom > zoomMax) continue;
      const bStyleIdx = b.styleIndex ?? rStyleIdx;
      const shOff = 1.8 * b.heightClass * tileUnitsPerMeter;
      const projOuter = projectQuantizedPairs(b.ring, originX, originY, tileUnitsPerMeter);
      const projHoles = b.holes
        ? b.holes.map((h) => projectQuantizedPairs(h, originX, originY, tileUnitsPerMeter))
        : null;
      pushClippedProjectedPoly(
        shadowFeats,
        2_500_000 + b.id,
        shiftProjectedRing(projOuter, shOff, shOff),
        projHoles ? projHoles.map((h) => shiftProjectedRing(h, shOff, shOff)) : null,
        bStyleIdx,
        CITY_POLY_ROLE.shadow,
        b.minZoom * 10 + b.heightClass,
      );
      const emitted = pushClippedProjectedPoly(
        buildingFeats,
        2_500_000 + b.id,
        projOuter,
        projHoles,
        bStyleIdx,
        buildingRoleCode(b.kind),
        b.minZoom * 10 + (b.roofTone & 3),
      );
      if (emitted && coord.z >= 10) {
        pushClosedOutline(
          2_500_000 + b.id,
          projOuter,
          bStyleIdx,
          rOutlineW,
          CITY_LINE_KIND['building-outline'],
        );
      }
    }
    for (const lbl of rGeom.labels) {
      if (lbl.minZoom > coord.z) continue;
      const lx = originX + lbl.xMeters * tileUnitsPerMeter;
      const ly = originY - lbl.yMeters * tileUnitsPerMeter;
      if (lx < CLIP_MIN || lx > CLIP_MAX || ly < CLIP_MIN || ly > CLIP_MAX) continue;
      microLabelFeats.push({
        id: 2_600_000 + lbl.id,
        type: 1,
        tags: {
          name: lbl.text,
          category: 20,
          minZoom: lbl.minZoom,
          priority: lbl.priority,
        },
        geometry: [[lx, ly]],
      });
    }
  }
  // Sort city streets by visual hierarchy so multi-pass casing/deck rendering fuses arterials
  // cleanly over secondary streets and alleys, with bridges and rail spurs on top.
  if (streetFeats.length > 1) {
    const lineKindPriority = (kind: number): number => {
      switch (kind) {
        case CITY_LINE_KIND['water-line']:
          return 0;
        case CITY_LINE_KIND.subterranean:
          return 1;
        case CITY_LINE_KIND.alley:
          return 2;
        case CITY_LINE_KIND.secondary:
          return 3;
        case CITY_LINE_KIND['canopy-walk']:
          return 4;
        case CITY_LINE_KIND.causeway:
          return 5;
        case CITY_LINE_KIND.arterial:
          return 6;
        case CITY_LINE_KIND.bridge:
          return 7;
        case CITY_LINE_KIND['rail-spur']:
          return 8;
        default:
          return 3;
      }
    };
    streetFeats.sort(
      (a, b) =>
        lineKindPriority(Number(a.tags?.scalarB ?? 0)) -
        lineKindPriority(Number(b.tags?.scalarB ?? 0)),
    );
  }
  // Ensure railway bridge stone decks render beneath tracks, switch timbers cleanly with tracks, and check rails/buffer stops last.
  if (railTrackFeats.length > 1) {
    const railOrder = (k: number): number =>
      k === RAIL_BRIDGE_DECK_LINE_KIND
        ? 0
        : k === SWITCH_TIMBER_LINE_KIND
          ? 2
          : k === CHECK_RAIL_LINE_KIND || k === BUFFER_STOP_LINE_KIND
            ? 3
            : 1;
    railTrackFeats.sort((a, b) => railOrder(Number(a.tags?.scalarB ?? 0)) - railOrder(Number(b.tags?.scalarB ?? 0)));
  }
}

export type CityTileLayersCityTileLayersPart3 = ReturnType<typeof cityTileLayersCityTileLayersPart3>;
