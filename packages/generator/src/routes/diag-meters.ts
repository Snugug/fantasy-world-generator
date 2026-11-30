import { haversineMeters } from '../det-geo.js';
import type { RoutesEmitSeaRoute } from './emit-sea-route.js';
import { findSeaPath, shortestLandNetworkDistance } from './find-sea-path.js';
import type { GenerateRoutesArgs } from './generate-routes-args.js';
import type { Settlement } from '@fantasy-maps/core';

/** Part of `generateRoutes`: `diagMeters`. */
export function routesDiagMeters(args: GenerateRoutesArgs, emitSeaRoutePart: RoutesEmitSeaRoute) {
  const { state } = args;
  const {
    connectedPairs, emitSeaRoute, existingSeaEdges, harborCache, harbors, harborsByBasin, mesh, meta, pairKeyFor, routeScratch,
    seaNetworkAdj,
  } = emitSeaRoutePart;
  // 2B-ii. Inter-Continental & Cross-Sea Maritime Trade Corridors:
  // Step 2A (MST) connects two continents with only a single bridge, and Step 2B's top-4 nearest
  // harbors are typically all on the same continent — starving trans-oceanic trade on multi-continent
  // and wide planetary (e.g. 12,000 km) maps. Connect major facing ports across separate landmasses
  // so sea trade forms realistic multi-corridor inter-continental networks!
  if (harbors.length >= 2) {
    // Partition dry-land cells into connected landmass IDs so we identify cross-ocean continent pairs
    const cellLandComp = new Int32Array(mesh.cellCount).fill(-1);
    let nextLandComp = 0;
    for (let c = 0; c < mesh.cellCount; c++) {
      if (cellLandComp[c] !== -1 || state.cells.elevationMeters[c]! < 0 || state.cells.waterbodyId[c] !== -1) continue;
      const cid = nextLandComp++;
      cellLandComp[c] = cid;
      const lq = [c];
      for (let qi = 0; qi < lq.length; qi++) {
        const u = lq[qi]!;
        const s = mesh.cellNeighborOffsets[u]!;
        const e = mesh.cellNeighborOffsets[u + 1]!;
        for (let k = s; k < e; k++) {
          const nb = mesh.cellNeighborIds[k]!;
          if (cellLandComp[nb] === -1 && state.cells.elevationMeters[nb]! >= 0 && state.cells.waterbodyId[nb] === -1) {
            cellLandComp[nb] = cid;
            lq.push(nb);
          }
        }
      }
    }
    const tierWeight = (s: Settlement): number =>
      s.administrativeTier === 'capital'
        ? 4
        : s.administrativeTier === 'provincial'
          ? 3
          : s.administrativeTier === 'municipal'
            ? 2
            : 1;
    const mapScaleKm = Math.max(800, meta.params.mapWidthKm || 3200);
    const scaleBoost = mapScaleKm >= 8000 ? 1.65 : mapScaleKm >= 5000 ? 1.3 : 1.0;

    for (const [, basinHarbors] of harborsByBasin.entries()) {
      const byLandmass = new Map<number, Settlement[]>();
      for (const h of basinHarbors) {
        const lid = cellLandComp[h.cellId] ?? -1;
        if (lid < 0) continue;
        const list = byLandmass.get(lid) ?? [];
        list.push(h);
        byLandmass.set(lid, list);
      }
      if (byLandmass.size < 2) continue;

      const landmasses = [...byLandmass.entries()]
        .map(([lid, list]) => ({
          lid,
          ports: [...list].sort((a, b) => tierWeight(b) - tierWeight(a) || b.population - a.population),
        }))
        .sort((a, b) => b.ports.length - a.ports.length)
        .slice(0, 8);

      for (let i = 0; i < landmasses.length; i++) {
        for (let j = i + 1; j < landmasses.length; j++) {
          const lmA = landmasses[i]!;
          const lmB = landmasses[j]!;
          // Skip tiny islet-to-islet pairs (already connected by Step 2A MST)
          if (lmA.ports.length < 2 && lmB.ports.length < 2) continue;
          const minPorts = Math.min(lmA.ports.length, lmB.ports.length);
          const isMajorPair = lmA.ports.length >= 3 && lmB.ports.length >= 3;
          const targetCrossings = isMajorPair
            ? Math.min(8, Math.max(3, Math.round(Math.min(5, Math.ceil(minPorts * 0.65)) * scaleBoost)))
            : Math.min(3, Math.max(1, Math.round(Math.min(2, minPorts) * (scaleBoost > 1.2 ? 1.4 : 1))));

          // Candidate cross-landmass pairs favoring prominent ports at reasonable ocean distance
          const topA = lmA.ports.slice(0, Math.min(lmA.ports.length, 8));
          const topB = lmB.ports.slice(0, Math.min(lmB.ports.length, 8));
          const pairCands: Array<{ a: Settlement; b: Settlement; dist: number; score: number }> = [];
          for (const a of topA) {
            for (const b of topB) {
              const dist = haversineMeters(a.lon, a.lat, b.lon, b.lat, meta.planetRadiusMeters);
              const prominence = (tierWeight(a) + tierWeight(b)) * 0.5 + Math.log10(Math.max(100, a.population + b.population)) * 0.18;
              pairCands.push({ a, b, dist, score: prominence / Math.pow(Math.max(50_000, dist), 0.55) });
            }
          }
          pairCands.sort((x, y) => y.score - x.score);

          // Count existing direct crossings between these two landmasses
          const usedA = new Set<number>();
          const usedB = new Set<number>();
          let existingCrossings = 0;
          for (const a of lmA.ports) {
            for (const b of lmB.ports) {
              if (connectedPairs.has(pairKeyFor('sea', a.id, b.id))) {
                existingCrossings++;
                usedA.add(a.id);
                usedB.add(b.id);
              }
            }
          }
          if (existingCrossings >= targetCrossings) continue;

          const minPortSpacingM = Math.max(120_000, (mapScaleKm * 1000) * 0.075);
          const isWellSpaced = (cand: Settlement, usedIds: Set<number>, pool: Settlement[]): boolean => {
            for (const uid of usedIds) {
              if (uid === cand.id) return false;
              const other = pool.find((p) => p.id === uid);
              if (other && haversineMeters(cand.lon, cand.lat, other.lon, other.lat, meta.planetRadiusMeters) < minPortSpacingM) {
                return false;
              }
            }
            return true;
          };

          // Pass 1: geographically spread distinct departure & arrival hubs; Pass 2: fill remaining budget
          let pathAttempts = 0;
          const maxPathAttempts = targetCrossings * 3 + 4;
          for (const requireSpread of [true, false]) {
            for (const { a, b, dist: candDist } of pairCands) {
              if (existingCrossings >= targetCrossings || pathAttempts >= maxPathAttempts) break;
              const seaKey = pairKeyFor('sea', a.id, b.id);
              if (connectedPairs.has(seaKey)) continue;
              if (requireSpread && (!isWellSpaced(a, usedA, lmA.ports) || !isWellSpaced(b, usedB, lmB.ports))) {
                continue;
              }
              const degA = (seaNetworkAdj.get(a.id) ?? []).length;
              const degB = (seaNetworkAdj.get(b.id) ?? []).length;
              const capA = a.administrativeTier === 'capital' ? 6 : a.administrativeTier === 'provincial' ? 5 : 4;
              const capB = b.administrativeTier === 'capital' ? 6 : b.administrativeTier === 'provincial' ? 5 : 4;
              if (degA >= capA || degB >= capB) continue;

              // Cheap graph pre-filter BEFORE running ocean A* (since seaResult.lengthMeters >= candDist).
              // On wide planetary oceans (8,000-12,000 km), a 1,000 km coastal detour adds only ~15%
              // to a 6,000 km crossing, so use a tighter detour factor so major ports still run direct lanes!
              const detourFactor = mapScaleKm >= 8000 ? 1.08 : mapScaleKm >= 5000 ? 1.16 : 1.26;
              const existingSeaDistPre = shortestLandNetworkDistance(seaNetworkAdj, a.id, b.id);
              if (existingSeaDistPre <= candDist * detourFactor) continue;

              pathAttempts++;
              const seaResult = findSeaPath(
                state,
                a,
                b,
                existingSeaEdges,
                candDist * 3.8,
                routeScratch,
                undefined,
                undefined,
                harborCache,
              );
              if (!seaResult || seaResult.oceanPath.length === 0) continue;

              if (existingSeaDistPre <= seaResult.lengthMeters * detourFactor) continue;

              emitSeaRoute(a, b, seaResult);
              usedA.add(a.id);
              usedB.add(b.id);
              existingCrossings++;
            }
          }
        }
      }
    }
  }
  // 2C. Navigable Major-River Estuary Shipping (`'river'`): connect inland cities sitting up a major
  // ocean-draining river directly down the river channel into the coastal/ocean maritime network!
  const diagMeters = haversineMeters(
    meta.bounds.minLon,
    meta.bounds.minLat,
    meta.bounds.maxLon,
    meta.bounds.maxLat,
    meta.planetRadiusMeters,
  );
  return { diagMeters };
}

export type RoutesDiagMeters = ReturnType<typeof routesDiagMeters>;
