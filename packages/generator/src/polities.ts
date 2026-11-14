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
  const targetCapitals = Math.min(meta.params.polityCount, Math.max(1, Math.floor(candidates.length / 8)));
  for (const c of candidates) {
    if (polities.length >= targetCapitals) break;
    const lon = mesh.cellLon[c]!;
    const lat = mesh.cellLat[c]!;
    const tooClose = placedCells.some(
      (pc) => haversineMeters(lon, lat, mesh.cellLon[pc]!, mesh.cellLat[pc]!, meta.planetRadiusMeters) < capSpacing,
    );
    if (tooClose) continue;

    const sid = nextSettlementId++;
    const pid = nextPolityId++;
    const capName = genSettlementName();
    const regime = rng.pick(REGIMES);
    const isCityState = regime === 'oligarchy' && rng.next() < 0.25;

    placedCells.push(c);
    settlements.push(createStubSettlement(sid, capName, c, lon, lat, pid, meta.worldSeed, 'capital'));
    polities.push({
      id: pid,
      name: isCityState ? `Free City of ${capName}` : `${capName.slice(0, 4)}${rng.pick(REALM_SUFFIX)}`,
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
  const bestCost = new Float32Array(n);
  bestCost.fill(1e12);
  const queue: Array<{ cell: number; polityId: number; cost: number }> = [];

  for (let c = 0; c < n; c++) {
    if ((cells.pinnedMask[c]! & PIN_POLITY) === 0) {
      cells.polityId[c] = 0;
    }
  }

  for (const polity of polities) {
    const cap = settlements.find((s) => s.id === polity.capitalSettlementId);
    if (!cap) continue;
    if ((cells.pinnedMask[cap.cellId]! & PIN_POLITY) === 0) {
      cells.polityId[cap.cellId] = polity.id;
    }
    bestCost[cap.cellId] = 0;
    queue.push({ cell: cap.cellId, polityId: polity.id, cost: 0 });
  }

  while (queue.length > 0) {
    // Pop lowest-cost entry
    let minIdx = 0;
    for (let i = 1; i < queue.length; i++) {
      if (queue[i]!.cost < queue[minIdx]!.cost) minIdx = i;
    }
    const curr = queue[minIdx]!;
    queue[minIdx] = queue[queue.length - 1]!;
    queue.pop();

    if (curr.cost > bestCost[curr.cell]! + 1e-4) continue;
    const isAutonomousCityState = polities.find((p) => p.id === curr.polityId)?.name.startsWith('Free City');
    const maxBudget = isAutonomousCityState ? diagMeters * 0.14 : diagMeters * 0.95;
    if (curr.cost > maxBudget) continue;

    const s = mesh.cellNeighborOffsets[curr.cell]!;
    const e = mesh.cellNeighborOffsets[curr.cell + 1]!;
    for (let i = s; i < e; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      if (cells.elevationMeters[nb]! < 0 || cells.waterbodyId[nb]! >= 0) continue;
      if ((cells.pinnedMask[nb]! & PIN_POLITY) !== 0) continue;

      const stepDist = haversineMeters(
        mesh.cellLon[curr.cell]!,
        mesh.cellLat[curr.cell]!,
        mesh.cellLon[nb]!,
        mesh.cellLat[nb]!,
        meta.planetRadiusMeters,
      );
      const slopePenalty = 1 + Math.abs(cells.elevationMeters[nb]! - cells.elevationMeters[curr.cell]!) / 260;
      const riverPenalty = cells.runoffFlux[nb]! > 18 ? 1.45 : 1.0;
      const nextCost = curr.cost + stepDist * slopePenalty * riverPenalty;

      if (nextCost < bestCost[nb]!) {
        bestCost[nb] = nextCost;
        cells.polityId[nb] = curr.polityId;
        queue.push({ cell: nb, polityId: curr.polityId, cost: nextCost });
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
      (pc) => haversineMeters(lon, lat, mesh.cellLon[pc]!, mesh.cellLat[pc]!, meta.planetRadiusMeters) < townSpacing,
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
    settlements.push(createStubSettlement(nextSettlementId++, genSettlementName(), c, lon, lat, pid, meta.worldSeed, tier));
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
    physicalForm: { wallTopology: 'unwalled', terrainFeatures: [] },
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
