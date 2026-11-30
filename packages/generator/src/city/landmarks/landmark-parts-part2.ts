import {
  crossPoly,
  ellipsePoly,
  gearPoly,
  insetPoly,
  polygonCentroid,
  type Pt,
  rectPoly,
  regularPoly,
  rotateTranslate,
  uShapePoly,
} from '../geom-helpers.js';
import type { BuildLandmarkPartsArgs } from './build-landmark-parts-args.js';
import type { LandmarkPartsPushPart } from './push-part.js';
import { stationBuildingParts } from './rail-station-building.js';
import { LANDMARK_STREET_MARGIN_M } from './street-segment-index.js';

/** Part of `buildLandmarkParts`: Set-up. */
export function landmarkPartsLandmarkPartsPart2(args: BuildLandmarkPartsArgs, pushPartPart: LandmarkPartsPushPart) {
  const { angleRad, ctx, cx, cy, kind, railMode, streets } = args;
  const { parts, pushPart, s, style } = pushPartPart;
  if (kind === 'temple' || kind === 'shrine' || kind === 'monastery' || kind === 'necropolis') {
    if (
      style === 'egyptian-mesopotamian' ||
      style === 'central-mexican' ||
      style === 'maya' ||
      style === 'southeast-asian' ||
      style === 'mississippian'
    ) {
      // Stepped pyramid / ziggurat / platform mound / temple-mountain
      pushPart(rectPoly(s * 1.35, s * 1.35, angleRad, cx, cy), 'precinct', 1, 0);
      pushPart(rectPoly(s * 1.0, s * 1.0, angleRad, cx, cy), 'plinth', 2, 1);
      pushPart(rectPoly(s * 0.65, s * 0.65, angleRad, cx, cy), 'main', 3, 2);
      pushPart(rectPoly(s * 0.32, s * 0.32, angleRad, cx, cy), 'tower', 4, 3);
    } else if (style === 'puebloan') {
      // Sunken subterranean Kiva circle
      pushPart(regularPoly(16, s * 0.72, angleRad, cx, cy), 'plinth', 1, 0);
      pushPart(regularPoly(16, s * 0.5, angleRad, cx, cy), 'subterranean', 2, 2);
    } else if (style === 'medieval-european' || style === 'eastern-slavic') {
      // Cruciform cathedral / onion-dome sobor
      pushPart(crossPoly(s * 1.3, s * 0.45, angleRad, cx, cy), 'main', 3, 1);
      pushPart(regularPoly(10, s * 0.24, angleRad, cx, cy), 'dome', 4, 2);
    } else if (style === 'islamic-persianate' || style === 'west-african' || style === 'east-asian') {
      // Walled courtyard sanctuary / pagoda
      const outer = rectPoly(s * 1.25, s * 1.05, angleRad, cx, cy);
      const inner = insetPoly(outer, 0.52, [cx, cy]);
      pushPart(outer, 'main', 2, 1, inner);
      pushPart(regularPoly(8, s * 0.24, angleRad, cx, cy), 'dome', 4, 3);
    } else if (style === 'clockwork-automaton' || style === 'insectoid-hive') {
      const outer =
        style === 'clockwork-automaton'
          ? gearPoly(10, s * 0.72, s * 0.54, angleRad, cx, cy)
          : regularPoly(6, s * 0.72, angleRad, cx, cy);
      pushPart(outer, 'main', 3, 1);
      pushPart(regularPoly(8, s * 0.28, angleRad, cx, cy), 'tower', 4, 3);
    } else if (style === 'sylvan-canopy' || style === 'living-flora') {
      // Elevated octagonal bough-sanctuary / living grove pavilion
      pushPart(regularPoly(8, s * 0.82, angleRad + Math.PI / 8, cx, cy), 'plinth', 1, 0);
      pushPart(regularPoly(8, s * 0.56, angleRad, cx, cy), 'main', 3, 1);
      pushPart(regularPoly(8, s * 0.24, angleRad + Math.PI / 8, cx, cy), 'dome', 4, 3);
    } else {
      pushPart(rectPoly(s * 1.2, s * 0.8, angleRad, cx, cy), 'plinth', 1, 0);
      pushPart(rectPoly(s * 0.9, s * 0.56, angleRad, cx, cy), 'main', 3, 2);
    }
  } else if (kind === 'arena' || kind === 'racecourse' || kind === 'theater') {
    if (kind === 'racecourse') {
      const outer = ellipsePoly(s * 1.35, s * 0.62, 20, angleRad, cx, cy);
      const inner = ellipsePoly(s * 0.92, s * 0.34, 16, angleRad, cx, cy);
      pushPart(outer, 'track', 2, 1, inner);
    } else if (kind === 'arena') {
      if (style === 'central-mexican' || style === 'maya') {
        // I-shaped Tlachtli / Pitz ball-court
        pushPart(rectPoly(s * 1.25, s * 0.65, angleRad, cx, cy), 'plinth', 1, 0);
        pushPart(rectPoly(s * 0.95, s * 0.32, angleRad, cx, cy), 'courtyard', 1, 2);
      } else {
        const outer = ellipsePoly(s * 0.85, s * 0.68, 18, angleRad, cx, cy);
        const inner = ellipsePoly(s * 0.45, s * 0.34, 14, angleRad, cx, cy);
        pushPart(outer, 'main', 3, 1, inner);
      }
    } else {
      // Semicircular theater wedge
      const pts: Pt[] = [[0, 0]];
      for (let i = 0; i <= 8; i++) {
        const a = (i / 8) * Math.PI;
        pts.push([Math.cos(a) * s * 0.68, Math.sin(a) * s * 0.68]);
      }
      pushPart(rotateTranslate(pts, angleRad, cx, cy), 'main', 2, 1);
    }
  } else if (kind === 'observatory' || kind === 'teleportation-circle' || kind === 'skyport') {
    const outer = regularPoly(16, s * 0.72, angleRad, cx, cy);
    const inner = regularPoly(16, s * 0.46, angleRad, cx, cy);
    pushPart(outer, 'precinct', 1, 0, inner);
    pushPart(regularPoly(8, s * 0.28, angleRad, cx, cy), kind === 'skyport' ? 'tower' : 'dome', 4, 3);
  } else if (kind === 'rail-station') {
    // Local +y faces the town, local −y the platforms (placed from the laid-out station).
    if (ctx.station?.building) {
      stationBuildingParts(ctx, (pts, role, h, tone) => pushPart(pts, role, h, tone));
    } else {
      // No dry site for the building beside this station: a station house at the given point.
      pushPart(rectPoly(s * 1.65, s * 0.62, angleRad, cx, cy), 'main', 3, 1);
    }
    // Platform canopies over the middle of the platforms (all of them at a monumental station, the
    // platform by the building elsewhere), never over the tracks.
    const station = ctx.station;
    if (station) {
      const pax = station.platforms.filter((p) => p.kind === 'side' || p.kind === 'island');
      let chosen = pax;
      if (railMode !== 'central' && pax.length > 0) {
        let best = pax[0]!;
        let bestD = Infinity;
        for (const p of pax) {
          const c = polygonCentroid(p.ring);
          const dd = Math.hypot(c[0] - cx, c[1] - cy);
          if (dd < bestD) {
            bestD = dd;
            best = p;
          }
        }
        chosen = [best];
      }
      for (const p of chosen) {
        const r = p.ring;
        const e01: Pt = [r[1]![0] - r[0]![0], r[1]![1] - r[0]![1]];
        const e12: Pt = [r[2]![0] - r[1]![0], r[2]![1] - r[1]![1]];
        const len = Math.hypot(e01[0], e01[1]);
        const wid = Math.hypot(e12[0], e12[1]);
        if (len < 20 || wid < 1.6) continue;
        const c = polygonCentroid(r);
        const ang = Math.atan2(e01[1], e01[0]);
        const canopyL = len * 0.45;
        const whole = rectPoly(canopyL, wid - 0.8, ang, c[0], c[1]);
        if (!streets || streets.clear([whole], LANDMARK_STREET_MARGIN_M / 2)) {
          pushPart(whole, 'wing', 1, 2);
          continue;
        }
        // A street bridged over the platform: the canopy stops either side of it (a canopy of at
        // least 6 m each side, E).
        const ux = Math.cos(ang);
        const uy = Math.sin(ang);
        const clearAt = (sv: number): boolean =>
          streets.clear([rectPoly(1, wid - 0.8, ang, c[0] + ux * sv, c[1] + uy * sv)], LANDMARK_STREET_MARGIN_M / 2);
        let from: number | null = null;
        const emit = (a: number, b: number): void => {
          const s0 = Math.max(-canopyL / 2, a);
          const s1 = Math.min(canopyL / 2, b);
          if (s1 - s0 < 6) return;
          const m = (s0 + s1) / 2;
          pushPart(rectPoly(s1 - s0, wid - 0.8, ang, c[0] + ux * m, c[1] + uy * m), 'wing', 1, 2);
        };
        for (let sv = -canopyL / 2; sv <= canopyL / 2 + 1e-9; sv += 1) {
          if (clearAt(sv)) {
            if (from === null) from = sv;
          } else if (from !== null) {
            emit(from - 0.5, sv - 0.5);
            from = null;
          }
        }
        if (from !== null) emit(from - 0.5, canopyL / 2);
      }
    }
  } else if (kind === 'harbor' || kind === 'naval-yard') {
    const isBoathouseOrDock =
      kind === 'naval-yard' ||
      style === 'norse-scandinavian' ||
      style === 'polynesian' ||
      style === 'living-flora' ||
      style === 'clockwork-automaton' ||
      style === 'naga-amphibious';
    if (isBoathouseOrDock) {
      // Boathouses, canoe sheds, docks & naval yards: compact landward shed with waterward slipway/jetty (+Y)
      const hallD = Math.min(9.5, s * 0.34);
      const hallOff = rotateTranslate([[0, -hallD * 0.25]], angleRad, cx, cy)[0]!;
      pushPart(rectPoly(s * 1.18, hallD, angleRad, hallOff[0], hallOff[1]), 'main', 2, 1);
      const pierLen = Math.min(24, s * 0.72);
      const pierOff = rotateTranslate([[0, hallD * 0.25 + pierLen * 0.42]], angleRad, cx, cy)[0]!;
      pushPart(rectPoly(Math.min(7, s * 0.22), pierLen, angleRad, pierOff[0], pierOff[1]), 'wing', 1, 2);
    } else {
      // Stone harbor quay: long masonry embankment running parallel along the shoreline, with a heavy
      // stone sea-wall coping along the waterward edge (+Y = +waterNormal) where vessels moor broadside
      // and a low customs portico / port storehouse set on the landward side of the quay deck.
      const quayL = Math.min(96, Math.max(36, s * 2.2));
      const quayD = Math.min(10.5, Math.max(6.5, s * 0.32));
      const wallD = Math.min(3.2, quayD * 0.3);
      pushPart(rectPoly(quayL, quayD, angleRad, cx, cy), 'plinth', 1, 0);
      const seaWallOff = rotateTranslate([[0, quayD * 0.5 - wallD * 0.5]], angleRad, cx, cy)[0]!;
      pushPart(rectPoly(quayL, wallD, angleRad, seaWallOff[0], seaWallOff[1]), 'wing', 1, 2);
      const houseD = Math.min(5.2, quayD * 0.48);
      const houseOff = rotateTranslate([[0, -quayD * 0.5 + houseD * 0.5 + 0.5]], angleRad, cx, cy)[0]!;
      pushPart(rectPoly(quayL * 0.48, houseD, angleRad, houseOff[0], houseOff[1]), 'main', 2, 1);
    }
  } else if (kind === 'palace' || kind === 'parliament' || kind === 'citadel' || kind === 'barracks') {
    const outer =
      kind === 'citadel'
        ? regularPoly(6, s * 0.82, angleRad, cx, cy)
        : uShapePoly(s * 1.28, s * 1.02, 0.28, 0.34, angleRad, cx, cy);
    pushPart(outer, 'main', 3, 2);
    if (kind === 'palace' || kind === 'citadel') {
      pushPart(rectPoly(s * 0.42, s * 0.42, angleRad, cx, cy), 'tower', 4, 3);
    }
  } else if (kind === 'park' || kind === 'garden') {
    pushPart(ellipsePoly(s * 0.9, s * 0.68, 14, angleRad, cx, cy), 'courtyard', 1, 0);
  } else if (kind === 'mill' || kind === 'paper-mill') {
    const isWatermill =
      kind === 'paper-mill' ||
      ctx.localRiverRuns.length > 0 ||
      ctx.settlement.physicalForm.terrainFeatures.includes('river-crossing');
    if (isWatermill) {
      // Watermill / Paper mill: stone plinth + millhouse/drying loft + narrow side millrace channel
      pushPart(rectPoly(s * 1.08, s * 0.78, angleRad, cx, cy), 'plinth', 1, 0);
      const raceOff = rotateTranslate([[0, s * 0.24]], angleRad, cx, cy)[0]!;
      pushPart(rectPoly(s * 1.15, Math.max(3.5, s * 0.18), angleRad, raceOff[0], raceOff[1]), 'water', 1, 0);
      const houseOff = rotateTranslate([[0, -s * 0.10]], angleRad, cx, cy)[0]!;
      pushPart(rectPoly(s * 0.86, s * 0.44, angleRad, houseOff[0], houseOff[1]), 'main', 3, 1);
    } else {
      // Windmill: raised circular plinth + tall octagonal tower
      pushPart(regularPoly(12, s * 0.56, angleRad, cx, cy), 'plinth', 1, 0);
      pushPart(regularPoly(8, s * 0.34, angleRad, cx, cy), 'tower', 4, 2);
    }
  } else if (kind === 'bakery') {
    // Communal bakehouse: masonry hall with isolated domed hearth oven
    pushPart(rectPoly(s * 0.96, s * 0.70, angleRad, cx, cy), 'main', 2, 1);
    const ovenOff = rotateTranslate([[s * 0.22, 0]], angleRad, cx, cy)[0]!;
    pushPart(regularPoly(10, s * 0.24, angleRad, ovenOff[0], ovenOff[1]), 'dome', 3, 3);
  } else if (kind === 'brewery') {
    // Brewhouse / winery / sake kura: U- or L-shaped complex around a loading court
    pushPart(uShapePoly(s * 1.14, s * 0.88, 0.30, 0.34, angleRad, cx, cy), 'main', 3, 1);
    const vatOff = rotateTranslate([[0, -s * 0.14]], angleRad, cx, cy)[0]!;
    pushPart(rectPoly(s * 0.42, s * 0.28, angleRad, vatOff[0], vatOff[1]), 'courtyard', 1, 0);
  } else if (kind === 'smithy') {
    // Forge & smithy: compacted working plinth + forge hall + chimney stack
    pushPart(rectPoly(s * 1.02, s * 0.78, angleRad, cx, cy), 'plinth', 1, 0);
    pushPart(rectPoly(s * 0.84, s * 0.54, angleRad, cx, cy), 'main', 2, 2);
    const stackOff = rotateTranslate([[-s * 0.24, 0]], angleRad, cx, cy)[0]!;
    pushPart(rectPoly(s * 0.22, s * 0.22, angleRad, stackOff[0], stackOff[1]), 'tower', 4, 3);
  } else if (kind === 'tannery') {
    // Tannery: working yard plinth + twin sunken lime/bark soaking vats + long beam-house/drying loft
    pushPart(rectPoly(s * 1.16, s * 0.86, angleRad, cx, cy), 'plinth', 1, 0);
    const vatA = rotateTranslate([[-s * 0.22, s * 0.20]], angleRad, cx, cy)[0]!;
    const vatB = rotateTranslate([[s * 0.22, s * 0.20]], angleRad, cx, cy)[0]!;
    pushPart(rectPoly(s * 0.34, s * 0.20, angleRad, vatA[0], vatA[1]), 'water', 1, 0);
    pushPart(rectPoly(s * 0.34, s * 0.20, angleRad, vatB[0], vatB[1]), 'water', 1, 0);
    const loftOff = rotateTranslate([[0, -s * 0.18]], angleRad, cx, cy)[0]!;
    pushPart(rectPoly(s * 1.02, s * 0.34, angleRad, loftOff[0], loftOff[1]), 'main', 3, 2);
  } else if (kind === 'kiln') {
    // Pottery/brick/tile kilns: working yard + twin circular updraft kilns (or climbing dragon kiln) + drying shed
    pushPart(rectPoly(s * 1.14, s * 0.86, angleRad, cx, cy), 'plinth', 1, 0);
    if (style === 'east-asian') {
      const dragOff = rotateTranslate([[0, s * 0.18]], angleRad, cx, cy)[0]!;
      pushPart(rectPoly(s * 0.96, s * 0.24, angleRad, dragOff[0], dragOff[1]), 'main', 3, 3);
    } else {
      const kA = rotateTranslate([[-s * 0.22, s * 0.18]], angleRad, cx, cy)[0]!;
      const kB = rotateTranslate([[s * 0.22, s * 0.18]], angleRad, cx, cy)[0]!;
      pushPart(regularPoly(10, s * 0.19, angleRad, kA[0], kA[1]), 'dome', 3, 3);
      pushPart(regularPoly(10, s * 0.19, angleRad, kB[0], kB[1]), 'dome', 3, 3);
    }
    const shedOff = rotateTranslate([[0, -s * 0.20]], angleRad, cx, cy)[0]!;
    pushPart(rectPoly(s * 0.92, s * 0.28, angleRad, shedOff[0], shedOff[1]), 'wing', 2, 1);
  } else if (kind === 'bathhouse' || kind === 'waterworks') {
    pushPart(rectPoly(s * 1.05, s * 0.85, angleRad, cx, cy), 'main', 2, 1);
    pushPart(rectPoly(s * 0.55, s * 0.4, angleRad, cx, cy), 'water', 1, 0);
  } else if (kind === 'arcane-spire') {
    pushPart(regularPoly(8, s * 0.58, angleRad, cx, cy), 'plinth', 2, 1);
    pushPart(regularPoly(8, s * 0.3, angleRad, cx, cy), 'tower', 4, 3);
  } else if (style === 'subterranean-hold' && (kind === 'manufactory' || kind === 'armory' || kind === 'treasury')) {
    pushPart(rectPoly(s * 0.95, s * 0.72, angleRad, cx, cy), 'subterranean', 2, 2);
  } else if (style === 'sylvan-canopy' || style === 'living-flora') {
    // Octagonal canopy-deck hall / open-air bough market
    const useCourtyard = kind === 'caravanserai' || kind === 'market' || kind === 'university';
    const outer = regularPoly(8, s * 0.72, angleRad + Math.PI / 8, cx, cy);
    if (useCourtyard) {
      const inner = insetPoly(outer, 0.48, [cx, cy]);
      pushPart(outer, 'main', 2, 1, inner);
    } else {
      pushPart(outer, 'main', 2, 1);
      pushPart(regularPoly(8, s * 0.28, angleRad, cx, cy), 'dome', 3, 2);
    }
  } else {
    // Market, caravanserai, guildhall, town-hall, bank, university, warehouse, etc.
    const useCourtyard = kind === 'caravanserai' || kind === 'market' || kind === 'university';
    if (useCourtyard) {
      const outer = rectPoly(s * 1.15, s * 0.92, angleRad, cx, cy);
      const inner = insetPoly(outer, 0.48, [cx, cy]);
      pushPart(outer, 'main', 2, 1, inner);
    } else {
      pushPart(rectPoly(s * 0.95, s * 0.68, angleRad, cx, cy), 'main', 2, 1);
    }
  }
  if (parts.length === 0) {
    pushPart(rectPoly(s * 0.85, s * 0.65, angleRad, cx, cy), 'main', 2, 1);
  }
}

export type LandmarkPartsLandmarkPartsPart2 = ReturnType<typeof landmarkPartsLandmarkPartsPart2>;
