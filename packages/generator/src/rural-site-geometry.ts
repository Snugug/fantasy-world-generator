import {
  ARCHITECTURAL_STYLES,
  createPrng,
  dequantizeCityMeters,
  deriveSeed,
  encodeMeterPolyline,
  encodeMeterRing,
  type CityBuildingFootprint,
  type CityBuildingKind,
  type CityGroundArea,
  type CityGroundKind,
  type CityMicroLabel,
  type CityStreetSegment,
  type CityWallSegment,
  type CityWaterArea,
  type CityWaterLine,
  type RealizedRuralSiteGeometry,
  type RuralSite,
  type WallMaterial,
  type WorldState,
} from '@fantasy-maps/core';
import {
  ensureClosedUniqueRing,
  ensureWinding,
  insetPoly,
  lShapePoly,
  rectPoly,
  regularPoly,
  uShapePoly,
  type Pt,
} from './city/geom-helpers.js';

function expandBoundsFromBuffer(
  buf: Int16Array,
  padM: number,
  bounds: [number, number, number, number],
): void {
  for (let i = 0; i + 1 < buf.length; i += 2) {
    const x = dequantizeCityMeters(buf[i]!);
    const y = dequantizeCityMeters(buf[i + 1]!);
    if (x - padM < bounds[0]) bounds[0] = x - padM;
    if (y - padM < bounds[1]) bounds[1] = y - padM;
    if (x + padM > bounds[2]) bounds[2] = x + padM;
    if (y + padM > bounds[3]) bounds[3] = y + padM;
  }
}

/** Transforms local complex coordinates `(lx, ly)` rotated by `ang` around `(0, 0)`. */
function toWorld(lx: number, ly: number, cosA: number, sinA: number): Pt {
  return [lx * cosA - ly * sinA, lx * sinA + ly * cosA];
}

function fenceMaterialForStyle(style: RuralSite['style']): WallMaterial {
  switch (style) {
    case 'greco-roman':
    case 'andean':
    case 'east-southern-african':
    case 'subterranean-hold':
      return 'dry-stone';
    case 'islamic-persianate':
    case 'egyptian-mesopotamian':
    case 'west-african':
    case 'puebloan':
      return 'mudbrick';
    case 'hillside-burrow':
    case 'sylvan-canopy':
    case 'living-flora':
      return 'living-thorn';
    case 'medieval-european':
    case 'norse-scandinavian':
    case 'eastern-slavic':
    case 'mississippian':
    case 'nomadic':
      return 'palisade';
    default:
      return 'earthwork';
  }
}

/**
 * Lazily and deterministically synthesizes detailed vector geometry (`z9..z20`) for a countryside
 * `RuralSite` in quantized local meters (`Int16Array` at `0.25 m` resolution).
 */
