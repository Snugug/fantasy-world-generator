import {
  BIOMES,
  createPrng,
  deriveSeed,
  haversineMeters,
  PIN_POLITY,
  type AdministrativeTier,
  type Polity,
  type PolityRegime,
  type Settlement,
  type WorldState,
} from '@fantasy-maps/core';
import { MinHeap } from './min-heap.js';
import { findNearestCell, getSharedVoronoiEdge } from './voronoi-geom.js';

const PREFIXES = [
  'Val',
  'grim',
  'Silver',
  'High',
  'Storm',
  'Oak',
  'Deep',
  'Sun',
  'Frost',
  'Iron',
  'raven',
  'Black',
  'Gold',
  'Mist',
  'Red',
  'White',
];
const ROOTS = [
  'water',
  'gate',
  'haven',
  'keep',
  'ford',
  'spire',
  'reach',
  'port',
  'watch',
  'dale',
  'crest',
  'hold',
  'bridge',
  'march',
  'fall',
];
const REALM_SUFFIX = ['ia', 'land', 'gard', 'mark', 'dor', 'vale', 'reach', 'heim'];
const PALETTE = [
  '#c94a4a',
  '#3b7ea1',
  '#4c9a65',
  '#c88a32',
  '#7e57c2',
  '#b85d8e',
  '#2f9e95',
  '#8d6e63',
  '#5c6bc0',
  '#9ccc65',
];
const REGIMES: readonly PolityRegime[] = [
  'monarchy',
  'republic',
  'oligarchy',
  'theocracy',
  'magocracy',
  'stratocracy',
  'confederation',
];

function countAdjacentOceanCells(state: WorldState, c: number): number {
  const { mesh, cells } = state;
  if (cells.elevationMeters[c]! < 0 || cells.waterbodyId[c]! >= 0) return 0;
  let count = 0;
  const s = mesh.cellNeighborOffsets[c]!;
  const e = mesh.cellNeighborOffsets[c + 1]!;
  for (let i = s; i < e; i++) {
    if (cells.waterbodyId[mesh.cellNeighborIds[i]!] === 0) count++;
  }
  return count;
}

function isCoastalLandCell(state: WorldState, c: number): boolean {
  return countAdjacentOceanCells(state, c) > 0;
}

