import {
  dequantizeCityMeters,
  encodeMeterPolyline,
  encodeMeterRing,
  type CityBuildingFootprint,
  type CityBuildingKind,
  type CityGroundArea,
  type CityGroundKind,
  type CityLandmarkFeature,
  type CityPeriUrbanBelt,
  type CityWallSegment,
  type CityWaterLine,
  type Prng,
  type WallMaterial,
} from '@fantasy-maps/core';
import { resolveAgrarianRegime } from '../rural-economy.js';
import {
  distPointToSegmentSq,
  ensureClosedUniqueRing,
  lShapePoly,
  rectPoly,
  regularPoly,
  type Pt,
} from './geom-helpers.js';
import type { CitySiteContext } from './site-context.js';
import { onStationFootprint } from './station-layout.js';
import type { StreetNetworkResult } from './street-networks.js';
import type { WallsAndWaterResult } from './walls-and-water.js';

function fenceMaterialForStyle(style: CitySiteContext['style']): WallMaterial {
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

function expandBounds(buf: Int16Array, padM: number, bounds: [number, number, number, number]): void {
  for (let i = 0; i + 1 < buf.length; i += 2) {
    const x = dequantizeCityMeters(buf[i]!);
    const y = dequantizeCityMeters(buf[i + 1]!);
    if (x - padM < bounds[0]) bounds[0] = x - padM;
    if (y - padM < bounds[1]) bounds[1] = y - padM;
    if (x + padM > bounds[2]) bounds[2] = x + padM;
    if (y + padM > bounds[3]) bounds[3] = y + padM;
  }
}

/**
 * Generates a historically and climatically grounded peri-urban belt of fields, paddies,
 * terraces, orchards, pastures, enclosures, and functional rural/craft buildings around a
 * settlement, strictly clear of water, roads, rail corridors, stations, and urban footprints.
 */
export function buildPeriUrbanBelt(
  ctx: CitySiteContext,
  streets: StreetNetworkResult,
  wallsWater: WallsAndWaterResult,
  landmarks: ReadonlyArray<CityLandmarkFeature>,
  buildings: ReadonlyArray<CityBuildingFootprint>,
  rng: Prng,
): CityPeriUrbanBelt | undefined {
  const { settlement, state, biome, style, styleIndex, scaleBand, center, baseRadiusM } = ctx;
  if (biome === 'ice' || biome === 'ocean' || biome === 'lake') return undefined;

  const cellId = settlement.cellId;
  const precip = state.cells.precipMm[cellId] ?? 700;
  const flux = state.cells.runoffFlux[cellId] ?? 0;
  const elev = state.cells.elevationMeters[cellId] ?? 100;
  const hasBluffs = settlement.physicalForm.terrainFeatures.includes('bluffs');
  const approxSlope = hasBluffs ? 0.055 : elev > 900 ? 0.038 : 0.012;
  const regime = resolveAgrarianRegime(style, biome, precip, flux, approxSlope);

  // Measure actual realized urban core radius so peri-urban parcels sit cleanly outside it
  let maxUrbanR = baseRadiusM * 0.85;
  const scanRingR = (buf: Int16Array): void => {
    for (let i = 0; i + 1 < buf.length; i += 2) {
      const r = Math.hypot(dequantizeCityMeters(buf[i]!) - center[0], dequantizeCityMeters(buf[i + 1]!) - center[1]);
      if (r > maxUrbanR && r < baseRadiusM * 2.2) maxUrbanR = r;
    }
  };
  for (const b of buildings) scanRingR(b.ring);
  for (const w of wallsWater.walls) scanRingR(w.coords);
  for (const lm of landmarks) {
    if (lm.kind === 'harbor' || lm.kind === 'rail-station' || lm.kind === 'skyport') continue;
    for (const p of lm.parts) scanRingR(p.ring);
  }
  const urbanEdgeR = Math.min(2600, Math.max(baseRadiusM * 0.9, maxUrbanR + 18));

  // Build fast segment clearance list for roads, rails, and rivers so parcels never collide with them
  const blockedSegs: Array<[number, number, number, number, number]> = [];
  for (const road of ctx.incomingRoads) {
    const clear = Math.max(12, road.widthM * 1.4);
    for (let i = 0; i < road.pts.length - 1; i++) {
      const a = road.pts[i]!;
      const b = road.pts[i + 1]!;
      blockedSegs.push([a[0], a[1], b[0], b[1], clear]);
    }
  }
  for (const rail of ctx.deflectedRailCorridors) {
    for (let i = 0; i < rail.length - 1; i++) {
      const a = rail[i]!;
      const b = rail[i + 1]!;
      blockedSegs.push([a[0], a[1], b[0], b[1], 32]);
    }
  }
  for (const st of streets.rawLines) {
    if (st.tier === 'subterranean') continue;
    const clear = Math.max(10, st.widthM * 1.2);
    for (let i = 0; i < st.pts.length - 1; i++) {
      const a = st.pts[i]!;
      const b = st.pts[i + 1]!;
      blockedSegs.push([a[0], a[1], b[0], b[1], clear]);
    }
  }

  const isCorridorBlocked = (x: number, y: number, extraR: number): boolean => {
    if (onStationFootprint(ctx.station, x, y, extraR + 20)) return true;
    for (let i = 0; i < blockedSegs.length; i++) {
      const s = blockedSegs[i]!;
      const r = s[4] + extraR;
      if (distPointToSegmentSq(x, y, s[0], s[1], s[2], s[3]) < r * r) return true;
    }
    return false;
  };

  // Track placed parcel circles for zero overlap between peri-urban clusters
  const placedClusters: Array<[number, number, number]> = [];
  const isClusterFree = (x: number, y: number, r: number): boolean => {
    if (Math.hypot(x - center[0], y - center[1]) < urbanEdgeR + r * 0.45) return false;
    if (Math.abs(x) > 7400 || Math.abs(y) > 7400) return false;
    if (!ctx.isDry(x, y, r * 0.65)) return false;
    if (isCorridorBlocked(x, y, r * 0.68)) return false;
    for (let i = 0; i < placedClusters.length; i++) {
      const p = placedClusters[i]!;
      const minD = p[2] + r + 8;
      const dx = x - p[0];
      const dy = y - p[1];
      if (dx * dx + dy * dy < minD * minD) return false;
    }
    return true;
  };

  const groundAreas: CityGroundArea[] = [];
  const waterLines: CityWaterLine[] = [];
  const enclosures: CityWallSegment[] = [];
  const periBuildings: CityBuildingFootprint[] = [];
  const fenceMat = fenceMaterialForStyle(style);
  const wardId = settlement.wards[settlement.wards.length - 1]?.id ?? 'ward-periurban';

  let gId = 80_000 + settlement.id * 200;
  let wlId = 90_000 + settlement.id * 60;
  let encId = 95_000 + settlement.id * 120;
  let bId = 85_000 + settlement.id * 100;

  const pushGround = (rawPts: Pt[], kind: CityGroundKind, tone: number, minZoom = 9): boolean => {
    const clean = ensureClosedUniqueRing(rawPts, 10);
    if (!clean) return false;
    groundAreas.push({
      id: gId++,
      kind,
      wardId,
      ring: encodeMeterRing(clean),
      tone: tone & 3,
      minZoom,
      styleIndex,
    });
    return true;
  };

  const pushEnclosure = (ringPts: Pt[]): void => {
    if (ringPts.length < 3) return;
    enclosures.push({
      id: encId++,
      coords: encodeMeterPolyline([...ringPts, ringPts[0]!]),
      material: fenceMat,
      thicknessMeters: 1.2,
      enclosureRank: 0,
      minZoom: 12,
      styleIndex,
    });
  };

  const pushPeriBuilding = (
    x: number,
    y: number,
    w: number,
    d: number,
    ang: number,
    kind: CityBuildingKind,
    shape: 'rect' | 'l' | 'oct' | 'round' = 'rect',
    heightClass: 1 | 2 | 3 = 2,
    roofTone = 0,
  ): void => {
    if (!ctx.isDry(x, y, Math.max(w, d) * 0.6)) return;
    if (isCorridorBlocked(x, y, Math.max(w, d) * 0.55)) return;
    let pts: Pt[];
    if (shape === 'oct') pts = regularPoly(8, Math.max(w, d) * 0.5, ang, x, y);
    else if (shape === 'round') pts = regularPoly(10, Math.max(w, d) * 0.5, ang, x, y);
    else if (shape === 'l') pts = lShapePoly(w, d, 0.5, 0.5, ang, x, y);
    else pts = rectPoly(w, d, ang, x, y);
    const clean = ensureClosedUniqueRing(pts, 4);
    if (!clean) return;
    periBuildings.push({
      id: bId++,
      wardId,
      kind,
      ring: encodeMeterRing(clean),
      roofTone: roofTone & 3,
      heightClass,
      minZoom: 11,
      styleIndex,
    });
  };

  const isAridNoRiver = biome === 'desert' && flux < 4 && ctx.localRiverRuns.length === 0;
  const isPastoralOnly = biome === 'tundra' || biome === 'alpine' || style === 'nomadic' || isAridNoRiver;
  const orchardOk =
    !isPastoralOnly &&
    (biome === 'mediterranean-scrub' ||
      biome === 'temperate-deciduous-forest' ||
      biome === 'temperate-rainforest' ||
      biome === 'tropical-seasonal-forest' ||
      biome === 'tropical-rainforest' ||
      (biome === 'desert' && flux >= 4));

  // Scale cluster dimensions & counts to the actual urban-edge circumference so both
  // small villages and sprawling cities get a rich, contiguous historical patchwork belt.
  const baseScale = Math.max(0.85, Math.min(2.1, urbanEdgeR / 440));
  const innerRadius = urbanEdgeR + 88 * baseScale;
  const innerCount = Math.max(
    6,
    Math.min(18, Math.round((2 * Math.PI * innerRadius) / (195 * baseScale))),
  );
  const outerRadius = urbanEdgeR + 255 * baseScale;
  const outerCount = Math.max(
    10,
    Math.min(28, Math.round((2 * Math.PI * outerRadius) / (230 * baseScale))),
  );

  // 1. Inner Peri-Urban Ring (orchards, vineyards, dairy paddocks, market gardens, windmills, barns)
  for (let i = 0; i < innerCount; i++) {
    const a = ctx.primaryAxisRad + (i / innerCount) * Math.PI * 2 + rng.range(-0.10, 0.10);
    const r = innerRadius + rng.range(-16, 26) * baseScale;
    const cx = center[0] + Math.cos(a) * r;
    const cy = center[1] + Math.sin(a) * r;
    const w = rng.range(120, 168) * baseScale;
    const d = rng.range(86, 122) * baseScale;
    const clearR = Math.hypot(w, d) * 0.48;
    if (!isClusterFree(cx, cy, clearR)) continue;
    placedClusters.push([cx, cy, clearR]);

    const pAng = a + Math.PI * 0.5 + rng.range(-0.12, 0.12);
    const cosA = Math.cos(pAng);
    const sinA = Math.sin(pAng);
    const poly = rectPoly(w, d, pAng, cx, cy);

    if (orchardOk && i % 2 === 0) {
      pushGround(poly, 'orchard', i % 4, 9);
      pushEnclosure(poly);
      // Orderly tree/vine crown rows
      const cols = Math.max(3, Math.min(6, Math.round(w / 32)));
      const rows = Math.max(2, Math.min(4, Math.round(d / 32)));
      for (let rr = 0; rr < rows; rr++) {
        for (let cc = 0; cc < cols; cc++) {
          const lx = -w * 0.36 + (cc / (cols - 1)) * w * 0.72;
          const ly = -d * 0.30 + (rr / (rows - 1)) * d * 0.60;
          const tx = cx + lx * cosA - ly * sinA;
          const ty = cy + lx * sinA + ly * cosA;
          pushGround(regularPoly(6, 6.0 * Math.min(1.4, baseScale), pAng, tx, ty), 'canopy-zone', 3, 12);
        }
      }
      // Small press-house or orchard barn at parcel corner
      const bx = cx - w * 0.36 * cosA;
      const by = cy - w * 0.36 * sinA;
      pushPeriBuilding(bx, by, 16, 11, pAng, i === 0 ? 'brewery' : 'barn', 'rect', 2, 1);
    } else if (i % 3 === 1 || isPastoralOnly) {
      pushGround(poly, 'pasture', i % 4, 9);
      pushEnclosure(poly);
      const bx = cx + w * 0.30 * cosA;
      const by = cy + w * 0.30 * sinA;
      pushPeriBuilding(bx, by, 18, 12, pAng, 'barn', 'rect', 2, 2);
    } else {
      // Peri-urban windmill or market garden plots
      if (i === innerCount - 1 && ctx.localRiverRuns.length === 0 && !isAridNoRiver) {
        pushGround(poly, 'field', i % 4, 9);
        pushPeriBuilding(cx, cy, 14, 14, pAng, 'mill', 'oct', 3, 2);
      } else {
        pushGround(poly, 'garden', i % 4, 10);
        pushEnclosure(poly);
        pushPeriBuilding(cx - w * 0.32 * cosA, cy - w * 0.32 * sinA, 14, 10, pAng, 'barn', 'rect', 1, 0);
      }
    }
  }

  // 2. Outer Agrarian Ring (culturally & climatically authentic field morphologies + farmsteads)
  for (let i = 0; i < outerCount; i++) {
    const a = ctx.primaryAxisRad + ((i + 0.5) / outerCount) * Math.PI * 2 + rng.range(-0.08, 0.08);
    const r = outerRadius + rng.range(-24, 90) * baseScale;
    const cx = center[0] + Math.cos(a) * r;
    const cy = center[1] + Math.sin(a) * r;
    const blockW = rng.range(185, 255) * baseScale;
    const blockD = rng.range(135, 190) * baseScale;
    const clearR = Math.hypot(blockW, blockD) * 0.47;
    if (!isClusterFree(cx, cy, clearR)) continue;
    placedClusters.push([cx, cy, clearR]);

    const pAng =
      regime === 'centuriated-grid'
        ? ctx.primaryAxisRad
        : regime === 'hillside-terrace'
          ? ctx.contourAngleRad
          : a + Math.PI * 0.5 + rng.range(-0.18, 0.18);
    const cosA = Math.cos(pAng);
    const sinA = Math.sin(pAng);
    const at = (lx: number, ly: number): Pt => [cx + lx * cosA - ly * sinA, cy + lx * sinA + ly * cosA];

    if (isPastoralOnly || regime === 'pastoral-steppe') {
      const poly = rectPoly(blockW, blockD, pAng, cx, cy);
      pushGround(poly, 'pasture', i % 4, 9);
      pushEnclosure(poly);
      if (i % 3 === 0) {
        const [bx, by] = at(-blockW * 0.32, -blockD * 0.28);
        pushPeriBuilding(bx, by, 18, 11, pAng, 'barn', 'rect', 2, 1);
      }
    } else if (regime === 'rice-paddy') {
      // 3x2 grid of bunded flooded paddy basins
      const cols = 3;
      const rows = 2;
      const cw = blockW / cols;
      const ch = blockD / rows;
      for (let rr = 0; rr < rows; rr++) {
        for (let cc = 0; cc < cols; cc++) {
          const [px, py] = at(-blockW * 0.5 + (cc + 0.5) * cw, -blockD * 0.5 + (rr + 0.5) * ch);
          pushGround(rectPoly(cw - 4, ch - 4, pAng, px, py), 'paddy', (i + rr + cc) % 4, 9);
        }
      }
      if (i % 3 === 0) {
        const [bx, by] = at(blockW * 0.42, 0);
        pushPeriBuilding(bx, by, 14, 10, pAng, 'barn', 'rect', 1, 0);
      }
    } else if (regime === 'chinampa-beds') {
      // Parallel raised chinampa islands separated by narrow irrigation canals
      const beds = 3;
      const bw = blockW / beds;
      for (let b = 0; b < beds; b++) {
        const lx = -blockW * 0.5 + (b + 0.5) * bw;
        const [px, py] = at(lx, 0);
        pushGround(rectPoly(bw - 8, blockD, pAng, px, py), b % 2 === 0 ? 'paddy' : 'field', (i + b) % 4, 9);
        if (b < beds - 1) {
          const cxCanal = -blockW * 0.5 + (b + 1) * bw;
          waterLines.push({
            id: wlId++,
            kind: 'canal',
            coords: encodeMeterPolyline([at(cxCanal, -blockD * 0.5), at(cxCanal, blockD * 0.5)]),
            widthMeters: 4.5,
            minZoom: 10,
          });
        }
      }
    } else if (regime === 'hillside-terrace') {
      // 3 stepped contour terrace bands
      const bands = 3;
      const bh = blockD / bands;
      for (let b = 0; b < bands; b++) {
        const [px, py] = at(0, -blockD * 0.5 + (b + 0.5) * bh);
        const poly = rectPoly(blockW * (1 - b * 0.08), bh - 4, pAng, px, py);
        pushGround(poly, 'terrace', (i + b) % 4, 9);
        pushEnclosure(poly);
      }
    } else if (regime === 'bocage-paddocks') {
      // Hedged twin irregular-ish enclosures (1 arable + 1 pasture)
      const [p1x, p1y] = at(-blockW * 0.26, 0);
      const [p2x, p2y] = at(blockW * 0.26, 0);
      const r1 = rectPoly(blockW * 0.46, blockD * 0.94, pAng + 0.05, p1x, p1y);
      const r2 = rectPoly(blockW * 0.46, blockD * 0.92, pAng - 0.05, p2x, p2y);
      pushGround(r1, 'field', i % 4, 9);
      pushEnclosure(r1);
      pushGround(r2, 'pasture', (i + 1) % 4, 9);
      pushEnclosure(r2);
      if (i % 3 === 0) {
        const [bx, by] = at(0, -blockD * 0.42);
        pushPeriBuilding(bx, by, 17, 11, pAng, 'barn', 'l', 2, 1);
      }
    } else if (regime === 'irrigated-basin') {
      const [p1x, p1y] = at(0, -blockD * 0.28);
      const [p2x, p2y] = at(0, blockD * 0.28);
      pushGround(rectPoly(blockW, blockD * 0.42, pAng, p1x, p1y), 'field', i % 4, 9);
      pushGround(rectPoly(blockW, blockD * 0.42, pAng, p2x, p2y), 'field', (i + 2) % 4, 9);
      waterLines.push({
        id: wlId++,
        kind: 'canal',
        coords: encodeMeterPolyline([at(-blockW * 0.5, 0), at(blockW * 0.5, 0)]),
        widthMeters: 4.5,
        minZoom: 10,
      });
    } else if (regime === 'agroforestry-milpa') {
      pushGround(rectPoly(blockW * 0.85, blockD * 0.85, pAng, cx, cy), i % 3 === 0 ? 'orchard' : 'field', i % 4, 9);
      for (let t = 0; t < 3; t++) {
        const [tx, ty] = at((t - 1) * blockW * 0.28, (t % 2 === 0 ? 1 : -1) * blockD * 0.28);
        pushGround(regularPoly(7, 8.5, pAng + t, tx, ty), 'canopy-zone', 3, 11);
      }
    } else if (regime === 'centuriated-grid') {
      // Crisp 2x2 Roman/East-Asian surveyed blocks
      const hw = blockW * 0.46;
      const hd = blockD * 0.46;
      for (const sx of [-1, 1]) {
        for (const sy of [-1, 1]) {
          const [px, py] = at(sx * blockW * 0.25, sy * blockD * 0.25);
          const poly = rectPoly(hw, hd, pAng, px, py);
          pushGround(poly, 'field', (i + (sx > 0 ? 1 : 0) + (sy > 0 ? 2 : 0)) % 4, 9);
          pushEnclosure(poly);
        }
      }
    } else {
      // Open-field ox-plough furlong strips (4 long parallel strips)
      const strips = 4;
      const sw = blockW / strips;
      for (let s = 0; s < strips; s++) {
        const [px, py] = at(-blockW * 0.5 + (s + 0.5) * sw, 0);
        pushGround(rectPoly(sw - 3.2, blockD, pAng, px, py), 'field', (i + s) % 4, 9);
      }
      if (i % 3 === 0) {
        const [bx, by] = at(blockW * 0.46, -blockD * 0.36);
        pushPeriBuilding(bx, by, 18, 11, pAng, 'barn', 'rect', 2, 1);
        const [hx, hy] = at(blockW * 0.46, -blockD * 0.18);
        pushPeriBuilding(hx, hy, 12, 9, pAng, 'residential', 'rect', 1, 0);
      }
    }
  }

  if (groundAreas.length === 0 && periBuildings.length === 0) return undefined;

  const bounds: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const g of groundAreas) expandBounds(g.ring, 0, bounds);
  for (const wl of waterLines) expandBounds(wl.coords, wl.widthMeters, bounds);
  for (const enc of enclosures) expandBounds(enc.coords, enc.thicknessMeters, bounds);
  for (const b of periBuildings) expandBounds(b.ring, 0, bounds);
  if (!Number.isFinite(bounds[0])) return undefined;

  return {
    regime,
    boundsMeters: bounds,
    groundAreas,
    waterLines,
    enclosures,
    buildings: periBuildings,
  };
}