export function synthesizeRuralSiteGeometry(
  _state: WorldState,
  site: RuralSite,
): RealizedRuralSiteGeometry {
  const rng = createPrng(deriveSeed(site.siteSeed, 'rural-site:geom:v1'));
  const styleIdx = Math.max(0, ARCHITECTURAL_STYLES.indexOf(site.style));
  const ang = site.orientationRad;
  const cosA = Math.cos(ang);
  const sinA = Math.sin(ang);
  const R = Math.max(120, Math.min(520, site.radiusMeters));
  const fenceMat = fenceMaterialForStyle(site.style);
  const wardId = `rural-${site.id}`;

  const groundAreas: CityGroundArea[] = [];
  const waterAreas: CityWaterArea[] = [];
  const waterLines: CityWaterLine[] = [];
  const streets: CityStreetSegment[] = [];
  const walls: CityWallSegment[] = [];
  const buildings: CityBuildingFootprint[] = [];
  const labels: CityMicroLabel[] = [];

  // Offset IDs cleanly per site so tile features have stable unique IDs
  const idBase = site.id * 1000;
  let gId = idBase + 1;
  let wId = idBase + 200;
  let sId = idBase + 300;
  let wallId = idBase + 400;
  let bId = idBase + 500;

  const pushGround = (
    rawPts: Pt[],
    kind: CityGroundKind,
    tone: number,
    minZoom = 9,
  ): void => {
    const clean = ensureClosedUniqueRing(rawPts, 8);
    if (!clean) return;
    groundAreas.push({
      id: gId++,
      kind,
      wardId,
      ring: encodeMeterRing(clean),
      tone: tone & 3,
      minZoom,
      styleIndex: styleIdx,
    });
  };

  const pushWaterArea = (rawPts: Pt[], kind: CityWaterArea['kind'], minZoom = 10): void => {
    const clean = ensureClosedUniqueRing(rawPts, 4);
    if (!clean) return;
    waterAreas.push({
      id: wId++,
      kind,
      ring: encodeMeterRing(clean),
      minZoom,
    });
  };

  const pushWaterLine = (pts: Pt[], kind: CityWaterLine['kind'], widthMeters: number, minZoom = 10): void => {
    if (pts.length < 2) return;
    waterLines.push({
      id: wId++,
      kind,
      coords: encodeMeterPolyline(pts),
      widthMeters,
      minZoom,
    });
  };

  const pushLane = (pts: Pt[], widthMeters = 4.5, minZoom = 11): void => {
    if (pts.length < 2) return;
    streets.push({
      id: sId++,
      tier: 'alley',
      coords: encodeMeterPolyline(pts),
      widthMeters,
      minZoom,
    });
  };

  const pushEnclosure = (ringPts: Pt[], thicknessMeters = 1.4, minZoom = 12): void => {
    if (ringPts.length < 3) return;
    const closed = [...ringPts, ringPts[0]!];
    walls.push({
      id: wallId++,
      coords: encodeMeterPolyline(closed),
      material: fenceMat,
      thicknessMeters,
      enclosureRank: 0,
      minZoom,
      styleIndex: styleIdx,
    });
  };

  const pushBuilding = (
    lx: number,
    ly: number,
    w: number,
    d: number,
    kind: CityBuildingKind,
    shape: 'rect' | 'l' | 'u' | 'round' | 'oct' | 'courtyard' = 'rect',
    heightClass: 1 | 2 | 3 = 2,
    roofTone = 0,
    rotOffset = 0,
  ): void => {
    const [cx, cy] = toWorld(lx, ly, cosA, sinA);
    const bAng = ang + rotOffset;
    let outer: Pt[];
    let hole: Pt[] | undefined;
    if (shape === 'round') {
      outer = regularPoly(12, Math.max(w, d) * 0.5, bAng, cx, cy);
    } else if (shape === 'oct') {
      outer = regularPoly(8, Math.max(w, d) * 0.5, bAng, cx, cy);
    } else if (shape === 'l') {
      outer = lShapePoly(w, d, 0.5, 0.5, bAng, cx, cy);
    } else if (shape === 'u') {
      outer = uShapePoly(w, d, 0.3, 0.34, bAng, cx, cy);
    } else if (shape === 'courtyard') {
      outer = rectPoly(w, d, bAng, cx, cy);
      hole = insetPoly(outer, 0.45, [cx, cy]);
    } else {
      outer = rectPoly(w, d, bAng, cx, cy);
    }
    const clean = ensureClosedUniqueRing(outer, 4);
    if (!clean) return;
    const cleanHole = hole ? ensureClosedUniqueRing(hole, 2) : null;
    buildings.push({
      id: bId++,
      wardId,
      kind,
      ring: encodeMeterRing(clean),
      holes: cleanHole ? [encodeMeterRing(ensureWinding(cleanHole, false))] : undefined,
      roofTone: roofTone & 3,
      heightClass,
      minZoom: 10,
      styleIndex: styleIdx,
    });
  };

  const pushParcel = (
    lx: number,
    ly: number,
    w: number,
    d: number,
    kind: CityGroundKind,
    tone: number,
    enclosed = false,
    rotOffset = 0,
  ): void => {
    const [cx, cy] = toWorld(lx, ly, cosA, sinA);
    const poly = rectPoly(w, d, ang + rotOffset, cx, cy);
    pushGround(poly, kind, tone, 9);
    if (enclosed) pushEnclosure(poly, 1.3, 12);
  };

  switch (site.kind) {
    case 'farmstead': {
      // Main farm access lane
      pushLane([toWorld(-R * 0.85, 0, cosA, sinA), toWorld(R * 0.85, 0, cosA, sinA)], 5.0, 11);

      if (site.regime === 'rice-paddy') {
        // Bunded stepped paddy basins on both sides of the dike path
        const cols = 4;
        const rows = 3;
        const cellW = (R * 1.45) / cols;
        const cellH = (R * 0.62) / rows;
        for (const side of [-1, 1]) {
          for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
              const lx = -R * 0.72 + (c + 0.5) * cellW;
              const ly = side * (32 + (r + 0.5) * cellH);
              pushParcel(lx, ly, cellW - 4.5, cellH - 4.5, 'paddy', (r + c) % 4, false);
            }
          }
        }
        pushWaterLine(
          [toWorld(-R * 0.8, 22, cosA, sinA), toWorld(R * 0.8, 22, cosA, sinA)],
          'canal',
          3.2,
          10,
        );
      } else if (site.regime === 'chinampa-beds') {
        // Raised rectangular beds interlaced with narrow canoe/irrigation canals
        const beds = 5;
        const bedW = (R * 1.45) / beds;
        for (let i = 0; i < beds; i++) {
          const lx = -R * 0.72 + (i + 0.5) * bedW;
          pushParcel(lx, 74, bedW - 9, 108, 'paddy', i % 4, false);
          pushParcel(lx, -74, bedW - 9, 108, 'field', (i + 1) % 4, false);
          if (i < beds - 1) {
            const cx = -R * 0.72 + (i + 1) * bedW;
            pushWaterLine(
              [toWorld(cx, -132, cosA, sinA), toWorld(cx, 132, cosA, sinA)],
              'canal',
              5.5,
              10,
            );
          }
        }
      } else if (site.regime === 'hillside-terrace') {
        // Contour-following stepped stone terraces across the slope
        const bands = 5;
        for (let b = 0; b < bands; b++) {
          const ly = (b - 2) * 44;
          if (Math.abs(ly) < 28) continue;
          const bw = R * (1.42 - Math.abs(b - 2) * 0.14);
          pushParcel(0, ly, bw, 34, 'terrace', b % 4, true);
        }
      } else if (site.regime === 'irrigated-basin') {
        // Canal-fed flood basins with central main channel
        pushWaterLine(
          [toWorld(-R * 0.88, -18, cosA, sinA), toWorld(R * 0.88, -18, cosA, sinA)],
          'canal',
          6.0,
          10,
        );
        for (let i = -2; i <= 2; i++) {
          pushParcel(i * 68, 66, 58, 86, 'field', (i + 4) % 4, true);
          pushParcel(i * 68, -76, 58, 86, 'field', (i + 2) % 4, false);
        }
      } else if (site.regime === 'centuriated-grid') {
        // Crisp orthogonal surveyed grid squares
        const step = 76;
        for (let gx = -2; gx <= 2; gx++) {
          for (const gy of [-1, 1]) {
            if (gx === 0 && gy === 1) continue;
            pushParcel(gx * step, gy * 74, step - 8, 92, 'field', (gx + gy + 4) % 4, true);
          }
        }
      } else if (site.regime === 'bocage-paddocks') {
        // Hedged mixed field & dairy enclosures
        pushParcel(-90, 70, 118, 96, 'field', 0, true, 0.08);
        pushParcel(55, 76, 126, 88, 'pasture', 1, true, -0.05);
        pushParcel(-75, -72, 134, 92, 'pasture', 2, true, -0.07);
        pushParcel(85, -68, 114, 96, 'field', 3, true, 0.06);
      } else if (site.regime === 'agroforestry-milpa') {
        // Forest-garden clearings dotted with shade/fruit trees
        pushParcel(-75, 58, 122, 86, 'field', 0, false, 0.12);
        pushParcel(78, -56, 118, 88, 'field', 2, false, -0.1);
        pushParcel(76, 62, 110, 78, 'orchard', 1, false);
        for (let t = 0; t < 8; t++) {
          const ta = (t / 8) * Math.PI * 2 + 0.3;
          const [tx, ty] = toWorld(Math.cos(ta) * R * 0.56, Math.sin(ta) * R * 0.48, cosA, sinA);
          pushGround(regularPoly(8, rng.range(11, 17), ta, tx, ty), 'canopy-zone', 3, 10);
        }
      } else {
        // Open-field ox-plough furlong strips (long narrow parallel plots)
        const stripCount = 7;
        const stripW = (R * 1.48) / stripCount;
        for (let i = 0; i < stripCount; i++) {
          const lx = -R * 0.74 + (i + 0.5) * stripW;
          pushParcel(lx, 74, stripW - 3.5, 118, 'field', i % 4, false);
          pushParcel(lx, -74, stripW - 3.5, 118, 'field', (i + 2) % 4, false);
        }
      }

      // Central farmstead compound: yard, farmhouse, great barn, granary/threshing shed
      pushParcel(0, 0, 64, 42, 'industrial-yard', 0, true);
      pushBuilding(-16, 4, 20, 14, 'residential', 'l', 2, 0);
      pushBuilding(14, 6, 26, 14, 'barn', 'rect', 2, 1);
      pushBuilding(16, -12, 14, 11, 'barn', 'round', 2, 2);
      pushBuilding(-18, -12, 14, 10, 'workshop', 'rect', 1, 3);
      break;
    }

    case 'orchard-estate': {
      pushLane([toWorld(-R * 0.8, 0, cosA, sinA), toWorld(R * 0.8, 0, cosA, sinA)], 4.5, 11);
      // Four stone- or hedge-walled orchard / vineyard / tea blocks
      const blocks: Array<[number, number, number, number]> = [
        [-84, 68, 124, 88],
        [84, 68, 124, 88],
        [-84, -68, 124, 88],
        [84, -68, 124, 88],
      ];
      blocks.forEach(([bx, by, bw, bd], idx) => {
        pushParcel(bx, by, bw, bd, 'orchard', idx % 4, true);
        // Geometric rows of tree/vine canopies
        const cols = 4;
        const rows = 3;
        for (let r = 0; r < rows; r++) {
          for (let c = 0; c < cols; c++) {
            const tx = bx - bw * 0.36 + (c / (cols - 1)) * bw * 0.72;
            const ty = by - bd * 0.32 + (r / (rows - 1)) * bd * 0.64;
            const [wx, wy] = toWorld(tx, ty, cosA, sinA);
            pushGround(regularPoly(7, 6.2, (r + c) * 0.4, wx, wy), 'canopy-zone', 3, 12);
          }
        }
      });
      // Estate house, fruit/wine/oil press-house, drying barn
      pushParcel(0, 0, 56, 38, 'plaza', 0, true);
      pushBuilding(-14, 2, 20, 14, 'residential', 'courtyard', 2, 0);
      pushBuilding(14, 4, 22, 13, 'brewery', 'rect', 2, 1);
      pushBuilding(12, -11, 16, 10, 'barn', 'rect', 1, 2);
      break;
    }

    case 'pastoral-ranch': {
      pushLane([toWorld(-R * 0.82, -16, cosA, sinA), toWorld(R * 0.82, -16, cosA, sinA)], 4.5, 11);
      // Large fenced grazing paddocks + watering pond
      pushParcel(-92, 62, 146, 112, 'pasture', 0, true);
      pushParcel(82, 62, 152, 112, 'pasture', 1, true);
      pushParcel(-76, -86, 156, 98, 'pasture', 2, true);
      pushParcel(94, -86, 132, 98, 'pasture', 3, true);
      const [px, py] = toWorld(-12, 34, cosA, sinA);
      pushWaterArea(regularPoly(10, 14, 0, px, py), 'pond', 11);
      // Stockyard pen, hay barn, shearing/dairy shed, steading house
      pushParcel(0, -16, 62, 40, 'industrial-yard', 1, true);
      pushBuilding(-16, -12, 24, 13, 'barn', 'rect', 2, 1);
      pushBuilding(15, -10, 18, 12, 'barn', 'l', 2, 2);
      pushBuilding(2, -28, 16, 11, 'residential', site.style === 'nomadic' ? 'round' : 'rect', 1, 0);
      break;
    }

    case 'mine': {
      // Stepped open excavation / adit apron + tailings yard + ore-washing sluice + headframe & smelter
      pushParcel(-38, 16, 128, 96, 'quarry-pit', 1, false);
      pushParcel(-46, 20, 74, 54, 'quarry-pit', 2, false);
      pushParcel(58, 0, 108, 86, 'industrial-yard', 0, true);
      pushLane([toWorld(-30, 0, cosA, sinA), toWorld(R * 0.85, 0, cosA, sinA)], 5.5, 10);
      pushWaterLine(
        [toWorld(20, -48, cosA, sinA), toWorld(96, -48, cosA, sinA)],
        'canal',
        3.6,
        11,
      );
      pushBuilding(18, 10, 20, 16, 'mine-head', 'rect', 3, 2);
      pushBuilding(56, 14, 24, 16, 'smelter', 'l', 2, 3);
      pushBuilding(56, -16, 20, 12, 'warehouse', 'rect', 2, 1);
      pushBuilding(86, 8, 13, 10, 'residential', 'rect', 1, 0);
      pushBuilding(86, -12, 13, 10, 'residential', 'rect', 1, 0);
      break;
    }

    case 'quarry': {
      // Concentric stepped quarry benches + stone-cutting yard + haul track
      pushParcel(-22, 12, 152, 114, 'quarry-pit', 0, false);
      pushParcel(-26, 14, 106, 76, 'quarry-pit', 1, false);
      pushParcel(-30, 16, 60, 42, 'quarry-pit', 2, false);
      pushParcel(82, -10, 82, 68, 'industrial-yard', 0, true);
      pushLane([toWorld(35, -10, cosA, sinA), toWorld(R * 0.88, -10, cosA, sinA)], 6.0, 10);
      pushBuilding(72, 6, 24, 13, 'workshop', 'rect', 2, 1);
      pushBuilding(74, -20, 18, 12, 'warehouse', 'rect', 2, 2);
      pushBuilding(102, -6, 13, 10, 'residential', 'rect', 1, 0);
      break;
    }

    case 'saltworks': {
      // Geometric grid of rectangular brine evaporation pans + feeder canals + salt storehouse
      const cols = 4;
      const rows = 3;
      const panW = 46;
      const panH = 34;
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const lx = -96 + c * (panW + 6);
          const ly = -44 + r * (panH + 6);
          pushParcel(lx, ly, panW, panH, 'salt-pan', (r + c) % 4, false);
        }
      }
      pushWaterLine(
        [toWorld(-130, -24, cosA, sinA), toWorld(120, -24, cosA, sinA)],
        'canal',
        4.0,
        10,
      );
      pushWaterLine(
        [toWorld(-130, 16, cosA, sinA), toWorld(120, 16, cosA, sinA)],
        'canal',
        4.0,
        10,
      );
      pushParcel(112, 0, 56, 68, 'industrial-yard', 0, true);
      pushBuilding(110, 14, 24, 14, 'warehouse', 'rect', 2, 0);
      pushBuilding(110, -14, 18, 12, 'kiln', 'rect', 2, 2);
      break;
    }

    case 'logging-camp': {
      pushParcel(0, 0, 118, 76, 'industrial-yard', 1, true);
      pushLane([toWorld(-R * 0.8, 0, cosA, sinA), toWorld(R * 0.8, 0, cosA, sinA)], 5.0, 11);
      // Surrounding managed woodland & circular charcoal clamps
      for (let i = 0; i < 10; i++) {
        const ta = (i / 10) * Math.PI * 2 + 0.15;
        const dist = R * (0.58 + (i % 2) * 0.16);
        const [wx, wy] = toWorld(Math.cos(ta) * dist, Math.sin(ta) * dist * 0.78, cosA, sinA);
        pushGround(regularPoly(8, rng.range(16, 24), ta, wx, wy), 'canopy-zone', 3, 10);
      }
      pushBuilding(-24, 8, 28, 13, 'sawmill', 'rect', 2, 1);
      pushBuilding(16, 12, 22, 12, 'warehouse', 'rect', 2, 2);
      pushBuilding(24, -14, 12, 12, 'kiln', 'round', 1, 3);
      pushBuilding(4, -16, 12, 12, 'kiln', 'round', 1, 3);
      pushBuilding(-26, -16, 16, 11, 'residential', 'rect', 1, 0);
      break;
    }

    case 'watermill': {
      // Millrace diversion + millpond + wheelhouse straddling the leat + adjacent field/tenter yard
      pushWaterLine(
        [
          toWorld(-R * 0.85, -8, cosA, sinA),
          toWorld(-36, 12, cosA, sinA),
          toWorld(36, 12, cosA, sinA),
          toWorld(R * 0.85, -8, cosA, sinA),
        ],
        'canal',
        7.5,
        10,
      );
      const [mpx, mpy] = toWorld(-58, 14, cosA, sinA);
      pushWaterArea(regularPoly(12, 22, ang, mpx, mpy), 'pond', 10);
      pushParcel(10, -24, 72, 48, 'industrial-yard', 0, true);
      pushParcel(10, 62, 124, 56, 'pasture', 1, true);
      pushLane([toWorld(-30, -28, cosA, sinA), toWorld(R * 0.82, -28, cosA, sinA)], 4.5, 11);
      pushBuilding(0, 4, 24, 15, 'mill', 'l', 3, 1);
      pushBuilding(28, -22, 18, 12, 'barn', 'rect', 2, 2);
      pushBuilding(-12, -24, 15, 11, 'residential', 'rect', 2, 0);
      break;
    }

    case 'windmill': {
      // Flanking grain strips + circular mound + tower/post windmill + miller's cottage & barn
      for (let i = -2; i <= 2; i++) {
        if (i === 0) continue;
        pushParcel(i * 48, 66, 40, 88, 'field', (i + 3) % 4, false);
        pushParcel(i * 48, -66, 40, 88, 'field', (i + 4) % 4, false);
      }
      const [mx, my] = toWorld(0, 0, cosA, sinA);
      pushGround(regularPoly(12, 24, ang, mx, my), 'terrace', 1, 10);
      pushLane([toWorld(0, -18, cosA, sinA), toWorld(R * 0.78, -18, cosA, sinA)], 4.2, 11);
      pushBuilding(0, 0, 17, 17, 'mill', 'oct', 3, 2);
      pushBuilding(36, -12, 16, 11, 'residential', 'rect', 2, 0);
      pushBuilding(38, 10, 20, 12, 'barn', 'rect', 2, 1);
      break;
    }

    case 'smelter': {
      pushParcel(0, 0, 126, 86, 'industrial-yard', 2, true);
      pushLane([toWorld(-R * 0.8, -24, cosA, sinA), toWorld(R * 0.8, -24, cosA, sinA)], 5.2, 11);
      pushBuilding(-26, 12, 26, 18, 'smelter', 'u', 3, 3);
      pushBuilding(16, 14, 22, 14, 'smithy', 'rect', 2, 2);
      pushBuilding(-24, -18, 22, 12, 'warehouse', 'rect', 2, 1);
      pushBuilding(22, -16, 14, 14, 'kiln', 'round', 2, 3);
      pushBuilding(44, -16, 14, 14, 'kiln', 'round', 2, 3);
      break;
    }

    case 'kiln-works': {
      pushParcel(-68, 8, 88, 72, 'quarry-pit', 1, false);
      pushParcel(34, 0, 114, 84, 'industrial-yard', 0, true);
      pushLane([toWorld(-10, -34, cosA, sinA), toWorld(R * 0.82, -34, cosA, sinA)], 4.8, 11);
      // Updraft bottle kilns or climbing dragon kiln
      if (site.style === 'east-asian') {
        pushBuilding(16, 16, 46, 12, 'kiln', 'rect', 3, 3);
      } else {
        pushBuilding(8, 16, 15, 15, 'kiln', 'round', 3, 3);
        pushBuilding(32, 16, 15, 15, 'kiln', 'round', 3, 3);
        pushBuilding(56, 16, 15, 15, 'kiln', 'round', 2, 3);
      }
      pushBuilding(26, -14, 34, 13, 'workshop', 'rect', 2, 1);
      pushBuilding(64, -12, 18, 12, 'warehouse', 'rect', 1, 2);
      break;
    }

    case 'brewery-winery': {
      pushParcel(-76, 46, 98, 74, 'orchard', 1, true);
      pushParcel(76, 46, 98, 74, 'field', 0, true);
      pushParcel(0, -18, 88, 56, 'industrial-yard', 0, true);
      pushLane([toWorld(-R * 0.78, -42, cosA, sinA), toWorld(R * 0.78, -42, cosA, sinA)], 4.8, 11);
      pushBuilding(-16, -14, 28, 16, 'brewery', 'l', 3, 1);
      pushBuilding(20, -12, 24, 14, 'warehouse', 'rect', 2, 2);
      pushBuilding(0, -34, 16, 11, 'residential', 'rect', 2, 0);
      break;
    }

    case 'tannery-dyeworks': {
      // Riverfront channel + vat rows + beam-house & slatted drying loft
      pushWaterLine(
        [toWorld(-R * 0.82, 26, cosA, sinA), toWorld(R * 0.82, 26, cosA, sinA)],
        'canal',
        6.5,
        10,
      );
      pushParcel(0, -16, 118, 68, 'industrial-yard', 1, true);
      // Rows of sunken lime/bark soaking vats
      for (let i = -2; i <= 2; i++) {
        const [vx, vy] = toWorld(i * 18, 6, cosA, sinA);
        pushWaterArea(rectPoly(12, 9, ang, vx, vy), 'pond', 11);
      }
      pushLane([toWorld(-R * 0.75, -48, cosA, sinA), toWorld(R * 0.75, -48, cosA, sinA)], 4.5, 11);
      pushBuilding(-22, -24, 28, 14, 'tannery', 'rect', 2, 2);
      pushBuilding(18, -22, 26, 14, 'tannery', 'l', 3, 1);
      pushBuilding(44, -24, 14, 11, 'warehouse', 'rect', 1, 0);
      break;
    }
  }

  labels.push({
    id: idBase + 900,
    text: site.name,
    xMeters: 0,
    yMeters: -R * 0.34,
    kind: 'landmark',
    minZoom: 14,
    priority: 16,
  });

  const bounds: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const g of groundAreas) expandBoundsFromBuffer(g.ring, 0, bounds);
  for (const wa of waterAreas) expandBoundsFromBuffer(wa.ring, 0, bounds);
  for (const wl of waterLines) expandBoundsFromBuffer(wl.coords, wl.widthMeters, bounds);
  for (const st of streets) expandBoundsFromBuffer(st.coords, st.widthMeters, bounds);
  for (const w of walls) expandBoundsFromBuffer(w.coords, w.thicknessMeters, bounds);
  for (const b of buildings) expandBoundsFromBuffer(b.ring, 0, bounds);
  if (!Number.isFinite(bounds[0])) {
    bounds[0] = -R;
    bounds[1] = -R;
    bounds[2] = R;
    bounds[3] = R;
  }

  return {
    version: 1,
    siteId: site.id,
    style: site.style,
    styleIndex: styleIdx,
    boundsMeters: bounds,
    groundAreas,
    waterAreas,
    waterLines,
    streets,
    walls,
    buildings,
    labels,
  };
}
