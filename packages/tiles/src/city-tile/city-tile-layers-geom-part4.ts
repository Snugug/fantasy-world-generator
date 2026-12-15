import type { CityTileLayersGeomBMinX } from './b-min-x.js';
import type { CityTileLayersGeomBuildingFeats } from './building-feats.js';
import type { CityTileLayersGeomArgs } from './city-tile-layers-geom-args.js';
import { CLIP_MAX, CLIP_MIN } from './clip-polygon-to-rect.js';
import {
  buildingRoleCode,
  landmarkRoleCode,
  projectQuantizedPairs,
  shiftProjectedRing,
} from './clip-polyline-to-rect.js';
import { clipRunsToTileWithPhase } from './clip-runs-with-phase.js';
import type { CityTileLayersGeomInvScaleQ } from './inv-scale-q.js';
import { CITY_LINE_KIND, CITY_POLY_ROLE } from '@fantasy-maps/core';

/** Part of `cityTileLayersGeom`: Set-up. */
export function cityTileLayersGeomCityTileLayersGeomPart4(
  given: CityTileLayersGeomArgs, buildingFeatsPart: CityTileLayersGeomBuildingFeats, bMinXPart: CityTileLayersGeomBMinX,
  invScaleQPart: CityTileLayersGeomInvScaleQ,
) {
  const { s } = given;
  const {
    buildingFeats, coord, detailFeats, geom, groundFeats, microLabelFeats, pushClippedPoly, pushClippedProjectedPoly, pushClosedOutline,
    shadowFeats, streetFeats, wallFeats, zoomMax,
  } = buildingFeatsPart;
  const { lineClipMax, lineClipMin, originX, originY, tileUnitsPerMeter } = bMinXPart;
  const {
    lmOutlineWidth, maxShQ, outlineWidth, qBoxes, qStrictMaxX, qStrictMaxY, qStrictMinX, qStrictMinY, qTileMaxX, qTileMaxY, qTileMinX,
    qTileMinY, styleIndex, wardStyleIndexById,
  } = invScaleQPart;
  for (let bi = 0; bi < geom!.buildings.length; bi++) {
    const b = geom!.buildings[bi]!;
    if (b.minZoom > zoomMax) continue;
    const bb = bi * 4;
    const bx0 = qBoxes.buildings[bb]!;
    const by0 = qBoxes.buildings[bb + 1]!;
    const bx1 = qBoxes.buildings[bb + 2]!;
    const by1 = qBoxes.buildings[bb + 3]!;
    // Shadow shifts +shOff in tile X (+qX) and +shOff in tile Y (-qY)
    if (
      bx1 + maxShQ < qTileMinX ||
      bx0 > qTileMaxX ||
      by1 < qTileMinY ||
      by0 - maxShQ > qTileMaxY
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
      shadowFeats,
      b.id,
      shiftProjectedRing(projOuter, shOff, shOff),
      projHoles ? projHoles.map((h) => shiftProjectedRing(h, shOff, shOff)) : null,
      bStyleIdx,
      CITY_POLY_ROLE.shadow,
      b.minZoom * 10 + b.heightClass,
    );

    const emittedBuilding = pushClippedProjectedPoly(
      buildingFeats,
      b.id,
      projOuter,
      projHoles,
      bStyleIdx,
      buildingRoleCode(b.kind),
      b.minZoom * 10 + (b.roofTone & 3),
    );
    if (emittedBuilding && coord.z >= 10) {
      const strictlyInside =
        bx0 >= qStrictMinX && bx1 <= qStrictMaxX && by0 >= qStrictMinY && by1 <= qStrictMaxY;
      pushClosedOutline(
        b.id,
        projOuter,
        bStyleIdx,
        outlineWidth,
        CITY_LINE_KIND['building-outline'],
        detailFeats,
        strictlyInside,
      );
      if (projHoles) {
        for (let hi = 0; hi < projHoles.length; hi++) {
          pushClosedOutline(
            b.id,
            projHoles[hi]!,
            bStyleIdx,
            outlineWidth * 0.85,
            CITY_LINE_KIND['courtyard-outline'],
            detailFeats,
            strictlyInside,
          );
        }
      }
    }
  }
  // 6. Landmarks + shadows + outlines
  for (let li = 0; li < geom!.landmarks.length; li++) {
    const lm = geom!.landmarks[li]!;
    if (lm.minZoom > zoomMax) continue;
    const [lMinX, lMinY, lMaxX, lMaxY] = lm.boundsMeters;
    const ltMinX = originX + lMinX * tileUnitsPerMeter;
    const ltMaxX = originX + lMaxX * tileUnitsPerMeter + 8 * tileUnitsPerMeter;
    const ltMinY = originY - lMaxY * tileUnitsPerMeter;
    const ltMaxY = originY - lMinY * tileUnitsPerMeter + 8 * tileUnitsPerMeter;
    if (ltMaxX < CLIP_MIN || ltMinX > CLIP_MAX || ltMaxY < CLIP_MIN || ltMinY > CLIP_MAX) {
      continue;
    }
    const lmStyleIdx = lm.styleIndex ?? wardStyleIndexById.get(lm.wardId) ?? styleIndex;
    for (let pi = 0; pi < lm.parts.length; pi++) {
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
          shadowFeats,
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
      const partTone = lm.ruined
        ? part.role === 'precinct' || part.role === 'plinth'
          ? 0
          : part.role === 'courtyard'
            ? 1
            : part.role === 'tower' || part.role === 'dome'
              ? 3
              : 2
        : part.roofTone & 3;
      const emittedPart = pushClippedProjectedPoly(
        buildingFeats,
        fid,
        projOuter,
        projHoles,
        lmStyleIdx,
        partRoleCode,
        lm.minZoom * 10 + partTone,
      );

      if (emittedPart && coord.z >= 10) {
        pushClosedOutline(
          fid,
          projOuter,
          lmStyleIdx,
          lmOutlineWidth,
          lm.ruined || part.role === 'subterranean'
            ? CITY_LINE_KIND['subterranean-outline']
            : CITY_LINE_KIND['landmark-outline'],
        );
      }
    }
  }
  // 6b. Peri-urban fields, orchards, pastures, enclosures, canals & rural craft buildings
  if (geom!.periUrban) {
    const pu = geom!.periUrban;
    const [pMinX, pMinY, pMaxX, pMaxY] = pu.boundsMeters;
    const ptMinX = originX + pMinX * tileUnitsPerMeter;
    const ptMaxX = originX + pMaxX * tileUnitsPerMeter;
    const ptMinY = originY - pMaxY * tileUnitsPerMeter;
    const ptMaxY = originY - pMinY * tileUnitsPerMeter;
    if (!(ptMaxX < lineClipMin || ptMinX > lineClipMax || ptMaxY < lineClipMin || ptMinY > lineClipMax)) {
      for (const g of pu.groundAreas) {
        if (g.minZoom > zoomMax) continue;
        pushClippedPoly(
          groundFeats,
          g.id,
          g.ring,
          g.holes,
          originX,
          originY,
          tileUnitsPerMeter,
          g.styleIndex ?? styleIndex,
          CITY_POLY_ROLE[g.kind],
          g.minZoom * 10 + (g.tone & 3),
        );
      }
      for (const wl of pu.waterLines) {
        if (wl.minZoom > zoomMax) continue;
        const proj = projectQuantizedPairs(wl.coords, originX, originY, tileUnitsPerMeter);
        const clipped = clipRunsToTileWithPhase([proj], lineClipMin, lineClipMax);
        if (clipped.geometry.length === 0) continue;
        streetFeats.push({
          id: wl.id,
          type: 2,
          tags: {
            category: styleIndex,
            scalarA: Math.max(1.2, wl.widthMeters * tileUnitsPerMeter),
            scalarB: CITY_LINE_KIND['water-line'],
            runStartDists: clipped.runStartDists,
          },
          geometry: clipped.geometry,
        });
      }
      for (const st of pu.streets ?? []) {
        if (st.minZoom > zoomMax) continue;
        const proj = projectQuantizedPairs(st.coords, originX, originY, tileUnitsPerMeter);
        const clipped = clipRunsToTileWithPhase([proj], lineClipMin, lineClipMax);
        if (clipped.geometry.length === 0) continue;
        streetFeats.push({
          id: 1_500_000 + st.id,
          type: 2,
          tags: {
            category: styleIndex,
            scalarA: Math.max(1.2, st.widthMeters * tileUnitsPerMeter),
            // Unpaved peri-urban haul tracks / quarry cart lanes (matches rural dirt track kind 39).
            scalarB: 39,
            runStartDists: clipped.runStartDists,
          },
          geometry: clipped.geometry,
        });
      }
      for (const enc of pu.enclosures) {
        if (enc.minZoom > zoomMax) continue;
        const proj = projectQuantizedPairs(enc.coords, originX, originY, tileUnitsPerMeter);
        const clipped = clipRunsToTileWithPhase([proj], lineClipMin, lineClipMax);
        if (clipped.geometry.length === 0) continue;
        // Field enclosures (enclosureRank 0) use dedicated physical-width line kinds (36 hedgerow,
        // 37 dry-stone field wall, 38 timber/earthen fence) so they scale smoothly like a real map.
        const matKind =
          enc.enclosureRank === 0
            ? enc.material === 'living-thorn'
              ? 36
              : enc.material === 'dry-stone' || enc.material === 'ashlar-masonry'
                ? 37
                : 38
            : enc.material === 'none'
              ? CITY_LINE_KIND['earthwork']
              : CITY_LINE_KIND[enc.material];
        wallFeats.push({
          id: enc.id,
          type: 2,
          tags: {
            category: enc.styleIndex ?? styleIndex,
            scalarA: enc.thicknessMeters * tileUnitsPerMeter,
            scalarB: matKind,
            runStartDists: clipped.runStartDists,
          },
          geometry: clipped.geometry,
        });
      }
      for (const b of pu.buildings) {
        if (b.minZoom > zoomMax) continue;
        const bStyleIdx = b.styleIndex ?? styleIndex;
        const shOff = 1.8 * b.heightClass * tileUnitsPerMeter;
        const projOuter = projectQuantizedPairs(b.ring, originX, originY, tileUnitsPerMeter);
        pushClippedProjectedPoly(
          shadowFeats,
          b.id,
          shiftProjectedRing(projOuter, shOff, shOff),
          null,
          bStyleIdx,
          CITY_POLY_ROLE.shadow,
          b.minZoom * 10 + b.heightClass,
        );
        const emitted = pushClippedProjectedPoly(
          buildingFeats,
          b.id,
          projOuter,
          null,
          bStyleIdx,
          buildingRoleCode(b.kind),
          b.minZoom * 10 + (b.roofTone & 3),
        );
        if (emitted && coord.z >= 10) {
          pushClosedOutline(
            b.id,
            projOuter,
            bStyleIdx,
            outlineWidth,
            CITY_LINE_KIND['building-outline'],
          );
        }
      }
    }
  }
  // 7. Micro-labels
  for (const lbl of geom!.labels) {
    if (lbl.minZoom > coord.z) continue;
    const lx = originX + lbl.xMeters * tileUnitsPerMeter;
    const ly = originY - lbl.yMeters * tileUnitsPerMeter;
    if (lx < CLIP_MIN || lx > CLIP_MAX || ly < CLIP_MIN || ly > CLIP_MAX) continue;
    microLabelFeats.push({
      id: s.id * 1000 + lbl.id,
      type: 1,
      tags: {
        name: lbl.text,
        category: lbl.kind === 'ward' ? 20 : 21,
        minZoom: lbl.minZoom,
        priority: lbl.priority,
      },
      geometry: [[lx, ly]],
    });
  }
}

export type CityTileLayersGeomCityTileLayersGeomPart4 = ReturnType<typeof cityTileLayersGeomCityTileLayersGeomPart4>;
