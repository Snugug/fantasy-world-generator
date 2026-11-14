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

function isCoastalLandCell(state: WorldState, c: number): boolean {
  const { mesh, cells } = state;
  if (cells.elevationMeters[c]! < 0 || cells.waterbodyId[c]! >= 0) return false;
  const s = mesh.cellNeighborOffsets[c]!;
  const e = mesh.cellNeighborOffsets[c + 1]!;
  for (let i = s; i < e; i++) {
    if (cells.waterbodyId[mesh.cellNeighborIds[i]!] === 0) return true;
  }
  return false;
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
  const harborBonus = isCoastalLandCell(state, c) ? 0.55 : 0;

  return tempScore * rainScore * elevScore + riverBonus + harborBonus;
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
  const townSpacing = diagMeters / Math.max(12, Math.sqrt(meta.params.settlementCount) * 2.1);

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

  // 1. Place Polity Capitals
  let cityStateCount = 0;
  const targetCapitals = Math.min(
    meta.params.polityCount,
    Math.max(1, Math.floor(candidates.length / 8)),
  );
  for (const c of candidates) {
    if (polities.length >= targetCapitals) break;
    const lon = mesh.cellLon[c]!;
    const lat = mesh.cellLat[c]!;
    const tooClose = placedCells.some(
      (pc) =>
        haversineMeters(lon, lat, mesh.cellLon[pc]!, mesh.cellLat[pc]!, meta.planetRadiusMeters) <
        capSpacing,
    );
    if (tooClose) continue;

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

  // 3. Place secondary settlements (provincial -> municipal -> none)
  const provincialCountByPolity = new Map<number, number>();
  for (const c of candidates) {
    if (settlements.length >= meta.params.settlementCount) break;
    const lon = mesh.cellLon[c]!;
    const lat = mesh.cellLat[c]!;
    const tooClose = placedCells.some(
      (pc) =>
        haversineMeters(lon, lat, mesh.cellLon[pc]!, mesh.cellLat[pc]!, meta.planetRadiusMeters) <
        townSpacing,
    );
    if (tooClose) continue;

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
    },
    institutions: [],
    wards: [],
    realizedGeometry: null,
    pinned: false,
  };
}