function pointInRing(lon: number, lat: number, ring: ReadonlyArray<[number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i]![0];
    const yi = ring[i]![1];
    const xj = ring[j]![0];
    const yj = ring[j]![1];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function isOnRenderedDryLand(state: WorldState, lon: number, lat: number): boolean {
  if (state.landmassPolygons.length === 0) return true;
  let parity = 0;
  for (const ring of state.landmassPolygons) {
    if (pointInRing(lon, lat, ring)) parity ^= 1;
  }
  if (parity !== 1) return false;
  for (const wb of state.waterbodies) {
    if (wb.kind === 'ocean') continue;
    let lakeParity = 0;
    for (const ring of wb.polygonRings) {
      if (pointInRing(lon, lat, ring)) lakeParity ^= 1;
    }
    if (lakeParity === 1) return false;
  }
  return true;
}

function resolveSettlementAnchor(
  state: WorldState,
  c: number,
  riverMouthByCell: ReadonlyMap<number, [number, number]>,
): [number, number] {
  const { mesh, cells } = state;
  const cx = mesh.cellLon[c]!;
  const cy = mesh.cellLat[c]!;
  if (!isCoastalLandCell(state, c)) {
    return [cx, cy];
  }

  // 1. If an ocean-draining river mouths through cell `c`, snap right onto the estuary waterfront!
  const mouth = riverMouthByCell.get(c);
  if (mouth) {
    for (const alpha of [0.84, 0.74, 0.64, 0.52, 0.40, 0.28]) {
      const lx = Math.fround(cx + (mouth[0] - cx) * alpha);
      const ly = Math.fround(cy + (mouth[1] - cy) * alpha);
      if (findNearestCell(mesh, lx, ly, c) === c && isOnRenderedDryLand(state, lx, ly)) {
        return [lx, ly];
      }
    }
  }

  // 2. FMG-style haven/shoreline snap: pick the best sheltered coastal edge & snap onto the waterfront
  const s = mesh.cellNeighborOffsets[c]!;
  const e = mesh.cellNeighborOffsets[c + 1]!;
  let bestTarget: [number, number] | null = null;
  let bestHavenScore = -Infinity;

  for (let i = s; i < e; i++) {
    const nb = mesh.cellNeighborIds[i]!;
    if (cells.waterbodyId[nb] !== 0) continue;
    const edge = getSharedVoronoiEdge(mesh, c, nb);
    if (!edge) continue;
    const edgeSpan = Math.hypot(edge.v1[0] - edge.v0[0], edge.v1[1] - edge.v0[1]);
    // Prefer shallower sheltered shelf havens with generous waterfront span
    const depthScore = cells.elevationMeters[nb]! > -450 ? 1.35 : 1.0;
    const score = edgeSpan * depthScore;
    if (score > bestHavenScore) {
      bestHavenScore = score;
      bestTarget = [edge.midpoint[0], edge.midpoint[1]];
    }
  }

  if (bestTarget) {
    // Refine toward the exact rendered coastline vertex near `bestTarget` if available
    let shoreTarget = bestTarget;
    let bestD2 = Math.hypot(bestTarget[0] - cx, bestTarget[1] - cy) ** 2 * 0.65;
    for (const ring of state.landmassPolygons) {
      for (let i = 0; i < ring.length; i++) {
        const pt = ring[i]!;
        const dx = pt[0] - bestTarget[0];
        const dy = pt[1] - bestTarget[1];
        const d2 = dx * dx + dy * dy;
        if (d2 < bestD2) {
          bestD2 = d2;
          shoreTarget = pt;
        }
      }
    }

    for (const alpha of [0.84, 0.74, 0.64, 0.52, 0.40, 0.28]) {
      const lx = Math.fround(cx + (shoreTarget[0] - cx) * alpha);
      const ly = Math.fround(cy + (shoreTarget[1] - cy) * alpha);
      if (findNearestCell(mesh, lx, ly, c) === c && isOnRenderedDryLand(state, lx, ly)) {
        return [lx, ly];
      }
    }
  }

  return [cx, cy];
}

export function scoreCellHabitability(state: WorldState, c: number): number {
  const { cells } = state;
  const elev = cells.elevationMeters[c]!;
  if (elev < 0 || cells.waterbodyId[c]! >= 0) return 0;

  const biome = BIOMES[cells.biomeId[c]!]!;
  if (biome === 'ice' || biome === 'alpine') return 0.02;

  const tempScore = Math.max(0.05, 1 - Math.abs(cells.tempMeanC[c]! - 14) / 22);
  const rainScore = Math.max(0.1, Math.min(1.2, cells.precipMm[c]! / 900));
  const elevScore = elev < 600 ? 1.0 : Math.max(0.15, 1 - (elev - 600) / 2400);
  const riverBonus = Math.min(0.85, cells.runoffFlux[c]! / 28);

  const oceanNeighbors = countAdjacentOceanCells(state, c);
  // Sheltered bays/coves (1..2 ocean neighbors = FMG haven) and river-mouth estuaries attract major ports!
  const harborBonus =
    oceanNeighbors === 1 || oceanNeighbors === 2
      ? 0.82
      : oceanNeighbors >= 3
        ? 0.60
        : 0;
  const estuaryBonus = oceanNeighbors > 0 && cells.runoffFlux[c]! >= 9 ? 0.46 : 0;

  return tempScore * rainScore * elevScore + riverBonus + harborBonus + estuaryBonus;
}

function terrainExpansionMultiplier(
  state: WorldState,
  fromCell: number,
  toCell: number,
  majorRiverFlux: number,
): number {
  const { cells } = state;
  const elevTo = cells.elevationMeters[toCell]!;
  const widTo = cells.waterbodyId[toCell]!;

  // Allow crossing shallow coastal shelf straits or lakes at high maritime frontier cost
  if (widTo === 0) {
    return elevTo > -650 ? 4.4 : 11.0;
  }
  if (widTo >= 1) {
    return 3.8;
  }

  const elevFrom = Math.max(0, cells.elevationMeters[fromCell]!);
  const climb = Math.abs(elevTo - elevFrom);

  // Lowland plains & rolling countryside are cheap; high mountain crests (> 1300m) form strong 3.5x..8x natural frontiers
  let elevFactor: number;
  if (elevTo <= 550) {
    elevFactor = 0.85 + climb / 900;
  } else if (elevTo <= 1300) {
    elevFactor = 1.15 + (elevTo - 550) / 650 + climb / 750;
  } else {
    elevFactor = Math.min(8.0, 3.6 + (elevTo - 1300) / 360 + climb / 500);
  }

  // Biome traversability
  const biome = BIOMES[cells.biomeId[toCell]!]!;
  let biomeFactor = 1.0;
  if (
    biome === 'temperate-grassland' ||
    biome === 'temperate-deciduous-forest' ||
    biome === 'mediterranean-scrub' ||
    biome === 'savanna'
  ) {
    biomeFactor = 0.9;
  } else if (biome === 'desert' || biome === 'tundra' || biome === 'wetland') {
    biomeFactor = 1.75;
  } else if (biome === 'ice' || biome === 'alpine') {
    biomeFactor = 3.2;
  }

  // Major river crossing acts as a natural political border (3.4x..5.5x step cost)
  const fluxTo = cells.runoffFlux[toCell]!;
  const riverFactor =
    fluxTo > majorRiverFlux
      ? Math.min(5.5, 3.2 + (fluxTo - majorRiverFlux) / (majorRiverFlux * 2))
      : 1.0;

  return elevFactor * biomeFactor * riverFactor;
}

export function generateSettlementsAndPolities(state: WorldState): void {
  const { meta, mesh, cells } = state;
  const rng = createPrng(deriveSeed(meta.worldSeed, 'stage:polities'));
  const n = mesh.cellCount;

  const scores = new Float32Array(n);
  const candidates: number[] = [];
  for (let c = 0; c < n; c++) {
    scores[c] = scoreCellHabitability(state, c);
    if (scores[c]! > 0.12) candidates.push(c);
  }
  candidates.sort((a, b) => scores[b]! - scores[a]!);

  const diagMeters = haversineMeters(
    meta.bounds.minLon,
    meta.bounds.minLat,
    meta.bounds.maxLon,
    meta.bounds.maxLat,
    meta.planetRadiusMeters,
  );
  const capSpacing = diagMeters / Math.max(3, meta.params.polityCount * 1.35);
  const targetSettlementCount =
    meta.params.settlementCount === 'auto' ? 80 : meta.params.settlementCount;
  const townSpacing = diagMeters / Math.max(12, Math.sqrt(targetSettlementCount) * 2.1);

  const placedCells: number[] = [];
  const settlements: Settlement[] = state.settlements.filter((s) => s.pinned);
  const polities: Polity[] = state.polities.filter((p) => p.pinned);

  for (const s of settlements) placedCells.push(s.cellId);

  const usedNames = new Set<string>(settlements.map((s) => s.name));
  const genSettlementName = (): string => {
    for (let attempt = 0; attempt < 40; attempt++) {
      const p = rng.pick(PREFIXES);
      const r = rng.pick(ROOTS);
      const name = p[0]!.toUpperCase() + p.slice(1) + r;
      if (!usedNames.has(name)) {
        usedNames.add(name);
        return name;
      }
    }
    return `Haven-${usedNames.size + 1}`;
  };

  let nextSettlementId = settlements.reduce((m, s) => Math.max(m, s.id), 0) + 1;
  let nextPolityId = polities.reduce((m, p) => Math.max(m, p.id), 0) + 1;

  // Map coastal cells that host an ocean river mouth -> exact mouth coordinates for estuary snapping
  const riverMouthByCell = new Map<number, [number, number]>();
  for (const river of state.rivers) {
    if (river.mouthWaterbodyId !== 0 || river.coordinates.length < 4) continue;
    const len = river.coordinates.length;
    const mx = river.coordinates[len - 2]!;
    const my = river.coordinates[len - 1]!;
    const px = river.coordinates[len - 4]!;
    const py = river.coordinates[len - 3]!;
    const cPre = findNearestCell(mesh, px, py, 0);
    if (isCoastalLandCell(state, cPre) && !riverMouthByCell.has(cPre)) {
      riverMouthByCell.set(cPre, [mx, my]);
    }
  }

  // 1. Place Polity Capitals
  let cityStateCount = 0;
  const targetCapitals = Math.min(
    meta.params.polityCount,
    Math.max(1, Math.floor(candidates.length / 8)),
  );
  for (const c of candidates) {
    if (polities.length >= targetCapitals) break;
    const cLon = mesh.cellLon[c]!;
    const cLat = mesh.cellLat[c]!;
    const tooClose = placedCells.some(
      (pc) =>
        haversineMeters(cLon, cLat, mesh.cellLon[pc]!, mesh.cellLat[pc]!, meta.planetRadiusMeters) <
        capSpacing,
    );
    if (tooClose) continue;

    const [lon, lat] = resolveSettlementAnchor(state, c, riverMouthByCell);
    const sid = nextSettlementId++;
    const pid = nextPolityId++;
    const capName = genSettlementName();
    const regime = rng.pick(REGIMES);
    const isCityState =
      regime === 'oligarchy' &&
      cityStateCount === 0 &&
      targetCapitals >= 5 &&
      rng.next() < 0.25;
    if (isCityState) cityStateCount++;

    placedCells.push(c);
    settlements.push(
      createStubSettlement(sid, capName, c, lon, lat, pid, meta.worldSeed, 'capital'),
    );
    polities.push({
      id: pid,
      name: isCityState
        ? `Free City of ${capName}`
        : `${capName.slice(0, 4)}${rng.pick(REALM_SUFFIX)}`,
      colorHex: PALETTE[(pid - 1) % PALETTE.length]!,
      sovereignty: 'sovereign',
      suzerainPolityId: null,
      regime,
      capitalSettlementId: sid,
      dominantCultureId: 0,
      stateReligionId: null,
      pinned: false,
    });
  }

  // Optional vassal relation when >= 5 polities exist
  if (polities.length >= 5) {
    const vassal = polities[polities.length - 1]!;
    const suzerain = polities[0]!;
    if (!vassal.pinned) {
      vassal.sovereignty = 'vassal';
      vassal.suzerainPolityId = suzerain.id;
    }
  }

  // 2. Dijkstra territory expansion from capitals (respecting PIN_POLITY)
  const riverThreshold = Math.min(26, Math.max(9.5, 13.5 * Math.pow(n / 4000, -0.22)));
  const majorRiverFlux = riverThreshold * 1.5;

  const bestCost = new Float64Array(n);
  bestCost.fill(1e15);
  const ownerPolity = new Uint16Array(n);
  const isCityStateMap = new Map<number, boolean>();
  for (const p of polities) {
    isCityStateMap.set(p.id, p.name.startsWith('Free City'));
  }

  for (let c = 0; c < n; c++) {
    if ((cells.pinnedMask[c]! & PIN_POLITY) === 0) {
      cells.polityId[c] = 0;
    }
  }

  const heap = new MinHeap();
  for (const polity of polities) {
    const cap = settlements.find((s) => s.id === polity.capitalSettlementId);
    if (!cap) continue;
    bestCost[cap.cellId] = 0;
    ownerPolity[cap.cellId] = polity.id;
    if ((cells.pinnedMask[cap.cellId]! & PIN_POLITY) === 0) {
      cells.polityId[cap.cellId] = polity.id;
    }
    heap.push(cap.cellId, 0);
  }

  while (heap.size > 0) {
    const top = heap.pop()!;
    const currCell = top.id;
    const currCost = top.key;
    if (currCost > bestCost[currCell]! + 1e-4) continue;

    const pid = ownerPolity[currCell]!;
    const maxBudget = isCityStateMap.get(pid) ? diagMeters * 0.16 : diagMeters * 2.8;
    if (currCost > maxBudget) continue;

    const s = mesh.cellNeighborOffsets[currCell]!;
    const e = mesh.cellNeighborOffsets[currCell + 1]!;
    for (let i = s; i < e; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      const isDryLand = cells.elevationMeters[nb]! >= 0 && cells.waterbodyId[nb] === -1;
      if (isDryLand && (cells.pinnedMask[nb]! & PIN_POLITY) !== 0) continue;

      const stepDist = haversineMeters(
        mesh.cellLon[currCell]!,
        mesh.cellLat[currCell]!,
        mesh.cellLon[nb]!,
        mesh.cellLat[nb]!,
        meta.planetRadiusMeters,
      );
      const mult = terrainExpansionMultiplier(state, currCell, nb, majorRiverFlux);
      const nextCost = currCost + stepDist * mult;

      if (nextCost <= maxBudget && nextCost < bestCost[nb]!) {
        bestCost[nb] = nextCost;
        ownerPolity[nb] = pid;
        if (isDryLand) {
          cells.polityId[nb] = pid;
        }
        heap.push(nb, nextCost);
      }
    }
  }

  // 3. Place secondary settlements (provincial -> municipal -> none), snapping coastal ports to shore
  const provincialCountByPolity = new Map<number, number>();
  for (const c of candidates) {
    if (settlements.length >= targetSettlementCount) break;
    const cLon = mesh.cellLon[c]!;
    const cLat = mesh.cellLat[c]!;
    const tooClose = placedCells.some(
      (pc) =>
        haversineMeters(cLon, cLat, mesh.cellLon[pc]!, mesh.cellLat[pc]!, meta.planetRadiusMeters) <
        townSpacing,
    );
    if (tooClose) continue;

    const [lon, lat] = resolveSettlementAnchor(state, c, riverMouthByCell);
    const pid = cells.polityId[c]!;
    const provCount = provincialCountByPolity.get(pid) ?? 0;
    let tier: AdministrativeTier = 'none';
    if (pid > 0 && provCount < 2 && scores[c]! > 0.55) {
      tier = 'provincial';
      provincialCountByPolity.set(pid, provCount + 1);
    } else if (scores[c]! > 0.4) {
      tier = 'municipal';
    }

    placedCells.push(c);
    settlements.push(
      createStubSettlement(
        nextSettlementId++,
        genSettlementName(),
        c,
        lon,
        lat,
        pid,
        meta.worldSeed,
        tier,
      ),
    );
  }

  state.polities = polities;
  state.settlements = settlements;
}

function createStubSettlement(
  id: number,
  name: string,
  cellId: number,
  lon: number,
  lat: number,
  polityId: number,
  worldSeed: number,
  administrativeTier: AdministrativeTier,
): Settlement {
  return {
    id,
    name,
    cellId,
    lon,
    lat,
    polityId,
    cultureId: 0,
    religionShares: {},
    citySeed: deriveSeed(worldSeed, `settlement:${id}`),
    population: 500,
    administrativeTier,
    boundaryPolygon: [],
    physicalForm: { wallTopology: 'unwalled', terrainFeatures: [], waterFeatures: [] },
    economy: {
      prosperity: 0.5,
      inequality: 0.25,
      wealthShares: { destitute: 0.1, poor: 0.35, modest: 0.35, affluent: 0.15, elite: 0.05 },
      sectors: {},
      production: {},
      demand: {},
      surplusDeficit: {},
      tradeThroughput: 0,
    },
    institutions: [],
    wards: [],
    realizedGeometry: null,
    pinned: false,
  };
}
