// `SpatialQueryEngine`, `spatialQueryEngineFindClosestMatchingCell`.
import { assignRailServiceColors } from '../rail-service-colors.js';
import { groupRingsIntoPolygons } from '../world-geojson.js';
import { buildRiverMetaIndex } from './build-river-meta-index.js';
import {
  buildPolygonTree,
  type HitRiverMeta,
  type HitTestResult,
  type IndexedEntity,
  pointInPolygonRings,
} from './get-building-bboxes.js';
import { spatialQueryEngineQueryFeaturesAt } from './spatial-query-engine-query-features-at.js';
import {
  type Culture,
  degToRad,
  type Language,
  lonLatToMercatorNormalized,
  type Municipality,
  type Polity,
  type Province,
  radToDeg,
  type Religion,
  type River,
  type RiverWaterPolygon,
  type Route,
  type RuralSite,
  type RuralSiteGeometryResolver,
  type Settlement,
  type SettlementGeometryResolver,
  type TectonicPlate,
  type Volcano,
  type Waterfall,
  type WorldState,
} from '@fantasy-maps/core';
import KDBush from 'kdbush';
import RBush from 'rbush';

export class SpatialQueryEngine {
  readonly mercatorKd: KDBush;
  readonly cellNx: Float64Array;
  readonly cellNy: Float64Array;
  readonly mercatorSearchRadius: number;
  readonly hasLandmassPolygons: boolean;
  readonly landmassTree: RBush<
    IndexedEntity<ReadonlyArray<ReadonlyArray<[number, number]>>>
  >;
  readonly lakeTree: RBush<IndexedEntity<ReadonlyArray<ReadonlyArray<[number, number]>>>>;
  readonly settlementTree = new RBush<IndexedEntity<Settlement>>();
  readonly volcanoTree = new RBush<IndexedEntity<Volcano>>();
  readonly waterfallTree = new RBush<IndexedEntity<Waterfall>>();
  readonly ruralSiteTree = new RBush<IndexedEntity<RuralSite>>();
  readonly riverSegmentTree = new RBush<
    IndexedEntity<{ river: River; ax: number; ay: number; bx: number; by: number }>
  >();
  readonly riverPolygonTree = new RBush<IndexedEntity<{ river: River; poly: RiverWaterPolygon }>>();
  readonly routeSegmentTree = new RBush<
    IndexedEntity<{ route: Route; ax: number; ay: number; bx: number; by: number }>
  >();
  readonly polityById = new Map<number, Polity>();
  readonly provinceById = new Map<number, Province>();
  readonly municipalityById = new Map<number, Municipality>();
  readonly cultureById = new Map<number, Culture>();
  readonly languageById = new Map<number, Language>();
  readonly religionById = new Map<number, Religion>();
  readonly plateById = new Map<number, TectonicPlate>();
  readonly settlementById = new Map<number, Settlement>();
  readonly waterbodyKindById = new Map<number, 'ocean' | 'freshwater-lake' | 'saltwater-lake'>();
  readonly routeById = new Map<number, Route>();
  readonly railServiceColorById: Map<number, number>;
  readonly riverMetaById: Map<number, HitRiverMeta>;
  readonly planetRadiusMeters: number;

