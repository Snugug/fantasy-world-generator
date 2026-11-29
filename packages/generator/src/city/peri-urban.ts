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
  type TradeGood,
  type WallMaterial,
} from '@fantasy-maps/core';
import { resolveAgrarianRegime, resolveMineDeposit } from '../rural-economy.js';
import {
  bisectConvexPoly,
  buildOrganicVoronoiCells,
  clipPolyAgainstCorridorSegment,
  clipPolygonHalfPlane,
  insetConvexPoly,
  pointInPoly,
  polygonStats,
  resolveParcelProduce,
  sliceConvexPolyIntoStrips,
  type VoronoiParcelSeed,
} from './cadastral-fields.js';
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
    default:
      return 'living-thorn';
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
 * Generates an organic, contiguous medieval/early-modern cadastral patchwork of fields, strips,
 * paddies, terraces, orchards, pastures, gardens, hedgerows/walls, and functional farm buildings
 * wrapping directly around a settlement's realized urban fringe, bounded naturally by roads,
 * rivers, rail corridors, and stations.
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
  const tempC = state.cells.tempMeanC[cellId] ?? 12;
  const precip = state.cells.precipMm[cellId] ?? 700;
  const flux = state.cells.runoffFlux[cellId] ?? 0;
  const elev = state.cells.elevationMeters[cellId] ?? 100;
  const hasBluffs = settlement.physicalForm.terrainFeatures.includes('bluffs');
  const approxSlope = hasBluffs ? 0.055 : elev > 900 ? 0.038 : 0.012;
  const regime = resolveAgrarianRegime(style, biome, precip, flux, approxSlope);

  // 1. Measure the actual organic urban perimeter across 36 angular sectors so farmland hugs the town edge
  const SECTORS = 36;
  const sectorR = new Float64Array(SECTORS);
  sectorR.fill(baseRadiusM * 0.82);
  const scanRingR = (buf: Int16Array): void => {
    for (let i = 0; i + 1 < buf.length; i += 2) {
      const dx = dequantizeCityMeters(buf[i]!) - center[0];
      const dy = dequantizeCityMeters(buf[i + 1]!) - center[1];
      const r = Math.hypot(dx, dy);
      if (r >= baseRadiusM * 2.15) continue;
      let a = Math.atan2(dy, dx);
      if (a < 0) a += Math.PI * 2;
      const idx = Math.floor((a / (Math.PI * 2)) * SECTORS) % SECTORS;
      if (r > sectorR[idx]!) sectorR[idx] = r;
    }
  };
  for (const b of buildings) scanRingR(b.ring);
  for (const w of wallsWater.walls) scanRingR(w.coords);
  for (const lm of landmarks) {
    if (lm.kind === 'harbor' || lm.kind === 'rail-station' || lm.kind === 'skyport') continue;
    for (const p of lm.parts) scanRingR(p.ring);
  }
  // Light 1-pass circular smoothing + 14 m fringe margin
  const smoothInnerR = new Float64Array(SECTORS);
  let meanUrbanR = 0;
  for (let i = 0; i < SECTORS; i++) {
    const prev = sectorR[(i - 1 + SECTORS) % SECTORS]!;
    const cur = sectorR[i]!;
    const next = sectorR[(i + 1) % SECTORS]!;
    const r = Math.min(2550, Math.max(cur, (prev + cur * 2 + next) * 0.25) + 14);
    smoothInnerR[i] = r;
    meanUrbanR += r;
  }
  meanUrbanR /= SECTORS;

  const innerRAt = (ang: number): number => {
    let a = ang % (Math.PI * 2);
    if (a < 0) a += Math.PI * 2;
    const f = (a / (Math.PI * 2)) * SECTORS;
    const i0 = Math.floor(f) % SECTORS;
    const i1 = (i0 + 1) % SECTORS;
    const t = f - Math.floor(f);
    return smoothInnerR[i0]! * (1 - t) + smoothInnerR[i1]! * t;
  };

  // Undulating organic outer agrarian apron depth (wider around big cities, irregular silhouette)
  const ph1 = rng.range(0, Math.PI * 2);
  const ph2 = rng.range(0, Math.PI * 2);
  const ph3 = rng.range(0, Math.PI * 2);
  const baseDepth =
    scaleBand === 'metropolis'
      ? Math.max(640, meanUrbanR * 0.82)
      : scaleBand === 'city'
        ? Math.max(540, meanUrbanR * 0.88)
        : scaleBand === 'town'
          ? Math.max(440, meanUrbanR * 0.96)
          : Math.max(320, meanUrbanR * 1.15);

  const outerRAt = (ang: number): number => {
    const mod =
      1.0 +
      0.20 * Math.sin(2 * ang + ph1) +
      0.13 * Math.cos(3 * ang + ph2) +
      0.08 * Math.sin(5 * ang + ph3);
    return Math.min(6800, innerRAt(ang) + baseDepth * mod);
  };

  // 2. Collect road, rail, and river corridor segments that naturally bound fields
  const corridorSegs: Array<[number, number, number, number, number]> = [];
  const roadSegs: Array<[number, number, number, number]> = [];
  const riverSegs: Array<[number, number, number, number]> = [];
  for (const road of ctx.incomingRoads) {
    const clear = Math.max(8, road.widthM * 0.9 + 4);
    for (let i = 0; i < road.pts.length - 1; i++) {
      const a = road.pts[i]!;
      const b = road.pts[i + 1]!;
      corridorSegs.push([a[0], a[1], b[0], b[1], clear]);
      roadSegs.push([a[0], a[1], b[0], b[1]]);
    }
  }
  for (const rail of ctx.deflectedRailCorridors) {
    for (let i = 0; i < rail.length - 1; i++) {
      const a = rail[i]!;
      const b = rail[i + 1]!;
      corridorSegs.push([a[0], a[1], b[0], b[1], 16]);
    }
  }
  for (const river of ctx.localRiverRuns) {
    const clear = Math.max(12, river.halfWidthM + 7);
    for (let i = 0; i < river.pts.length - 1; i++) {
      const a = river.pts[i]!;
      const b = river.pts[i + 1]!;
      corridorSegs.push([a[0], a[1], b[0], b[1], clear]);
      riverSegs.push([a[0], a[1], b[0], b[1]]);
    }
  }
  // Keep outer urban arterial spokes clear too
  for (const st of streets.rawLines) {
    if (st.tier !== 'arterial') continue;
    const clear = Math.max(8, st.widthM * 0.8 + 4);
    for (let i = 0; i < st.pts.length - 1; i++) {
      const a = st.pts[i]!;
      const b = st.pts[i + 1]!;
      corridorSegs.push([a[0], a[1], b[0], b[1], clear]);
      roadSegs.push([a[0], a[1], b[0], b[1]]);
    }
  }

  const minDistToSegs = (x: number, y: number, segs: ReadonlyArray<[number, number, number, number]>): number => {
    let bestSq = Infinity;
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i]!;
      const d2 = distPointToSegmentSq(x, y, s[0], s[1], s[2], s[3]);
      if (d2 < bestSq) bestSq = d2;
    }
    return bestSq < Infinity ? Math.sqrt(bestSq) : Infinity;
  };

  const isPointCorridorBlocked = (x: number, y: number, extraR: number): boolean => {
    if (onStationFootprint(ctx.station, x, y, extraR + 14)) return true;
    for (let i = 0; i < corridorSegs.length; i++) {
      const s = corridorSegs[i]!;
      const r = s[4] + extraR;
      if (distPointToSegmentSq(x, y, s[0], s[1], s[2], s[3]) < r * r) return true;
    }
    return false;
  };

  // 3. Generate concentric jittered Voronoi seeds filling the entire organic apron
  const cellSpacing = Math.max(105, Math.min(230, baseDepth / 3.15));
  const ringCount = Math.max(2, Math.min(4, Math.round(baseDepth / cellSpacing)));
  const seeds: VoronoiParcelSeed[] = [];

  // Inner guard ring (inside the urban core) so inner field cells meet the town organically
  const innerGuardCount = Math.max(16, Math.min(40, Math.round((2 * Math.PI * meanUrbanR) / (cellSpacing * 0.85))));
  for (let i = 0; i < innerGuardCount; i++) {
    const a = (i / innerGuardCount) * Math.PI * 2;
    const r = Math.max(40, innerRAt(a) - cellSpacing * 0.42);
    seeds.push({
      x: center[0] + Math.cos(a) * r,
      y: center[1] + Math.sin(a) * r,
      ringFrac: -0.2,
      isGuard: true,
    });
  }

  // Farmland parcel rings filling the apron continuously
  for (let ring = 0; ring < ringCount; ring++) {
    const baseFrac = (ring + 0.5) / ringCount;
    const approxR = meanUrbanR + baseDepth * baseFrac;
    const count = Math.max(10, Math.min(34, Math.round((2 * Math.PI * approxR) / cellSpacing)));
    const phase = (ring % 2) * (Math.PI / count) + ctx.primaryAxisRad;
    for (let i = 0; i < count; i++) {
      const a = phase + (i / count) * Math.PI * 2 + rng.range(-0.28 / count, 0.28 / count) * Math.PI * 2;
      const inR = innerRAt(a);
      const outR = outerRAt(a);
      const frac = Math.max(0.08, Math.min(0.94, baseFrac + rng.range(-0.14 / ringCount, 0.14 / ringCount)));
      const r = inR + (outR - inR) * frac;
      const x = center[0] + Math.cos(a) * r;
      const y = center[1] + Math.sin(a) * r;
      if (Math.abs(x) > 7200 || Math.abs(y) > 7200) continue;
      if (!ctx.isDry(x, y, 8)) continue;
      if (onStationFootprint(ctx.station, x, y, 22)) continue;
      seeds.push({ x, y, ringFrac: frac, isGuard: false });
    }
  }

  // Outer guard ring beyond the undulating outer apron so exterior field boundaries stay organic
  const outerGuardCount = Math.max(20, Math.min(48, Math.round((2 * Math.PI * (meanUrbanR + baseDepth)) / (cellSpacing * 0.9))));
  for (let i = 0; i < outerGuardCount; i++) {
    const a = (i / outerGuardCount) * Math.PI * 2 + rng.range(-0.04, 0.04);
    const r = outerRAt(a) + cellSpacing * 0.55;
    seeds.push({
      x: center[0] + Math.cos(a) * r,
      y: center[1] + Math.sin(a) * r,
      ringFrac: 1.2,
      isGuard: true,
    });
  }

  const maxExtent = Math.min(7600, meanUrbanR + baseDepth * 1.65 + cellSpacing * 1.5);
  const voronoiCells = buildOrganicVoronoiCells(seeds, [
    center[0] - maxExtent,
    center[1] - maxExtent,
    center[0] + maxExtent,
    center[1] + maxExtent,
  ]);

  const groundAreas: CityGroundArea[] = [];
  const waterLines: CityWaterLine[] = [];
  const enclosures: CityWallSegment[] = [];
  const periBuildings: CityBuildingFootprint[] = [];
  const fenceMat = fenceMaterialForStyle(style);
  const wardId = settlement.wards[settlement.wards.length - 1]?.id ?? 'ward-periurban';

  let gId = 80_000 + settlement.id * 400;
  let wlId = 90_000 + settlement.id * 80;
  let encId = 95_000 + settlement.id * 240;
  let bId = 85_000 + settlement.id * 160;

  const pushGround = (
    rawPts: Pt[],
    kind: CityGroundKind,
    tone: number,
    minZoom = 9,
    detailLabel?: string,
    produceGood?: TradeGood,
    parcelForm?: string,
  ): boolean => {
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
      detailLabel,
      parcelForm,
      produceGood,
    });
    return true;
  };

  const pushEnclosure = (ringPts: Pt[], material: WallMaterial = fenceMat): void => {
    if (ringPts.length < 3) return;
    enclosures.push({
      id: encId++,
      coords: encodeMeterPolyline([...ringPts, ringPts[0]!]),
      material,
      thicknessMeters: 0.72,
      enclosureRank: 0,
      minZoom: 13,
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
    if (isPointCorridorBlocked(x, y, Math.max(w, d) * 0.55)) return;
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

  // Coherent angular sectors so orchards & vineyards cluster on contiguous sunny/sloped hillsides
  const orchardSectorA = rng.range(-Math.PI, Math.PI);
  const orchardSectorB = ((orchardSectorA + Math.PI * 0.92 + rng.range(-0.35, 0.35) + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
  const angDiff = (a: number, b: number): number => {
    let d = Math.abs(a - b) % (Math.PI * 2);
    if (d > Math.PI) d = Math.PI * 2 - d;
    return d;
  };
  const inOrchardSector = (a: number): boolean =>
    angDiff(a, orchardSectorA) < 0.56 || angDiff(a, orchardSectorB) < 0.44;

  // Dense orchard trees or linear trellis rows strictly clipped inside the organic parcel
  const populateOrchardCanopies = (poly: Pt[], cellAng: number, isTrellis: boolean): void => {
    const canopyInset = insetConvexPoly(poly, 4.5);
    if (canopyInset.length < 3) return;
    const cStats = polygonStats(canopyInset);
    const cosA = Math.cos(cellAng);
    const sinA = Math.sin(cellAng);
    const span = Math.max(cStats.maxX - cStats.minX, cStats.maxY - cStats.minY) * 0.65;
    if (isTrellis) {
      // Vineyard / hop-yard / tea-terrace parallel leafy trellis rows
      const rowStep = Math.max(8.5, Math.min(12.5, Math.sqrt(cStats.area) / 14));
      const alongStep = 8.0;
      let count = 0;
      for (let ly = -span; ly <= span && count < 110; ly += rowStep) {
        for (let lx = -span; lx <= span && count < 110; lx += alongStep) {
          const tx = cStats.cx + lx * cosA - ly * sinA;
          const ty = cStats.cy + lx * sinA + ly * cosA;
          if (pointInPoly(tx, ty, canopyInset)) {
            pushGround(rectPoly(6.4, 3.0, cellAng, tx, ty), 'canopy-zone', 3, 12);
            count++;
          }
        }
      }
      return;
    }
    // Orderly planted fruit/olive/nut orchard grid (7-14 m spacing)
    const step = Math.max(10.5, Math.min(15.0, Math.sqrt(cStats.area) / 10.5));
    const treeR = Math.max(3.4, Math.min(4.6, step * 0.34));
    let trees = 0;
    for (let ly = -span; ly <= span && trees < 95; ly += step) {
      for (let lx = -span; lx <= span && trees < 95; lx += step) {
        const tx = cStats.cx + lx * cosA - ly * sinA;
        const ty = cStats.cy + lx * sinA + ly * cosA;
        if (pointInPoly(tx, ty, canopyInset)) {
          pushGround(regularPoly(6, treeR, cellAng, tx, ty), 'canopy-zone', 3, 12);
          trees++;
        }
      }
    }
  };

  // 4. Pre-clip all valid Voronoi parcel cells so we can site extractive complexes & spatial zones cleanly
  interface ClippedParcel {
    ci: number;
    seed: VoronoiParcelSeed;
    poly: Pt[];
    stats: ReturnType<typeof polygonStats>;
    ang: number;
    distRiver: number;
    distRoad: number;
  }
  const clippedCells: ClippedParcel[] = [];
  for (let ci = 0; ci < voronoiCells.length; ci++) {
    const { seed, poly: rawPoly } = voronoiCells[ci]!;
    const ang = Math.atan2(seed.y - center[1], seed.x - center[0]);
    const cosR = Math.cos(ang);
    const sinR = Math.sin(ang);

    const inR = innerRAt(ang);
    let poly = clipPolygonHalfPlane(
      rawPoly,
      center[0] + cosR * inR,
      center[1] + sinR * inR,
      cosR,
      sinR,
    );
    if (poly.length < 3) continue;

    for (let si = 0; si < corridorSegs.length; si++) {
      const seg = corridorSegs[si]!;
      poly = clipPolyAgainstCorridorSegment(
        poly,
        seed.x,
        seed.y,
        seg[0],
        seg[1],
        seg[2],
        seg[3],
        seg[4],
      );
      if (poly.length < 3) break;
    }
    if (poly.length < 3) continue;

    poly = insetConvexPoly(poly, 2.8);
    if (poly.length < 3) continue;

    const stats = polygonStats(poly);
    if (stats.area < 1400) continue;
    if (!ctx.isDry(stats.cx, stats.cy, 8)) continue;
    if (onStationFootprint(ctx.station, stats.cx, stats.cy, 12)) continue;
    let wetVerts = 0;
    for (const v of poly) {
      if (!ctx.isDry(v[0], v[1], 3)) wetVerts++;
    }
    if (wetVerts > Math.floor(poly.length * 0.25)) continue;

    clippedCells.push({
      ci,
      seed,
      poly,
      stats,
      ang,
      distRiver: minDistToSegs(stats.cx, stats.cy, riverSegs),
      distRoad: minDistToSegs(stats.cx, stats.cy, roadSegs),
    });
  }

  // 5. Reserve a dedicated peri-urban Mine, Stone Quarry, or Saltworks for extractive settlements
  const surplus = settlement.economy.surplusDeficit ?? {};
  const prod = settlement.economy.production ?? {};
  const sectors = settlement.economy.sectors ?? {};
  const seismic = state.cells.seismicHazard?.[cellId] ?? 0;
  const hasTectonics = (state.tectonicPlates?.length ?? 0) > 0;
  const onCoast = settlement.physicalForm.terrainFeatures.includes('harbor');
  const wantsGems = (prod.gems ?? 0) > 0.04 || (surplus.gems ?? 0) > 0.02;
  const wantsMine =
    wantsGems ||
    (surplus.ore ?? 0) > 3 ||
    (prod.ore ?? 0) > 12 ||
    (sectors.mining ?? 0) >= 0.16;
  const wantsQuarry =
    !wantsMine &&
    ((surplus.stone ?? 0) > 10 || (sectors.quarrying ?? 0) >= 0.14 || (elev >= 450 && hasBluffs));
  const wantsSalt =
    !wantsMine &&
    !wantsQuarry &&
    ((surplus.salt ?? 0) > 1.5 || (prod.salt ?? 0) > 4);

  const extractiveKind: 'mine' | 'quarry' | 'salt' | null = wantsMine
    ? 'mine'
    : wantsQuarry
      ? 'quarry'
      : wantsSalt
        ? 'salt'
        : null;

  let extractiveCellIdx = -1;
  if (extractiveKind && clippedCells.length > 0) {
    // Prefer an outer/upland cell (or coastal cell for salt) near a road and away from rivers
    let bestScore = -Infinity;
    const uphillAng = ctx.contourAngleRad + Math.PI * 0.5;
    for (let i = 0; i < clippedCells.length; i++) {
      const cell = clippedCells[i]!;
      if (cell.stats.area < 4500) continue;
      const ringBonus = cell.seed.ringFrac >= 0.32 ? 1.5 : 0.2;
      const roadBonus = cell.distRoad < 120 ? 1.0 : cell.distRoad < 240 ? 0.4 : 0;
      const riverPen = cell.distRiver < 80 ? -1.2 : 0;
      const slopeAlign = extractiveKind === 'salt' ? 0 : Math.cos(cell.ang - uphillAng) * 0.8;
      const areaBonus = Math.min(1.2, cell.stats.area / 18_000);
      const score = ringBonus + roadBonus + riverPen + slopeAlign + areaBonus;
      if (score > bestScore) {
        bestScore = score;
        extractiveCellIdx = i;
      }
    }
  }

  let windmillsPlaced = 0;
  const maxWindmills = ctx.localRiverRuns.length === 0 && !isAridNoRiver ? 2 : 1;
  let draftPaddocksPlaced = 0;
  const maxDraftPaddocks = scaleBand === 'metropolis' ? 4 : scaleBand === 'city' ? 3 : 2;

  // 6. Populate each clipped organic parcel with spatially realistic zoning & sizing
  for (let idx = 0; idx < clippedCells.length; idx++) {
    const { ci, seed, poly, stats, ang, distRiver, distRoad } = clippedCells[idx]!;
    const roleRoll = rng.next();
    const produceRoll = rng.next();
    const cellAng =
      regime === 'centuriated-grid'
        ? ctx.primaryAxisRad
        : regime === 'hillside-terrace'
          ? ctx.contourAngleRad
          : ang + (ci % 2 === 0 ? Math.PI * 0.5 : 0) + rng.range(-0.22, 0.22);

    const pickInteriorCorner = (insetDist = 18): Pt | null => {
      const shrunk = insetConvexPoly(poly, insetDist);
      if (shrunk.length < 3) return null;
      const v = shrunk[ci % shrunk.length]!;
      if (!pointInPoly(v[0], v[1], poly)) return null;
      return v;
    };

    // Dedicated peri-urban Mine, Stone Quarry, or Saltworks complex!
    if (idx === extractiveCellIdx && extractiveKind) {
      if (extractiveKind === 'mine') {
        const mineRoll = wantsGems ? rng.range(0.01, 0.21) : rng.next();
        const dep = resolveMineDeposit(style, biome, elev, tempC, seismic, hasTectonics, onCoast, mineRoll);
        const mineForm = dep.isGem ? 'Gem mine' : 'Ore mine';
        const mineGood: TradeGood = dep.goods[0] ?? 'ore';
        pushGround(poly, 'industrial-yard', 1, 9, dep.mineTitle, mineGood, mineForm);
        pushEnclosure(poly, 'dry-stone');
        // Stepped excavation benches inside the mine yard
        const bench1 = insetConvexPoly(poly, 14);
        if (bench1.length >= 3 && polygonStats(bench1).area >= 1200) {
          pushGround(bench1, 'quarry-pit', 1, 10, dep.mineTitle, mineGood, mineForm);
          const bench2 = insetConvexPoly(bench1, 13);
          if (bench2.length >= 3 && polygonStats(bench2).area >= 450) {
            pushGround(bench2, 'quarry-pit', 2, 11, dep.mineTitle, mineGood, mineForm);
          }
        }
        // Headframe, smelter/sorting house, and timber store around the rim
        const rim = insetConvexPoly(poly, 9);
        if (rim.length >= 3) {
          const p0 = rim[0]!;
          const p1 = rim[Math.floor(rim.length / 2)]!;
          const p2 = rim[Math.floor(rim.length / 3)]!;
          pushPeriBuilding(p0[0], p0[1], 14, 14, cellAng, 'mine-head', 'oct', 3, 2);
          pushPeriBuilding(p1[0], p1[1], 19, 12, cellAng, 'smelter', 'l', 2, 1);
          if (p2 !== p0 && p2 !== p1) {
            pushPeriBuilding(p2[0], p2[1], 15, 10, cellAng, 'barn', 'rect', 2, 0);
          }
        }
      } else if (extractiveKind === 'quarry') {
        const qLabel =
          biome === 'mediterranean-scrub' || style === 'greco-roman'
            ? 'Marble Quarry'
            : elev >= 850
              ? 'Granite Quarry'
              : 'Limestone Quarry';
        pushGround(poly, 'industrial-yard', 0, 9, qLabel, 'stone', 'Quarry');
        pushEnclosure(poly, 'dry-stone');
        const bench1 = insetConvexPoly(poly, 12);
        if (bench1.length >= 3 && polygonStats(bench1).area >= 1200) {
          pushGround(bench1, 'quarry-pit', 0, 10, qLabel, 'stone', 'Quarry');
          const bench2 = insetConvexPoly(bench1, 12);
          if (bench2.length >= 3 && polygonStats(bench2).area >= 450) {
            pushGround(bench2, 'quarry-pit', 2, 11, qLabel, 'stone', 'Quarry');
          }
        }
        const spot = pickInteriorCorner(10);
        if (spot) pushPeriBuilding(spot[0], spot[1], 16, 10, cellAng, 'barn', 'rect', 2, 1);
      } else {
        const pans = bisectConvexPoly(poly, 2, 2.4, rng);
        for (let pi = 0; pi < pans.length; pi++) {
          pushGround(pans[pi]!, 'salt-pan', pi % 4, 9, 'Coastal Saltern', 'salt', 'Saltworks');
        }
        pushEnclosure(poly, 'dry-stone');
        const spot = pickInteriorCorner(12);
        if (spot) pushPeriBuilding(spot[0], spot[1], 16, 10, cellAng, 'kiln', 'rect', 2, 1);
      }
      continue;
    }

    const isInner = seed.ringFrac < 0.34;
    const nearRiver = distRiver < 105;
    const nearRoad = distRoad < 95;
    const orchardClustered = orchardOk && inOrchardSector(ang);

    if (isInner) {
      // Inner Von Thünen belt hugging the town edge:
      // 1) Small subdivided market gardens & draft paddocks right beside town gates/roads
      // 2) Water-meadows & dairy pastures along rivers
      // 3) Coherent orchard/vineyard pockets on favorable bearings
      if (!isPastoralOnly && nearRoad && roleRoll < 0.56) {
        // Subdivide tightly (2 levels -> 3-4 small town-edge plots!)
        const smallPlots = bisectConvexPoly(poly, 2, 2.2, rng);
        for (let gi = 0; gi < smallPlots.length; gi++) {
          const makeDraft =
            gi === 0 && draftPaddocksPlaced < maxDraftPaddocks && rng.next() < 0.45;
          if (makeDraft) {
            draftPaddocksPlaced++;
            const prod = resolveParcelProduce('pasture', regime, style, biome, tempC, precip, rng.next(), {
              isInner: true,
              isDraftPaddock: true,
            });
            pushGround(smallPlots[gi]!, 'pasture', (ci + gi) % 4, 10, prod.label, prod.good, prod.form);
            pushEnclosure(smallPlots[gi]!);
            const pStats = polygonStats(smallPlots[gi]!);
            if (pStats.area >= 1200) {
              pushPeriBuilding(pStats.cx, pStats.cy, 12, 8, cellAng, 'barn', 'rect', 1, 1);
            }
          } else {
            const prod = resolveParcelProduce('garden', regime, style, biome, tempC, precip, rng.next(), {
              isInner: true,
            });
            pushGround(smallPlots[gi]!, 'garden', (ci + gi) % 4, 10, prod.label, prod.good, prod.form);
            pushEnclosure(smallPlots[gi]!);
          }
        }
        if (windmillsPlaced < maxWindmills && rng.next() < 0.25) {
          windmillsPlaced++;
          pushPeriBuilding(stats.cx, stats.cy, 13, 13, cellAng, 'mill', 'oct', 3, 2);
        }
      } else if (nearRiver && !orchardClustered) {
        const prod = resolveParcelProduce('pasture', regime, style, biome, tempC, precip, produceRoll, {
          isInner: true,
          nearRiver: true,
        });
        pushGround(poly, 'pasture', ci % 4, 9, prod.label, prod.good, prod.form);
        pushEnclosure(poly);
        if (rng.next() < 0.45) {
          const spot = pickInteriorCorner(14);
          if (spot) pushPeriBuilding(spot[0], spot[1], 16, 10, cellAng, 'barn', 'rect', 2, 2);
        }
      } else if (orchardClustered || (orchardOk && roleRoll < 0.26)) {
        const prod = resolveParcelProduce('orchard', regime, style, biome, tempC, precip, produceRoll, {
          isInner: true,
        });
        pushGround(poly, 'orchard', ci % 4, 9, prod.label, prod.good, prod.form);
        pushEnclosure(poly);
        populateOrchardCanopies(poly, cellAng, Boolean(prod.isTrellis));
        if (rng.next() < 0.42) {
          const spot = pickInteriorCorner(12);
          if (spot) {
            const bKind: CityBuildingKind =
              prod.good === 'wine' || prod.good === 'cider' ? 'brewery' : 'barn';
            pushPeriBuilding(spot[0], spot[1], 14, 9.5, cellAng, bKind, 'rect', 2, 1);
          }
        }
      } else if (isPastoralOnly || roleRoll < 0.72) {
        // Inner pasture — if small or subdivided, allow a draft paddock near the town fringe
        if (draftPaddocksPlaced < maxDraftPaddocks && stats.area > 7500 && rng.next() < 0.30) {
          const parts = bisectConvexPoly(poly, 1, 2.6, rng);
          for (let pi = 0; pi < parts.length; pi++) {
            const isDraft = pi === 0 && draftPaddocksPlaced < maxDraftPaddocks;
            if (isDraft) draftPaddocksPlaced++;
            const prod = resolveParcelProduce('pasture', regime, style, biome, tempC, precip, rng.next(), {
              isInner: true,
              isDraftPaddock: isDraft,
              nearRiver,
            });
            pushGround(parts[pi]!, 'pasture', (ci + pi) % 4, 9, prod.label, prod.good, prod.form);
            pushEnclosure(parts[pi]!);
          }
        } else {
          const prod = resolveParcelProduce('pasture', regime, style, biome, tempC, precip, produceRoll, {
            isInner: true,
            nearRiver,
          });
          pushGround(poly, 'pasture', ci % 4, 9, prod.label, prod.good, prod.form);
          pushEnclosure(poly);
        }
        if (rng.next() < 0.45) {
          const spot = pickInteriorCorner(14);
          if (spot) pushPeriBuilding(spot[0], spot[1], 16, 10, cellAng, 'barn', 'rect', 2, 2);
        }
      } else {
        // Subdivided inner market gardens
        const gardenPlots = bisectConvexPoly(poly, 2, 2.2, rng);
        for (let gi = 0; gi < gardenPlots.length; gi++) {
          const prod = resolveParcelProduce('garden', regime, style, biome, tempC, precip, rng.next(), {
            isInner: true,
          });
          pushGround(gardenPlots[gi]!, 'garden', (ci + gi) % 4, 10, prod.label, prod.good, prod.form);
          pushEnclosure(gardenPlots[gi]!);
        }
        if (windmillsPlaced < maxWindmills && rng.next() < 0.30) {
          windmillsPlaced++;
          pushPeriBuilding(stats.cx, stats.cy, 13, 13, cellAng, 'mill', 'oct', 3, 2);
        }
      }
      continue;
    }

    // Outer agrarian quilt: river water-meadows, clustered hillside orchards/vineyards,
    // broad regional arable fields, and extensive outer pastures (never draft paddocks or market gardens)
    if (nearRiver && !isPastoralOnly && roleRoll < 0.52) {
      const prod = resolveParcelProduce('pasture', regime, style, biome, tempC, precip, produceRoll, {
        nearRiver: true,
      });
      pushGround(poly, 'pasture', ci % 4, 9, prod.label, prod.good, prod.form);
      pushEnclosure(poly);
      if (rng.next() < 0.28) {
        const spot = pickInteriorCorner(15);
        if (spot) pushPeriBuilding(spot[0], spot[1], 16, 10, cellAng, 'barn', 'rect', 2, 1);
      }
    } else if (isPastoralOnly || regime === 'pastoral-steppe' || (seed.ringFrac > 0.68 && roleRoll > 0.72) || roleRoll > 0.88) {
      const prod = resolveParcelProduce('pasture', regime, style, biome, tempC, precip, produceRoll);
      pushGround(poly, 'pasture', ci % 4, 9, prod.label, prod.good, prod.form);
      pushEnclosure(poly);
      if (rng.next() < 0.26) {
        const spot = pickInteriorCorner(16);
        if (spot) pushPeriBuilding(spot[0], spot[1], 17, 11, cellAng, 'barn', 'rect', 2, 1);
      }
    } else if (orchardClustered && seed.ringFrac < 0.68 && roleRoll < 0.55) {
      const prod = resolveParcelProduce('orchard', regime, style, biome, tempC, precip, produceRoll);
      pushGround(poly, 'orchard', ci % 4, 9, prod.label, prod.good, prod.form);
      pushEnclosure(poly);
      populateOrchardCanopies(poly, cellAng, Boolean(prod.isTrellis));
    } else if (regime === 'rice-paddy') {
      const basins = bisectConvexPoly(poly, 2, 2.2, rng);
      for (let bi = 0; bi < basins.length; bi++) {
        const prod = resolveParcelProduce('paddy', regime, style, biome, tempC, precip, rng.next());
        pushGround(basins[bi]!, 'paddy', (ci + bi) % 4, 9, prod.label, prod.good, prod.form);
      }
      if (rng.next() < 0.25) {
        const spot = pickInteriorCorner(14);
        if (spot) pushPeriBuilding(spot[0], spot[1], 13, 9, cellAng, 'barn', 'rect', 1, 0);
      }
    } else if (regime === 'chinampa-beds') {
      const beds = sliceConvexPolyIntoStrips(poly, cellAng, 3, 5.2);
      for (let bi = 0; bi < beds.length; bi++) {
        const bKind: CityGroundKind = bi % 2 === 0 ? 'paddy' : 'field';
        const prod = resolveParcelProduce(bKind, regime, style, biome, tempC, precip, rng.next());
        pushGround(beds[bi]!, bKind, (ci + bi) % 4, 9, prod.label, prod.good, prod.form);
      }
      const cosA = Math.cos(cellAng);
      const sinA = Math.sin(cellAng);
      const halfSpan = Math.min(80, Math.sqrt(stats.area) * 0.42);
      waterLines.push({
        id: wlId++,
        kind: 'canal',
        coords: encodeMeterPolyline([
          [stats.cx - cosA * halfSpan, stats.cy - sinA * halfSpan],
          [stats.cx + cosA * halfSpan, stats.cy + sinA * halfSpan],
        ]),
        widthMeters: 4.2,
        minZoom: 10,
      });
    } else if (regime === 'hillside-terrace') {
      const bands = sliceConvexPolyIntoStrips(poly, ctx.contourAngleRad, 3, 2.6);
      for (let bi = 0; bi < bands.length; bi++) {
        const prod = resolveParcelProduce('terrace', regime, style, biome, tempC, precip, rng.next());
        pushGround(bands[bi]!, 'terrace', (ci + bi) % 4, 9, prod.label, prod.good, prod.form);
        pushEnclosure(bands[bi]!);
      }
    } else if (regime === 'bocage-paddocks') {
      const closes = stats.area > 12_000 ? bisectConvexPoly(poly, 1, 3.0, rng) : [poly];
      for (let bi = 0; bi < closes.length; bi++) {
        const cKind: CityGroundKind = bi % 2 === 0 ? 'field' : 'pasture';
        const prod = resolveParcelProduce(cKind, regime, style, biome, tempC, precip, rng.next());
        pushGround(closes[bi]!, cKind, (ci + bi) % 4, 9, prod.label, prod.good, prod.form);
        pushEnclosure(closes[bi]!);
      }
      if (rng.next() < 0.28) {
        const spot = pickInteriorCorner(16);
        if (spot) pushPeriBuilding(spot[0], spot[1], 16, 10, cellAng, 'barn', 'l', 2, 1);
      }
    } else if (regime === 'irrigated-basin') {
      const halves = bisectConvexPoly(poly, 1, 4.4, rng);
      for (let bi = 0; bi < halves.length; bi++) {
        const prod = resolveParcelProduce('field', regime, style, biome, tempC, precip, rng.next());
        pushGround(halves[bi]!, 'field', (ci + bi * 2) % 4, 9, prod.label, prod.good, prod.form);
      }
      const cosA = Math.cos(cellAng);
      const sinA = Math.sin(cellAng);
      const halfSpan = Math.min(75, Math.sqrt(stats.area) * 0.42);
      waterLines.push({
        id: wlId++,
        kind: 'canal',
        coords: encodeMeterPolyline([
          [stats.cx - cosA * halfSpan, stats.cy - sinA * halfSpan],
          [stats.cx + cosA * halfSpan, stats.cy + sinA * halfSpan],
        ]),
        widthMeters: 4.0,
        minZoom: 10,
      });
    } else if (regime === 'agroforestry-milpa') {
      const mKind: CityGroundKind = ci % 4 === 0 ? 'orchard' : 'field';
      const prod = resolveParcelProduce(mKind, regime, style, biome, tempC, precip, produceRoll);
      pushGround(poly, mKind, ci % 4, 9, prod.label, prod.good, prod.form);
      if (mKind === 'orchard') {
        populateOrchardCanopies(poly, cellAng, Boolean(prod.isTrellis));
      } else {
        const canopyInset = insetConvexPoly(poly, 10);
        if (canopyInset.length >= 3) {
          const cStats = polygonStats(canopyInset);
          for (let t = 0; t < 6; t++) {
            const tx = cStats.cx + rng.range(-0.36, 0.36) * (cStats.maxX - cStats.minX);
            const ty = cStats.cy + rng.range(-0.36, 0.36) * (cStats.maxY - cStats.minY);
            if (pointInPoly(tx, ty, canopyInset)) {
              pushGround(regularPoly(7, 6.8, cellAng + t, tx, ty), 'canopy-zone', 3, 11);
            }
          }
        }
      }
    } else if (regime === 'centuriated-grid') {
      const blocks = bisectConvexPoly(poly, 1, 3.0, rng);
      for (let bi = 0; bi < blocks.length; bi++) {
        const prod = resolveParcelProduce('field', regime, style, biome, tempC, precip, rng.next());
        pushGround(blocks[bi]!, 'field', (ci + bi) % 4, 9, prod.label, prod.good, prod.form);
        pushEnclosure(blocks[bi]!);
      }
    } else {
      // Open-field furlongs: slice each organic furlong into 3-5 abutting single-crop strips
      const stripCount = stats.area > 16_000 ? 5 : stats.area > 9_000 ? 4 : 3;
      const strips = sliceConvexPolyIntoStrips(poly, cellAng, stripCount, 2.0);
      // Primary crop for the furlong, with realistic neighboring rotation strips & occasional fallow
      const primaryProd = resolveParcelProduce('field', regime, style, biome, tempC, precip, produceRoll * 0.88);
      const secondaryProd = resolveParcelProduce('field', regime, style, biome, tempC, precip, ((produceRoll + 0.37) % 0.88));
      const fallowProd = resolveParcelProduce('field', regime, style, biome, tempC, precip, 0.96);
      for (let si = 0; si < strips.length; si++) {
        const stripProd =
          si === strips.length - 1 && rng.next() < 0.28
            ? fallowProd
            : si % 2 === 1 && rng.next() < 0.35
              ? secondaryProd
              : primaryProd;
        pushGround(strips[si]!, 'field', (ci + si) % 4, 9, stripProd.label, stripProd.good, stripProd.form);
      }
      if (rng.next() < 0.24) {
        const spot = pickInteriorCorner(16);
        if (spot) {
          pushPeriBuilding(spot[0], spot[1], 17, 10.5, cellAng, 'barn', 'rect', 2, 1);
          const cotX = spot[0] + Math.cos(cellAng) * 16;
          const cotY = spot[1] + Math.sin(cellAng) * 16;
          if (pointInPoly(cotX, cotY, poly)) {
            pushPeriBuilding(cotX, cotY, 11, 8.5, cellAng, 'residential', 'rect', 1, 0);
          }
        }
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
