import type { IndexedEntity } from './get-building-bboxes.js';
import {
  degToRad,
  lonLatToMercatorNormalized,
  radToDeg,
  type River,
  type RiverWaterPolygon,
  type Route,
  type RuralSite,
  type Settlement,
  type WorldState,
} from '@fantasy-maps/core';
import KDBush from 'kdbush';

export function buildMercatorKdIndex(
  mesh: WorldState['mesh'],
  meta: WorldState['meta'],
): { mercatorKd: KDBush; cellNx: Float64Array; cellNy: Float64Array; mercatorSearchRadius: number } {
  const cellCount = mesh.cellCount;
  const cellNx = new Float64Array(cellCount);
  const cellNy = new Float64Array(cellCount);
  const mercatorKd = new KDBush(Math.max(1, cellCount));
  for (let c = 0; c < cellCount; c++) {
    const [nx, ny] = lonLatToMercatorNormalized(mesh.cellLon[c]!, mesh.cellLat[c]!);
    cellNx[c] = nx;
    cellNy[c] = ny;
    mercatorKd.add(nx, ny);
  }
  if (cellCount === 0) {
    mercatorKd.add(0.5, 0.5);
  }
  mercatorKd.finish();

  const [nxMin, nyNorth] = lonLatToMercatorNormalized(meta.bounds.minLon, meta.bounds.maxLat);
  const [nxMax, nySouth] = lonLatToMercatorNormalized(meta.bounds.maxLon, meta.bounds.minLat);
  const mercSpan = Math.max(Math.abs(nxMax - nxMin), Math.abs(nySouth - nyNorth));
  const mercatorSearchRadius = Math.max(
    1e-3,
    (mercSpan / Math.sqrt(Math.max(1, cellCount))) * 2.8,
  );
  return { mercatorKd, cellNx, cellNy, mercatorSearchRadius };
}

export function buildPointEntityItems<T extends { lon: number; lat: number }>(
  entities: ReadonlyArray<T>,
): Array<IndexedEntity<T>> {
  return entities.map((entity) => ({
    minX: entity.lon,
    minY: entity.lat,
    maxX: entity.lon,
    maxY: entity.lat,
    entity,
  }));
}

export function buildRuralSiteItems(
  ruralSites: ReadonlyArray<RuralSite>,
  radiusM: number,
): Array<IndexedEntity<RuralSite>> {
  return ruralSites.map((rs) => {
    const cosLat = Math.max(0.05, Math.cos(degToRad(rs.lat)));
    const padM = Math.max(350, rs.radiusMeters * 1.45);
    const padLat = radToDeg(padM / radiusM);
    const padLon = radToDeg(padM / (radiusM * cosLat));
    return {
      minX: rs.lon - padLon,
      minY: rs.lat - padLat,
      maxX: rs.lon + padLon,
      maxY: rs.lat + padLat,
      entity: rs,
    };
  });
}

export function buildSettlementItems(
  settlements: ReadonlyArray<Settlement>,
  radiusM: number,
): Array<IndexedEntity<Settlement>> {
  return settlements.map((s) => {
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
}

function pushRiverSegments(
  rItems: Array<IndexedEntity<{ river: River; ax: number; ay: number; bx: number; by: number }>>,
  river: River,
  coords: Float32Array,
): void {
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
}

export function buildRiverSpatialItems(rivers: ReadonlyArray<River>): {
  segmentItems: Array<IndexedEntity<{ river: River; ax: number; ay: number; bx: number; by: number }>>;
  polygonItems: Array<IndexedEntity<{ river: River; poly: RiverWaterPolygon }>>;
} {
  const segmentItems: Array<
    IndexedEntity<{ river: River; ax: number; ay: number; bx: number; by: number }>
  > = [];
  const polygonItems: Array<IndexedEntity<{ river: River; poly: RiverWaterPolygon }>> = [];
  for (const river of rivers) {
    pushRiverSegments(segmentItems, river, river.coordinates);
    for (const ch of river.channels ?? []) {
      pushRiverSegments(segmentItems, river, ch.coordinates);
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
      polygonItems.push({ minX, minY, maxX, maxY, entity: { river, poly } });
    }
  }
  return { segmentItems, polygonItems };
}

export function buildRouteSegmentItems(
  routes: ReadonlyArray<Route>,
  ruralRoutes?: ReadonlyArray<Route>,
): Array<IndexedEntity<{ route: Route; ax: number; ay: number; bx: number; by: number }>> {
  const rtItems: Array<
    IndexedEntity<{ route: Route; ax: number; ay: number; bx: number; by: number }>
  > = [];
  const allRoutes = ruralRoutes?.length ? [...routes, ...ruralRoutes] : routes;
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
  return rtItems;
}