  constructor(
    readonly state: WorldState,
    readonly resolveSettlementGeometry?: SettlementGeometryResolver,
    readonly resolveRuralSiteGeometry?: RuralSiteGeometryResolver,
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

    const wfItems: Array<IndexedEntity<Waterfall>> = (state.waterfalls ?? []).map((wf) => ({
      minX: wf.lon,
      minY: wf.lat,
      maxX: wf.lon,
      maxY: wf.lat,
      entity: wf,
    }));
    this.waterfallTree.load(wfItems);

    const rsRadiusM = meta.planetRadiusMeters;
    const rsItems: Array<IndexedEntity<RuralSite>> = (state.ruralSites ?? []).map((rs) => {
      const cosLat = Math.max(0.05, Math.cos(degToRad(rs.lat)));
      const padM = Math.max(350, rs.radiusMeters * 1.45);
      const padLat = radToDeg(padM / rsRadiusM);
      const padLon = radToDeg(padM / (rsRadiusM * cosLat));
      return {
        minX: rs.lon - padLon,
        minY: rs.lat - padLat,
        maxX: rs.lon + padLon,
        maxY: rs.lat + padLat,
        entity: rs,
      };
    });
    this.ruralSiteTree.load(rsItems);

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
    const rPolyItems: Array<IndexedEntity<{ river: River; poly: RiverWaterPolygon }>> = [];
    const pushRiverSegments = (river: River, coords: Float32Array) => {
      for (let i = 0; i < coords.length - 2; i += 2) {
        const ax = coords[i]!;
        const ay = coords[i + 1]!;
        const bx = coords[i + 2]!;
        const by = coords[i + 3]!;
        rItems.push({
          minX: Math.min(ax, bx),
          minY: Math.min(ay, by),
          maxX: Math.max(ax, bx),
          maxY: Math.max(ay, by),
          entity: { river, ax, ay, bx, by },
        });
      }
    };
    for (const river of state.rivers) {
      pushRiverSegments(river, river.coordinates);
      for (const ch of river.channels ?? []) {
        pushRiverSegments(river, ch.coordinates);
      }
      for (const poly of river.waterPolygons ?? []) {
        const ring = poly.outerRing;
        if (ring.length < 6) continue;
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        for (let k = 0; k + 1 < ring.length; k += 2) {
          const x = ring[k]!;
          const y = ring[k + 1]!;
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
        rPolyItems.push({ minX, minY, maxX, maxY, entity: { river, poly } });
      }
    }
    this.riverSegmentTree.load(rItems);
    this.riverPolygonTree.load(rPolyItems);

    const rtItems: Array<
      IndexedEntity<{ route: Route; ax: number; ay: number; bx: number; by: number }>
    > = [];
    const allRoutes = state.ruralRoutes?.length ? [...state.routes, ...state.ruralRoutes] : state.routes;
    for (const route of allRoutes) {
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

    this.riverMetaById = buildRiverMetaIndex(
      state,
      radiusM,
      this.waterbodyKindById,
      this.riverSegmentTree,
      this.settlementTree,
    );
  }

  isPointInTree(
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

  findClosestMatchingCell(
    qNx: number,
    qNy: number,
    predicate: (cid: number) => boolean,
  ): number {
    return spatialQueryEngineFindClosestMatchingCell(this, qNx, qNy, predicate);
  }

  queryFeaturesAt(lon: number, lat: number, zoom: number): HitTestResult {
    return spatialQueryEngineQueryFeaturesAt(this, lon, lat, zoom);
  }
}

/** `SpatialQueryEngine.findClosestMatchingCell`. */
export function spatialQueryEngineFindClosestMatchingCell(self: SpatialQueryEngine, qNx: number, qNy: number, predicate: (cid: number) => boolean): number {
  const { mesh } = self.state;
  const near = self.mercatorKd.within(qNx, qNy, self.mercatorSearchRadius * 3.5);
  let bestId = -1;
  let bestD = Infinity;
  for (let i = 0; i < near.length; i++) {
    const cid = near[i]!;
    if (cid >= mesh.cellCount || !predicate(cid)) continue;
    const d = (self.cellNx[cid]! - qNx) ** 2 + (self.cellNy[cid]! - qNy) ** 2;
    if (d < bestD) {
      bestD = d;
      bestId = cid;
    }
  }
  if (bestId >= 0) return bestId;

  for (let cid = 0; cid < mesh.cellCount; cid++) {
    if (!predicate(cid)) continue;
    const d = (self.cellNx[cid]! - qNx) ** 2 + (self.cellNy[cid]! - qNy) ** 2;
    if (d < bestD) {
      bestD = d;
      bestId = cid;
    }
  }
  return bestId;
}
