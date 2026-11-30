/// <reference path="./vendor-types.d.ts" />
import KDBush from 'kdbush';
import RBush from 'rbush';
import {
  BIOMES,
  CITY_METER_SCALE,
  classifySeismicHazard,
  degToRad,
  lonLatToLocalMeters,
  lonLatToMercatorNormalized,
  pointInQuantizedPolygon,
  pointInQuantizedRing,
  radToDeg,
  type Biome,
  type CityBuildingKind,
  type Culture,
  type InstitutionKind,
  type InstitutionScale,
  type Language,
  type Municipality,
  type Polity,
  type Province,
  type RailService,
  type RailServiceKind,
  type RailServicePattern,
  type RealizedSettlementGeometry,
  type Religion,
  type River,
  type Route,
  type SeismicHazardLevel,
  type Settlement,
  type SettlementGeometryResolver,
  type TectonicPlate,
  type UrbanDensity,
  type Volcano,
  type WardCultureTag,
  type WardLandUse,
  type WealthStratum,
  type WorldState,
} from '@fantasy-maps/core';
import { RAIL_SERVICE_PALETTE_HEX, assignRailServiceColors, railServicePaths } from './rail-service-colors.js';
import { groupRingsIntoPolygons } from './world-geojson.js';

export interface HitWardDetails {
  id: string;
  name: string;
  landUse: WardLandUse;
  wealth: WealthStratum;
  density: UrbanDensity;
  cultureTag?: WardCultureTag;
  cultureId?: number;
}

export interface HitLandmarkDetails {
  institutionId: string;
  kind: InstitutionKind;
  localizedLabel: string;
  scale: InstitutionScale;
  ruined?: boolean;
}

export interface HitBuildingDetails {
  id: number;
  kind: CityBuildingKind;
  wardId: string;
  heightClass: 1 | 2 | 3;
}

export interface HitRailServiceSummary {
  id: number;
  kind: RailServiceKind;
  pattern: RailServicePattern;
  colorHex: string;
  trainsPerDay: number;
  stationIds: number[];
  stationNames: string[];
  totalDistanceKm: number;
}

export interface HitRiverMeta {
  lengthKm: number;
  approxWidthM: number;
  mouthKind: 'ocean' | 'freshwater-lake' | 'saltwater-lake' | 'confluence';
  confluenceRiverName?: string;
  tributaryCount: number;
  settlementIds: number[];
}

export interface HitTestResult {
  lon: number;
  lat: number;
  cellId: number;
  elevationMeters: number;
  tempMeanC: number;
  precipMm: number;
  biome: Biome;
  waterbodyKind?: 'ocean' | 'freshwater-lake' | 'saltwater-lake';
  waterbodyId?: number;
  polity: Polity | null;
  province: Province | null;
  municipality: Municipality | null;
  culture: Culture | null;
  /** Ordered living cultures present at this place (settlements and open ground). */
  cultures: Array<{ culture: Culture; share: number }>;
  /** Contiguous precursor or conquered former culture on this cell (when present). */
  substrateCulture: { culture: Culture; strength: number } | null;
  religion: Religion | null;
  secondaryReligion: { religion: Religion; share: number } | null;
  /** Ordered faiths present at this place (unbounded breakdown for both settlements and open ground). */
  religions: Array<{ religion: Religion; share: number }>;
  /** Ordered spoken languages present at this place (settlements and open ground). */
  languages: Array<{ language: Language; share: number }>;
  settlement: Settlement | null;
  ward: HitWardDetails | null;
  landmark: HitLandmarkDetails | null;
  building: HitBuildingDetails | null;
  river: River | null;
  riverMeta?: HitRiverMeta;
  route: Route | null;
  volcano: Volcano | null;
  seismicHazard: number;
  seismicHazardLevel: SeismicHazardLevel;
  tectonicPlateName: string | null;
  /** For a railway: what the train services over it carry (passengers, goods), each kind once. */
  routeServiceKinds?: RailServiceKind[];
  /** For a railway: whether an express (`pattern: 'express'`) runs over it. */
  routeHasExpress?: boolean;
  /** For a railway: ordered services running over this stretch with palette colors matching tiles. */
  railServices?: HitRailServiceSummary[];
}

interface IndexedEntity<T> {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  entity: T;
}

function haversineDistanceMeters(
  lonA: number,
  latA: number,
  lonB: number,
  latB: number,
  radiusMeters: number,
): number {
  const phi1 = degToRad(latA);
  const phi2 = degToRad(latB);
  const dPhi = phi2 - phi1;
  const dLam = degToRad(lonB - lonA);
  const a =
    Math.sin(dPhi * 0.5) ** 2 +
    Math.cos(phi1) * Math.cos(phi2) * Math.sin(dLam * 0.5) ** 2;
  return 2 * radiusMeters * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
}

function polylineLengthMeters(coords: Float32Array, radiusMeters: number): number {
  let total = 0;
  for (let i = 0; i + 3 < coords.length; i += 2) {
    total += haversineDistanceMeters(
      coords[i]!,
      coords[i + 1]!,
      coords[i + 2]!,
      coords[i + 3]!,
      radiusMeters,
    );
  }
  return total;
}

function pointToSegmentDistSq(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-12) return (px - ax) ** 2 + (py - ay) ** 2;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  const cx = ax + t * dx;
  const cy = ay + t * dy;
  return (px - cx) ** 2 + (py - cy) ** 2;
}

