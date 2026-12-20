// `SpatialQueryEngine`, `spatialQueryEngineFindClosestMatchingCell`.
import { assignRailServiceColors } from '../rail-service-colors.js';
import { groupRingsIntoPolygons } from '../world-geojson.js';
import { buildRiverMetaIndex } from './build-river-meta-index.js';
import {
  buildMercatorKdIndex,
  buildPointEntityItems,
  buildRiverSpatialItems,
  buildRouteSegmentItems,
  buildRuralSiteItems,
  buildSettlementItems,
} from './build-spatial-trees.js';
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
  type Language,
  type Municipality,
  type Polity,
  type Province,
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
import { StaticBBoxIndex } from './bbox-index.js';
import type { MercatorPointGrid } from './mercator-point-grid.js';

export class SpatialQueryEngine {
  readonly mercatorKd: MercatorPointGrid;
  readonly cellNx: Float64Array;
  readonly cellNy: Float64Array;
  readonly mercatorSearchRadius: number;
  readonly hasLandmassPolygons: boolean;
  readonly landmassTree: StaticBBoxIndex<
    IndexedEntity<ReadonlyArray<ReadonlyArray<[number, number]>>>
  >;
  readonly lakeTree: StaticBBoxIndex<IndexedEntity<ReadonlyArray<ReadonlyArray<[number, number]>>>>;
  readonly settlementTree = new StaticBBoxIndex<IndexedEntity<Settlement>>();
  readonly volcanoTree = new StaticBBoxIndex<IndexedEntity<Volcano>>();
  readonly waterfallTree = new StaticBBoxIndex<IndexedEntity<Waterfall>>();
  readonly ruralSiteTree = new StaticBBoxIndex<IndexedEntity<RuralSite>>();
  readonly riverSegmentTree = new StaticBBoxIndex<
    IndexedEntity<{ river: River; ax: number; ay: number; bx: number; by: number }>
  >();
  readonly riverPolygonTree = new StaticBBoxIndex<IndexedEntity<{ river: River; poly: RiverWaterPolygon }>>();
  readonly routeSegmentTree = new StaticBBoxIndex<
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

    const kd = buildMercatorKdIndex(mesh, meta);
    this.mercatorKd = kd.mercatorKd;
    this.cellNx = kd.cellNx;
    this.cellNy = kd.cellNy;
    this.mercatorSearchRadius = kd.mercatorSearchRadius;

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

    this.volcanoTree.load(buildPointEntityItems(state.volcanoes ?? []));
    this.waterfallTree.load(buildPointEntityItems(state.waterfalls ?? []));
    this.ruralSiteTree.load(buildRuralSiteItems(state.ruralSites ?? [], meta.planetRadiusMeters));
    this.settlementTree.load(buildSettlementItems(state.settlements, meta.planetRadiusMeters));

    const { segmentItems, polygonItems } = buildRiverSpatialItems(state.rivers);
    this.riverSegmentTree.load(segmentItems);
    this.riverPolygonTree.load(polygonItems);
    this.routeSegmentTree.load(buildRouteSegmentItems(state.routes, state.ruralRoutes));

    this.riverMetaById = buildRiverMetaIndex(
      state,
      meta.planetRadiusMeters,
      this.waterbodyKindById,
      this.riverSegmentTree,
      this.settlementTree,
    );
  }

  isPointInTree(
    lon: number,
    lat: number,
    tree: StaticBBoxIndex<IndexedEntity<ReadonlyArray<ReadonlyArray<[number, number]>>>>,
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
