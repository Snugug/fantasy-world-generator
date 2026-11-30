import { polygonStats } from '../city/cadastral-fields.js';
import { distPointToSegmentSq, ensureClosedUniqueRing, type Pt } from '../city/geom-helpers.js';
import { fenceMaterialForStyle } from './fence-material-for-style.js';
import type { SynthesizeRuralSiteGeometryArgs } from './synthesize-rural-site-geometry-args.js';
import {
  ARCHITECTURAL_STYLES,
  BIOMES,
  type CityBuildingFootprint,
  type CityGroundArea,
  type CityGroundKind,
  type CityMicroLabel,
  type CityStreetSegment,
  type CityWallSegment,
  type CityWaterArea,
  type CityWaterLine,
  createPrng,
  deriveSeed,
  encodeMeterPolyline,
  encodeMeterRing,
  localMetersToLonLat,
  lonLatToLocalMeters,
  type TradeGood,
} from '@fantasy-maps/core';

/** Part of `synthesizeRuralSiteGeometry`: `rng`, `styleIdx`, `biome`, `tempC`, `precip`, `ang` and what goes with them. */
export function ruralSiteGeometryPushGround(args: SynthesizeRuralSiteGeometryArgs) {
  const { site, state } = args;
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
  const wallId = { now: idBase + 400 };
  const bId = { now: idBase + 500 };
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
      id: wallId.now++,
      coords: encodeMeterPolyline(closed),
      material: fenceMat,
      thicknessMeters,
      enclosureRank: 0,
      minZoom: 7,
      styleIndex: styleIdx,
    });
  };
  return {
    R, ang, bId, biome, buildings, cosA, fenceMat, groundAreas, idBase, isOnLandmass, isPolyDry, labels, precip, pushEnclosure,
    pushGround, pushLane, pushWaterArea, pushWaterLine, rng, sinA, siteCorridors, streets, styleIdx, tempC, wallId, walls, wardId,
    waterAreas, waterLines,
  };
}

export type RuralSiteGeometryPushGround = ReturnType<typeof ruralSiteGeometryPushGround>;