function pointInRing(px: number, py: number, ring: ReadonlyArray<[number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i]![0];
    const yi = ring[i]![1];
    const xj = ring[j]![0];
    const yj = ring[j]![1];
    const intersect = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointInPolygonRings(
  px: number,
  py: number,
  rings: ReadonlyArray<ReadonlyArray<[number, number]>>,
): boolean {
  if (rings.length === 0 || !pointInRing(px, py, rings[0]!)) return false;
  for (let h = 1; h < rings.length; h++) {
    if (pointInRing(px, py, rings[h]!)) return false;
  }
  return true;
}

const buildingBboxCache = new WeakMap<RealizedSettlementGeometry, Float32Array>();

function getBuildingBboxes(geom: RealizedSettlementGeometry): Float32Array {
  let cached = buildingBboxCache.get(geom);
  if (cached) return cached;
  const bldgs = geom.buildings;
  const out = new Float32Array(bldgs.length * 4);
  const invScale = 1 / CITY_METER_SCALE;
  for (let i = 0; i < bldgs.length; i++) {
    const coords = bldgs[i]!.ring;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let k = 0; k + 1 < coords.length; k += 2) {
      const x = coords[k]! * invScale;
      const y = coords[k + 1]! * invScale;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
    const base = i * 4;
    out[base] = minX;
    out[base + 1] = minY;
    out[base + 2] = maxX;
    out[base + 3] = maxY;
  }
  buildingBboxCache.set(geom, out);
  return out;
}

function buildPolygonTree(
  polygons: ReadonlyArray<ReadonlyArray<ReadonlyArray<[number, number]>>>,
): RBush<IndexedEntity<ReadonlyArray<ReadonlyArray<[number, number]>>>> {
  const tree = new RBush<IndexedEntity<ReadonlyArray<ReadonlyArray<[number, number]>>>>();
  const items: Array<IndexedEntity<ReadonlyArray<ReadonlyArray<[number, number]>>>> = [];
  for (const polyRings of polygons) {
    const outer = polyRings[0];
    if (!outer || outer.length < 3) continue;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [x, y] of outer) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
    items.push({ minX, minY, maxX, maxY, entity: polyRings });
  }
  tree.load(items);
  return tree;
}

export class SpatialQueryEngine {
  private readonly mercatorKd: KDBush;
  private readonly cellNx: Float64Array;
  private readonly cellNy: Float64Array;
  private readonly mercatorSearchRadius: number;
  private readonly hasLandmassPolygons: boolean;
  private readonly landmassTree: RBush<
    IndexedEntity<ReadonlyArray<ReadonlyArray<[number, number]>>>
  >;
  private readonly lakeTree: RBush<IndexedEntity<ReadonlyArray<ReadonlyArray<[number, number]>>>>;
  private readonly settlementTree = new RBush<IndexedEntity<Settlement>>();
  private readonly volcanoTree = new RBush<IndexedEntity<Volcano>>();
  private readonly riverSegmentTree = new RBush<
    IndexedEntity<{ river: River; ax: number; ay: number; bx: number; by: number }>
  >();
  private readonly routeSegmentTree = new RBush<
    IndexedEntity<{ route: Route; ax: number; ay: number; bx: number; by: number }>
  >();
  private readonly polityById = new Map<number, Polity>();
  private readonly provinceById = new Map<number, Province>();
  private readonly municipalityById = new Map<number, Municipality>();
  private readonly cultureById = new Map<number, Culture>();
  private readonly languageById = new Map<number, Language>();
  private readonly religionById = new Map<number, Religion>();
  private readonly plateById = new Map<number, TectonicPlate>();
  private readonly settlementById = new Map<number, Settlement>();
  private readonly waterbodyKindById = new Map<number, 'ocean' | 'freshwater-lake' | 'saltwater-lake'>();
  private readonly routeById = new Map<number, Route>();
  private readonly railServiceColorById: Map<number, number>;
  private readonly riverMetaById = new Map<number, HitRiverMeta>();
  private readonly planetRadiusMeters: number;

