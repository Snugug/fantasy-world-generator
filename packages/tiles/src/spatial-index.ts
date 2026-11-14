/// <reference path="./vendor-types.d.ts" />
import RBush from 'rbush';
import {
  BIOMES,
  type Biome,
  type Polity,
  type River,
  type Route,
  type Settlement,
  type WorldState,
} from '@fantasy-maps/core';
import { getCellKdIndex } from './terrain-tile.js';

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

export class SpatialQueryEngine {
  private readonly settlementTree = new RBush<IndexedEntity<Settlement>>();
  private readonly riverSegmentTree = new RBush<
    IndexedEntity<{ river: River; ax: number; ay: number; bx: number; by: number }>
  >();
  private readonly routeSegmentTree = new RBush<
    IndexedEntity<{ route: Route; ax: number; ay: number; bx: number; by: number }>
  >();
  private readonly polityById = new Map<number, Polity>();
  private readonly cellSearchRadius: number;

  constructor(private readonly state: WorldState) {
    const span = Math.max(
      state.meta.bounds.maxLon - state.meta.bounds.minLon,
      state.meta.bounds.maxLat - state.meta.bounds.minLat,
    );
    this.cellSearchRadius = Math.max(
      1.5,
      (span / Math.sqrt(Math.max(1, state.mesh.cellCount))) * 2.6,
    );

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

  queryFeaturesAt(lon: number, lat: number, zoom: number): HitTestResult {
    const { mesh, cells } = this.state;
    const kd = getCellKdIndex(this.state);
    const degTol = Math.max(0.015, 2.5 / 2 ** Math.min(12, Math.max(2, zoom)));

    // Nearest Voronoi cell
    let cellId = 0;
    const nearCells = kd.within(lon, lat, this.cellSearchRadius);
    let bestD = Infinity;
    if (nearCells.length > 0) {
      for (let i = 0; i < nearCells.length; i++) {
        const cid = nearCells[i]!;
        const d = (mesh.cellLon[cid]! - lon) ** 2 + (mesh.cellLat[cid]! - lat) ** 2;
        if (d < bestD) {
          bestD = d;
          cellId = cid;
        }
      }
    } else {
      for (let cid = 0; cid < mesh.cellCount; cid++) {
        const d = (mesh.cellLon[cid]! - lon) ** 2 + (mesh.cellLat[cid]! - lat) ** 2;
        if (d < bestD) {
          bestD = d;
          cellId = cid;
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

    const pid = cells.polityId[cellId]!;
    return {
      lon,
      lat,
      cellId,
      elevationMeters: cells.elevationMeters[cellId]!,
      tempMeanC: cells.tempMeanC[cellId]!,
      precipMm: cells.precipMm[cellId]!,
      biome: BIOMES[cells.biomeId[cellId]!]!,
      polity: pid > 0 ? (this.polityById.get(pid) ?? null) : null,
      settlement: bestSettlement,
      river: bestRiver,
      route: bestRoute,
    };
  }
}

export { SpatialQueryEngine as SpatialHitTester };
