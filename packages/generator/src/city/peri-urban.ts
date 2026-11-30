import {
  dequantizeCityMeters,
  encodeMeterPolyline,
  encodeMeterRing,
  lonLatToLocalMeters,
  quantizeCityMeters,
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
  clipPolyOutsideWallSegment,
  clipPolygonHalfPlane,
  insetConvexPoly,
  pointInPoly,
  polygonStats,
  resolveParcelProduce,
  sliceConvexPolyIntoStrips,
  splitPolyAgainstCorridorSegment,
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
  if (buf.length < 2) return;
  // Dequantizing and padding never reorder two values, so the extremes of the stored integers give the extremes in meters.
  let minQx = 32767;
  let minQy = 32767;
  let maxQx = -32768;
  let maxQy = -32768;
  for (let i = 0; i + 1 < buf.length; i += 2) {
    const qx = buf[i]!;
    const qy = buf[i + 1]!;
    if (qx < minQx) minQx = qx;
    if (qx > maxQx) maxQx = qx;
    if (qy < minQy) minQy = qy;
    if (qy > maxQy) maxQy = qy;
  }
  const minX = dequantizeCityMeters(minQx) - padM;
  const minY = dequantizeCityMeters(minQy) - padM;
  const maxX = dequantizeCityMeters(maxQx) + padM;
  const maxY = dequantizeCityMeters(maxQy) + padM;
  if (minX < bounds[0]) bounds[0] = minX;
  if (minY < bounds[1]) bounds[1] = minY;
  if (maxX > bounds[2]) bounds[2] = maxX;
  if (maxY > bounds[3]) bounds[3] = maxY;
}

type CorridorSeg = [number, number, number, number, number];

/** Slack (m) covering float round-off when a clipped piece's vertices are bounded by its parent's box. */
const HULL_PAD_M = 1e-3;

/** Per segment `[minX - clear, maxX + clear, minY - clear, maxY + clear]`: the exact box the corridor clip/split helpers reject against. */
function clearanceBoxesOf(segs: ReadonlyArray<CorridorSeg>): Float64Array {
  const out = new Float64Array(segs.length * 4);
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i]!;
    out[i * 4] = Math.min(s[0], s[2]) - s[4];
    out[i * 4 + 1] = Math.max(s[0], s[2]) + s[4];
    out[i * 4 + 2] = Math.min(s[1], s[3]) - s[4];
    out[i * 4 + 3] = Math.max(s[1], s[3]) + s[4];
  }
  return out;
}

function pushPolyBox(poly: ReadonlyArray<Pt>, out: number[]): void {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i]!;
    if (p[0] < minX) minX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] > maxY) maxY = p[1];
  }
  out.push(minX, minY, maxX, maxY);
}

/**
 * Splits `initial` across every segment in order, exactly as calling `splitPolyAgainstCorridorSegment`
 * on every piece for every segment would, but skips the calls whose box test is known to reject:
 * a rejected piece passes through untouched, so only its copy is saved.
 */
function splitPolyAcrossSegments(
  initial: Pt[],
  segs: ReadonlyArray<CorridorSeg>,
  boxes: Float64Array,
  minArea: number,
): Pt[][] {
  let pieces: Pt[][] = [initial];
  let pieceBoxes: number[] = [];
  pushPolyBox(initial, pieceBoxes);
  // Every later piece is a convex clip of `initial`, so it stays inside this padded box.
  const hullMinX = pieceBoxes[0]! - HULL_PAD_M;
  const hullMinY = pieceBoxes[1]! - HULL_PAD_M;
  const hullMaxX = pieceBoxes[2]! + HULL_PAD_M;
  const hullMaxY = pieceBoxes[3]! + HULL_PAD_M;
  for (let si = 0; si < segs.length && pieces.length > 0; si++) {
    const loX = boxes[si * 4]!;
    const hiX = boxes[si * 4 + 1]!;
    const loY = boxes[si * 4 + 2]!;
    const hiY = boxes[si * 4 + 3]!;
    if (hullMaxX < loX || hullMinX > hiX || hullMaxY < loY || hullMinY > hiY) continue;
    const seg = segs[si]!;
    let nextPieces: Pt[][] | null = null;
    let nextBoxes: number[] | null = null;
    for (let pi = 0; pi < pieces.length; pi++) {
      const b = pi * 4;
      if (
        pieceBoxes[b + 2]! < loX ||
        pieceBoxes[b]! > hiX ||
        pieceBoxes[b + 3]! < loY ||
        pieceBoxes[b + 1]! > hiY
      ) {
        if (nextPieces) {
          nextPieces.push(pieces[pi]!);
          nextBoxes!.push(pieceBoxes[b]!, pieceBoxes[b + 1]!, pieceBoxes[b + 2]!, pieceBoxes[b + 3]!);
        }
        continue;
      }
      if (!nextPieces) {
        nextPieces = pieces.slice(0, pi);
        nextBoxes = pieceBoxes.slice(0, b);
      }
      const sub = splitPolyAgainstCorridorSegment(pieces[pi]!, seg[0], seg[1], seg[2], seg[3], seg[4], minArea);
      for (let k = 0; k < sub.length; k++) {
        nextPieces.push(sub[k]!);
        pushPolyBox(sub[k]!, nextBoxes!);
      }
    }
    if (nextPieces) {
      pieces = nextPieces;
      pieceBoxes = nextBoxes!;
    }
  }
  return pieces;
}