  constructor(
    private readonly state: WorldState,
    private readonly resolveSettlementGeometry?: SettlementGeometryResolver,
  ) {
    const { mesh, meta } = state;
    this.planetRadiusMeters = meta.planetRadiusMeters;
    const cellCount = mesh.cellCount;
    this.cellNx = new Float64Array(cellCount);
    this.cellNy = new Float64Array(cellCount);
    this.mercatorKd = new KDBush(Math.max(1, cellCount));
    for (let c = 0; c < cellCount; c++) {
      const [nx, ny] = lonLatToMercatorNormalized(mesh.cellLon[c]!, mesh.cellLat[c]!);
      this.cellNx[c] = nx;
      this.cellNy[c] = ny;
      this.mercatorKd.add(nx, ny);
    }
    if (cellCount === 0) {
      this.mercatorKd.add(0.5, 0.5);
    }
    this.mercatorKd.finish();

    const [nxMin, nyNorth] = lonLatToMercatorNormalized(meta.bounds.minLon, meta.bounds.maxLat);
    const [nxMax, nySouth] = lonLatToMercatorNormalized(meta.bounds.maxLon, meta.bounds.minLat);
    const mercSpan = Math.max(Math.abs(nxMax - nxMin), Math.abs(nySouth - nyNorth));
    this.mercatorSearchRadius = Math.max(
      1e-3,
      (mercSpan / Math.sqrt(Math.max(1, cellCount))) * 2.8,
    );

    const groupedLand = groupRingsIntoPolygons(state.landmassPolygons);
    this.hasLandmassPolygons = groupedLand.length > 0;
    this.landmassTree = buildPolygonTree(groupedLand);

    const groupedLakes = state.waterbodies
      .filter((w) => w.kind !== 'ocean')
      .flatMap((w) => groupRingsIntoPolygons(w.polygonRings));
    this.lakeTree = buildPolygonTree(groupedLakes);

    for (const p of state.polities) this.polityById.set(p.id, p);
    for (const prov of state.provinces ?? []) this.provinceById.set(prov.id, prov);
    for (const muni of state.municipalities ?? []) this.municipalityById.set(muni.id, muni);
    for (const c of state.cultures) this.cultureById.set(c.id, c);
    for (const l of state.languages ?? []) this.languageById.set(l.id, l);
    for (const r of state.religions) this.religionById.set(r.id, r);
    for (const pl of state.tectonicPlates ?? []) this.plateById.set(pl.id, pl);
    for (const st of state.settlements) this.settlementById.set(st.id, st);
    for (const wb of state.waterbodies) this.waterbodyKindById.set(wb.id, wb.kind);
    for (const rt of state.routes) this.routeById.set(rt.id, rt);
    this.railServiceColorById = assignRailServiceColors(state.railServices ?? [], state.routes);

    const vItems: Array<IndexedEntity<Volcano>> = (state.volcanoes ?? []).map((v) => ({
      minX: v.lon,
      minY: v.lat,
      maxX: v.lon,
      maxY: v.lat,
      entity: v,
    }));
    this.volcanoTree.load(vItems);

    const radiusM = meta.planetRadiusMeters;
    const sItems: Array<IndexedEntity<Settlement>> = state.settlements.map((s) => {
      let maxLonR = 0;
      let maxLatR = 0;
      for (const [x, y] of s.boundaryPolygon) {
        const dl = Math.abs(x - s.lon);
        const dt = Math.abs(y - s.lat);
        if (dl > maxLonR) maxLonR = dl;
        if (dt > maxLatR) maxLatR = dt;
      }
      const cosLat = Math.max(0.05, Math.cos(degToRad(s.lat)));
      const minPadLat = radToDeg(4_500 / radiusM);
      const minPadLon = radToDeg(4_500 / (radiusM * cosLat));
      const padLon = Math.max(0.05, maxLonR * 3.5, minPadLon);
      const padLat = Math.max(0.05, maxLatR * 3.5, minPadLat);
      return {
        minX: s.lon - padLon,
        minY: s.lat - padLat,
        maxX: s.lon + padLon,
        maxY: s.lat + padLat,
        entity: s,
      };
    });
    this.settlementTree.load(sItems);

    const rItems: Array<
      IndexedEntity<{ river: River; ax: number; ay: number; bx: number; by: number }>
    > = [];
    for (const river of state.rivers) {
      for (let i = 0; i < river.coordinates.length - 2; i += 2) {
        const ax = river.coordinates[i]!;
        const ay = river.coordinates[i + 1]!;
        const bx = river.coordinates[i + 2]!;
        const by = river.coordinates[i + 3]!;
        rItems.push({
          minX: Math.min(ax, bx),
          minY: Math.min(ay, by),
          maxX: Math.max(ax, bx),
          maxY: Math.max(ay, by),
          entity: { river, ax, ay, bx, by },
        });
      }
    }
    this.riverSegmentTree.load(rItems);

    const rtItems: Array<
      IndexedEntity<{ route: Route; ax: number; ay: number; bx: number; by: number }>
    > = [];
    for (const route of state.routes) {
      for (let i = 0; i < route.coordinates.length - 2; i += 2) {
        const ax = route.coordinates[i]!;
        const ay = route.coordinates[i + 1]!;
        const bx = route.coordinates[i + 2]!;
        const by = route.coordinates[i + 3]!;
        rtItems.push({
          minX: Math.min(ax, bx),
          minY: Math.min(ay, by),
          maxX: Math.max(ax, bx),
          maxY: Math.max(ay, by),
          entity: { route, ax, ay, bx, by },
        });
      }
    }
    this.routeSegmentTree.load(rtItems);

    const tributaryCounts = new Map<number, number>();
    const corridorPadLat = radToDeg(10_000 / radiusM);
    const confluenceTolDeg = Math.max(0.08, radToDeg(25_000 / radiusM));
    const confluenceTolSq = confluenceTolDeg * confluenceTolDeg;

    for (const river of state.rivers) {
      const lenKm = polylineLengthMeters(river.coordinates, radiusM) / 1000;
      let maxDis = 0;
      for (let i = 0; i < river.dischargeAtVertex.length; i++) {
        const d = river.dischargeAtVertex[i]!;
        if (d > maxDis) maxDis = d;
      }
      const approxWidthM =
        maxDis > 0 ? Math.round(Math.max(12, Math.min(2400, 18 * Math.pow(maxDis, 0.55)))) : 18;

      let mouthKind: HitRiverMeta['mouthKind'] = 'ocean';
      let confluenceRiverName: string | undefined;
      if (river.mouthWaterbodyId >= 0) {
        mouthKind = this.waterbodyKindById.get(river.mouthWaterbodyId) ?? 'ocean';
      } else if (river.coordinates.length >= 2) {
        const endLon = river.coordinates[river.coordinates.length - 2]!;
        const endLat = river.coordinates[river.coordinates.length - 1]!;
        let bestTarget: River | null = null;
        let bestTargetDistSq = confluenceTolSq;
        for (const item of this.riverSegmentTree.search({
          minX: endLon - confluenceTolDeg,
          minY: endLat - confluenceTolDeg,
          maxX: endLon + confluenceTolDeg,
          maxY: endLat + confluenceTolDeg,
        })) {
          if (item.entity.river.id === river.id) continue;
          const d = pointToSegmentDistSq(
            endLon,
            endLat,
            item.entity.ax,
            item.entity.ay,
            item.entity.bx,
            item.entity.by,
          );
          if (d <= bestTargetDistSq) {
            bestTargetDistSq = d;
            bestTarget = item.entity.river;
          }
        }
        if (bestTarget) {
          mouthKind = 'confluence';
          confluenceRiverName = bestTarget.name;
          tributaryCounts.set(bestTarget.id, (tributaryCounts.get(bestTarget.id) ?? 0) + 1);
        }
      }

      // Settlement proximity along the river polyline, ordered source -> mouth.
      let rMinLon = Infinity;
      let rMinLat = Infinity;
      let rMaxLon = -Infinity;
      let rMaxLat = -Infinity;
      for (let i = 0; i + 1 < river.coordinates.length; i += 2) {
        const x = river.coordinates[i]!;
        const y = river.coordinates[i + 1]!;
        if (x < rMinLon) rMinLon = x;
        if (y < rMinLat) rMinLat = y;
        if (x > rMaxLon) rMaxLon = x;
        if (y > rMaxLat) rMaxLat = y;
      }
      const along: Array<{ id: number; order: number }> = [];
      if (Number.isFinite(rMinLon)) {
        const candidates = this.settlementTree.search({
          minX: rMinLon - corridorPadLat * 2,
          minY: rMinLat - corridorPadLat,
          maxX: rMaxLon + corridorPadLat * 2,
          maxY: rMaxLat + corridorPadLat,
        });
        const maxCorridorM = 10_000;
        for (const item of candidates) {
          const st = item.entity;
          let minD2 = Infinity;
          let bestOrder = 0;
          let bestPtLon = st.lon;
          let bestPtLat = st.lat;
          for (let i = 0; i + 3 < river.coordinates.length; i += 2) {
            const ax = river.coordinates[i]!;
            const ay = river.coordinates[i + 1]!;
            const bx = river.coordinates[i + 2]!;
            const by = river.coordinates[i + 3]!;
            const dx = bx - ax;
            const dy = by - ay;
            const l2 = dx * dx + dy * dy;
            const u =
              l2 > 1e-12
                ? Math.max(0, Math.min(1, ((st.lon - ax) * dx + (st.lat - ay) * dy) / l2))
                : 0;
            const cx = ax + u * dx;
            const cy = ay + u * dy;
            const d2 = (st.lon - cx) ** 2 + (st.lat - cy) ** 2;
            if (d2 < minD2) {
              minD2 = d2;
              bestOrder = i / 2 + u;
              bestPtLon = cx;
              bestPtLat = cy;
            }
          }
          if (haversineDistanceMeters(st.lon, st.lat, bestPtLon, bestPtLat, radiusM) <= maxCorridorM) {
            along.push({ id: st.id, order: bestOrder });
          }
        }
        along.sort((a, b) => a.order - b.order);
      }

      this.riverMetaById.set(river.id, {
        lengthKm: Math.round(lenKm * 10) / 10,
        approxWidthM,
        mouthKind,
        ...(confluenceRiverName ? { confluenceRiverName } : {}),
        tributaryCount: 0,
        settlementIds: along.map((a) => a.id),
      });
    }

    for (const [id, count] of tributaryCounts) {
      const metaEntry = this.riverMetaById.get(id);
      if (metaEntry) metaEntry.tributaryCount = count;
    }
  }

