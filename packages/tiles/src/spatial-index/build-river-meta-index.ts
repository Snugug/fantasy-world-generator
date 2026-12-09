// `haversineDistanceMeters`, `polylineLengthMeters`, `buildRiverMetaIndex`, `collectHitRailServices`.
import { RAIL_SERVICE_PALETTE_HEX } from '../rail-service-colors.js';
import {
  type HitRailServiceSummary,
  type HitRiverMeta,
  type IndexedEntity,
  pointToSegmentDistSq,
} from './get-building-bboxes.js';
import type { SpatialQueryEngine } from './spatial-query-engine.js';
import {
  degToRad,
  getRiverPeakWidthMeters,
  radToDeg,
  type RailServiceKind,
  type River,
  type Settlement,
  type WorldState,
} from '@fantasy-maps/core';
import type RBush from 'rbush';

export function haversineDistanceMeters(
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

export function polylineLengthMeters(coords: Float32Array, radiusMeters: number): number {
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

export function buildRiverMetaIndex(
  state: WorldState,
  radiusM: number,
  waterbodyKindById: ReadonlyMap<number, 'ocean' | 'freshwater-lake' | 'saltwater-lake'>,
  riverSegmentTree: RBush<
    IndexedEntity<{ river: River; ax: number; ay: number; bx: number; by: number }>
  >,
  settlementTree: RBush<IndexedEntity<Settlement>>,
): Map<number, HitRiverMeta> {
  const riverMetaById = new Map<number, HitRiverMeta>();
  const riverById = new Map<number, River>(state.rivers.map((r) => [r.id, r]));
  const tributaryCounts = new Map<number, number>();
  const corridorPadLat = radToDeg(10_000 / radiusM);
  const confluenceTolDeg = Math.max(0.08, radToDeg(25_000 / radiusM));
  const confluenceTolSq = confluenceTolDeg * confluenceTolDeg;

  for (const river of state.rivers) {
    const lenKm = polylineLengthMeters(river.coordinates, radiusM) / 1000;
    const approxWidthM = Math.round(
      getRiverPeakWidthMeters(river, { mapWidthKm: state.meta.params.mapWidthKm }),
    );

    let mouthKind: HitRiverMeta['mouthKind'] = 'ocean';
    let confluenceRiverName: string | undefined;
    if (river.mouthWaterbodyId >= 0) {
      mouthKind = waterbodyKindById.get(river.mouthWaterbodyId) ?? 'ocean';
    } else if (river.parentRiverId !== undefined && riverById.has(river.parentRiverId)) {
      const parent = riverById.get(river.parentRiverId)!;
      mouthKind = 'confluence';
      confluenceRiverName = parent.name;
      tributaryCounts.set(parent.id, (tributaryCounts.get(parent.id) ?? 0) + 1);
    } else if (river.coordinates.length >= 2) {
      const endLon = river.coordinates[river.coordinates.length - 2]!;
      const endLat = river.coordinates[river.coordinates.length - 1]!;
      let bestTarget: River | null = null;
      let bestTargetDistSq = confluenceTolSq;
      for (const item of riverSegmentTree.search({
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
      const candidates = settlementTree.search({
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

    riverMetaById.set(river.id, {
      lengthKm: Math.round(lenKm * 10) / 10,
      approxWidthM,
      mouthKind,
      ...(river.mouthKind ? { mouthForm: river.mouthKind } : {}),
      ...(confluenceRiverName ? { confluenceRiverName } : {}),
      tributaryCount: 0,
      ...(river.channels?.length ? { channelCount: river.channels.length } : {}),
      settlementIds: along.map((a) => a.id),
    });
  }

  for (const [id, count] of tributaryCounts) {
    const metaEntry = riverMetaById.get(id);
    if (metaEntry) metaEntry.tributaryCount = count;
  }

  return riverMetaById;
}

export function collectHitRailServices(
  self: SpatialQueryEngine,
  routeId: number,
): {
  routeServiceKinds: RailServiceKind[];
  routeHasExpress: boolean;
  railServices: HitRailServiceSummary[] | undefined;
} {
  const kinds = new Set<RailServiceKind>();
  let routeHasExpress = false;
  const collected: HitRailServiceSummary[] = [];
  for (const sv of self.state.railServices ?? []) {
    const onMain = sv.routeIds.includes(routeId);
    const matchingShort = (sv.shortWorkings ?? []).find((sw) => sw.routeIds.includes(routeId));
    if (!onMain && !matchingShort) continue;

    const kind: RailServiceKind = sv.kind ?? 'passenger';
    const pattern = sv.pattern ?? 'stopping';
    kinds.add(kind);
    if (pattern === 'express') routeHasExpress = true;

    const path = onMain ? sv : matchingShort!;
    let totalMeters = 0;
    for (const rid of path.routeIds) {
      const r = self.routeById.get(rid);
      if (!r) continue;
      totalMeters +=
        r.lengthMeters ?? polylineLengthMeters(r.coordinates, self.planetRadiusMeters);
    }
    const colorIdx = self.railServiceColorById.get(sv.id) ?? 0;
    const colorHex = RAIL_SERVICE_PALETTE_HEX[colorIdx] ?? RAIL_SERVICE_PALETTE_HEX[0]!;
    let trainsPerDay = onMain ? sv.trainsPerDay : 0;
    for (const sw of sv.shortWorkings ?? []) {
      if (sw.routeIds.includes(routeId)) trainsPerDay += sw.trainsPerDay;
    }
    collected.push({
      id: sv.id,
      kind,
      pattern,
      colorHex,
      trainsPerDay,
      stationIds: [...path.stationIds],
      stationNames: path.stationIds.map((sid) => self.settlementById.get(sid)?.name ?? `#${sid}`),
      totalDistanceKm: Math.round((totalMeters / 1000) * 10) / 10,
    });
  }
  const rankOf = (s: HitRailServiceSummary): number =>
    s.kind === 'goods' ? 2 : s.pattern === 'express' ? 0 : 1;
  collected.sort((a, b) => rankOf(a) - rankOf(b) || a.id - b.id);
  return {
    routeServiceKinds: [...kinds].sort(),
    routeHasExpress,
    railServices: collected.length > 0 ? collected : undefined,
  };
}
