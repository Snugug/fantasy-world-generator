import { detCos } from '../det-math.js';
import type { RuralEconomyB } from './b.js';
import type { GenerateRuralEconomyArgs } from './generate-rural-economy-args.js';
import { SALT_BIOMES } from './resolve-mine-deposit.js';
import type { RuralEconomyRoutes } from './routes.js';
import { BIOMES, PIN_RURAL_LAND_USE, RURAL_LAND_USE_CODE, type RuralSite, type RuralSiteKind } from '@fantasy-maps/core';

export interface SiteCandidate {
  cellId: number;
  kind: RuralSiteKind;
  score: number;
}
/**
 * Part of `generateRuralEconomy`: `roadHopDist`, `targetSiteCount`, `occupiedCells`, `minSiteSpacingDeg`, `minSpacingSq`, `minSettClearDeg` and what goes with them.
 */
export function ruralEconomyIsTooClose(args: GenerateRuralEconomyArgs, routesPart: RuralEconomyRoutes, bPart: RuralEconomyB) {
  const { state } = args;
  const { cells, landUse, mesh, n, pinnedSites, settlements } = routesPart;
  const { b, counts, hasSeismic, hopDist, isSettlementCell, onLandRoute, rng, slopeGrade, smoothed, touchesCoast, touchesLake } = bPart;
  for (let c = 0; c < n; c++) {
    if ((cells.pinnedMask[c]! & PIN_RURAL_LAND_USE) !== 0) continue;
    const cur = landUse[c]!;
    if (cur === RURAL_LAND_USE_CODE.none || cur === RURAL_LAND_USE_CODE['mining-quarry']) continue;
    counts.fill(0);
    let nbTotal = 0;
    let same = 0;
    let best = cur;
    let bestCnt = 0;
    const sOff = mesh.cellNeighborOffsets[c]!;
    const eOff = mesh.cellNeighborOffsets[c + 1]!;
    for (let k = sOff; k < eOff; k++) {
      const nb = mesh.cellNeighborIds[k]!;
      if (cells.elevationMeters[nb]! < 0 || cells.waterbodyId[nb] !== -1) continue;
      const v = landUse[nb]!;
      nbTotal++;
      counts[v] = (counts[v] ?? 0) + 1;
      if (v === cur) same++;
      if (v !== RURAL_LAND_USE_CODE.none && counts[v]! > bestCnt) {
        bestCnt = counts[v]!;
        best = v;
      }
    }
    if (nbTotal >= 3 && same === 0 && bestCnt >= 2) {
      smoothed[c] = best;
    }
  }
  landUse.set(smoothed);
  // 2B. Multi-source BFS from ALL settlements & existing land roads (`roadHopDist`) so farms,
  // mills, orchards, kilns, breweries, and ranches stay tightly anchored along the road network
  // rather than stranded 50 km off-road in wilderness dead-ends!
  const roadHopDist = new Uint8Array(n);
  roadHopDist.fill(255);
  {
    const rQueue = new Int32Array(n);
    let rHead = 0;
    let rTail = 0;
    for (let c = 0; c < n; c++) {
      if (isSettlementCell[c] === 1 || (onLandRoute[c] === 1 && cells.elevationMeters[c]! >= 0 && cells.waterbodyId[c] === -1)) {
        roadHopDist[c] = 0;
        rQueue[rTail++] = c;
      }
    }
    while (rHead < rTail) {
      const u = rQueue[rHead++]!;
      const du = roadHopDist[u]!;
      if (du >= 8) continue;
      const sOff = mesh.cellNeighborOffsets[u]!;
      const eOff = mesh.cellNeighborOffsets[u + 1]!;
      for (let k = sOff; k < eOff; k++) {
        const nb = mesh.cellNeighborIds[k]!;
        if (roadHopDist[nb] !== 255) continue;
        if (cells.elevationMeters[nb]! < 0 || cells.waterbodyId[nb] !== -1) continue;
        roadHopDist[nb] = du + 1;
        rQueue[rTail++] = nb;
      }
    }
  }
  // 6. Deterministic countryside RuralSite placement (well-spaced across land-use belts, rivers, roads, mines)
  const targetSiteCount = Math.max(
    18,
    Math.min(340, Math.round(settlements.length * 1.85 + Math.sqrt(n) * 0.45)),
  );
  const occupiedCells = new Set<number>();
  for (const s of settlements) occupiedCells.add(s.cellId);
  for (const p of pinnedSites) occupiedCells.add(p.cellId);
  for (const v of state.volcanoes ?? []) occupiedCells.add(v.cellId);
  // Separate settlement clearance (~10-16 km, cleanly outside peri-urban aprons) from
  // site-to-site spacing so rural estates can sit realistically close to market towns without colliding!
  const minSiteSpacingDeg = Math.max(0.06, Math.min(0.65, (b.maxLon - b.minLon) / (Math.sqrt(targetSiteCount) * 2.1)));
  const minSpacingSq = minSiteSpacingDeg * minSiteSpacingDeg;
  const minSettClearDeg = Math.max(0.08, Math.min(0.15, minSiteSpacingDeg * 0.34));
  const minSettClearSq = minSettClearDeg * minSettClearDeg;
  const settlementCoords: Array<[number, number]> = settlements.map((s) => [s.lon, s.lat]);
  const placedCoords: Array<[number, number]> = pinnedSites.map((p) => [p.lon, p.lat]);
  const isTooClose = (lon: number, lat: number, mult = 1.0): boolean => {
    const cosL = Math.max(0.2, detCos((lat * Math.PI) / 180));
    for (let i = 0; i < settlementCoords.length; i++) {
      const dx = (lon - settlementCoords[i]![0]) * cosL;
      const dy = lat - settlementCoords[i]![1];
      if (dx * dx + dy * dy < minSettClearSq) return true;
    }
    const thresh = minSpacingSq * mult * mult;
    for (let i = 0; i < placedCoords.length; i++) {
      const dx = (lon - placedCoords[i]![0]) * cosL;
      const dy = lat - placedCoords[i]![1];
      if (dx * dx + dy * dy < thresh) return true;
    }
    return false;
  };
  const buckets: Record<RuralSiteKind, SiteCandidate[]> = {
    farmstead: [],
    'orchard-estate': [],
    'pastoral-ranch': [],
    mine: [],
    quarry: [],
    saltworks: [],
    'logging-camp': [],
    watermill: [],
    windmill: [],
    smelter: [],
    'kiln-works': [],
    'brewery-winery': [],
    'tannery-dyeworks': [],
  };
  for (let c = 0; c < n; c++) {
    if (occupiedCells.has(c) || isSettlementCell[c] === 1) continue;
    const lu = landUse[c]!;
    if (lu === RURAL_LAND_USE_CODE.none) continue;
    const hops = hopDist[c]!;
    if (hops < 1 || hops > 7) continue;

    const rHops = roadHopDist[c]!;
    const elev = cells.elevationMeters[c]!;
    const flux = cells.runoffFlux[c]!;
    const slope = slopeGrade[c]!;
    const biome = BIOMES[cells.biomeId[c]!]!;
    const onRoad = onLandRoute[c] === 1;
    const coast = touchesCoast[c] === 1;
    const lake = touchesLake[c] === 1;
    const seismic = hasSeismic ? cells.seismicHazard[c]! : 0;
    const jitter = rng.next() * 0.35;
    const nearRoadNetwork = rHops <= 1 && hops <= 4;
    const proxBonus = (rHops === 0 ? 0.55 : rHops === 1 ? 0.25 : 0) + (hops <= 2 ? 0.35 : hops === 3 ? 0.15 : 0);

    if (lu === RURAL_LAND_USE_CODE['mining-quarry']) {
      if ((coast || lake) && SALT_BIOMES.has(biome) && (hops <= 6 || rHops <= 2)) {
        buckets.saltworks.push({
          cellId: c,
          kind: 'saltworks',
          score: 1.2 + (onRoad ? 0.35 : 0) + proxBonus + jitter,
        });
      } else if (elev >= 640 || seismic >= 115) {
        buckets.mine.push({
          cellId: c,
          kind: 'mine',
          score:
            0.9 +
            Math.min(0.8, elev / 1800) +
            (seismic / 255) * 0.4 +
            (onRoad ? 0.3 : 0) +
            proxBonus * 0.5 +
            jitter,
        });
      } else if (rHops <= 2 && hops <= 5) {
        buckets.quarry.push({
          cellId: c,
          kind: 'quarry',
          score: 0.9 + Math.min(0.5, slope * 6) + (onRoad ? 0.45 : 0) + proxBonus + jitter,
        });
      }
      continue;
    }

    if (lu === RURAL_LAND_USE_CODE.orchard) {
      if (nearRoadNetwork) {
        buckets['orchard-estate'].push({
          cellId: c,
          kind: 'orchard-estate',
          score: 1.0 + (onRoad ? 0.35 : 0) + proxBonus + jitter,
        });
      }
      if (rHops <= 1 && hops <= 3 && (flux >= 3 || onRoad) && rng.next() < 0.34) {
        buckets['brewery-winery'].push({
          cellId: c,
          kind: 'brewery-winery',
          score: 0.95 + (onRoad ? 0.4 : 0) + proxBonus + jitter,
        });
      }
      continue;
    }

    if (lu === RURAL_LAND_USE_CODE.pasture) {
      if (rHops <= 2 && hops <= 5) {
        buckets['pastoral-ranch'].push({
          cellId: c,
          kind: 'pastoral-ranch',
          score: 0.9 + (onRoad ? 0.35 : 0) + proxBonus + jitter,
        });
      }
      if (flux >= 6 && rHops <= 1 && hops <= 3) {
        buckets['tannery-dyeworks'].push({
          cellId: c,
          kind: 'tannery-dyeworks',
          score: 1.05 + (onRoad ? 0.25 : 0) + proxBonus + jitter,
        });
      }
      continue;
    }

    if (lu === RURAL_LAND_USE_CODE.forestry) {
      if ((rHops <= 2 || flux >= 6) && hops <= 5) {
        buckets['logging-camp'].push({
          cellId: c,
          kind: 'logging-camp',
          score: 0.85 + (flux >= 6 ? 0.35 : 0) + (onRoad ? 0.35 : 0) + proxBonus + jitter,
        });
      }
      // Countryside kilns stay near settlements & roads; smelters are seeded strictly adjacent to placed mines below
      if (rHops <= 1 && hops <= 3 && onRoad) {
        buckets['kiln-works'].push({
          cellId: c,
          kind: 'kiln-works',
          score: 0.85 + (flux >= 4 ? 0.25 : 0) + proxBonus + jitter,
        });
      }
      continue;
    }

    // Arable cells (strips, paddy, terrace, irrigated): farmsteads and mills stay tightly coupled to
    // settlements and established roads (roadHopDist <= 1) so granges are never stranded 50 km off-road!
    if (nearRoadNetwork) {
      buckets.farmstead.push({
        cellId: c,
        kind: 'farmstead',
        score: 1.0 + (onRoad ? 0.4 : 0) + (flux >= 5 ? 0.25 : 0) + proxBonus + jitter,
      });
    }
    if (flux >= 6 && nearRoadNetwork) {
      buckets.watermill.push({
        cellId: c,
        kind: 'watermill',
        score: 1.1 + Math.min(0.4, flux / 40) + (onRoad ? 0.3 : 0) + proxBonus + jitter,
      });
    } else if (
      flux < 4 &&
      slope < 0.03 &&
      nearRoadNetwork &&
      (coast ||
        biome === 'temperate-grassland' ||
        biome === 'mediterranean-scrub' ||
        biome === 'temperate-deciduous-forest')
    ) {
      buckets.windmill.push({
        cellId: c,
        kind: 'windmill',
        score: 0.95 + (coast ? 0.3 : 0) + (onRoad ? 0.25 : 0) + proxBonus + jitter,
      });
    }
    if (rHops <= 1 && hops <= 3 && onRoad && rng.next() < 0.28) {
      buckets['brewery-winery'].push({ cellId: c, kind: 'brewery-winery', score: 0.85 + proxBonus + jitter });
    }
    if (rHops <= 1 && hops <= 3 && flux >= 6 && rng.next() < 0.24) {
      buckets['tannery-dyeworks'].push({ cellId: c, kind: 'tannery-dyeworks', score: 0.88 + proxBonus + jitter });
    }
    if (rHops <= 1 && hops <= 3 && onRoad && rng.next() < 0.22) {
      buckets['kiln-works'].push({ cellId: c, kind: 'kiln-works', score: 0.82 + proxBonus + jitter });
    }
  }
  // Quota allocation across categories so every world gets a balanced, recognizable countryside
  const quotas: Array<[RuralSiteKind, number]> = [
    ['mine', Math.max(3, Math.round(targetSiteCount * 0.10))],
    ['quarry', Math.max(2, Math.round(targetSiteCount * 0.06))],
    ['saltworks', Math.max(1, Math.round(targetSiteCount * 0.05))],
    ['watermill', Math.max(3, Math.round(targetSiteCount * 0.10))],
    ['windmill', Math.max(2, Math.round(targetSiteCount * 0.06))],
    ['smelter', Math.max(2, Math.round(targetSiteCount * 0.06))],
    ['kiln-works', Math.max(2, Math.round(targetSiteCount * 0.06))],
    ['tannery-dyeworks', Math.max(2, Math.round(targetSiteCount * 0.05))],
    ['brewery-winery', Math.max(2, Math.round(targetSiteCount * 0.06))],
    ['orchard-estate', Math.max(3, Math.round(targetSiteCount * 0.11))],
    ['pastoral-ranch', Math.max(3, Math.round(targetSiteCount * 0.10))],
    ['logging-camp', Math.max(2, Math.round(targetSiteCount * 0.07))],
    ['farmstead', Math.max(4, Math.round(targetSiteCount * 0.14))],
  ];
  const ruralSites: RuralSite[] = [...pinnedSites];
  return { buckets, isTooClose, occupiedCells, placedCoords, quotas, ruralSites };
}

export type RuralEconomyIsTooClose = ReturnType<typeof ruralEconomyIsTooClose>;
