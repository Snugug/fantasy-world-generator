import { haversineMeters } from '../det-geo.js';
import type { Point2D } from '../spline.js';
import { findNearestCell } from '../voronoi-geom.js';
import { buildSafeSeaCoordinates } from './build-safe-sea-coordinates.js';
import { findSeaPath } from './find-sea-path.js';
import type { RoutesResolveRiverMouthExitResolveRiverMouthExit } from './resolve-river-mouth-exit-2.js';
import { resolveSettlementHarbor } from './resolve-settlement-harbor.js';
import { segmentStaysOcean } from './segment-stays-ocean.js';
import type { Settlement } from '@fantasy-maps/core';

/** Part of `routesResolveRiverMouthExit`: Set-up. */
export function routesResolveRiverMouthExitStep2(resolveRiverMouthExitPart: RoutesResolveRiverMouthExitResolveRiverMouthExit) {
  const {
    connectedPairs, diagMeters, existingSeaEdges, harborCache, harborIdSet, harbors, maxCrossCellRiverSnapMeters, maxMouthPortSnapMeters,
    maxRiverBankSnapMeters, mesh, meta, nextRouteId, orderedSettlements, pairKeyFor, resolveRiverMouthExit, riverThreshold, routeScratch,
    routes, state,
  } = resolveRiverMouthExitPart;
  for (const s of orderedSettlements) {
    if (harborIdSet.has(s.id)) continue;

    // Find if `s` actually sits on a major navigable ocean-draining river within ~22% of map diagonal of the sea
    let bestRiver: (typeof state.rivers)[number] | null = null;
    let bestVIdx = -1;
    let bestSnapDist = maxRiverBankSnapMeters;

    for (const rv of state.rivers) {
      if (rv.mouthWaterbodyId !== 0 || rv.coordinates.length < 6) continue;
      const vCount = rv.coordinates.length / 2;
      for (let vi = 0; vi < vCount - 1; vi++) {
        if ((rv.dischargeAtVertex[vi] ?? 0) < riverThreshold * 0.6) continue;
        const rx = rv.coordinates[vi * 2]!;
        const ry = rv.coordinates[vi * 2 + 1]!;
        const d = haversineMeters(
          s.lon,
          s.lat,
          rx,
          ry,
          meta.planetRadiusMeters,
        );
        if (d >= bestSnapDist) continue;
        if (d > maxCrossCellRiverSnapMeters && findNearestCell(mesh, rx, ry, s.cellId) !== s.cellId) {
          continue;
        }
        bestSnapDist = d;
        bestRiver = rv;
        bestVIdx = vi;
      }
    }

    if (!bestRiver || bestVIdx < 0) continue;
    const vCount = bestRiver.coordinates.length / 2;
    const mouthLon = bestRiver.coordinates[(vCount - 1) * 2]!;
    const mouthLat = bestRiver.coordinates[(vCount - 1) * 2 + 1]!;
    const riverToSeaDist = haversineMeters(s.lon, s.lat, mouthLon, mouthLat, meta.planetRadiusMeters);
    if (riverToSeaDist > diagMeters * 0.22) continue;

    const mouthExit = resolveRiverMouthExit(bestRiver, s.cellId);
    if (!mouthExit) continue;

    // Check if a coastal port sits right AT this river's mouth cell along the estuary channel
    let mouthPort: Settlement | undefined;
    let mouthPortStopIdx = vCount - 1;
    for (const h of harbors) {
      if (h.cellId !== mouthExit.mouthCell) continue;
      let closestD = Infinity;
      let closestIdx = vCount - 1;
      for (let vi = bestVIdx; vi < vCount; vi++) {
        const d = haversineMeters(
          h.lon,
          h.lat,
          bestRiver.coordinates[vi * 2]!,
          bestRiver.coordinates[vi * 2 + 1]!,
          meta.planetRadiusMeters,
        );
        if (d < closestD) {
          closestD = d;
          closestIdx = vi;
        }
      }
      if (closestD <= maxMouthPortSnapMeters && closestIdx > bestVIdx) {
        mouthPort = h;
        mouthPortStopIdx = closestIdx;
        break;
      }
    }

    if (mouthPort) {
      const rKey = pairKeyFor('river', s.id, mouthPort.id);
      if (connectedPairs.has(rKey)) continue;
      const riverCoords: number[] = [];
      for (let vi = bestVIdx; vi <= mouthPortStopIdx; vi++) {
        riverCoords.push(
          Math.fround(bestRiver.coordinates[vi * 2]!),
          Math.fround(bestRiver.coordinates[vi * 2 + 1]!),
        );
      }
      if (riverCoords.length < 4) continue;
      routes.push({
        id: nextRouteId.now++,
        medium: 'river',
        surface: null,
        cellPath: new Uint32Array([s.cellId, mouthPort.cellId]),
        coordinates: Float32Array.from(riverCoords),
        fromSettlementId: s.id,
        toSettlementId: mouthPort.id,
        traffic: { trade: 0.8, administrative: 0.3, pilgrimage: 0.2, military: 0.25 },
        pinned: false,
      });
      connectedPairs.add(rKey);
    } else {
      // Sail down the river mouth into its exact ocean cell and out to the nearest coastal harbor!
      const virtualMouthSettlement: Settlement = {
        ...s,
        cellId: mouthExit.mouthCell,
        lon: mouthExit.mouthSeaPt[0],
        lat: mouthExit.mouthSeaPt[1],
      };
      const nearestPorts = [...harbors]
        .map((h) => ({
          h,
          d: haversineMeters(mouthLon, mouthLat, h.lon, h.lat, meta.planetRadiusMeters),
        }))
        .sort((x, y) => x.d - y.d)
        .slice(0, 3);

      for (const { h, d } of nearestPorts) {
        const rKey = pairKeyFor('river', s.id, h.id);
        if (connectedPairs.has(rKey)) break;
        const dstHarbor = resolveSettlementHarbor(state, h, harborCache);
        if (!dstHarbor) continue;

        const seaLeg = findSeaPath(
          state,
          virtualMouthSettlement,
          h,
          existingSeaEdges,
          d * 3.5,
          routeScratch,
          [mouthExit.mouthOceanCell],
          dstHarbor.oceanCells,
          harborCache,
        );
        if (!seaLeg || seaLeg.oceanPath.length === 0) continue;

        const seaCoords = buildSafeSeaCoordinates(
          state,
          seaLeg.oceanPath,
          virtualMouthSettlement,
          h,
          mouthExit.mouthSeaPt,
          dstHarbor.seaPt,
          harborCache,
        );
        if (seaCoords.length < 4) continue;

        // Verify the ocean leg starts cleanly at mouthSeaPt without jumping across land
        const firstSeaPt: Point2D = [seaCoords[0]!, seaCoords[1]!];
        if (
          (firstSeaPt[0] !== mouthExit.mouthSeaPt[0] || firstSeaPt[1] !== mouthExit.mouthSeaPt[1]) &&
          !segmentStaysOcean(state, mouthExit.mouthSeaPt, firstSeaPt, mouthExit.mouthOceanCell)
        ) {
          continue;
        }

        for (let k = 0; k < seaLeg.oceanPath.length - 1; k++) {
          const u = seaLeg.oceanPath[k]!;
          const v = seaLeg.oceanPath[k + 1]!;
          existingSeaEdges.add(u < v ? `${u}:${v}` : `${v}:${u}`);
        }

        const combined: number[] = [];
        const pushPair = (lon: number, lat: number): void => {
          const fx = Math.fround(lon);
          const fy = Math.fround(lat);
          const len = combined.length;
          if (len < 2 || combined[len - 2] !== fx || combined[len - 1] !== fy) {
            combined.push(fx, fy);
          }
        };
        for (let vi = bestVIdx; vi <= mouthExit.riverEndIdx; vi++) {
          pushPair(bestRiver.coordinates[vi * 2]!, bestRiver.coordinates[vi * 2 + 1]!);
        }
        pushPair(mouthExit.mouthSeaPt[0], mouthExit.mouthSeaPt[1]);
        for (let k = 0; k < seaCoords.length; k += 2) {
          pushPair(seaCoords[k]!, seaCoords[k + 1]!);
        }
        if (combined.length < 4) continue;

        routes.push({
          id: nextRouteId.now++,
          medium: 'river',
          surface: null,
          cellPath: new Uint32Array([s.cellId, h.cellId]),
          coordinates: Float32Array.from(combined),
          fromSettlementId: s.id,
          toSettlementId: h.id,
          traffic: { trade: 0.8, administrative: 0.25, pilgrimage: 0.2, military: 0.25 },
          pinned: false,
        });
        connectedPairs.add(rKey);
        break;
      }
    }
  }
}

export type RoutesResolveRiverMouthExitStep2 = ReturnType<typeof routesResolveRiverMouthExitStep2>;
