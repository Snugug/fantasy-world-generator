import { haversineMeters } from '../det-geo.js';
import { detCos } from '../det-math.js';
import { MinHeap } from '../min-heap.js';
import { smoothSingleRoadChainCoords } from '../road-graph.js';
import type { GenerateRuralEconomyArgs } from './generate-rural-economy-args.js';
import type { RuralEconomyIsTooClose } from './is-too-close.js';
import type { RuralEconomyRoutes } from './routes.js';
import type { RuralEconomySpurPriority } from './spur-priority.js';
import type { Route, RuralSite } from '@fantasy-maps/core';

/** Part of `generateRuralEconomy`: `pushRuralRoute`. */
export function ruralEconomyPushRuralRoute(
  args: GenerateRuralEconomyArgs, routesPart: RuralEconomyRoutes, isTooClosePart: RuralEconomyIsTooClose,
  spurPriorityPart: RuralEconomySpurPriority,
) {
  const { state } = args;
  const { cells, mesh, n, ruralRoutes } = routesPart;
  const { ruralSites } = isTooClosePart;
  const {
    MAX_SPUR_HOPS, R, distArr, hopsArr, networkCoordByCell, networkSettByCell, parentArr, searchGen, seenArr, settlementByCell,
    sitesForSpurs,
  } = spurPriorityPart;
  const pushRuralRoute = (
    site: RuralSite,
    cellChainFromNetwork: number[],
    startCoord: [number, number],
    fromSettlementId: number,
    surface: 'trail' | 'unpaved-road',
  ): void => {
    let smoothPts: Array<[number, number]>;
    if (cellChainFromNetwork.length >= 2) {
      smoothPts = smoothSingleRoadChainCoords(state, cellChainFromNetwork, settlementByCell);
      if (smoothPts.length >= 2) {
        smoothPts[0] = [Math.fround(startCoord[0]), Math.fround(startCoord[1])];
        smoothPts[smoothPts.length - 1] = [Math.fround(site.lon), Math.fround(site.lat)];
      }
    } else {
      smoothPts = [
        [Math.fround(startCoord[0]), Math.fround(startCoord[1])],
        [Math.fround(site.lon), Math.fround(site.lat)],
      ];
    }
    if (smoothPts.length < 2) return;
    const flat = new Float32Array(smoothPts.length * 2);
    let lengthM = 0;
    for (let i = 0; i < smoothPts.length; i++) {
      flat[i * 2] = smoothPts[i]![0];
      flat[i * 2 + 1] = smoothPts[i]![1];
      if (i > 0) {
        lengthM += haversineMeters(
          smoothPts[i - 1]![0],
          smoothPts[i - 1]![1],
          smoothPts[i]![0],
          smoothPts[i]![1],
          R,
        );
      }
    }
    const route: Route = {
      id: 900_000 + site.id,
      medium: 'land',
      surface,
      cellPath: Uint32Array.from(cellChainFromNetwork),
      coordinates: flat,
      lengthMeters: lengthM,
      fromSettlementId,
      toSettlementId: -1,
      toRuralSiteId: site.id,
      traffic: {
        trade: surface === 'unpaved-road' ? 0.32 : 0.16,
        administrative: 0,
        pilgrimage: 0,
        military: 0,
      },
      pinned: false,
    };
    ruralRoutes.push(route);
  };
  for (const site of sitesForSpurs) {
    const startCell = site.cellId;
    if (startCell < 0 || startCell >= n) continue;

    const isCartSpur =
      site.kind === 'mine' ||
      site.kind === 'quarry' ||
      site.kind === 'smelter' ||
      site.kind === 'saltworks' ||
      site.kind === 'kiln-works' ||
      site.kind === 'brewery-winery';
    const spurSurface: 'trail' | 'unpaved-road' = isCartSpur ? 'unpaved-road' : 'trail';

    const directTarget = networkCoordByCell.get(startCell);
    if (directTarget) {
      const d = Math.hypot(directTarget[0] - site.lon, directTarget[1] - site.lat);
      if (d > 0.0004) {
        const fromId = networkSettByCell.get(startCell) ?? site.nearestSettlementId;
        pushRuralRoute(site, [startCell], directTarget, fromId, spurSurface);
      }
      continue;
    }

    // Bounded Dijkstra over dry land cells to the nearest road/settlement/trunk-spur cell
    searchGen.now++;
    const heap = new MinHeap();
    seenArr[startCell] = searchGen.now;
    distArr[startCell] = 0;
    parentArr[startCell] = -1;
    hopsArr[startCell] = 0;
    heap.push(startCell, 0);

    let goalCell = -1;
    while (heap.size > 0) {
      const dU = heap.peekKey();
      const u = heap.popId();
      if (dU > distArr[u]! + 1e-12) continue;
      if (u !== startCell && networkCoordByCell.has(u)) {
        goalCell = u;
        break;
      }
      const hU = hopsArr[u]!;
      if (hU >= MAX_SPUR_HOPS) continue;

      const uLon = mesh.cellLon[u]!;
      const uLat = mesh.cellLat[u]!;
      const uElev = cells.elevationMeters[u]!;
      const cosLat = Math.max(0.2, detCos((uLat * Math.PI) / 180));
      const sOff = mesh.cellNeighborOffsets[u]!;
      const eOff = mesh.cellNeighborOffsets[u + 1]!;
      for (let k = sOff; k < eOff; k++) {
        const v = mesh.cellNeighborIds[k]!;
        const vElev = cells.elevationMeters[v]!;
        if (vElev < 0 || cells.waterbodyId[v] !== -1) continue;
        const dx = (mesh.cellLon[v]! - uLon) * cosLat;
        const dy = mesh.cellLat[v]! - uLat;
        const stepDist = Math.hypot(dx, dy);
        const climb = Math.abs(vElev - uElev);
        const riverPen = (cells.runoffFlux[v] ?? 0) >= 14 ? 0.55 : 0;
        const stepCost = stepDist * (1 + climb / 260 + riverPen);
        const nd = dU + stepCost;

        if (seenArr[v] !== searchGen.now || nd < distArr[v]!) {
          seenArr[v] = searchGen.now;
          distArr[v] = nd;
          parentArr[v] = u;
          hopsArr[v] = hU + 1;
          heap.push(v, nd);
        }
      }
    }

    if (goalCell >= 0) {
      // Trace goalCell -> ... -> startCell (from settlement/road OUTWARD to the rural site!)
      const cellChainFromNetwork: number[] = [];
      let cur = goalCell;
      while (cur >= 0) {
        cellChainFromNetwork.push(cur);
        if (cur === startCell) break;
        cur = parentArr[cur]!;
      }
      const startCoord = networkCoordByCell.get(goalCell) ?? [mesh.cellLon[goalCell]!, mesh.cellLat[goalCell]!];
      const fromId = settlementByCell.get(goalCell)?.id ?? networkSettByCell.get(goalCell) ?? site.nearestSettlementId;
      pushRuralRoute(site, cellChainFromNetwork, startCoord, fromId, spurSurface);

      // Register spur cells so neighboring mines/smelters branch cleanly off this haulage road
      for (let i = 1; i < cellChainFromNetwork.length; i++) {
        const cid = cellChainFromNetwork[i]!;
        if (!networkCoordByCell.has(cid)) {
          networkCoordByCell.set(
            cid,
            cid === startCell ? [site.lon, site.lat] : [mesh.cellLon[cid]!, mesh.cellLat[cid]!],
          );
          networkSettByCell.set(cid, fromId);
        }
      }
    }
  }
  // Deterministic ordering by id
  ruralSites.sort((a, b2) => a.id - b2.id);
  ruralRoutes.sort((a, b2) => a.id - b2.id);
  state.ruralSites = ruralSites;
  state.ruralRoutes = ruralRoutes;
}

export type RuralEconomyPushRuralRoute = ReturnType<typeof ruralEconomyPushRuralRoute>;