  private isPointInTree(
    lon: number,
    lat: number,
    tree: RBush<IndexedEntity<ReadonlyArray<ReadonlyArray<[number, number]>>>>,
  ): boolean {
    const candidates = tree.search({ minX: lon, minY: lat, maxX: lon, maxY: lat });
    for (let i = 0; i < candidates.length; i++) {
      if (pointInPolygonRings(lon, lat, candidates[i]!.entity)) return true;
    }
    return false;
  }

  private findClosestMatchingCell(
    qNx: number,
    qNy: number,
    predicate: (cid: number) => boolean,
  ): number {
    const { mesh } = this.state;
    const near = this.mercatorKd.within(qNx, qNy, this.mercatorSearchRadius * 3.5);
    let bestId = -1;
    let bestD = Infinity;
    for (let i = 0; i < near.length; i++) {
      const cid = near[i]!;
      if (cid >= mesh.cellCount || !predicate(cid)) continue;
      const d = (this.cellNx[cid]! - qNx) ** 2 + (this.cellNy[cid]! - qNy) ** 2;
      if (d < bestD) {
        bestD = d;
        bestId = cid;
      }
    }
    if (bestId >= 0) return bestId;

    for (let cid = 0; cid < mesh.cellCount; cid++) {
      if (!predicate(cid)) continue;
      const d = (this.cellNx[cid]! - qNx) ** 2 + (this.cellNy[cid]! - qNy) ** 2;
      if (d < bestD) {
        bestD = d;
        bestId = cid;
      }
    }
    return bestId;
  }

