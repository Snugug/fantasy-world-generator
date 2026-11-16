/// <reference path="./vendor-types.d.ts" />
import KDBush from 'kdbush';
import RBush from 'rbush';
import {
  BIOMES,
  lonLatToMercatorNormalized,
  type Biome,
  type Polity,
  type River,
  type Route,
  type Settlement,
  type WorldState,
} from '@fantasy-maps/core';
import { groupRingsIntoPolygons } from './world-geojson.js';

export interface HitTestResult {
  lon: number;
  lat: number;
  cellId: number;
  elevationMeters: number;
  tempMeanC: number;
  precipMm: number;
  biome: Biome;
  polity: Polity | null;
  settlement: Settlement | null;
  river: River | null;
  route: Route | null;
}

interface IndexedEntity<T> {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  entity: T;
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
  private readonly riverSegmentTree = new RBush<
    IndexedEntity<{ river: River; ax: number; ay: number; bx: number; by: number }>
  >();
  private readonly routeSegmentTree = new RBush<
    IndexedEntity<{ route: Route; ax: number; ay: number; bx: number; by: number }>
  >();
  private readonly polityById = new Map<number, Polity>();

  constructor(private readonly state: WorldState) {
    const { mesh, meta } = state;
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

    const sItems: Array<IndexedEntity<Settlement>> = state.settlements.map((s) => {
      let minX = s.lon;
      let minY = s.lat;
      let maxX = s.lon;
      let maxY = s.lat;
      for (const [x, y] of s.boundaryPolygon) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
      return {
        minX: minX - 0.05,
        minY: minY - 0.05,
        maxX: maxX + 0.05,
        maxY: maxY + 0.05,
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
        polity: null,
        settlement: null,
        river: null,
        route: null,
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

    // Settlement hit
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

    const resolvedBiome = surfaceOverrideBiome ?? BIOMES[cells.biomeId[cellId]!]!;
    const pid = resolvedBiome === 'ocean' ? 0 : cells.polityId[cellId]!;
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
      polity: pid > 0 ? (this.polityById.get(pid) ?? null) : null,
      settlement: bestSettlement,
      river: bestRiver,
      route: bestRoute,
    };
  }
}

export { SpatialQueryEngine as SpatialHitTester };
