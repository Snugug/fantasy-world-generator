import {
  ARCHITECTURAL_STYLES,
  BIOMES,
  createPrng,
  dequantizeCityMeters,
  deriveSeed,
  encodeMeterPolyline,
  encodeMeterRing,
  localMetersToLonLat,
  lonLatToLocalMeters,
  ruralSiteTypeLabel,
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
  type TradeGood,
  type WallMaterial,
  type WorldState,
} from '@fantasy-maps/core';
import {
  bisectConvexPoly,
  buildOrganicVoronoiCells,
  clipPolygonHalfPlane,
  insetConvexPoly,
  pointInPoly,
  polygonStats,
  resolveParcelProduce,
  sliceConvexPolyIntoStrips,
  splitPolyAgainstCorridorSegment,
  type VoronoiParcelSeed,
} from './city/cadastral-fields.js';
import {
  distPointToSegmentSq,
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
    default:
      return 'living-thorn';
  }
}

/**
 * Lazily and deterministically synthesizes detailed vector geometry (`z9..z20`) for a countryside
 * `RuralSite` in quantized local meters (`Int16Array` at `0.25 m` resolution).
 */
export function synthesizeRuralSiteGeometry(
  state: WorldState,
  site: RuralSite,
): RealizedRuralSiteGeometry {
  const rng = createPrng(deriveSeed(site.siteSeed, 'rural-site:geom:v1'));
  const styleIdx = Math.max(0, ARCHITECTURAL_STYLES.indexOf(site.style));
  const biome = BIOMES[state.cells.biomeId[site.cellId] ?? 6] ?? 'temperate-deciduous-forest';
  const tempC = state.cells.tempMeanC[site.cellId] ?? 12;
  const precip = state.cells.precipMm[site.cellId] ?? 700;
  const ang = site.orientationRad;
  const cosA = Math.cos(ang);
  const sinA = Math.sin(ang);
  const R = Math.max(140, Math.min(520, site.radiusMeters));
  const fenceMat = fenceMaterialForStyle(site.style);
  const wardId = `rural-${site.id}`;

  const groundAreas: CityGroundArea[] = [];
  const waterAreas: CityWaterArea[] = [];
  const waterLines: CityWaterLine[] = [];
  const streets: CityStreetSegment[] = [];
  const walls: CityWallSegment[] = [];
  const buildings: CityBuildingFootprint[] = [];
  const labels: CityMicroLabel[] = [];

  // Local dry-land & passing-corridor bounds so countryside sites never spill into ocean/lakes/rivers
  // or get bisected by passing highways or railway tracks.
  const planetR = state.meta.planetRadiusMeters;
  const scanR = R * 1.65 + 120;
  const radToDegLocal = 180 / Math.PI;
  const cosSiteLat = Math.max(0.05, Math.cos((site.lat * Math.PI) / 180));
  const padLat = (scanR / planetR) * radToDegLocal;
  const padLon = (scanR / (planetR * cosSiteLat)) * radToDegLocal;
  const minScanLon = site.lon - padLon;
  const maxScanLon = site.lon + padLon;
  const minScanLat = site.lat - padLat;
  const maxScanLat = site.lat + padLat;

  const pointInLonLatRing = (lon: number, lat: number, ring: ReadonlyArray<[number, number]>): boolean => {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const xi = ring[i]![0];
      const yi = ring[i]![1];
      const xj = ring[j]![0];
      const yj = ring[j]![1];
      if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) {
        inside = !inside;
      }
    }
    return inside;
  };
  const ringOverlapsSite = (ring: ReadonlyArray<[number, number]>): boolean => {
    let rMinLon = Infinity;
    let rMinLat = Infinity;
    let rMaxLon = -Infinity;
    let rMaxLat = -Infinity;
    for (let i = 0; i < ring.length; i++) {
      const p = ring[i]!;
      if (p[0] < rMinLon) rMinLon = p[0];
      if (p[0] > rMaxLon) rMaxLon = p[0];
      if (p[1] < rMinLat) rMinLat = p[1];
      if (p[1] > rMaxLat) rMaxLat = p[1];
    }
    return !(rMaxLon < minScanLon || rMinLon > maxScanLon || rMaxLat < minScanLat || rMinLat > maxScanLat);
  };

  const localLandRings: Array<ReadonlyArray<[number, number]>> = [];
  for (const ring of state.landmassPolygons ?? []) {
    if (ring.length >= 3 && ringOverlapsSite(ring)) localLandRings.push(ring);
  }
  const localLakeRings: Array<ReadonlyArray<[number, number]>> = [];
  for (const wb of state.waterbodies ?? []) {
    if (wb.kind === 'ocean') continue;
    for (const ring of wb.polygonRings) {
      if (ring.length >= 3 && ringOverlapsSite(ring)) localLakeRings.push(ring);
    }
  }
  const siteCorridors: Array<[number, number, number, number, number]> = [];
  const siteRiverSegs: Array<[number, number, number, number, number]> = [];
  for (const riv of state.rivers ?? []) {
    const c = riv.coordinates;
    for (let k = 0; k + 3 < c.length; k += 2) {
      const lon0 = c[k]!;
      const lat0 = c[k + 1]!;
      const lon1 = c[k + 2]!;
      const lat1 = c[k + 3]!;
      if (
        (lon0 < minScanLon && lon1 < minScanLon) ||
        (lon0 > maxScanLon && lon1 > maxScanLon) ||
        (lat0 < minScanLat && lat1 < minScanLat) ||
        (lat0 > maxScanLat && lat1 > maxScanLat)
      ) {
        continue;
      }
      const p0 = lonLatToLocalMeters(site.lon, site.lat, lon0, lat0, planetR);
      const p1 = lonLatToLocalMeters(site.lon, site.lat, lon1, lat1, planetR);
      const q = riv.dischargeAtVertex?.[k >> 1] ?? 10;
      const halfW = Math.max(10, Math.min(48, 8 + Math.sqrt(Math.max(0, q)) * 2.4));
      siteRiverSegs.push([p0[0], p0[1], p1[0], p1[1], halfW + 5]);
      siteCorridors.push([p0[0], p0[1], p1[0], p1[1], halfW + 6]);
    }
  }
  const allRoutes = state.ruralRoutes?.length ? [...(state.routes ?? []), ...state.ruralRoutes] : (state.routes ?? []);
  for (const rt of allRoutes) {
    if (rt.medium !== 'land' && rt.medium !== 'rail') continue;
    const isOwnSpur = rt.toRuralSiteId === site.id;
    const c = rt.coordinates;
    const clear = rt.medium === 'rail' ? 15 : rt.surface === 'paved-road' ? 13 : 9.5;
    for (let k = 0; k + 3 < c.length; k += 2) {
      const lon0 = c[k]!;
      const lat0 = c[k + 1]!;
      const lon1 = c[k + 2]!;
      const lat1 = c[k + 3]!;
      if (
        (lon0 < minScanLon && lon1 < minScanLon) ||
        (lon0 > maxScanLon && lon1 > maxScanLon) ||
        (lat0 < minScanLat && lat1 < minScanLat) ||
        (lat0 > maxScanLat && lat1 > maxScanLat)
      ) {
        continue;
      }
      const p0 = lonLatToLocalMeters(site.lon, site.lat, lon0, lat0, planetR);
      const p1 = lonLatToLocalMeters(site.lon, site.lat, lon1, lat1, planetR);
      if (isOwnSpur && Math.max(Math.hypot(p0[0], p0[1]), Math.hypot(p1[0], p1[1])) < 55) continue;
      siteCorridors.push([p0[0], p0[1], p1[0], p1[1], clear]);
    }
  }

  const isOnLandmass = (x: number, y: number): boolean => {
    if (localLandRings.length === 0 && localLakeRings.length === 0) return true;
    const [lon, lat] = localMetersToLonLat(site.lon, site.lat, x, y, planetR);
    if (localLandRings.length > 0) {
      let onLand = false;
      for (let i = 0; i < localLandRings.length; i++) {
        if (pointInLonLatRing(lon, lat, localLandRings[i]!)) {
          onLand = true;
          break;
        }
      }
      if (!onLand) return false;
    }
    for (let i = 0; i < localLakeRings.length; i++) {
      if (pointInLonLatRing(lon, lat, localLakeRings[i]!)) return false;
    }
    return true;
  };
  const isLocalDry = (x: number, y: number): boolean => {
    if (!isOnLandmass(x, y)) return false;
    for (let i = 0; i < siteRiverSegs.length; i++) {
      const s = siteRiverSegs[i]!;
      if (distPointToSegmentSq(x, y, s[0], s[1], s[2], s[3]) < s[4] * s[4]) return false;
    }
    return true;
  };
  const isPolyDry = (poly: ReadonlyArray<Pt>, checkRivers = true): boolean => {
    if (poly.length < 3) return false;
    const check = checkRivers ? isLocalDry : isOnLandmass;
    const st = polygonStats(poly);
    if (!check(st.cx, st.cy)) return false;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i]!;
      const b = poly[(i + 1) % poly.length]!;
      if (!check(a[0], a[1])) return false;
      if (!check((a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5)) return false;
    }
    return true;
  };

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
    _minZoom = 7,
    detailLabel?: string,
    produceGood?: TradeGood,
    parcelForm?: string,
  ): void => {
    const clean = ensureClosedUniqueRing(rawPts, 8);
    if (!clean) return;
    groundAreas.push({
      id: gId++,
      kind,
      wardId,
      ring: encodeMeterRing(clean),
      tone: tone & 3,
      minZoom: 7,
      styleIndex: styleIdx,
      detailLabel,
      parcelForm,
      produceGood,
    });
  };

  const pushWaterArea = (rawPts: Pt[], kind: CityWaterArea['kind'], _minZoom = 7): void => {
    const clean = ensureClosedUniqueRing(rawPts, 4);
    if (!clean) return;
    waterAreas.push({
      id: wId++,
      kind,
      ring: encodeMeterRing(clean),
      minZoom: 7,
    });
  };

  const pushWaterLine = (pts: Pt[], kind: CityWaterLine['kind'], widthMeters: number, _minZoom = 7): void => {
    if (pts.length < 2) return;
    waterLines.push({
      id: wId++,
      kind,
      coords: encodeMeterPolyline(pts),
      widthMeters,
      minZoom: 7,
    });
  };

  const pushLane = (pts: Pt[], widthMeters = 4.5, _minZoom = 7): void => {
    if (pts.length < 2) return;
    streets.push({
      id: sId++,
      tier: 'alley',
      coords: encodeMeterPolyline(pts),
      widthMeters,
      minZoom: 7,
    });
  };

  const pushEnclosure = (ringPts: Pt[], thicknessMeters = 1.05, _minZoom = 7): void => {
    if (ringPts.length < 3) return;
    const closed = [...ringPts, ringPts[0]!];
    walls.push({
      id: wallId++,
      coords: encodeMeterPolyline(closed),
      material: fenceMat,
      thicknessMeters,
      enclosureRank: 0,
      minZoom: 7,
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
    if (Math.hypot(cx, cy) > 55 && !isOnLandmass(cx, cy)) return;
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

  const siteTypeLabel = ruralSiteTypeLabel(site);
  const primaryGood: TradeGood | undefined = site.goods[0];
  const polyPerimeterLocal = (poly: ReadonlyArray<Pt>): number => {
    let p = 0;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i]!;
      const b = poly[(i + 1) % poly.length]!;
      p += Math.hypot(b[0] - a[0], b[1] - a[1]);
    }
    return p;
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
    detailLabel?: string,
    produceGood?: TradeGood,
    parcelForm?: string,
  ): void => {
    const [cx, cy] = toWorld(lx, ly, cosA, sinA);
    const poly = rectPoly(w, d, ang + rotOffset, cx, cy);
    const distFromCenter = Math.hypot(cx, cy);
    if (distFromCenter > 75 ? !isPolyDry(poly, true) : distFromCenter > 25 && !isPolyDry(poly, false)) return;
    const resolved =
      detailLabel !== undefined
        ? { label: detailLabel, good: produceGood ?? primaryGood, form: parcelForm ?? siteTypeLabel }
        : kind === 'field' || kind === 'orchard' || kind === 'pasture' || kind === 'paddy' || kind === 'terrace' || kind === 'garden'
          ? resolveParcelProduce(kind, site.regime, site.style, biome, tempC, precip, rng.next())
          : { label: `${site.specialty} ${siteTypeLabel}`, good: primaryGood, form: siteTypeLabel };
    pushGround(poly, kind, tone, 9, resolved.label, resolved.good, resolved.form);
    if (enclosed) pushEnclosure(poly, 1.3, 12);
  };

  /** Builds a contiguous organic Voronoi patchwork of fields/orchards/pastures around the central yard. */
  const buildEstateVoronoi = (
    yardHalfR: number,
    outerR: number,
    laneStart: Pt,
    laneEnd: Pt,
    insetM = 2.5,
  ): Pt[][] => {
    const seeds: VoronoiParcelSeed[] = [];
    const ph1 = rng.range(0, Math.PI * 2);
    const ph2 = rng.range(0, Math.PI * 2);
    const outerAt = (a: number) => outerR * (1 + 0.18 * Math.sin(2 * a + ph1) + 0.12 * Math.cos(3 * a + ph2));
    // Inner guard around central compound
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      seeds.push({ x: Math.cos(a) * (yardHalfR * 0.6), y: Math.sin(a) * (yardHalfR * 0.6), ringFrac: -0.2, isGuard: true });
    }
    // Two organic rings of contiguous estate parcels
    const ringCounts = [7, 11];
    for (let rIdx = 0; rIdx < ringCounts.length; rIdx++) {
      const cnt = ringCounts[rIdx]!;
      const frac = rIdx === 0 ? 0.34 : 0.78;
      for (let i = 0; i < cnt; i++) {
        const a = ang + (i / cnt) * Math.PI * 2 + rng.range(-0.22 / cnt, 0.22 / cnt) * Math.PI * 2;
        const rad = yardHalfR + (outerAt(a) - yardHalfR) * (frac + rng.range(-0.08, 0.08));
        seeds.push({ x: Math.cos(a) * rad, y: Math.sin(a) * rad, ringFrac: frac, isGuard: false });
      }
    }
    // Outer guard ring for organic estate perimeter
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      const rad = outerAt(a) + 55;
      seeds.push({ x: Math.cos(a) * rad, y: Math.sin(a) * rad, ringFrac: 1.2, isGuard: true });
    }
    const ext = outerR * 1.6;
    const cells = buildOrganicVoronoiCells(seeds, [-ext, -ext, ext, ext]);
    const allSegs: Array<[number, number, number, number, number]> = [
      [laneStart[0], laneStart[1], laneEnd[0], laneEnd[1], 6.5],
      ...siteCorridors,
    ];
    const out: Pt[][] = [];
    for (const { seed, poly: raw } of cells) {
      const a = Math.atan2(seed.y, seed.x);
      const base = clipPolygonHalfPlane(raw, Math.cos(a) * yardHalfR, Math.sin(a) * yardHalfR, Math.cos(a), Math.sin(a));
      if (base.length < 3) continue;
      let pieces: Pt[][] = [base];
      for (let si = 0; si < allSegs.length && pieces.length > 0; si++) {
        const seg = allSegs[si]!;
        const next: Pt[][] = [];
        for (let pi = 0; pi < pieces.length; pi++) {
          const parts = splitPolyAgainstCorridorSegment(pieces[pi]!, seg[0], seg[1], seg[2], seg[3], seg[4], 850);
          for (let k = 0; k < parts.length; k++) next.push(parts[k]!);
        }
        pieces = next;
      }
      for (let pi = 0; pi < pieces.length; pi++) {
        const poly = insetConvexPoly(pieces[pi]!, insetM);
        if (poly.length < 3) continue;
        const st = polygonStats(poly);
        if (st.area >= 1650 && st.area / Math.max(1, polyPerimeterLocal(poly)) >= 7.5 && isPolyDry(poly)) {
          out.push(poly);
        }
      }
    }
    return out;
  };

  switch (site.kind) {
    case 'farmstead': {
      const laneA = toWorld(-R * 1.15, 0, cosA, sinA);
      const laneB = toWorld(R * 1.15, 0, cosA, sinA);
      pushLane([laneA, laneB], 3.4, 11);

      const cells = buildEstateVoronoi(42, R * 1.08, laneA, laneB);
      cells.forEach((poly, idx) => {
        const stats = polygonStats(poly);
        const cellAng = ang + (idx % 2 === 0 ? Math.PI * 0.5 : 0) + rng.range(-0.18, 0.18);
        if (site.regime === 'rice-paddy') {
          const basins = bisectConvexPoly(poly, 2, 2.2, rng);
          basins.forEach((b, bi) => {
            const p = resolveParcelProduce('paddy', site.regime, site.style, biome, tempC, precip, rng.next());
            pushGround(b, 'paddy', (idx + bi) % 4, 9, p.label, p.good);
          });
        } else if (site.regime === 'chinampa-beds') {
          const beds = sliceConvexPolyIntoStrips(poly, ang, 3, 5.0);
          beds.forEach((b, bi) => {
            const k: CityGroundKind = bi % 2 === 0 ? 'paddy' : 'field';
            const p = resolveParcelProduce(k, site.regime, site.style, biome, tempC, precip, rng.next());
            pushGround(b, k, (idx + bi) % 4, 9, p.label, p.good);
          });
        } else if (site.regime === 'hillside-terrace') {
          const bands = sliceConvexPolyIntoStrips(poly, ang, 3, 2.6);
          bands.forEach((b, bi) => {
            const p = resolveParcelProduce('terrace', site.regime, site.style, biome, tempC, precip, rng.next());
            pushGround(b, 'terrace', (idx + bi) % 4, 9, p.label, p.good);
            pushEnclosure(b, 1.2, 12);
          });
        } else if (site.regime === 'bocage-paddocks') {
          const k: CityGroundKind = idx % 3 === 0 ? 'pasture' : 'field';
          const p = resolveParcelProduce(k, site.regime, site.style, biome, tempC, precip, rng.next());
          pushGround(poly, k, idx % 4, 9, p.label, p.good);
          pushEnclosure(poly, 1.3, 12);
        } else if (site.regime === 'agroforestry-milpa') {
          const k: CityGroundKind = idx % 4 === 0 ? 'orchard' : 'field';
          const p = resolveParcelProduce(k, site.regime, site.style, biome, tempC, precip, rng.next());
          pushGround(poly, k, idx % 4, 9, p.label, p.good);
          const inset = insetConvexPoly(poly, 10);
          if (inset.length >= 3) {
            for (let t = 0; t < 3; t++) {
              const tx = stats.cx + rng.range(-0.32, 0.32) * (stats.maxX - stats.minX);
              const ty = stats.cy + rng.range(-0.32, 0.32) * (stats.maxY - stats.minY);
              if (pointInPoly(tx, ty, inset)) pushGround(regularPoly(7, 7.5, t, tx, ty), 'canopy-zone', 3, 11);
            }
          }
        } else {
          // Organic furlongs sliced into 3-4 abutting ox-plough strips reflecting the farmstead's specialty
          const strips = sliceConvexPolyIntoStrips(poly, cellAng, stats.area > 12_000 ? 4 : 3, 2.0);
          const fallbackProd = resolveParcelProduce('field', site.regime, site.style, biome, tempC, precip, rng.next());
          const useSiteCrop = idx % 3 !== 2;
          const label = useSiteCrop ? site.specialty : fallbackProd.label;
          const good = useSiteCrop ? (primaryGood ?? fallbackProd.good) : fallbackProd.good;
          strips.forEach((s, si) => {
            pushGround(s, 'field', (idx + si) % 4, 9, label, good, fallbackProd.form);
          });
        }
      });

      // Central farmstead compound: yard, farmhouse, great barn, granary/threshing shed
      pushParcel(0, 0, 64, 42, 'industrial-yard', 0, true, 0, 'Farmyard', primaryGood, 'Farmyard');
      pushBuilding(-16, 4, 20, 14, 'residential', 'l', 2, 0);
      pushBuilding(14, 6, 26, 14, 'barn', 'rect', 2, 1);
      pushBuilding(16, -12, 14, 11, 'barn', 'round', 2, 2);
      pushBuilding(-18, -12, 14, 10, 'workshop', 'rect', 1, 3);
      break;
    }

    case 'orchard-estate': {
      const laneA = toWorld(-R * 1.12, 0, cosA, sinA);
      const laneB = toWorld(R * 1.12, 0, cosA, sinA);
      pushLane([laneA, laneB], 3.2, 11);
      const cells = buildEstateVoronoi(40, R * 1.05, laneA, laneB, 0.35);
      // Estate crop & trellis style strictly match site.specialty (never mismatched!)
      const spLower = site.specialty.toLowerCase();
      const estateIsTrellis = spLower.includes('wine') || spLower.includes('grape') || spLower.includes('tea');
      const estateLabel = spLower.includes('wine') || spLower.includes('grape')
        ? 'Wine Vineyard'
        : spLower.includes('olive')
          ? 'Olive Grove'
          : spLower.includes('tea')
            ? 'Tea Plantation'
            : spLower.includes('silk') || spLower.includes('mulberry')
              ? 'Mulberry Grove'
              : spLower.includes('apple') || spLower.includes('cider')
                ? 'Apple Orchard'
                : spLower.includes('date')
                  ? 'Date Palm Grove'
                  : spLower.includes('pomegranate')
                    ? 'Pomegranate Grove'
                    : spLower.includes('pepper')
                      ? 'Pepper Grove'
                      : spLower.includes('cacao')
                        ? 'Cacao Grove'
                        : spLower.includes('citrus')
                          ? 'Citrus Orchard'
                          : `${site.specialty} Orchard`;
      const estateProd = {
        label: estateLabel,
        form: siteTypeLabel,
        good: primaryGood ?? 'fruit',
        isTrellis: estateIsTrellis,
      };
      const solarAxis =
        site.regime === 'hillside-terrace' ? ang : Math.PI * 0.5 + rng.range(-0.12, 0.12);
      const cosS = Math.cos(solarAxis);
      const sinS = Math.sin(solarAxis);

      cells.forEach((poly) => {
        pushGround(poly, 'orchard', 0, 9, estateProd.label, estateProd.good, estateProd.form);
        // Only draw perimeter fence along exterior edges (never windbreaks cutting through the contiguous grove!)
        for (let ei = 0; ei < poly.length; ei++) {
          const ea = poly[ei]!;
          const eb = poly[(ei + 1) % poly.length]!;
          const mx = (ea[0] + eb[0]) * 0.5;
          const my = (ea[1] + eb[1]) * 0.5;
          let shared = false;
          for (const other of cells) {
            if (other === poly) continue;
            for (let k = 0; k < other.length; k++) {
              const oc = other[k]!;
              const od = other[(k + 1) % other.length]!;
              if (distPointToSegmentSq(mx, my, oc[0], oc[1], od[0], od[1]) < 49) {
                shared = true;
                break;
              }
            }
            if (shared) break;
          }
          if (!shared) {
            walls.push({
              id: wallId++,
              coords: encodeMeterPolyline([ea, eb]),
              material: fenceMat,
              thicknessMeters: 1.05,
              enclosureRank: 0,
              minZoom: 7,
              styleIndex: styleIdx,
            });
          }
        }

        const canopyInset = insetConvexPoly(poly, estateProd.isTrellis ? 2.8 : 3.2);
        if (canopyInset.length < 3) return;
        const cStats = polygonStats(canopyInset);
        if (estateProd.isTrellis) {
          const localPts: Array<[number, number]> = canopyInset.map((p) => {
            const dx = p[0] - cStats.cx;
            const dy = p[1] - cStats.cy;
            return [dx * cosS + dy * sinS, -dx * sinS + dy * cosS];
          });
          let minV = Infinity;
          let maxV = -Infinity;
          for (const lp of localPts) {
            if (lp[1] < minV) minV = lp[1];
            if (lp[1] > maxV) maxV = lp[1];
          }
          const spanV = maxV - minV;
          if (spanV < 5) return;
          const rowStep = Math.max(6.8, Math.min(9.2, spanV / 14));
          for (let v = minV + rowStep * 0.5; v <= maxV - rowStep * 0.35; v += rowStep) {
            let uMin = Infinity;
            let uMax = -Infinity;
            for (let i = 0; i < localPts.length; i++) {
              const p0 = localPts[i]!;
              const p1 = localPts[(i + 1) % localPts.length]!;
              if ((p0[1] <= v && p1[1] >= v) || (p1[1] <= v && p0[1] >= v)) {
                const dy = p1[1] - p0[1];
                if (Math.abs(dy) < 1e-6) {
                  uMin = Math.min(uMin, p0[0], p1[0]);
                  uMax = Math.max(uMax, p0[0], p1[0]);
                } else {
                  const u = p0[0] + ((v - p0[1]) / dy) * (p1[0] - p0[0]);
                  if (u < uMin) uMin = u;
                  if (u > uMax) uMax = u;
                }
              }
            }
            const rowLen = uMax - uMin - 1.6;
            if (rowLen >= 5.5) {
              const uMid = (uMin + uMax) * 0.5;
              const wx = cStats.cx + uMid * cosS - v * sinS;
              const wy = cStats.cy + uMid * sinS + v * cosS;
              pushGround(rectPoly(rowLen, 3.1, solarAxis, wx, wy), 'canopy-zone', 3, 11);
            }
          }
        } else {
          const step = Math.max(9.0, Math.min(13.5, Math.sqrt(cStats.area / 145)));
          const treeR = Math.max(3.6, Math.min(5.0, step * 0.42));
          let minU = Infinity;
          let maxU = -Infinity;
          let minV = Infinity;
          let maxV = -Infinity;
          for (const p of canopyInset) {
            const dx = p[0] - cStats.cx;
            const dy = p[1] - cStats.cy;
            const u = dx * cosS + dy * sinS;
            const v = -dx * sinS + dy * cosS;
            if (u < minU) minU = u;
            if (u > maxU) maxU = u;
            if (v < minV) minV = v;
            if (v > maxV) maxV = v;
          }
          for (let ly = minV + step * 0.45; ly <= maxV - step * 0.3; ly += step) {
            for (let lx = minU + step * 0.45; lx <= maxU - step * 0.3; lx += step) {
              const tx = cStats.cx + lx * cosS - ly * sinS;
              const ty = cStats.cy + lx * sinS + ly * cosS;
              if (pointInPoly(tx, ty, canopyInset)) {
                pushGround(regularPoly(6, treeR, solarAxis, tx, ty), 'canopy-zone', 3, 11);
              }
            }
          }
        }
      });
      // Estate house, fruit/wine/oil press-house, drying barn
      pushParcel(0, 0, 56, 38, 'plaza', 0, true, 0, 'Press Court', primaryGood, 'Press court');
      pushBuilding(-14, 2, 20, 14, 'residential', 'courtyard', 2, 0);
      pushBuilding(14, 4, 22, 13, 'brewery', 'rect', 2, 1);
      pushBuilding(12, -11, 16, 10, 'barn', 'rect', 1, 2);
      break;
    }

    case 'pastoral-ranch': {
      const laneA = toWorld(-R * 1.15, -14, cosA, sinA);
      const laneB = toWorld(R * 1.15, -14, cosA, sinA);
      pushLane([laneA, laneB], 3.2, 11);
      const cells = buildEstateVoronoi(44, R * 1.12, laneA, laneB);
      const spLower = site.specialty.toLowerCase();
      const ranchPastureLabel = spLower.includes('horse')
        ? 'Horse Pasture'
        : spLower.includes('alpaca')
          ? 'Alpaca Pasture'
          : spLower.includes('sheep') || spLower.includes('wool') || spLower.includes('mutton')
            ? 'Sheep Pasture'
            : spLower.includes('dairy') || spLower.includes('milk') || spLower.includes('cheese')
              ? 'Dairy Pasture'
              : spLower.includes('reindeer') || spLower.includes('venison')
                ? 'Reindeer Range'
                : 'Cattle Pasture';
      cells.forEach((poly, idx) => {
        const isHay = idx % 5 === 4;
        pushGround(
          poly,
          'pasture',
          idx % 4,
          9,
          isHay ? 'Hay Meadow' : ranchPastureLabel,
          isHay ? 'livestock' : (primaryGood ?? 'livestock'),
          isHay ? 'Meadow' : 'Pasture',
        );
        pushEnclosure(poly, 1.3, 12);
      });
      const [px, py] = toWorld(-12, 42, cosA, sinA);
      pushWaterArea(regularPoly(10, 14, 0, px, py), 'pond', 11);
      // Stockyard pen, hay barn, shearing/dairy shed, steading house
      pushParcel(0, -14, 62, 40, 'industrial-yard', 1, true, 0, 'Stockyard', primaryGood, 'Stockyard');
      pushBuilding(-16, -10, 24, 13, 'barn', 'rect', 2, 1);
      pushBuilding(15, -8, 18, 12, 'barn', 'l', 2, 2);
      pushBuilding(2, -26, 16, 11, 'residential', site.style === 'nomadic' ? 'round' : 'rect', 1, 0);
      break;
    }

    case 'mine': {
      // Stepped open excavation / adit apron + tailings yard + ore-washing sluice + headframe & smelter
      const minePitLabel = `${site.specialty} Workings`;
      pushParcel(-38, 16, 128, 96, 'quarry-pit', 1, false, 0, minePitLabel, primaryGood, siteTypeLabel);
      pushParcel(-46, 20, 74, 54, 'quarry-pit', 2, false, 0, minePitLabel, primaryGood, siteTypeLabel);
      pushParcel(58, 0, 108, 86, 'industrial-yard', 0, true, 0, 'Mine Yard', primaryGood, siteTypeLabel);
      pushLane([toWorld(-30, 0, cosA, sinA), toWorld(R * 0.85, 0, cosA, sinA)], 4.0, 10);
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
      const qLabel = `${site.specialty} Quarry`;
      pushParcel(-22, 12, 152, 114, 'quarry-pit', 0, false, 0, qLabel, 'stone', 'Quarry');
      pushParcel(-26, 14, 106, 76, 'quarry-pit', 1, false, 0, qLabel, 'stone', 'Quarry');
      pushParcel(-30, 16, 60, 42, 'quarry-pit', 2, false, 0, qLabel, 'stone', 'Quarry');
      pushParcel(82, -10, 82, 68, 'industrial-yard', 0, true, 0, 'Cutting Yard', 'stone', 'Quarry');
      pushLane([toWorld(35, -10, cosA, sinA), toWorld(R * 0.88, -10, cosA, sinA)], 4.2, 10);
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
      const panLabel = site.siteContext.onCoast ? 'Sea Salt Pans' : 'Brine Salt Pans';
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const lx = -96 + c * (panW + 6);
          const ly = -44 + r * (panH + 6);
          pushParcel(lx, ly, panW, panH, 'salt-pan', (r + c) % 4, false, 0, panLabel, 'salt', 'Saltworks');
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
      pushParcel(112, 0, 56, 68, 'industrial-yard', 0, true, 0, 'Salt Yard', 'salt', 'Saltworks');
      pushBuilding(110, 14, 24, 14, 'warehouse', 'rect', 2, 0);
      pushBuilding(110, -14, 18, 12, 'kiln', 'rect', 2, 2);
      break;
    }

    case 'logging-camp': {
      const isCharcoal = site.specialty.toLowerCase().includes('charcoal');
      pushParcel(0, 0, 118, 76, 'industrial-yard', 1, true, 0, isCharcoal ? 'Charcoal Yard' : 'Timber Yard', 'timber', siteTypeLabel);
      pushLane([toWorld(-R * 0.8, 0, cosA, sinA), toWorld(R * 0.8, 0, cosA, sinA)], 3.8, 11);
      // Surrounding managed woodland & circular charcoal clamps
      for (let i = 0; i < 10; i++) {
        const ta = (i / 10) * Math.PI * 2 + 0.15;
        const dist = R * (0.58 + (i % 2) * 0.16);
        const [wx, wy] = toWorld(Math.cos(ta) * dist, Math.sin(ta) * dist * 0.78, cosA, sinA);
        pushGround(regularPoly(8, rng.range(16, 24), ta, wx, wy), 'canopy-zone', 3, 10);
      }
      if (!isCharcoal) {
        pushBuilding(-24, 8, 28, 13, 'sawmill', 'rect', 2, 1);
      } else {
        pushBuilding(-24, 8, 14, 14, 'kiln', 'round', 2, 3);
      }
      pushBuilding(16, 12, 22, 12, 'warehouse', 'rect', 2, 2);
      pushBuilding(24, -14, 12, 12, 'kiln', 'round', 1, 3);
      pushBuilding(4, -16, 12, 12, 'kiln', 'round', 1, 3);
      pushBuilding(-26, -16, 16, 11, 'residential', 'rect', 1, 0);
      break;
    }

    case 'watermill': {
      // Millrace diversion + millpond + wheelhouse straddling the leat + adjacent yard/meadow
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
      pushParcel(10, -24, 72, 48, 'industrial-yard', 0, true, 0, 'Mill Yard', primaryGood, siteTypeLabel);
      pushParcel(10, 62, 124, 56, 'pasture', 1, true, 0, 'Mill Meadow', 'livestock', 'Water-meadow');
      pushLane([toWorld(-30, -28, cosA, sinA), toWorld(R * 0.82, -28, cosA, sinA)], 3.5, 11);
      pushBuilding(0, 4, 24, 15, siteTypeLabel === 'Sawmill' ? 'sawmill' : 'mill', 'l', 3, 1);
      pushBuilding(28, -22, 18, 12, siteTypeLabel === 'Watermill' ? 'granary' : 'barn', 'rect', 2, 2);
      pushBuilding(-12, -24, 15, 11, 'residential', 'rect', 2, 0);
      break;
    }

    case 'windmill': {
      // Flanking grain strips + circular mound + tower/post windmill + miller's cottage & granary
      const millCrop = resolveParcelProduce('field', site.regime, site.style, biome, tempC, precip, 0.25);
      for (let i = -2; i <= 2; i++) {
        if (i === 0) continue;
        pushParcel(i * 48, 66, 40, 88, 'field', (i + 3) % 4, false, 0, millCrop.label, 'grain', millCrop.form);
        pushParcel(i * 48, -66, 40, 88, 'field', (i + 4) % 4, false, 0, millCrop.label, 'grain', millCrop.form);
      }
      const [mx, my] = toWorld(0, 0, cosA, sinA);
      pushGround(regularPoly(12, 24, ang, mx, my), 'terrace', 1, 10, 'Mill Mound', 'grain', 'Windmill');
      pushLane([toWorld(0, -18, cosA, sinA), toWorld(R * 0.78, -18, cosA, sinA)], 3.4, 11);
      pushBuilding(0, 0, 17, 17, 'mill', 'oct', 3, 2);
      pushBuilding(36, -12, 16, 11, 'residential', 'rect', 2, 0);
      pushBuilding(38, 10, 20, 12, 'granary', 'rect', 2, 1);
      break;
    }

    case 'smelter': {
      pushParcel(0, 0, 126, 86, 'industrial-yard', 2, true, 0, 'Foundry Yard', 'metalware', 'Smelter');
      pushLane([toWorld(-R * 0.8, -24, cosA, sinA), toWorld(R * 0.8, -24, cosA, sinA)], 4.0, 11);
      pushBuilding(-26, 12, 26, 18, 'smelter', 'u', 3, 3);
      pushBuilding(16, 14, 22, 14, 'smithy', 'rect', 2, 2);
      pushBuilding(-24, -18, 22, 12, 'warehouse', 'rect', 2, 1);
      pushBuilding(22, -16, 14, 14, 'kiln', 'round', 2, 3);
      pushBuilding(44, -16, 14, 14, 'kiln', 'round', 2, 3);
      break;
    }

    case 'kiln-works': {
      pushParcel(-68, 8, 88, 72, 'quarry-pit', 1, false, 0, 'Clay Pit', primaryGood, siteTypeLabel);
      pushParcel(34, 0, 114, 84, 'industrial-yard', 0, true, 0, 'Kiln Yard', primaryGood, siteTypeLabel);
      pushLane([toWorld(-10, -34, cosA, sinA), toWorld(R * 0.82, -34, cosA, sinA)], 3.8, 11);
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
      const spLower = site.specialty.toLowerCase();
      if (spLower.includes('wine')) {
        pushParcel(-76, 46, 98, 74, 'orchard', 1, true, 0, 'Wine Vineyard', 'wine', 'Vineyard');
        pushParcel(76, 46, 98, 74, 'orchard', 0, true, 0, 'Wine Vineyard', 'wine', 'Vineyard');
      } else if (spLower.includes('cider')) {
        pushParcel(-76, 46, 98, 74, 'orchard', 1, true, 0, 'Apple Orchard', 'cider', 'Orchard');
        pushParcel(76, 46, 98, 74, 'orchard', 0, true, 0, 'Apple Orchard', 'cider', 'Orchard');
      } else {
        pushParcel(-76, 46, 98, 74, 'orchard', 1, true, 0, 'Hop Yard', 'spirits', 'Hop yard');
        pushParcel(76, 46, 98, 74, 'field', 0, true, 0, 'Barley', 'grain', 'Open-field strip');
      }
      pushParcel(0, -18, 88, 56, 'industrial-yard', 0, true, 0, 'Brewhouse Court', primaryGood, siteTypeLabel);
      pushLane([toWorld(-R * 0.78, -42, cosA, sinA), toWorld(R * 0.78, -42, cosA, sinA)], 3.8, 11);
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
      pushParcel(0, -16, 118, 68, 'industrial-yard', 1, true, 0, siteTypeLabel === 'Dyeworks' ? 'Dye Yard' : 'Tanning Yard', primaryGood, siteTypeLabel);
      // Rows of sunken lime/bark soaking vats
      for (let i = -2; i <= 2; i++) {
        const [vx, vy] = toWorld(i * 18, 6, cosA, sinA);
        pushWaterArea(rectPoly(12, 9, ang, vx, vy), 'pond', 11);
      }
      pushLane([toWorld(-R * 0.75, -48, cosA, sinA), toWorld(R * 0.75, -48, cosA, sinA)], 3.6, 11);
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