/** Whether segments AB and CD properly cross (each strictly straddles the other's line). */
function segsIntersect(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
): boolean {
  const d1 = (cy - ay) * (bx - ax) - (by - ay) * (cx - ax);
  const d2 = (dy - ay) * (bx - ax) - (by - ay) * (dx - ax);
  if (!((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0))) return false;
  const d3 = (ay - cy) * (dx - cx) - (dy - cy) * (ax - cx);
  const d4 = (by - cy) * (dx - cx) - (dy - cy) * (bx - cx);
  return (d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0);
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

  // 1. Measure both the built-up urban perimeter AND continuous outer wall circuit across 72 angular sectors
  // (densifying every wall segment so long straight curtains never slip between sector bins!)
  const SECTORS = 72;
  const builtSectorR = new Float64Array(SECTORS);
  builtSectorR.fill(baseRadiusM * 0.52);
  const wallSectorR = new Float64Array(SECTORS);
  wallSectorR.fill(0);
  const recordRadialPoint = (x: number, y: number, target: Float64Array, maxR: number): void => {
    const dx = x - center[0];
    const dy = y - center[1];
    const r = Math.hypot(dx, dy);
    if (r >= maxR) return;
    let a = Math.atan2(dy, dx);
    if (a < 0) a += Math.PI * 2;
    const idx = Math.floor((a / (Math.PI * 2)) * SECTORS) % SECTORS;
    if (r > target[idx]!) target[idx] = r;
  };
  const scanRingInto = (buf: Int16Array, target: Float64Array, maxR: number, densify = false): void => {
    const nPts = buf.length >>> 1;
    for (let i = 0; i < nPts; i++) {
      const ax = dequantizeCityMeters(buf[i * 2]!);
      const ay = dequantizeCityMeters(buf[i * 2 + 1]!);
      recordRadialPoint(ax, ay, target, maxR);
      if (densify && i + 1 < nPts) {
        const bx = dequantizeCityMeters(buf[(i + 1) * 2]!);
        const by = dequantizeCityMeters(buf[(i + 1) * 2 + 1]!);
        const segLen = Math.hypot(bx - ax, by - ay);
        const steps = Math.max(1, Math.ceil(segLen / 10));
        for (let s = 1; s < steps; s++) {
          const t = s / steps;
          recordRadialPoint(ax + (bx - ax) * t, ay + (by - ay) * t, target, maxR);
        }
      }
    }
  };
  const maxBuiltR = baseRadiusM * 2.4;
  const maxWallR = Math.min(4800, baseRadiusM * 4.5);
  for (const b of buildings) scanRingInto(b.ring, builtSectorR, maxBuiltR, false);
  for (const lm of landmarks) {
    if (lm.kind === 'harbor' || lm.kind === 'rail-station' || lm.kind === 'skyport') continue;
    for (const p of lm.parts) scanRingInto(p.ring, builtSectorR, maxBuiltR, false);
  }
  const wallSegs: CorridorSeg[] = [];
  for (const w of wallsWater.walls) {
    scanRingInto(w.coords, wallSectorR, maxWallR, true);
    const nPts = w.coords.length >>> 1;
    const clear = Math.max(6.5, (w.thicknessMeters ?? 2.5) + 4.0);
    for (let i = 0; i < nPts - 1; i++) {
      const ax = dequantizeCityMeters(w.coords[i * 2]!);
      const ay = dequantizeCityMeters(w.coords[i * 2 + 1]!);
      const bx = dequantizeCityMeters(w.coords[(i + 1) * 2]!);
      const by = dequantizeCityMeters(w.coords[(i + 1) * 2 + 1]!);
      wallSegs.push([ax, ay, bx, by, clear]);
    }
  }
  // Fill any single-bin gate gap in wallSectorR from immediate neighbors so gates don't pull fields inward
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < SECTORS; i++) {
      const prev = wallSectorR[(i - 1 + SECTORS) % SECTORS]!;
      const next = wallSectorR[(i + 1) % SECTORS]!;
      if (prev > 0 && next > 0 && wallSectorR[i]! < Math.min(prev, next) * 0.85) {
        wallSectorR[i] = (prev + next) * 0.5;
      }
    }
  }

  const sectorR = new Float64Array(SECTORS);
  for (let i = 0; i < SECTORS; i++) {
    sectorR[i] = Math.max(baseRadiusM * 0.78, builtSectorR[i]!, wallSectorR[i]!);
  }

  // Light 1-pass circular smoothing + 14 m fringe margin
  const smoothInnerR = new Float64Array(SECTORS);
  const smoothWallR = new Float64Array(SECTORS);
  let meanUrbanR = 0;
  for (let i = 0; i < SECTORS; i++) {
    const prev = (i - 1 + SECTORS) % SECTORS;
    const next = (i + 1) % SECTORS;
    const r = Math.min(3600, Math.max(sectorR[i]!, (sectorR[prev]! + sectorR[i]! * 2 + sectorR[next]!) * 0.25) + 14);
    smoothInnerR[i] = r;
    smoothWallR[i] = wallSectorR[i]!;
    meanUrbanR += r;
  }
  meanUrbanR /= SECTORS;

  const sampleSector = (arr: Float64Array, ang: number): number => {
    let a = ang % (Math.PI * 2);
    if (a < 0) a += Math.PI * 2;
    const f = (a / (Math.PI * 2)) * SECTORS;
    const i0 = Math.floor(f) % SECTORS;
    const i1 = (i0 + 1) % SECTORS;
    const t = f - Math.floor(f);
    return arr[i0]! * (1 - t) + arr[i1]! * t;
  };
  const innerRAt = (ang: number): number => sampleSector(smoothInnerR, ang);
  const wallRAt = (ang: number): number => sampleSector(smoothWallR, ang);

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

  // 2. Collect ALL road, rail, and river corridor segments that naturally bound fields —
  // including EVERY regional land/rail route in state.routes passing anywhere near the peri-urban apron
  // (not only routes anchored on settlement.cellId!) and all outer non-subterranean streets/bridges/spurs.
  const corridorSegs: CorridorSeg[] = [];
  const roadSegs: Array<[number, number, number, number]> = [];
  const riverSegs: Array<[number, number, number, number]> = [];
  const railLines: Array<Array<[number, number, number, number]>> = [];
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
    const lineSegs: Array<[number, number, number, number]> = [];
    for (let i = 0; i < rail.length - 1; i++) {
      const a = rail[i]!;
      const b = rail[i + 1]!;
      corridorSegs.push([a[0], a[1], b[0], b[1], 16]);
      lineSegs.push([a[0], a[1], b[0], b[1]]);
    }
    if (lineSegs.length > 0) railLines.push(lineSegs);
  }
  // Project ANY regional land/rail route in state.routes passing within the peri-urban apron so passing
  // highways, neighboring-town roads, and rural-site spurs NEVER bisect an outer pasture or field!
  const apronScanR = Math.min(7600, meanUrbanR + baseDepth * 1.65 + 450);
  const planetR = state.meta.planetRadiusMeters;
  const seenIncomingRouteIds = new Set<number>(ctx.incomingRoads.map((r) => r.routeId));
  const radToDegLocal = 180 / Math.PI;
  const cosLatLocal = Math.max(0.05, Math.cos((settlement.lat * Math.PI) / 180));
  const scanPadLat = (apronScanR / planetR) * radToDegLocal;
  const scanPadLon = (apronScanR / (planetR * cosLatLocal)) * radToDegLocal;
  const minScanLon = settlement.lon - scanPadLon;
  const maxScanLon = settlement.lon + scanPadLon;
  const minScanLat = settlement.lat - scanPadLat;
  const maxScanLat = settlement.lat + scanPadLat;

  // Kept in its own function so this hot loop is compiled on its own, not together with the whole belt builder.
  const collectPassingRoutes = (): void => {
    for (let ri = 0; ri < state.routes.length; ri++) {
      const rt = state.routes[ri]!;
      if (rt.medium !== 'land' && rt.medium !== 'rail') continue;
      // Skip routes already represented cleanly by deflectedRailCorridors when anchored on this city
      if (rt.medium === 'rail' && (rt.fromSettlementId === settlement.id || rt.toSettlementId === settlement.id)) {
        continue;
      }
      const coords = rt.coordinates;
      if (coords.length < 4) continue;
      const isLand = rt.medium === 'land';
      const clear = isLand
        ? rt.surface === 'paved-road'
          ? 15
          : rt.surface === 'unpaved-road'
            ? 11
            : 8.5
        : 16;
      const extraRailSegs: Array<[number, number, number, number]> = [];
      for (let k = 0; k + 3 < coords.length; k += 2) {
        const lon0 = coords[k]!;
        const lat0 = coords[k + 1]!;
        const lon1 = coords[k + 2]!;
        const lat1 = coords[k + 3]!;
        if (
          (lon0 < minScanLon && lon1 < minScanLon) ||
          (lon0 > maxScanLon && lon1 > maxScanLon) ||
          (lat0 < minScanLat && lat1 < minScanLat) ||
          (lat0 > maxScanLat && lat1 > maxScanLat)
        ) {
          continue;
        }
        const p0 = lonLatToLocalMeters(settlement.lon, settlement.lat, lon0, lat0, planetR);
        const p1 = lonLatToLocalMeters(settlement.lon, settlement.lat, lon1, lat1, planetR);
        // Avoid duplicating inner incomingRoad segments that already sit inside clipBoundM
        if (
          isLand &&
          seenIncomingRouteIds.has(rt.id) &&
          Math.max(Math.abs(p0[0]), Math.abs(p0[1]), Math.abs(p1[0]), Math.abs(p1[1])) < meanUrbanR + 120
        ) {
          continue;
        }
        corridorSegs.push([p0[0], p0[1], p1[0], p1[1], clear]);
        if (isLand) {
          roadSegs.push([p0[0], p0[1], p1[0], p1[1]]);
        } else {
          extraRailSegs.push([p0[0], p0[1], p1[0], p1[1]]);
        }
      }
      if (extraRailSegs.length > 0) railLines.push(extraRailSegs);
    }
  };
  collectPassingRoutes();
  for (const river of ctx.localRiverRuns) {
    const clear = Math.max(13, river.halfWidthM + 8);
    for (let i = 0; i < river.pts.length - 1; i++) {
      const a = river.pts[i]!;
      const b = river.pts[i + 1]!;
      corridorSegs.push([a[0], a[1], b[0], b[1], clear]);
      riverSegs.push([a[0], a[1], b[0], b[1]]);
    }
  }
  // Keep outer urban arterials, secondary bypasses, bridges, and rail spurs clear too
  for (const st of streets.rawLines) {
    if (st.tier !== 'arterial' && st.tier !== 'secondary' && st.tier !== 'bridge' && st.tier !== 'rail-spur') {
      continue;
    }
    const clear = st.tier === 'rail-spur' ? 12 : Math.max(7.5, st.widthM * 0.8 + 3.5);
    const spurSegs: Array<[number, number, number, number]> = [];
    for (let i = 0; i < st.pts.length - 1; i++) {
      const a = st.pts[i]!;
      const b = st.pts[i + 1]!;
      // Only push outer-edge secondary/bridge/rail-spur segments into exterior corridors so inner streets don't bloat work
      if (st.tier === 'secondary') {
        const ra = Math.hypot(a[0] - center[0], a[1] - center[1]);
        const rb = Math.hypot(b[0] - center[0], b[1] - center[1]);
        if (Math.max(ra, rb) < meanUrbanR * 0.85) continue;
      }
      corridorSegs.push([a[0], a[1], b[0], b[1], clear]);
      if (st.tier === 'rail-spur') spurSegs.push([a[0], a[1], b[0], b[1]]);
      else roadSegs.push([a[0], a[1], b[0], b[1]]);
    }
    if (spurSegs.length > 0) railLines.push(spurSegs);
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
    _minZoom = 7,
    detailLabel?: string,
    produceGood?: TradeGood,
    parcelForm?: string,
  ): boolean => {
    const clean = ensureClosedUniqueRing(rawPts, 10);
    if (!clean) return false;
    const ring = encodeMeterRing(clean);
    if (kind === 'canopy-zone') noteCanopyRing(ring);
    groundAreas.push({
      id: gId++,
      kind,
      wardId,
      ring,
      tone: tone & 3,
      // Emit continuously from z7 (same zoom as city-ground layer) so fields, canopies & intramural plots
      // never pop in abruptly at mid-zooms — everything scales continuously like a real map.
      minZoom: 7,
      styleIndex,
      detailLabel,
      parcelForm,
      produceGood,
    });
    return true;
  };

  // Extremes of the stored integers of every canopy ring, kept as the rings are written: there are far
  // more canopies than anything else, and the belt's bounds need only these four numbers from them.
  let canopyMinQx = 32767;
  let canopyMinQy = 32767;
  let canopyMaxQx = -32768;
  let canopyMaxQy = -32768;
  const noteCanopyRing = (ring: Int16Array): void => {
    for (let i = 0; i + 1 < ring.length; i += 2) {
      const qx = ring[i]!;
      const qy = ring[i + 1]!;
      if (qx < canopyMinQx) canopyMinQx = qx;
      if (qx > canopyMaxQx) canopyMaxQx = qx;
      if (qy < canopyMinQy) canopyMinQy = qy;
      if (qy > canopyMaxQy) canopyMaxQy = qy;
    }
  };

  /**
   * `pushGround(pts, 'canopy-zone', 3, 11)` for a tree crown or vine row: a counter-clockwise polygon with
   * finite corners, sides of 3 m or more and an area of 17 m² or more. `ensureClosedUniqueRing` returns such
   * a ring unchanged (its thresholds are 0.25 m and 10 m²) and `encodeMeterRing` drops no closing corner
   * from it, so each corner is quantized as it is.
   */
  const pushCanopy = (pts: ReadonlyArray<Pt>): void => {
    const n = pts.length;
    const ring = new Int16Array(n * 2);
    for (let i = 0; i < n; i++) {
      const qx = quantizeCityMeters(pts[i]![0]);
      const qy = quantizeCityMeters(pts[i]![1]);
      ring[i * 2] = qx;
      ring[i * 2 + 1] = qy;
      if (qx < canopyMinQx) canopyMinQx = qx;
      if (qx > canopyMaxQx) canopyMaxQx = qx;
      if (qy < canopyMinQy) canopyMinQy = qy;
      if (qy > canopyMaxQy) canopyMaxQy = qy;
    }
    groundAreas.push({
      id: gId++,
      kind: 'canopy-zone',
      wardId,
      ring,
      tone: 3,
      minZoom: 7,
      styleIndex,
      detailLabel: undefined,
      parcelForm: undefined,
      produceGood: undefined,
    });
  };

  const pushEnclosure = (ringPts: Pt[], material: WallMaterial = fenceMat): void => {
    if (ringPts.length < 3) return;
    enclosures.push({
      id: encId++,
      coords: encodeMeterPolyline([...ringPts, ringPts[0]!]),
      material,
      thicknessMeters: 1.05,
      enclosureRank: 0,
      minZoom: 7,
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
      minZoom: 10,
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

  // Coherent angular anchor sectors for connected-component orchard/vineyard plots (never jumping across roads/rivers!)
  const orchardSectorA = rng.range(-Math.PI, Math.PI);
  const orchardSectorB = ((orchardSectorA + Math.PI * 0.92 + rng.range(-0.35, 0.35) + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
  const angDiff = (a: number, b: number): number => {
    let d = Math.abs(a - b) % (Math.PI * 2);
    if (d > Math.PI) d = Math.PI * 2 - d;
    return d;
  };

  // Single consistent solar/contour trellis axis across the whole settlement so adjacent vineyards
  // ALWAYS align in parallel facing the sun (north-south +/- ~7 deg, or contour-hugging on steep hills).
  const vineyardAxisRad =
    regime === 'hillside-terrace'
      ? ctx.contourAngleRad
      : Math.PI * 0.5 + rng.range(-0.12, 0.12);
  const orchardAxisA = vineyardAxisRad + rng.range(-0.18, 0.18);
  const orchardAxisB = vineyardAxisRad + rng.range(-0.18, 0.18);

  // Read settlement economy early so peri-urban orchards, vineyards, pastures, and fields align
  // with what the settlement actually produces and exports!
  const surplus = settlement.economy.surplusDeficit ?? {};
  const prod = settlement.economy.production ?? {};
  const sectors = settlement.economy.sectors ?? {};
  const prefersWine = (surplus.wine ?? 0) > 0.5 || (prod.wine ?? 0) > 1;
  const prefersOlive = (surplus['olive-oil'] ?? 0) > 0.5 || (prod['olive-oil'] ?? 0) > 1;
  const prefersCider = (surplus.cider ?? 0) > 0.5 || (prod.cider ?? 0) > 1;
  const prefersWool = (surplus.wool ?? 0) > (surplus.dairy ?? 0) && (prod.wool ?? 0) > 1;
  const prefersDairy = (surplus.dairy ?? 0) > 1 || (prod.dairy ?? 0) > (prod.wool ?? 0) * 1.4;
  const pastureBias = (() => {
    const livestockVal = (prod.livestock ?? 0) + (prod.dairy ?? 0) * 1.2 + (prod.wool ?? 0) * 2.5;
    const grainVal = prod.grain ?? 0;
    if (livestockVal <= 0 && grainVal <= 0) return 0;
    const share = livestockVal / Math.max(1, livestockVal + grainVal * 0.45);
    return Math.max(-0.18, Math.min(0.28, share - 0.35));
  })();
  const pickPastureRoll = (rawRoll: number): number => {
    if (prefersWool && rawRoll > 0.25 && rawRoll < 0.78) return 0.56;
    if (prefersDairy && rawRoll < 0.62) return 0.22;
    return rawRoll;
  };

  // One consistent crop per contiguous orchard/vineyard cluster, aligned to the town's actual
  // specialty output (wine, olive oil, cider, or regional fruit) with distinct crops for A vs B!
  const pickOrchardClusterProduce = (
    prefer: 'wine' | 'olive' | 'cider' | null,
    fallbackRoll: number,
  ) => {
    const probeRolls = [0.12, 0.48, 0.72, 0.88, fallbackRoll];
    if (prefer) {
      const targetGood: TradeGood =
        prefer === 'wine' ? 'wine' : prefer === 'olive' ? 'olive-oil' : 'cider';
      for (const r of probeRolls) {
        const cand = resolveParcelProduce('orchard', regime, style, biome, tempC, precip, r, { isInner: true });
        if (cand.good === targetGood) return cand;
      }
    }
    return resolveParcelProduce('orchard', regime, style, biome, tempC, precip, fallbackRoll, { isInner: true });
  };
  const clusterAPref = prefersWine ? 'wine' : prefersOlive ? 'olive' : prefersCider ? 'cider' : null;
  const clusterBPref =
    prefersOlive && clusterAPref !== 'olive'
      ? 'olive'
      : prefersCider && clusterAPref !== 'cider'
        ? 'cider'
        : prefersWine && clusterAPref !== 'wine'
          ? 'wine'
          : null;
  const clusterAProd = pickOrchardClusterProduce(clusterAPref, rng.next());
  let clusterBProd = pickOrchardClusterProduce(clusterBPref, (rng.next() + 0.45) % 1);
  if (clusterBProd.label === clusterAProd.label) {
    clusterBProd = resolveParcelProduce('orchard', regime, style, biome, tempC, precip, (rng.next() + 0.68) % 1, { isInner: true });
  }

  // Emit perimeter wall/hedgerow segments ONLY along exterior edges of a contiguous plot
  // (omitting shared interior borders between adjacent cells of the same orchard/vineyard!)
  const pushExteriorEnclosure = (
    poly: Pt[],
    sameClusterPolys: ReadonlyArray<Pt[]>,
    material: WallMaterial = fenceMat,
  ): void => {
    if (poly.length < 3) return;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i]!;
      const b = poly[(i + 1) % poly.length]!;
      const mx = (a[0] + b[0]) * 0.5;
      const my = (a[1] + b[1]) * 0.5;
      let shared = false;
      for (let oi = 0; oi < sameClusterPolys.length && !shared; oi++) {
        const other = sameClusterPolys[oi]!;
        if (other === poly) continue;
        for (let k = 0; k < other.length; k++) {
          const c = other[k]!;
          const d = other[(k + 1) % other.length]!;
          if (distPointToSegmentSq(mx, my, c[0], c[1], d[0], d[1]) < 42) {
            shared = true;
            break;
          }
        }
      }
      if (!shared) {
        enclosures.push({
          id: encId++,
          coords: encodeMeterPolyline([a, b]),
          material,
          thicknessMeters: 1.05,
          enclosureRank: 0,
          minZoom: 7,
          styleIndex,
        });
      }
    }
  };

  // 100% complete orchard tree grid OR edge-to-edge continuous parallel sun-facing vineyard trellises
  // (NO early count cutoff that leaves half the parcel bare!)
  const populateOrchardCanopies = (poly: Pt[], axisRad: number, isTrellis: boolean): void => {
    const canopyInset = insetConvexPoly(poly, isTrellis ? 2.8 : 3.2);
    if (canopyInset.length < 3) return;
    const cStats = polygonStats(canopyInset);
    const cosA = Math.cos(axisRad);
    const sinA = Math.sin(axisRad);

    if (isTrellis) {
      // Project convex polygon into trellis-local (u along row, v across rows) frame and scanline-clip
      // continuous full-length parallel vine rows from edge to edge!
      const localPts: Array<[number, number]> = canopyInset.map((p) => {
        const dx = p[0] - cStats.cx;
        const dy = p[1] - cStats.cy;
        return [dx * cosA + dy * sinA, -dx * sinA + dy * cosA];
      });
      let minV = Infinity;
      let maxV = -Infinity;
      for (const lp of localPts) {
        if (lp[1] < minV) minV = lp[1];
        if (lp[1] > maxV) maxV = lp[1];
      }
      const spanV = maxV - minV;
      if (spanV < 5) return;
      const rowStep = Math.max(6.8, Math.min(9.2, spanV / 16));
      for (let v = minV + rowStep * 0.5; v <= maxV - rowStep * 0.35; v += rowStep) {
        let uMin = Infinity;
        let uMax = -Infinity;
        for (let i = 0; i < localPts.length; i++) {
          const p0 = localPts[i]!;
          const p1 = localPts[(i + 1) % localPts.length]!;
          if ((p0[1] <= v && p1[1] >= v) || (p1[1] <= v && p0[1] >= v)) {
            const dy = p1[1] - p0[1];
            if (Math.abs(dy) < 1e-6) {
              if (p0[0] < uMin) uMin = p0[0];
              if (p0[0] > uMax) uMax = p0[0];
              if (p1[0] < uMin) uMin = p1[0];
              if (p1[0] > uMax) uMax = p1[0];
            } else {
              const t = (v - p0[1]) / dy;
              const u = p0[0] + t * (p1[0] - p0[0]);
              if (u < uMin) uMin = u;
              if (u > uMax) uMax = u;
            }
          }
        }
        const rowLen = uMax - uMin - 1.6;
        if (rowLen >= 5.5) {
          const uMid = (uMin + uMax) * 0.5;
          const wx = cStats.cx + uMid * cosA - v * sinA;
          const wy = cStats.cy + uMid * sinA + v * cosA;
          pushCanopy(rectPoly(rowLen, 3.1, axisRad, wx, wy));
        }
      }
      return;
    }

    // Dense orderly fruit/olive/nut orchard grid filling 100% of the polygon evenly!
    const step = Math.max(9.0, Math.min(13.5, Math.sqrt(cStats.area / 145)));
    const treeR = Math.max(3.6, Math.min(5.1, step * 0.42));
    // Project bounds cleanly in orchard-local frame so every corner of the polygon is scanned
    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    for (const p of canopyInset) {
      const dx = p[0] - cStats.cx;
      const dy = p[1] - cStats.cy;
      const u = dx * cosA + dy * sinA;
      const v = -dx * sinA + dy * cosA;
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
    // Every crown is `regularPoly(6, treeR, axisRad, tx, ty)`: the corner offsets are the same for the whole orchard.
    const crownDx: number[] = [];
    const crownDy: number[] = [];
    const crown: Pt[] = [];
    for (let i = 0; i < 6; i++) {
      const a = axisRad + (i / 6) * Math.PI * 2;
      crownDx.push(Math.cos(a) * treeR);
      crownDy.push(Math.sin(a) * treeR);
      crown.push([0, 0]);
    }
    for (let ly = minV + step * 0.45; ly <= maxV - step * 0.3; ly += step) {
      for (let lx = minU + step * 0.45; lx <= maxU - step * 0.3; lx += step) {
        const tx = cStats.cx + lx * cosA - ly * sinA;
        const ty = cStats.cy + lx * sinA + ly * cosA;
        if (pointInPoly(tx, ty, canopyInset)) {
          for (let i = 0; i < 6; i++) {
            const c = crown[i]!;
            c[0] = tx + crownDx[i]!;
            c[1] = ty + crownDy[i]!;
          }
          pushCanopy(crown);
        }
      }
    }
  };

  // Geometry helpers for splitting corridors without voids, tight rail-wedge checks, and contiguous orchards
  const polyPerimeter = (poly: ReadonlyArray<Pt>): number => {
    let p = 0;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i]!;
      const b = poly[(i + 1) % poly.length]!;
      p += Math.hypot(b[0] - a[0], b[1] - a[1]);
    }
    return p;
  };
  // Plain bounding box of every corridor segment: two segments whose boxes are apart cannot cross.
  const corridorCount = corridorSegs.length;
  const corridorBoxes = new Float64Array(corridorCount * 4);
  for (let i = 0; i < corridorCount; i++) {
    const s = corridorSegs[i]!;
    corridorBoxes[i * 4] = Math.min(s[0], s[2]);
    corridorBoxes[i * 4 + 1] = Math.max(s[0], s[2]);
    corridorBoxes[i * 4 + 2] = Math.min(s[1], s[3]);
    corridorBoxes[i * 4 + 3] = Math.max(s[1], s[3]);
  }
  const corridorSplitBoxes = clearanceBoxesOf(corridorSegs);
  const segmentCrossesCorridor = (ax: number, ay: number, bx: number, by: number): boolean => {
    const minX = Math.min(ax, bx);
    const maxX = Math.max(ax, bx);
    const minY = Math.min(ay, by);
    const maxY = Math.max(ay, by);
    for (let i = 0; i < corridorCount; i++) {
      const o = i * 4;
      if (
        corridorBoxes[o + 1]! < minX ||
        corridorBoxes[o]! > maxX ||
        corridorBoxes[o + 3]! < minY ||
        corridorBoxes[o + 2]! > maxY
      ) {
        continue;
      }
      const s = corridorSegs[i]!;
      if (segsIntersect(ax, ay, bx, by, s[0], s[1], s[2], s[3])) return true;
    }
    return false;
  };
  const nearestOnSeg = (px: number, py: number, ax: number, ay: number, bx: number, by: number): [number, number, number] => {
    const dx = bx - ax;
    const dy = by - ay;
    const l2 = dx * dx + dy * dy;
    const t = l2 > 1e-6 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
    const nx = ax + dx * t;
    const ny = ay + dy * t;
    const ex = px - nx;
    const ey = py - ny;
    return [nx, ny, ex * ex + ey * ey];
  };
  const railProximityInfo = (cx: number, cy: number): { minDist: number; squeezedBetweenTwoRails: boolean } => {
    if (railLines.length === 0) return { minDist: Infinity, squeezedBetweenTwoRails: false };
    const perLine: Array<{ nx: number; ny: number; d: number }> = [];
    let minDist = Infinity;
    for (let li = 0; li < railLines.length; li++) {
      const segs = railLines[li]!;
      let bestSq = Infinity;
      let bnx = 0;
      let bny = 0;
      for (let si = 0; si < segs.length; si++) {
        const s = segs[si]!;
        const [nx, ny, d2] = nearestOnSeg(cx, cy, s[0], s[1], s[2], s[3]);
        if (d2 < bestSq) {
          bestSq = d2;
          bnx = nx;
          bny = ny;
        }
      }
      const d = Math.sqrt(bestSq);
      if (d < minDist) minDist = d;
      if (d < 340) perLine.push({ nx: bnx, ny: bny, d });
    }
    let squeezed = false;
    for (let i = 0; i < perLine.length && !squeezed; i++) {
      const a = perLine[i]!;
      const vax = a.nx - cx;
      const vay = a.ny - cy;
      for (let j = i + 1; j < perLine.length; j++) {
        const b = perLine[j]!;
        if (a.d + b.d >= 340) continue;
        const vbx = b.nx - cx;
        const vby = b.ny - cy;
        const denom = Math.max(1e-4, a.d * b.d);
        const dot = (vax * vbx + vay * vby) / denom;
        // Opposite/bracketing directions => parcel lies squeezed inside the tight V-wedge between 2 rail lines!
        if (dot < 0.30) {
          squeezed = true;
          break;
        }
      }
    }
    return { minDist, squeezedBetweenTwoRails: squeezed };
  };
  const rawPolysAbut = (a: ReadonlyArray<Pt>, b: ReadonlyArray<Pt>, acx: number, acy: number, bcx: number, bcy: number): boolean => {
    if (segmentCrossesCorridor(acx, acy, bcx, bcy)) return false;
    for (let i = 0; i < a.length; i++) {
      const p0 = a[i]!;
      const p1 = a[(i + 1) % a.length]!;
      const mx = (p0[0] + p1[0]) * 0.5;
      const my = (p0[1] + p1[1]) * 0.5;
      for (let k = 0; k < b.length; k++) {
        const q0 = b[k]!;
        const q1 = b[(k + 1) % b.length]!;
        if (distPointToSegmentSq(mx, my, q0[0], q0[1], q1[0], q1[1]) < 64) {
          return true;
        }
      }
    }
    return false;
  };

  // 4. Pre-clip & split all valid exterior Voronoi parcel cells across roads, rivers, rails, and walls
  // (splitting instead of discarding the non-seed side eliminates empty triangular voids beside roads/pastures!)
  interface ClippedParcel {
    ci: number;
    seed: VoronoiParcelSeed;
    rawClipped: Pt[];
    poly: Pt[];
    stats: ReturnType<typeof polygonStats>;
    ang: number;
    distRiver: number;
    distRoad: number;
    squeezedBetweenRails: boolean;
    orchardCluster: 'A' | 'B' | null;
  }
  const isPolyStrictlyDry = (poly: ReadonlyArray<Pt>, marginM = 6): boolean => {
    if (poly.length < 3) return false;
    const st = polygonStats(poly);
    if (!ctx.isDry(st.cx, st.cy, marginM)) return false;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i]!;
      const b = poly[(i + 1) % poly.length]!;
      if (!ctx.isDry(a[0], a[1], marginM)) return false;
      const mx = (a[0] + b[0]) * 0.5;
      const my = (a[1] + b[1]) * 0.5;
      if (!ctx.isDry(mx, my, marginM)) return false;
      if (!ctx.isDry(a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25, marginM)) return false;
      if (!ctx.isDry(a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75, marginM)) return false;
    }
    return true;
  };
  /** Gently trims wet shoreline corners inward toward dry ground; returns empty if still wet. */
  const trimPolyToDryLand = (poly: Pt[], marginM = 6): Pt[] => {
    if (poly.length < 3) return [];
    let cur = poly;
    for (let pass = 0; pass < 3; pass++) {
      const st = polygonStats(cur);
      if (!ctx.isDry(st.cx, st.cy, marginM)) return [];
      let wetIdx = -1;
      for (let i = 0; i < cur.length; i++) {
        const v = cur[i]!;
        if (!ctx.isDry(v[0], v[1], marginM)) {
          wetIdx = i;
          break;
        }
      }
      if (wetIdx < 0) break;
      const wv = cur[wetIdx]!;
      // Binary-search the shoreline point between dry centroid and wet vertex, then clip cleanly inland!
      let lo = 0;
      let hi = 1;
      for (let b = 0; b < 7; b++) {
        const mid = (lo + hi) * 0.5;
        const px = st.cx + (wv[0] - st.cx) * mid;
        const py = st.cy + (wv[1] - st.cy) * mid;
        if (ctx.isDry(px, py, marginM + 2)) lo = mid;
        else hi = mid;
      }
      const dx = st.cx - wv[0];
      const dy = st.cy - wv[1];
      const dl = Math.hypot(dx, dy);
      if (dl < 1e-4 || lo < 0.15) return [];
      const clipX = st.cx + (wv[0] - st.cx) * lo;
      const clipY = st.cy + (wv[1] - st.cy) * lo;
      cur = clipPolygonHalfPlane(cur, clipX, clipY, dx / dl, dy / dl);
      if (cur.length < 3) return [];
    }
    return isPolyStrictlyDry(cur, marginM) ? cur : [];
  };
  const nearCorridors: number[] = [];
  const polyCrossesCorridor = (poly: ReadonlyArray<Pt>): boolean => {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i]!;
      if (p[0] < minX) minX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] > maxY) maxY = p[1];
    }
    // Only corridor segments whose box meets the polygon's box can cross one of its edges.
    nearCorridors.length = 0;
    for (let i = 0; i < corridorCount; i++) {
      const o = i * 4;
      if (
        corridorBoxes[o + 1]! < minX ||
        corridorBoxes[o]! > maxX ||
        corridorBoxes[o + 3]! < minY ||
        corridorBoxes[o + 2]! > maxY
      ) {
        continue;
      }
      nearCorridors.push(i);
    }
    if (nearCorridors.length === 0) return false;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i]!;
      const b = poly[(i + 1) % poly.length]!;
      for (let k = 0; k < nearCorridors.length; k++) {
        const s = corridorSegs[nearCorridors[k]!]!;
        if (segsIntersect(a[0], a[1], b[0], b[1], s[0], s[1], s[2], s[3])) return true;
      }
    }
    return false;
  };

  const wallClipBoxes = clearanceBoxesOf(wallSegs);
  const clippedCells: ClippedParcel[] = [];
  // One parcel per call, so the work is compiled as a small function of its own rather than as a loop inside the whole belt builder.
  const clipVoronoiCell = (ci: number): void => {
    const { seed, poly: rawPoly } = voronoiCells[ci]!;
    const seedAng = Math.atan2(seed.y - center[1], seed.x - center[0]);
    const cosR = Math.cos(seedAng);
    const sinR = Math.sin(seedAng);

    const inR = innerRAt(seedAng);
    let initial = clipPolygonHalfPlane(
      rawPoly,
      center[0] + cosR * inR,
      center[1] + sinR * inR,
      cosR,
      sinR,
    );
    if (initial.length < 3) return;

    // Strictly clip OUTSIDE every wall curtain segment so NO exterior parcel EVER has a wall running through it!
    if (wallSegs.length > 0) {
      const box: number[] = [];
      pushPolyBox(initial, box);
      for (let wi = 0; wi < wallSegs.length; wi++) {
        const o = wi * 4;
        // Same box test the clip opens with: a rejected wall segment leaves the parcel untouched.
        if (
          box[2]! < wallClipBoxes[o]! ||
          box[0]! > wallClipBoxes[o + 1]! ||
          box[3]! < wallClipBoxes[o + 2]! ||
          box[1]! > wallClipBoxes[o + 3]!
        ) {
          continue;
        }
        const ws = wallSegs[wi]!;
        initial = clipPolyOutsideWallSegment(initial, center[0], center[1], ws[0], ws[1], ws[2], ws[3], ws[4]);
        if (initial.length < 3) break;
        box.length = 0;
        pushPolyBox(initial, box);
      }
    }
    if (initial.length < 3) return;

    // Split across ALL roads, rivers, and rails preserving BOTH abutting halves!
    const pieces = splitPolyAcrossSegments(initial, corridorSegs, corridorSplitBoxes, 1200);

    for (let pi = 0; pi < pieces.length; pi++) {
      const dryRaw = trimPolyToDryLand(pieces[pi]!, 6);
      if (dryRaw.length < 3) continue;
      const poly = insetConvexPoly(dryRaw, 2.5);
      if (poly.length < 3) continue;
      if (!isPolyStrictlyDry(poly, 5)) continue;
      if (polyCrossesCorridor(poly)) continue;

      const stats = polygonStats(poly);
      if (stats.area < 1800) continue;
      if (stats.area / Math.max(1, polyPerimeter(poly)) < 8.5) continue;
      if (onStationFootprint(ctx.station, stats.cx, stats.cy, 12)) continue;

      // Belt-and-suspenders check: centroid and vertices must stay outside any outer wall curtain!
      const pAng = Math.atan2(stats.cy - center[1], stats.cx - center[0]);
      const pRad = Math.hypot(stats.cx - center[0], stats.cy - center[1]);
      const pWallR = wallRAt(pAng);
      if (pWallR > 0 && pRad < pWallR + 4) continue;

      // Realistic railway geography: reject cramped trackside slivers and flag tight wedges between 2 rail lines!
      const railInfo = railProximityInfo(stats.cx, stats.cy);
      if (railInfo.minDist < 42 && (stats.area < 2600 || stats.area / Math.max(1, polyPerimeter(poly)) < 10.5)) {
        continue;
      }

      clippedCells.push({
        ci: ci * 8 + pi,
        seed,
        rawClipped: dryRaw,
        poly,
        stats,
        ang: pAng,
        distRiver: minDistToSegs(stats.cx, stats.cy, riverSegs),
        distRoad: minDistToSegs(stats.cx, stats.cy, roadSegs),
        squeezedBetweenRails: railInfo.squeezedBetweenTwoRails,
        orchardCluster: null,
      });
    }
  };
  for (let ci = 0; ci < voronoiCells.length; ci++) clipVoronoiCell(ci);

  // 5A. Reserve a realistic outer-uphill peri-urban Mine, Stone Quarry, or Saltworks for extractive settlements
  // (placed on the rocky uphill outer edge AWAY from prime main-highway cropland!)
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
    let bestScore = -Infinity;
    const uphillAng = ctx.contourAngleRad + Math.PI * 0.5;
    for (let i = 0; i < clippedCells.length; i++) {
      const cell = clippedCells[i]!;
      if (cell.squeezedBetweenRails || cell.stats.area < 4200) continue;
      // Strongly prefer outer rocky/uphill perimeter AWAY from the main inter-city highway!
      const outerBonus = cell.seed.ringFrac >= 0.58 ? 2.4 : cell.seed.ringFrac >= 0.38 ? 0.9 : -1.2;
      const offHighwayBonus =
        cell.distRoad >= 75 && cell.distRoad <= 280 ? 1.1 : cell.distRoad < 50 ? -1.4 : 0.2;
      const riverPen = cell.distRiver < 90 ? -1.5 : 0;
      const slopeAlign = extractiveKind === 'salt' ? 0 : Math.cos(cell.ang - uphillAng) * 2.1;
      const areaBonus = Math.min(1.0, cell.stats.area / 18_000);
      const score = outerBonus + offHighwayBonus + riverPen + slopeAlign + areaBonus;
      if (score > bestScore) {
        bestScore = score;
        extractiveCellIdx = i;
      }
    }
  }
  const mineCenter: Pt | null =
    extractiveCellIdx >= 0 && extractiveKind === 'mine'
      ? [clippedCells[extractiveCellIdx]!.stats.cx, clippedCells[extractiveCellIdx]!.stats.cy]
      : null;

  // 5B. Reserve a dedicated Peri-Urban Industrial Quarter right outside city walls
  // (tanneries & dyeworks downstream on the river; kilns, foundries/smelters & craft yards on the downwind fringe!)
  const industrialCellRoles = new Map<number, 'tannery' | 'kiln-foundry' | 'rail-yard'>();
  const wantsIndustrialQuarter =
    scaleBand !== 'village' ||
    settlement.population >= 1800 ||
    (prod.metalware ?? 0) > 2 ||
    (prod.leatherwork ?? 0) > 2 ||
    (prod.pottery ?? 0) > 3;

  // Tight wedges squeezed between two converging rail lines near town become Railside Timber & Coal Yards
  // (up to 1 yard; any remaining cramped rail-throat wedges stay unplowed railway embankment!)
  let railYardPlaced = false;
  for (let i = 0; i < clippedCells.length; i++) {
    const cell = clippedCells[i]!;
    if (!cell.squeezedBetweenRails || i === extractiveCellIdx) continue;
    if (!railYardPlaced && cell.seed.ringFrac < 0.48 && cell.stats.area >= 2600) {
      industrialCellRoles.set(i, 'rail-yard');
      railYardPlaced = true;
    }
  }

  if (wantsIndustrialQuarter && clippedCells.length > 2) {
    // 1) Downstream riverbank tannery & dyeworks quarter (keeps foul runoff out of town)
    if (riverSegs.length > 0) {
      let bestTanIdx = -1;
      let bestTanScore = -Infinity;
      for (let i = 0; i < clippedCells.length; i++) {
        if (i === extractiveCellIdx || industrialCellRoles.has(i)) continue;
        const cell = clippedCells[i]!;
        if (cell.squeezedBetweenRails || cell.seed.ringFrac >= 0.42 || cell.distRiver > 120) continue;
        const score = (1 - cell.seed.ringFrac) * 2 + (120 - cell.distRiver) * 0.02 + (cell.distRoad < 140 ? 0.6 : 0);
        if (score > bestTanScore) {
          bestTanScore = score;
          bestTanIdx = i;
        }
      }
      if (bestTanIdx >= 0) {
        industrialCellRoles.set(bestTanIdx, 'tannery');
      }
    }
    // 2) Outer-wall kilns, foundry & sawmill quarter (fire/smoke hazard kept outside urban walls)
    let bestIndIdx = -1;
    let bestIndScore = -Infinity;
    for (let i = 0; i < clippedCells.length; i++) {
      if (i === extractiveCellIdx || industrialCellRoles.has(i)) continue;
      const cell = clippedCells[i]!;
      if (cell.squeezedBetweenRails || cell.seed.ringFrac >= 0.42 || cell.stats.area < 3200) continue;
      const score = (1 - cell.seed.ringFrac) * 2 + (cell.distRoad < 110 ? 1.2 : 0.2);
      if (score > bestIndScore) {
        bestIndScore = score;
        bestIndIdx = i;
      }
    }
    if (bestIndIdx >= 0) {
      industrialCellRoles.set(bestIndIdx, 'kiln-foundry');
    }
  }

  // 5B-2. Connected-component orchard/vineyard clustering:
  // Grow each orchard/vineyard from ONE seed cell strictly across abutting polygons on the SAME side
  // of every road, river, and rail so an orchard NEVER jumps across a highway or river!
  if (orchardOk && clippedCells.length > 0) {
    const growOrchardCluster = (label: 'A' | 'B', anchorAng: number, maxCells: number): void => {
      let bestSeed = -1;
      let bestScore = -Infinity;
      for (let i = 0; i < clippedCells.length; i++) {
        const c = clippedCells[i]!;
        if (
          i === extractiveCellIdx ||
          industrialCellRoles.has(i) ||
          c.squeezedBetweenRails ||
          c.orchardCluster !== null ||
          c.seed.ringFrac >= 0.60 ||
          c.stats.area < 3200
        ) {
          continue;
        }
        const ad = angDiff(c.ang, anchorAng);
        if (ad > 0.75) continue;
        const score = (0.75 - ad) * 3 + (1 - c.seed.ringFrac) * 0.8 + Math.min(1, c.stats.area / 14_000);
        if (score > bestScore) {
          bestScore = score;
          bestSeed = i;
        }
      }
      if (bestSeed < 0) return;

      const queue: number[] = [bestSeed];
      clippedCells[bestSeed]!.orchardCluster = label;
      let count = 1;
      while (queue.length > 0 && count < maxCells) {
        const curIdx = queue.shift()!;
        const cur = clippedCells[curIdx]!;
        // Find directly abutting neighbors not separated by any road, river, or rail
        const candidates: Array<{ idx: number; score: number }> = [];
        for (let j = 0; j < clippedCells.length; j++) {
          const nb = clippedCells[j]!;
          if (
            j === extractiveCellIdx ||
            industrialCellRoles.has(j) ||
            nb.squeezedBetweenRails ||
            nb.orchardCluster !== null ||
            nb.seed.ringFrac >= 0.68 ||
            nb.stats.area < 2200 ||
            angDiff(nb.ang, anchorAng) > 0.62
          ) {
            continue;
          }
          if (
            rawPolysAbut(
              cur.rawClipped,
              nb.rawClipped,
              cur.stats.cx,
              cur.stats.cy,
              nb.stats.cx,
              nb.stats.cy,
            )
          ) {
            candidates.push({ idx: j, score: -angDiff(nb.ang, anchorAng) - nb.seed.ringFrac * 0.5 });
          }
        }
        candidates.sort((a, b) => b.score - a.score);
        for (let k = 0; k < candidates.length && count < maxCells; k++) {
          const idx = candidates[k]!.idx;
          clippedCells[idx]!.orchardCluster = label;
          queue.push(idx);
          count++;
        }
      }
    };

    growOrchardCluster('A', orchardSectorA, scaleBand === 'metropolis' ? 6 : 5);
    growOrchardCluster('B', orchardSectorB, 4);

    // Re-inset contiguous orchard/vineyard cells with a seamless 0.35 m seam (no dividing windbreaks!)
    for (let i = 0; i < clippedCells.length; i++) {
      const c = clippedCells[i]!;
      if (!c.orchardCluster) continue;
      const seamless = insetConvexPoly(c.rawClipped, 0.35);
      if (seamless.length >= 3) {
        c.poly = seamless;
        c.stats = polygonStats(seamless);
      }
    }
  }

  // Collect final contiguous orchard/vineyard polygons per cluster for exterior-only fencing
  const clusterAPolys = clippedCells.filter((c) => c.orchardCluster === 'A').map((c) => c.poly);
  const clusterBPolys = clippedCells.filter((c) => c.orchardCluster === 'B').map((c) => c.poly);

  // 5C. Intramural gardens, orchards & siege-provision fields STRICTLY INSIDE fortified walls where open space exists!
  // Uses exact densified wall geometry & two-sided street/wall splitting so every open walled block is cleanly
  // populated without EVER crossing a wall curtain or touching any urban building or landmark.
  // Kept in its own function so this hot loop is compiled on its own, not together with the whole belt builder.
  const layOutIntramuralPlots = (): void => {
    if (wallsWater.walls.length > 0 && !isPastoralOnly) {
      const bClear: Array<[number, number, number]> = [];
      const pushFootprintClear = (ring: Int16Array): void => {
        if (ring.length < 6) return;
        let sx = 0;
        let sy = 0;
        const nPts = ring.length >>> 1;
        for (let k = 0; k < nPts; k++) {
          sx += dequantizeCityMeters(ring[k * 2]!);
          sy += dequantizeCityMeters(ring[k * 2 + 1]!);
        }
        const cx = sx / nPts;
        const cy = sy / nPts;
        let maxR2 = 0;
        for (let k = 0; k < nPts; k++) {
          const dx = dequantizeCityMeters(ring[k * 2]!) - cx;
          const dy = dequantizeCityMeters(ring[k * 2 + 1]!) - cy;
          const r2 = dx * dx + dy * dy;
          if (r2 > maxR2) maxR2 = r2;
        }
        bClear.push([cx, cy, Math.sqrt(maxR2) + 4.0]);
      };
      for (const b of buildings) pushFootprintClear(b.ring);
      for (const lm of landmarks) {
        for (const p of lm.parts) pushFootprintClear(p.ring);
      }

      const intraSegs: CorridorSeg[] = [...corridorSegs, ...wallSegs];
      for (const st of streets.rawLines) {
        const clear = Math.max(4.5, st.widthM * 0.65 + 2.0);
        for (let i = 0; i < st.pts.length - 1; i++) {
          const a = st.pts[i]!;
          const b = st.pts[i + 1]!;
          intraSegs.push([a[0], a[1], b[0], b[1], clear]);
        }
      }

      const intraSplitBoxes = clearanceBoxesOf(intraSegs);

      const isIntraSeedClear = (x: number, y: number): boolean => {
        if (!ctx.isDry(x, y, 7) || onStationFootprint(ctx.station, x, y, 16)) return false;
        for (let bi = 0; bi < bClear.length; bi++) {
          const bc = bClear[bi]!;
          const dx = x - bc[0];
          const dy = y - bc[1];
          const r = bc[2] + 5;
          if (dx * dx + dy * dy < r * r) return false;
        }
        for (let si = 0; si < intraSegs.length; si++) {
          const seg = intraSegs[si]!;
          const r = seg[4] + 3;
          if (distPointToSegmentSq(x, y, seg[0], seg[1], seg[2], seg[3]) < r * r) return false;
        }
        return true;
      };

      const intraSeeds: VoronoiParcelSeed[] = [];
      const INTRA_SAMPLES = 40;
      const radialBands = [0.56, 0.70, 0.82, 0.92];
      for (let i = 0; i < INTRA_SAMPLES; i++) {
        const baseA = (i / INTRA_SAMPLES) * Math.PI * 2;
        const wR = wallRAt(baseA);
        if (wR < 115) continue;
        let addedHere = false;
        for (let bi = 0; bi < radialBands.length; bi++) {
          const a = baseA + rng.range(-0.03, 0.03) + ((bi % 2) === 1 ? Math.PI / INTRA_SAMPLES : 0);
          const wRa = wallRAt(a);
          if (wRa < 115) continue;
          const r = wRa * radialBands[bi]!;
          const x = center[0] + Math.cos(a) * r;
          const y = center[1] + Math.sin(a) * r;
          if (!isIntraSeedClear(x, y)) continue;
          intraSeeds.push({ x, y, ringFrac: radialBands[bi]!, isGuard: false });
          addedHere = true;
        }
        if (addedHere) {
          intraSeeds.push({
            x: center[0] + Math.cos(baseA) * Math.max(25, wR * 0.42),
            y: center[1] + Math.sin(baseA) * Math.max(25, wR * 0.42),
            ringFrac: -1,
            isGuard: true,
          });
          intraSeeds.push({
            x: center[0] + Math.cos(baseA) * (wR + 30),
            y: center[1] + Math.sin(baseA) * (wR + 30),
            ringFrac: 2,
            isGuard: true,
          });
        }
      }
      if (intraSeeds.length >= 6) {
        const intraExt = meanUrbanR + 240;
        const intraCells = buildOrganicVoronoiCells(intraSeeds, [
          center[0] - intraExt,
          center[1] - intraExt,
          center[0] + intraExt,
          center[1] + intraExt,
        ]);
        const placedCenters: Pt[] = [];
        // One parcel per call, so the work is compiled as a small function of its own rather than as a loop inside the whole belt builder.
        const placeIntramuralCell = (ii: number): void => {
          const { seed, poly: raw } = intraCells[ii]!;
          const a = Math.atan2(seed.y - center[1], seed.x - center[0]);
          const wR = wallRAt(a) - 6;
          const coreR = Math.max(45, wR * 0.46);
          if (wR - coreR < 28) return;
          const cosA = Math.cos(a);
          const sinA = Math.sin(a);
          // Clip strictly INSIDE the outer wall and OUTSIDE the dense civic core
          let basePoly = clipPolygonHalfPlane(raw, center[0] + cosA * coreR, center[1] + sinA * coreR, cosA, sinA);
          if (basePoly.length < 3) return;
          basePoly = clipPolygonHalfPlane(basePoly, center[0] + cosA * wR, center[1] + sinA * wR, -cosA, -sinA);
          if (basePoly.length < 3) return;

          // Split cleanly against every street, road, river, and inner/outer wall curtain!
          const subPolys = splitPolyAcrossSegments(basePoly, intraSegs, intraSplitBoxes, 550);

          for (let sp = 0; sp < subPolys.length; sp++) {
            const drySub = trimPolyToDryLand(subPolys[sp]!, 5);
            if (drySub.length < 3) continue;
            const poly = insetConvexPoly(drySub, 1.6);
            if (poly.length < 3) continue;
            const st = polygonStats(poly);
            const intraThickness = st.area / Math.max(1, polyPerimeter(poly));
            if (st.area < 950 || intraThickness < 6.5) continue;
            if (!isPolyStrictlyDry(poly, 5)) continue;
            if (polyCrossesCorridor(poly)) continue;

            // Verify centroid AND every vertex stay strictly INSIDE the outer wall curtain!
            const cAng = Math.atan2(st.cy - center[1], st.cx - center[0]);
            const cRad = Math.hypot(st.cx - center[0], st.cy - center[1]);
            const cWallR = wallRAt(cAng);
            if (cWallR <= 0 || cRad >= cWallR - 5) continue;
            let outsideWall = false;
            for (const v of poly) {
              const va = Math.atan2(v[1] - center[1], v[0] - center[0]);
              const vr = Math.hypot(v[0] - center[0], v[1] - center[1]);
              const vw = wallRAt(va);
              if (vw <= 0 || vr >= vw - 2) {
                outsideWall = true;
                break;
              }
            }
            if (outsideWall) continue;

            // Deduplicate overlapping split pockets from adjacent Voronoi seeds
            let dup = false;
            for (let pc = 0; pc < placedCenters.length; pc++) {
              const prev = placedCenters[pc]!;
              if (Math.hypot(st.cx - prev[0], st.cy - prev[1]) < 14) {
                dup = true;
                break;
              }
            }
            if (dup) continue;

            // Skip if any urban building or landmark sits inside or right next to this intramural pocket
            let hasBuilding = false;
            for (let bi = 0; bi < bClear.length; bi++) {
              const bc = bClear[bi]!;
              if (bc[0] + bc[2] < st.minX || bc[0] - bc[2] > st.maxX || bc[1] + bc[2] < st.minY || bc[1] - bc[2] > st.maxY) {
                continue;
              }
              if (pointInPoly(bc[0], bc[1], poly)) {
                hasBuilding = true;
                break;
              }
              const r2 = bc[2] * bc[2];
              for (let ei = 0; ei < poly.length; ei++) {
                const pa = poly[ei]!;
                const pb = poly[(ei + 1) % poly.length]!;
                if (distPointToSegmentSq(bc[0], bc[1], pa[0], pa[1], pb[0], pb[1]) < r2) {
                  hasBuilding = true;
                  break;
                }
              }
              if (hasBuilding) break;
            }
            if (hasBuilding) continue;

            placedCenters.push([st.cx, st.cy]);
            const rRoll = rng.next();
            // Only genuinely large walled open grounds (>= 3,200 m²) can hold an intramural orchard,
            // vineyard, or siege field; smaller urban pockets become vegetable or herb gardens only!
            const largeEnoughForOrchardOrField = st.area >= 3200 && intraThickness >= 12.5;
            if (orchardOk && largeEnoughForOrchardOrField && rRoll < 0.34) {
              const p = resolveParcelProduce('orchard', regime, style, biome, tempC, precip, rng.next(), { isInner: true });
              pushGround(poly, 'orchard', (ii + sp) % 4, 10, p.label, p.good, 'Intramural orchard');
              pushEnclosure(poly);
              populateOrchardCanopies(poly, p.isTrellis ? vineyardAxisRad : orchardAxisA, Boolean(p.isTrellis));
            } else if (!largeEnoughForOrchardOrField || rRoll < 0.74) {
              const plots = st.area > 5000 ? bisectConvexPoly(poly, 1, 2.0, rng, 1050, 15) : [poly];
              for (let pi = 0; pi < plots.length; pi++) {
                const p = resolveParcelProduce('garden', regime, style, biome, tempC, precip, rng.next(), { isInner: true });
                pushGround(plots[pi]!, 'garden', (ii + sp + pi) % 4, 10, p.label, p.good, 'Intramural garden');
                pushEnclosure(plots[pi]!);
              }
            } else {
              const p = resolveParcelProduce('field', regime, style, biome, tempC, precip, rng.next());
              pushGround(poly, 'field', (ii + sp) % 4, 10, p.label, p.good, 'Intramural field');
              pushEnclosure(poly);
            }
          }
        };
        for (let ii = 0; ii < intraCells.length; ii++) placeIntramuralCell(ii);
      }
    }
  };
  layOutIntramuralPlots();

  let windmillsPlaced = 0;
  const maxWindmills = ctx.localRiverRuns.length === 0 && !isAridNoRiver ? 2 : 1;
  let draftPaddocksPlaced = 0;
  const maxDraftPaddocks = scaleBand === 'metropolis' ? 4 : scaleBand === 'city' ? 3 : 2;

  // 6. Populate each clipped organic parcel with spatially realistic zoning & sizing
  // One parcel per call, so the work is compiled as a small function of its own rather than as a loop inside the whole belt builder.
  const populateParcel = (idx: number): void => {
    const { ci, seed, poly, stats, ang, distRiver, distRoad, squeezedBetweenRails, orchardCluster } = clippedCells[idx]!;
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

    // Dedicated peri-urban Mine, Stone Quarry, or Saltworks complex (uphill/outer rocky fringe!)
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
        // Headframe, ore smelter/sorting house, and timber store around the rim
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
        const saltLabel = onCoast ? 'Coastal Saltern' : 'Brine Saltworks';
        const pans = bisectConvexPoly(poly, 2, 2.4, rng, 950, 14);
        for (let pi = 0; pi < pans.length; pi++) {
          pushGround(pans[pi]!, 'salt-pan', pi % 4, 9, saltLabel, 'salt', 'Saltworks');
        }
        pushEnclosure(poly, 'dry-stone');
        const spot = pickInteriorCorner(12);
        if (spot) pushPeriBuilding(spot[0], spot[1], 16, 10, cellAng, 'kiln', 'rect', 2, 1);
      }
      return;
    }

    // Dedicated Peri-Urban Industrial Quarter / Railside Yard immediately outside the city walls
    const indRole = industrialCellRoles.get(idx);
    if (indRole) {
      if (indRole === 'rail-yard') {
        const hasTimber = (prod.timber ?? 0) > 15 || (sectors.forestry ?? 0) >= 0.08;
        pushGround(poly, 'industrial-yard', 0, 9, hasTimber ? 'Timber Yard' : 'Freight Yard', hasTimber ? 'timber' : 'stone', 'Railside yard');
        pushEnclosure(poly, 'dry-stone');
        const yards = bisectConvexPoly(poly, 1, 3.0, rng, 1400, 18);
        for (let yi = 0; yi < yards.length; yi++) {
          const ys = polygonStats(yards[yi]!);
          pushPeriBuilding(ys.cx, ys.cy, 20, 11, cellAng, yi === 0 && hasTimber ? 'sawmill' : 'warehouse', 'rect', 2, yi);
        }
      } else if (indRole === 'tannery') {
        const isDye = (prod.textiles ?? 0) > (prod.leatherwork ?? 0) * 1.25;
        pushGround(
          poly,
          'industrial-yard',
          2,
          9,
          isDye ? 'Dyeworks' : 'Tannery',
          isDye ? 'textiles' : 'leatherwork',
          'Industrial quarter',
        );
        pushEnclosure(poly, 'dry-stone');
        const yards = bisectConvexPoly(poly, 1, 3.0, rng, 1400, 18);
        for (let yi = 0; yi < yards.length; yi++) {
          const ys = polygonStats(yards[yi]!);
          pushPeriBuilding(ys.cx, ys.cy, 20, 12, cellAng, yi === 0 ? 'tannery' : 'warehouse', yi === 0 ? 'l' : 'rect', 2, yi);
        }
      } else {
        const isFoundry = wantsMine || (prod.metalware ?? 0) >= (prod.pottery ?? 0);
        const isBrick = !isFoundry && ci % 2 === 0;
        const label = isFoundry ? 'Iron Foundry' : isBrick ? 'Brickworks' : 'Pottery Kilns';
        const good: TradeGood = isFoundry ? 'metalware' : 'pottery';
        pushGround(poly, 'industrial-yard', 1, 9, label, good, 'Industrial quarter');
        pushEnclosure(poly, 'dry-stone');
        const yards = bisectConvexPoly(poly, 1, 3.0, rng, 1400, 18);
        for (let yi = 0; yi < yards.length; yi++) {
          const ys = polygonStats(yards[yi]!);
          const bk: CityBuildingKind = isFoundry
            ? yi === 0
              ? 'smelter'
              : 'smithy'
            : yi === 0
              ? 'kiln'
              : 'workshop';
          pushPeriBuilding(ys.cx, ys.cy, 19, 12, cellAng, bk, bk === 'kiln' ? 'round' : 'l', 2, yi + 1);
        }
      }
      return;
    }

    // Never maroon plowed cropland or livestock pastures in a narrow spark-prone wedge between two rail lines!
    if (squeezedBetweenRails) return;

    // Contiguous Orchard / Vineyard cluster (seamless plot with exterior-only perimeter wall & 100% fill!)
    if (orchardCluster) {
      const cProd = orchardCluster === 'A' ? clusterAProd : clusterBProd;
      const cPolys = orchardCluster === 'A' ? clusterAPolys : clusterBPolys;
      const cAxis = cProd.isTrellis
        ? vineyardAxisRad
        : orchardCluster === 'A'
          ? orchardAxisA
          : orchardAxisB;
      pushGround(poly, 'orchard', orchardCluster === 'A' ? 0 : 1, 9, cProd.label, cProd.good, cProd.form);
      pushExteriorEnclosure(poly, cPolys);
      populateOrchardCanopies(poly, cAxis, Boolean(cProd.isTrellis));
      if (seed.ringFrac < 0.36 && rng.next() < 0.35) {
        const spot = pickInteriorCorner(12);
        if (spot) {
          const bKind: CityBuildingKind =
            cProd.good === 'wine' || cProd.good === 'cider' ? 'brewery' : 'barn';
          pushPeriBuilding(spot[0], spot[1], 14, 9.5, cAxis, bKind, 'rect', 2, 1);
        }
      }
      return;
    }

    // Rough upland grazing buffer right around a peri-urban mine pit (instead of prime plowed crops!)
    const nearMinePit =
      mineCenter !== null && Math.hypot(stats.cx - mineCenter[0], stats.cy - mineCenter[1]) < 185;
    if (nearMinePit) {
      const p = resolveParcelProduce('pasture', regime, style, biome, tempC, precip, 0.65);
      pushGround(poly, 'pasture', ci % 4, 9, p.label, p.good, 'Upland pasture');
      pushEnclosure(poly, 'dry-stone');
      return;
    }

    const isInner = seed.ringFrac < 0.34;
    const nearRiver = distRiver < 105;
    const nearRoad = distRoad < 95;

    if (isInner) {
      // Inner Von Thünen belt hugging the town edge:
      // 1) Small subdivided market gardens & draft paddocks right beside town gates/roads
      // 2) Water-meadows & dairy pastures along rivers
      if (!isPastoralOnly && nearRoad && roleRoll < 0.58) {
        const smallPlots = bisectConvexPoly(poly, 2, 2.2, rng, 1050, 15);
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
      } else if (nearRiver) {
        const prod = resolveParcelProduce('pasture', regime, style, biome, tempC, precip, pickPastureRoll(produceRoll), {
          isInner: true,
          nearRiver: true,
        });
        pushGround(poly, 'pasture', ci % 4, 9, prod.label, prod.good, prod.form);
        pushEnclosure(poly);
        if (rng.next() < 0.45) {
          const spot = pickInteriorCorner(14);
          if (spot) pushPeriBuilding(spot[0], spot[1], 16, 10, cellAng, 'barn', 'rect', 2, 2);
        }
      } else if (isPastoralOnly || roleRoll < 0.62 + pastureBias * 0.6) {
        if (draftPaddocksPlaced < maxDraftPaddocks && stats.area > 7500 && rng.next() < 0.30) {
          const parts = bisectConvexPoly(poly, 1, 2.6, rng, 2200, 18);
          for (let pi = 0; pi < parts.length; pi++) {
            const isDraft = pi === 0 && draftPaddocksPlaced < maxDraftPaddocks;
            if (isDraft) draftPaddocksPlaced++;
            const prod = resolveParcelProduce('pasture', regime, style, biome, tempC, precip, pickPastureRoll(rng.next()), {
              isInner: true,
              isDraftPaddock: isDraft,
              nearRiver,
            });
            pushGround(parts[pi]!, 'pasture', (ci + pi) % 4, 9, prod.label, prod.good, prod.form);
            pushEnclosure(parts[pi]!);
          }
        } else {
          const prod = resolveParcelProduce('pasture', regime, style, biome, tempC, precip, pickPastureRoll(produceRoll), {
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
        const gardenPlots = bisectConvexPoly(poly, 2, 2.2, rng, 1050, 15);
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
      return;
    }

    // Outer agrarian quilt: river water-meadows, broad regional arable fields, and extensive outer pastures
    if (nearRiver && !isPastoralOnly && roleRoll < 0.52) {
      const prod = resolveParcelProduce('pasture', regime, style, biome, tempC, precip, pickPastureRoll(produceRoll), {
        nearRiver: true,
      });
      pushGround(poly, 'pasture', ci % 4, 9, prod.label, prod.good, prod.form);
      pushEnclosure(poly);
      if (rng.next() < 0.28) {
        const spot = pickInteriorCorner(15);
        if (spot) pushPeriBuilding(spot[0], spot[1], 16, 10, cellAng, 'barn', 'rect', 2, 1);
      }
    } else if (
      isPastoralOnly ||
      regime === 'pastoral-steppe' ||
      (seed.ringFrac > 0.68 && roleRoll > 0.72 - pastureBias) ||
      roleRoll > 0.88 - pastureBias
    ) {
      const prod = resolveParcelProduce('pasture', regime, style, biome, tempC, precip, pickPastureRoll(produceRoll));
      pushGround(poly, 'pasture', ci % 4, 9, prod.label, prod.good, prod.form);
      pushEnclosure(poly);
      if (rng.next() < 0.26) {
        const spot = pickInteriorCorner(16);
        if (spot) pushPeriBuilding(spot[0], spot[1], 17, 11, cellAng, 'barn', 'rect', 2, 1);
      }
    } else if (regime === 'rice-paddy') {
      const basins = bisectConvexPoly(poly, 2, 2.2, rng, 1400, 16);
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
  };
  for (let idx = 0; idx < clippedCells.length; idx++) populateParcel(idx);

  if (groundAreas.length === 0 && periBuildings.length === 0) return undefined;

  const bounds: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const g of groundAreas) {
    if (g.kind !== 'canopy-zone') expandBounds(g.ring, 0, bounds);
  }
  if (canopyMinQx <= canopyMaxQx) {
    expandBounds(Int16Array.of(canopyMinQx, canopyMinQy, canopyMaxQx, canopyMaxQy), 0, bounds);
  }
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