  queryFeaturesAt(lon: number, lat: number, zoom: number): HitTestResult {
    const { meta, mesh, cells } = this.state;
    const { bounds } = meta;
    const degTol = Math.max(0.015, 2.5 / 2 ** Math.min(12, Math.max(2, zoom)));
    const [qNx, qNy] = lonLatToMercatorNormalized(lon, lat);

    // Nearest Voronoi cell in isotropic Web Mercator space (matching mesh.ts & screen pixels)
    let cellId = 0;
    const nearCells = this.mercatorKd.within(qNx, qNy, this.mercatorSearchRadius);
    let bestD = Infinity;
    if (nearCells.length > 0) {
      for (let i = 0; i < nearCells.length; i++) {
        const cid = nearCells[i]!;
        if (cid >= mesh.cellCount) continue;
        const d = (this.cellNx[cid]! - qNx) ** 2 + (this.cellNy[cid]! - qNy) ** 2;
        if (d < bestD) {
          bestD = d;
          cellId = cid;
        }
      }
    } else {
      for (let cid = 0; cid < mesh.cellCount; cid++) {
        const d = (this.cellNx[cid]! - qNx) ** 2 + (this.cellNy[cid]! - qNy) ** 2;
        if (d < bestD) {
          bestD = d;
          cellId = cid;
        }
      }
    }

    const inBounds =
      lon >= bounds.minLon &&
      lon <= bounds.maxLon &&
      lat >= bounds.minLat &&
      lat <= bounds.maxLat;

    if (!inBounds) {
      const oceanCell = this.findClosestMatchingCell(
        qNx,
        qNy,
        (c) => cells.elevationMeters[c]! < 0,
      );
      const refId = oceanCell >= 0 ? oceanCell : cellId;
      return {
        lon,
        lat,
        cellId: refId,
        elevationMeters:
          oceanCell >= 0 ? cells.elevationMeters[oceanCell]! : Math.min(-200, cells.elevationMeters[cellId]!),
        tempMeanC: cells.tempMeanC[refId]!,
        precipMm: cells.precipMm[refId]!,
        biome: 'ocean',
        waterbodyKind: 'ocean',
        polity: null,
        province: null,
        municipality: null,
        culture: null,
        cultures: [],
        substrateCulture: null,
        religion: null,
        secondaryReligion: null,
        religions: [],
        languages: [],
        settlement: null,
        ward: null,
        landmark: null,
        building: null,
        river: null,
        route: null,
        volcano: null,
        seismicHazard: 0,
        seismicHazardLevel: 'minimal',
        tectonicPlateName: null,
      };
    }

    // Reconcile cellId strictly with the rendered WebGL2 landmass / lake / ocean stencil masks
    let surfaceOverrideBiome: Biome | null = null;
    if (this.hasLandmassPolygons) {
      const inLake = this.isPointInTree(lon, lat, this.lakeTree);
      const inDryLand = !inLake && this.isPointInTree(lon, lat, this.landmassTree);

      if (inDryLand) {
        if (cells.elevationMeters[cellId]! < 0 || cells.waterbodyId[cellId] !== -1) {
          const dryCid = this.findClosestMatchingCell(
            qNx,
            qNy,
            (c) => cells.elevationMeters[c]! >= 0 && cells.waterbodyId[c] === -1,
          );
          if (dryCid >= 0) cellId = dryCid;
        }
      } else if (inLake) {
        if (cells.elevationMeters[cellId]! < 0 || cells.waterbodyId[cellId] === -1) {
          const lakeCid = this.findClosestMatchingCell(
            qNx,
            qNy,
            (c) => cells.elevationMeters[c]! >= 0 && cells.waterbodyId[c] !== -1,
          );
          if (lakeCid >= 0) {
            cellId = lakeCid;
          } else {
            surfaceOverrideBiome = 'lake';
          }
        }
      } else {
        // Point is over rendered map-ocean outside all landmass rings
        if (cells.elevationMeters[cellId]! >= 0) {
          const oceanCid = this.findClosestMatchingCell(
            qNx,
            qNy,
            (c) => cells.elevationMeters[c]! < 0,
          );
          if (oceanCid >= 0) {
            cellId = oceanCid;
          } else {
            surfaceOverrideBiome = 'ocean';
          }
        }
      }
    }

    // Settlement & street-level hit
    const sHits = this.settlementTree.search({
      minX: lon - degTol,
      minY: lat - degTol,
      maxX: lon + degTol,
      maxY: lat + degTol,
    });
    let bestSettlement: Settlement | null = null;
    const tolSq = degTol * degTol;
    let bestSDist = Infinity;
    for (const item of sHits) {
      const d = (item.entity.lon - lon) ** 2 + (item.entity.lat - lat) ** 2;
      if ((d <= tolSq || pointInRing(lon, lat, item.entity.boundaryPolygon)) && d <= bestSDist) {
        bestSDist = d;
        bestSettlement = item.entity;
      }
    }

    let hitWard: HitWardDetails | null = null;
    let hitLandmark: HitLandmarkDetails | null = null;
    let hitBuilding: HitBuildingDetails | null = null;

    if (zoom >= 11 && sHits.length > 0) {
      const radiusM = meta.planetRadiusMeters;
      const ordered = bestSettlement
        ? [bestSettlement, ...sHits.map((i) => i.entity).filter((s) => s.id !== bestSettlement!.id)]
        : sHits
            .map((i) => i.entity)
            .sort((a, b) => (a.lon - lon) ** 2 + (a.lat - lat) ** 2 - ((b.lon - lon) ** 2 + (b.lat - lat) ** 2));

      for (const cand of ordered) {
        const geom = cand.realizedGeometry ?? this.resolveSettlementGeometry?.(this.state, cand) ?? null;
        if (!geom) continue;
        const [dxM, dyM] = lonLatToLocalMeters(cand.lon, cand.lat, lon, lat, radiusM);
        const [bMinX, bMinY, bMaxX, bMaxY] = geom.boundsMeters;
        if (dxM < bMinX || dxM > bMaxX || dyM < bMinY || dyM > bMaxY) continue;

        for (let li = 0; li < geom.landmarks.length; li++) {
          const lm = geom.landmarks[li]!;
          const [lMinX, lMinY, lMaxX, lMaxY] = lm.boundsMeters;
          if (dxM < lMinX || dxM > lMaxX || dyM < lMinY || dyM > lMaxY) continue;
          let matched = false;
          for (let pi = 0; pi < lm.parts.length; pi++) {
            const part = lm.parts[pi]!;
            if (pointInQuantizedPolygon(dxM, dyM, part.ring, part.holes)) {
              matched = true;
              break;
            }
          }
          if (matched) {
            hitLandmark = {
              institutionId: lm.institutionId,
              kind: lm.kind,
              localizedLabel: lm.localizedLabel,
              scale: lm.scale,
              ...(lm.ruined ? { ruined: true } : {}),
            };
            break;
          }
        }

        if (!hitLandmark) {
          const bboxes = getBuildingBboxes(geom);
          for (let bi = 0; bi < geom.buildings.length; bi++) {
            const base = bi * 4;
            if (
              dxM < bboxes[base]! ||
              dxM > bboxes[base + 2]! ||
              dyM < bboxes[base + 1]! ||
              dyM > bboxes[base + 3]!
            ) {
              continue;
            }
            const b = geom.buildings[bi]!;
            if (pointInQuantizedPolygon(dxM, dyM, b.ring, b.holes)) {
              hitBuilding = {
                id: b.id,
                kind: b.kind,
                wardId: b.wardId,
                heightClass: b.heightClass,
              };
              break;
            }
          }
        }

        for (let wi = 0; wi < geom.wards.length; wi++) {
          const w = geom.wards[wi]!;
          if (pointInQuantizedRing(dxM, dyM, w.ring)) {
            const rawWard = cand.wards.find((sw) => sw.id === w.wardId);
            hitWard = {
              id: w.wardId,
              name: w.name,
              landUse: w.landUse,
              wealth: w.wealth,
              density: w.density,
              ...(rawWard?.cultureTag ? { cultureTag: rawWard.cultureTag } : {}),
              ...(rawWard?.cultureId !== undefined ? { cultureId: rawWard.cultureId } : {}),
            };
            break;
          }
        }

        if (hitLandmark || hitBuilding || hitWard) {
          bestSettlement = cand;
          break;
        }
      }
    }

    // Ensure settlement hits on coastal ports always reflect the settlement's dry-land cell
    if (
      bestSettlement &&
      bestSettlement.cellId < mesh.cellCount &&
      (cells.elevationMeters[cellId]! < 0 || surfaceOverrideBiome === 'ocean')
    ) {
      cellId = bestSettlement.cellId;
      surfaceOverrideBiome = null;
    }

    // River & Route hit
    const lineTolSq = (degTol * 0.65) ** 2;
    let bestRiver: River | null = null;
    let bestRivD = lineTolSq;
    for (const item of this.riverSegmentTree.search({
      minX: lon - degTol,
      minY: lat - degTol,
      maxX: lon + degTol,
      maxY: lat + degTol,
    })) {
      const { river, ax, ay, bx, by } = item.entity;
      const d = pointToSegmentDistSq(lon, lat, ax, ay, bx, by);
      if (d <= bestRivD) {
        bestRivD = d;
        bestRiver = river;
      }
    }

    let bestRoute: Route | null = null;
    let bestRtD = lineTolSq;
    for (const item of this.routeSegmentTree.search({
      minX: lon - degTol,
      minY: lat - degTol,
      maxX: lon + degTol,
      maxY: lat + degTol,
    })) {
      const { route, ax, ay, bx, by } = item.entity;
      const d = pointToSegmentDistSq(lon, lat, ax, ay, bx, by);
      if (d <= bestRtD) {
        bestRtD = d;
        bestRoute = route;
      }
    }

    let routeServiceKinds: RailServiceKind[] | undefined;
    let routeHasExpress = false;
    let railServices: HitRailServiceSummary[] | undefined;
    if (bestRoute?.medium === 'rail') {
      const kinds = new Set<RailServiceKind>();
      const collected: HitRailServiceSummary[] = [];
      for (const sv of this.state.railServices ?? []) {
        const onMain = sv.routeIds.includes(bestRoute.id);
        const matchingShort = (sv.shortWorkings ?? []).find((sw) => sw.routeIds.includes(bestRoute.id));
        if (!onMain && !matchingShort) continue;

        const kind: RailServiceKind = sv.kind ?? 'passenger';
        const pattern = sv.pattern ?? 'stopping';
        kinds.add(kind);
        if (pattern === 'express') routeHasExpress = true;

        const path = onMain ? sv : matchingShort!;
        let totalMeters = 0;
        for (const rid of path.routeIds) {
          const r = this.routeById.get(rid);
          if (!r) continue;
          totalMeters +=
            r.lengthMeters ?? polylineLengthMeters(r.coordinates, this.planetRadiusMeters);
        }
        const colorIdx = this.railServiceColorById.get(sv.id) ?? 0;
        const colorHex = RAIL_SERVICE_PALETTE_HEX[colorIdx] ?? RAIL_SERVICE_PALETTE_HEX[0]!;
        let trainsPerDay = onMain ? sv.trainsPerDay : 0;
        for (const sw of sv.shortWorkings ?? []) {
          if (sw.routeIds.includes(bestRoute.id)) trainsPerDay += sw.trainsPerDay;
        }
        collected.push({
          id: sv.id,
          kind,
          pattern,
          colorHex,
          trainsPerDay,
          stationIds: [...path.stationIds],
          stationNames: path.stationIds.map((sid) => this.settlementById.get(sid)?.name ?? `#${sid}`),
          totalDistanceKm: Math.round((totalMeters / 1000) * 10) / 10,
        });
      }
      const rankOf = (s: HitRailServiceSummary): number =>
        s.kind === 'goods' ? 2 : s.pattern === 'express' ? 0 : 1;
      collected.sort((a, b) => rankOf(a) - rankOf(b) || a.id - b.id);
      routeServiceKinds = [...kinds].sort();
      if (collected.length > 0) railServices = collected;
    }

    const riverMeta = bestRiver ? this.riverMetaById.get(bestRiver.id) : undefined;
    const resolvedBiome = surfaceOverrideBiome ?? BIOMES[cells.biomeId[cellId]!]!;
    const rawWaterbodyId = cells.waterbodyId[cellId] ?? -1;
    const waterbodyId = resolvedBiome === 'lake' && rawWaterbodyId >= 0 ? rawWaterbodyId : undefined;
    const waterbodyKind =
      resolvedBiome === 'ocean'
        ? 'ocean'
        : resolvedBiome === 'lake'
          ? (this.waterbodyKindById.get(rawWaterbodyId) ?? 'freshwater-lake')
          : undefined;
    const isWater = resolvedBiome === 'ocean' || resolvedBiome === 'lake';
    const isDryGround = !isWater;
    const pid = resolvedBiome === 'ocean' ? 0 : cells.polityId[cellId]!;
    const provId = bestSettlement
      ? (bestSettlement.provinceId ?? cells.provinceId[cellId] ?? 0)
      : isWater
        ? 0
        : (cells.provinceId[cellId] ?? 0);
    const muniId = bestSettlement
      ? (bestSettlement.municipalityId ?? cells.municipalityId?.[cellId] ?? 0)
      : isWater
        ? 0
        : (cells.municipalityId?.[cellId] ?? 0);
    const cid = bestSettlement
      ? bestSettlement.cultureId
      : isDryGround
        ? cells.cultureId[cellId]!
        : 0;

    const cultures: Array<{ culture: Culture; share: number }> = [];
    if (bestSettlement) {
      for (const [k, v] of Object.entries(bestSettlement.cultureShares ?? {})) {
        if (v <= 0) continue;
        const c = this.cultureById.get(Number(k));
        if (c) cultures.push({ culture: c, share: v });
      }
      if (cultures.length === 0 && cid > 0) {
        const c = this.cultureById.get(cid);
        if (c) cultures.push({ culture: c, share: 1 });
      }
      cultures.sort((a, b) => b.share - a.share || a.culture.id - b.culture.id);
    } else if (isDryGround) {
      if (cells.cultureShareOffsets && cells.cultureShareOffsets.length === mesh.cellCount + 1) {
        const start = cells.cultureShareOffsets[cellId]!;
        const end = cells.cultureShareOffsets[cellId + 1]!;
        for (let k = start; k < end; k++) {
          const entryCid = cells.cultureShareIds[k]!;
          const w = cells.cultureShareWeights[k]! / 255;
          if (entryCid <= 0 || w <= 0) continue;
          const c = this.cultureById.get(entryCid);
          if (c) cultures.push({ culture: c, share: w });
        }
      }
      if (cultures.length === 0 && cid > 0) {
        const c = this.cultureById.get(cid);
        if (c) cultures.push({ culture: c, share: 1 });
      }
      cultures.sort((a, b) => b.share - a.share || a.culture.id - b.culture.id);
    }

    let substrateCulture: { culture: Culture; strength: number } | null = null;
    if (isDryGround && cells.substrateCultureId && cells.substrateStrength) {
      const subCid = cells.substrateCultureId[cellId]!;
      const subStr = cells.substrateStrength[cellId]!;
      if (subCid > 0 && subStr > 0) {
        const subC = this.cultureById.get(subCid);
        if (subC) {
          substrateCulture = { culture: subC, strength: subStr / 255 };
        }
      }
    }

    let primaryReligion: Religion | null = null;
    let secondaryReligion: { religion: Religion; share: number } | null = null;
    const religions: Array<{ religion: Religion; share: number }> = [];
    if (bestSettlement) {
      for (const [k, v] of Object.entries(bestSettlement.religionShares)) {
        if (v <= 0) continue;
        const r = this.religionById.get(Number(k));
        if (r) religions.push({ religion: r, share: v });
      }
      religions.sort((a, b) => b.share - a.share || a.religion.id - b.religion.id);
      primaryReligion = religions[0]?.religion ?? null;
      if (religions.length >= 2 && religions[1]!.share >= 0.1) {
        secondaryReligion = religions[1]!;
      }
    } else if (resolvedBiome !== 'ocean' && resolvedBiome !== 'lake') {
      if (cells.religionShareOffsets.length === mesh.cellCount + 1) {
        const start = cells.religionShareOffsets[cellId]!;
        const end = cells.religionShareOffsets[cellId + 1]!;
        for (let k = start; k < end; k++) {
          const entryRid = cells.religionShareIds[k]!;
          const w = cells.religionShareWeights[k]! / 255;
          if (entryRid <= 0 || w <= 0) continue;
          const r = this.religionById.get(entryRid);
          if (r) religions.push({ religion: r, share: w });
        }
      }
      if (religions.length === 0) {
        const rid = cells.religionId[cellId]!;
        const pRel = rid > 0 ? this.religionById.get(rid) : undefined;
        if (pRel) religions.push({ religion: pRel, share: 1 });
      }
      primaryReligion = religions[0]?.religion ?? null;
      if (religions.length >= 2 && religions[1]!.share >= 0.1) {
        secondaryReligion = religions[1]!;
      }
    }

    let bestVolcano: Volcano | null = null;
    if ((this.state.volcanoes?.length ?? 0) > 0) {
      const volcTolSq = (degTol * 1.15) ** 2;
      let bestVolcD = volcTolSq;
      for (const item of this.volcanoTree.search({
        minX: lon - degTol * 1.15,
        minY: lat - degTol * 1.15,
        maxX: lon + degTol * 1.15,
        maxY: lat + degTol * 1.15,
      })) {
        const v = item.entity;
        const d = (v.lon - lon) ** 2 + (v.lat - lat) ** 2;
        if (d <= bestVolcD) {
          bestVolcD = d;
          bestVolcano = v;
        }
      }
    }

    const rawSeismic = cells.seismicHazard?.[cellId] ?? 0;
    const rawPlateId = cells.plateId?.[cellId] ?? 0;
    const tectonicPlateName = rawPlateId > 0 ? (this.plateById.get(rawPlateId)?.name ?? null) : null;

    const languages: Array<{ language: Language; share: number }> = [];
    if (bestSettlement) {
      for (const [k, v] of Object.entries(bestSettlement.languageShares ?? {})) {
        if (v <= 0) continue;
        const l = this.languageById.get(Number(k));
        if (l) languages.push({ language: l, share: v });
      }
      languages.sort((a, b) => b.share - a.share || a.language.id - b.language.id);
    } else if (resolvedBiome !== 'ocean' && resolvedBiome !== 'lake') {
      if (cells.languageShareOffsets && cells.languageShareOffsets.length === mesh.cellCount + 1) {
        const start = cells.languageShareOffsets[cellId]!;
        const end = cells.languageShareOffsets[cellId + 1]!;
        for (let k = start; k < end; k++) {
          const entryLid = cells.languageShareIds[k]!;
          const w = cells.languageShareWeights[k]! / 255;
          if (entryLid <= 0 || w <= 0) continue;
          const l = this.languageById.get(entryLid);
          if (l) languages.push({ language: l, share: w });
        }
      }
      if (languages.length === 0 && cells.languageId) {
        const lid = cells.languageId[cellId]!;
        const pLang = lid > 0 ? this.languageById.get(lid) : undefined;
        if (pLang) languages.push({ language: pLang, share: 1 });
      }
      languages.sort((a, b) => b.share - a.share || a.language.id - b.language.id);
    }
    return {
      lon,
      lat,
      cellId,
      elevationMeters:
        surfaceOverrideBiome === 'ocean'
          ? Math.min(-50, cells.elevationMeters[cellId]!)
          : cells.elevationMeters[cellId]!,
      tempMeanC: cells.tempMeanC[cellId]!,
      precipMm: cells.precipMm[cellId]!,
      biome: resolvedBiome,
      ...(waterbodyKind ? { waterbodyKind } : {}),
      ...(waterbodyId !== undefined ? { waterbodyId } : {}),
      polity: pid > 0 ? (this.polityById.get(pid) ?? null) : null,
      province: provId > 0 ? (this.provinceById.get(provId) ?? null) : null,
      municipality: muniId > 0 ? (this.municipalityById.get(muniId) ?? null) : null,
      culture: cid > 0 ? (this.cultureById.get(cid) ?? null) : null,
      cultures,
      substrateCulture,
      religion: primaryReligion,
      secondaryReligion,
      religions,
      languages,
      settlement: bestSettlement,
      ward: hitWard,
      landmark: hitLandmark,
      building: hitBuilding,
      river: bestRiver,
      ...(riverMeta ? { riverMeta } : {}),
      route: bestRoute,
      volcano: bestVolcano,
      seismicHazard: rawSeismic,
      seismicHazardLevel: classifySeismicHazard(rawSeismic),
      tectonicPlateName,
      ...(routeServiceKinds ? { routeServiceKinds } : {}),
      ...(routeHasExpress ? { routeHasExpress } : {}),
      ...(railServices ? { railServices } : {}),
    };
  }
}

export { SpatialQueryEngine as SpatialHitTester };
