import {
  BIOMES,
  createPrng,
  DEFAULT_MAP_WIDTH_KM,
  deriveSeed,
  haversineMeters,
  isLivingCulture,
  PIN_CULTURE,
  PIN_POLITY,
  type AdministrativeTier,
  type Namebase,
  type Polity,
  type PolityRegime,
  type Settlement,
  type WorldState,
} from '@fantasy-maps/core';
import {
  countAdjacentOceanCells,
  generateCultures,
  isCellTooClose,
  scoreCellHabitability,
} from './cultures.js';
import { resolveCultureLanguageNamebase } from './languages.js';
import { MinHeap } from './min-heap.js';
import { cloneBuiltInNamebases } from './namebases.js';
import { generateBurgName, generatePolityName, generateRiverName, generateVolcanoName } from './naming.js';
import { generateSubdivisions } from './subdivisions.js';
import { findNearestCell, getSharedVoronoiEdge } from './voronoi-geom.js';

export { scoreCellHabitability };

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

export function computeAutoSettlementCount(
  state: WorldState,
  habitableCellCount: number,
): number {
  if (habitableCellCount <= 0) return 0;
  const targetCapitals = Math.min(
    state.meta.params.polityCount,
    Math.max(1, Math.floor(habitableCellCount / 8)),
  );
  const landFrac = habitableCellCount / Math.max(1, state.mesh.cellCount);
  const meshResFactor = Math.pow(Math.max(1000, state.mesh.cellCount) / 32_000, 0.45);
  const mapWidthKm = state.meta.params.mapWidthKm ?? DEFAULT_MAP_WIDTH_KM;
  const widthScale = Math.pow(Math.max(400, mapWidthKm) / DEFAULT_MAP_WIDTH_KM, 0.75);
  const raw = Math.round(860 * landFrac * meshResFactor * widthScale);
  const minCount = Math.min(habitableCellCount, Math.max(targetCapitals * 2, 16));
  const maxCount = Math.min(
    habitableCellCount,
    Math.min(850, Math.max(24, Math.floor(habitableCellCount * 0.65))),
  );
  const clampedMax = Math.max(minCount, maxCount);
  return Math.max(minCount, Math.min(clampedMax, raw));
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

function enforcePolityCultureMajority(
  state: WorldState,
  polities: readonly Polity[],
  settlements: readonly Settlement[],
  bestCost: Float64Array,
): void {
  const { mesh, cells } = state;
  const n = mesh.cellCount;
  const validCultureIds = new Set<number>(
    state.cultures.filter(isLivingCulture).map((c) => c.id),
  );
  if (validCultureIds.size === 0) {
    for (const c of state.cultures) validCultureIds.add(c.id);
  }
  if (validCultureIds.size === 0) return;

  const settlementById = new Map<number, Settlement>(settlements.map((s) => [s.id, s]));
  const claimedByPolity = new Map<number, number[]>();

  for (let c = 0; c < n; c++) {
    if (cells.elevationMeters[c]! < 0 || cells.waterbodyId[c] !== -1) continue;
    const pid = cells.polityId[c]!;
    if (pid <= 0) continue;
    let list = claimedByPolity.get(pid);
    if (!list) {
      list = [];
      claimedByPolity.set(pid, list);
    }
    list.push(c);
  }

  for (const p of polities) {
    if (p.pinned) continue;
    const claimed = claimedByPolity.get(p.id);
    if (!claimed || claimed.length === 0) continue;

    const cultureCounts = new Map<number, number>();
    let pluralityCultureId = 0;
    let pluralityCount = 0;
    for (const c of claimed) {
      const cid = cells.cultureId[c]!;
      if (cid <= 0) continue;
      const next = (cultureCounts.get(cid) ?? 0) + 1;
      cultureCounts.set(cid, next);
      if (next > pluralityCount || (next === pluralityCount && cid < pluralityCultureId)) {
        pluralityCount = next;
        pluralityCultureId = cid;
      }
    }

    if (p.dominantCultureId <= 0 || !validCultureIds.has(p.dominantCultureId)) {
      const cap = settlementById.get(p.capitalSettlementId);
      const capCulture = cap ? cells.cultureId[cap.cellId]! : 0;
      if (capCulture > 0 && validCultureIds.has(capCulture)) {
        p.dominantCultureId = capCulture;
      } else if (pluralityCultureId > 0 && validCultureIds.has(pluralityCultureId)) {
        p.dominantCultureId = pluralityCultureId;
      }
    }

    const domId = p.dominantCultureId;
    if (domId <= 0) continue;

    const total = claimed.length;
    const domCount = cultureCounts.get(domId) ?? 0;
    if (domCount * 2 <= total) {
      const targetCount = Math.min(total, Math.floor(total * 0.54) + 1);
      const flippable = claimed.filter(
        (c) => cells.cultureId[c] !== domId && (cells.pinnedMask[c]! & PIN_CULTURE) === 0,
      );
      const isRefugium = (c: number): number => {
        const elev = cells.elevationMeters[c]!;
        const b = BIOMES[cells.biomeId[c]!]!;
        if (
          elev > 750 ||
          b === 'alpine' ||
          b === 'wetland' ||
          b === 'boreal-forest' ||
          b === 'temperate-rainforest' ||
          b === 'tropical-rainforest'
        ) {
          return 2;
        }
        if (cells.substrateStrength[c]! >= 120) return 1;
        return 0;
      };
      flippable.sort((a, b) => {
        const ra = isRefugium(a);
        const rb = isRefugium(b);
        if (ra !== rb) return ra - rb;
        return bestCost[a]! !== bestCost[b]! ? bestCost[a]! - bestCost[b]! : a - b;
      });
      const toFlip = Math.min(flippable.length, targetCount - domCount);
      for (let i = 0; i < toFlip; i++) {
        const cell = flippable[i]!;
        const prevCid = cells.cultureId[cell]!;
        if (prevCid > 0 && prevCid !== domId && 145 > cells.substrateStrength[cell]!) {
          cells.substrateCultureId[cell] = prevCid;
          cells.substrateStrength[cell] = 145;
        }
        cells.cultureId[cell] = domId;
      }
      if (
        (domCount + toFlip) * 2 <= total &&
        pluralityCultureId > 0 &&
        validCultureIds.has(pluralityCultureId) &&
        pluralityCount * 2 > total
      ) {
        p.dominantCultureId = pluralityCultureId;
      }
    }
  }
}

export function generateSettlementsAndPolities(state: WorldState): void {
  if (state.namebases.length === 0) {
    state.namebases = cloneBuiltInNamebases();
  }
  if (state.cultures.length === 0) {
    generateCultures(state);
  }

  const { meta, mesh, cells } = state;
  const rng = createPrng(deriveSeed(meta.worldSeed, 'stage:polities'));
  const toponymRng = createPrng(deriveSeed(meta.worldSeed, 'stage:polities:toponyms'));
  const n = mesh.cellCount;

  const resolveCultureNamebase = (cultureId: number): Namebase =>
    resolveCultureLanguageNamebase(state, cultureId);

  const scores = new Float32Array(n);
  const candidates: number[] = [];
  for (let c = 0; c < n; c++) {
    scores[c] = scoreCellHabitability(state, c);
    if (scores[c]! > 0.12) candidates.push(c);
  }
  candidates.sort((a, b) => {
    const diff = scores[b]! - scores[a]!;
    return diff !== 0 ? diff : a - b;
  });

  const diagMeters = haversineMeters(
    meta.bounds.minLon,
    meta.bounds.minLat,
    meta.bounds.maxLon,
    meta.bounds.maxLat,
    meta.planetRadiusMeters,
  );
  const capSpacing = diagMeters / Math.max(3, meta.params.polityCount * 1.35);
  const targetSettlementCount =
    meta.params.settlementCount === 'auto'
      ? computeAutoSettlementCount(state, candidates.length)
      : Math.min(candidates.length, Math.max(0, Math.round(meta.params.settlementCount)));

  const placedCells: number[] = [];
  const placedCellSet = new Set<number>();
  const settlements: Settlement[] = state.settlements.filter((s) => s.pinned);
  const polities: Polity[] = state.polities.filter((p) => p.pinned);

  for (const s of settlements) {
    placedCells.push(s.cellId);
    placedCellSet.add(s.cellId);
  }

  const usedSettlementNames = new Set<string>(settlements.map((s) => s.name));
  const usedPolityNames = new Set<string>(polities.map((p) => p.name));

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

  // 1. Place Polity Capitals, anchored in distinct cultural heartlands where possible
  let cityStateCount = 0;
  const targetCapitals = Math.min(
    meta.params.polityCount,
    Math.max(1, Math.floor(candidates.length / 8)),
  );
  const usedCapitalCultures = new Set<number>();
  for (const p of polities) {
    if (p.dominantCultureId > 0) {
      usedCapitalCultures.add(p.dominantCultureId);
    } else {
      const cap = settlements.find((s) => s.id === p.capitalSettlementId);
      if (cap && cells.cultureId[cap.cellId]! > 0) {
        usedCapitalCultures.add(cells.cultureId[cap.cellId]!);
      }
    }
  }

  const tryPlaceCapital = (
    c: number,
    spacing: number,
    requireDistinctCulture: boolean,
  ): boolean => {
    if (placedCellSet.has(c)) return false;
    const cellCulture = cells.cultureId[c]!;
    if (requireDistinctCulture && (cellCulture <= 0 || usedCapitalCultures.has(cellCulture))) {
      return false;
    }
    if (isCellTooClose(mesh, c, placedCells, spacing, meta.planetRadiusMeters)) return false;

    const [lon, lat] = resolveSettlementAnchor(state, c, riverMouthByCell);
    const sid = nextSettlementId++;
    const pid = nextPolityId++;
    const firstLivingCultureId =
      state.cultures.find(isLivingCulture)?.id ?? state.cultures[0]?.id ?? 0;
    const dominantCultureId = cellCulture > 0 ? cellCulture : firstLivingCultureId;
    const subCid = cells.substrateCultureId[c]!;
    const subStr = cells.substrateStrength[c]!;
    const useSubstrateToponym =
      subCid > 0 && subStr >= 150 && toponymRng.next() < 0.55;
    const capNamebase = resolveCultureNamebase(dominantCultureId);
    const burgToponymBase = useSubstrateToponym
      ? resolveCultureNamebase(subCid)
      : capNamebase;
    const capName = generateBurgName(burgToponymBase, rng, usedSettlementNames);
    const regime = rng.pick(REGIMES);
    const isCityState =
      regime === 'oligarchy' &&
      cityStateCount === 0 &&
      targetCapitals >= 5 &&
      rng.next() < 0.25;
    if (isCityState) cityStateCount++;

    if (dominantCultureId > 0) {
      usedCapitalCultures.add(dominantCultureId);
    }

    const { name: polityName } = generatePolityName(capNamebase, regime, capName, rng, {
      isCityState,
      usedNames: usedPolityNames,
    });

    placedCells.push(c);
    placedCellSet.add(c);
    settlements.push(
      createStubSettlement(sid, capName, c, lon, lat, pid, cellCulture, meta.worldSeed, 'capital'),
    );
    polities.push({
      id: pid,
      name: polityName,
      colorHex: PALETTE[(pid - 1) % PALETTE.length]!,
      sovereignty: 'sovereign',
      suzerainPolityId: null,
      regime,
      capitalSettlementId: sid,
      dominantCultureId,
      officialLanguageIds: [],
      officialReligionIds: [],
      stateReligionId: null,
      pinned: false,
    });
    return true;
  };

  const maxNeighborElev = (c: number): number => {
    const s = mesh.cellNeighborOffsets[c]!;
    const e = mesh.cellNeighborOffsets[c + 1]!;
    let m = cells.elevationMeters[c]!;
    for (let i = s; i < e; i++) {
      const ne = cells.elevationMeters[mesh.cellNeighborIds[i]!]!;
      if (ne > m) m = ne;
    }
    return m;
  };

  while (polities.length < targetCapitals) {
    let placed = false;
    if (polities.length % 3 === 1) {
      for (const c of candidates) {
        if (
          !isCoastalLandCell(state, c) &&
          cells.elevationMeters[c]! <= 350 &&
          maxNeighborElev(c) <= 500 &&
          scores[c]! >= 0.95 &&
          tryPlaceCapital(c, capSpacing, true)
        ) {
          placed = true;
          break;
        }
      }
    }
    if (!placed) {
      for (const c of candidates) {
        if (tryPlaceCapital(c, capSpacing, true)) {
          placed = true;
          break;
        }
      }
    }
    if (!placed) break;
  }
  if (polities.length < targetCapitals) {
    for (const c of candidates) {
      if (polities.length >= targetCapitals) break;
      tryPlaceCapital(c, capSpacing, false);
    }
  }
  if (polities.length < targetCapitals) {
    for (const c of candidates) {
      if (polities.length >= targetCapitals) break;
      tryPlaceCapital(c, capSpacing * 0.6, false);
    }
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

  // 2. Dijkstra territory expansion from capitals (respecting PIN_POLITY & modulating by culture)
  const riverThreshold = Math.min(26, Math.max(9.5, 13.5 * Math.pow(n / 4000, -0.22)));
  const majorRiverFlux = riverThreshold * 1.5;

  const bestCost = new Float64Array(n);
  bestCost.fill(1e15);
  const ownerPolity = new Uint16Array(n);
  const isCityStateMap = new Map<number, boolean>();
  const dominantCultureByPolity = new Map<number, number>();
  for (const p of polities) {
    isCityStateMap.set(p.id, p.name.startsWith('Free City'));
    dominantCultureByPolity.set(p.id, p.dominantCultureId);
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
    const maxBudget = isCityStateMap.get(pid) ? diagMeters * 0.16 : diagMeters * 3.1;
    if (currCost > maxBudget) continue;

    const domCulture = dominantCultureByPolity.get(pid) ?? 0;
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
      let mult = terrainExpansionMultiplier(state, currCell, nb, majorRiverFlux);
      if (isDryLand && domCulture > 0) {
        const nbCulture = cells.cultureId[nb]!;
        if (nbCulture > 0) {
          mult *= nbCulture === domCulture ? 0.90 : 1.42;
        }
      }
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

  // Enforce > 50% primary culture share per unpinned polity around its capital core
  enforcePolityCultureMajority(state, polities, settlements, bestCost);

  // Assign culturally matched Markov river names post-culture spread using a decoupled PRNG
  const riverRng = createPrng(deriveSeed(meta.worldSeed, 'stage:river-names'));
  const usedRiverNames = new Set<string>(
    state.rivers.filter((r) => r.pinned).map((r) => r.name),
  );
  for (const river of state.rivers) {
    if (river.pinned || river.coordinates.length < 2) continue;
    const sampleIdx = river.coordinates.length >= 4 ? river.coordinates.length - 4 : 0;
    const riverCell = findNearestCell(
      mesh,
      river.coordinates[sampleIdx]!,
      river.coordinates[sampleIdx + 1]!,
      0,
    );
    let cultureId = cells.cultureId[riverCell]!;
    if (cultureId <= 0) {
      const midIdx = Math.floor(river.coordinates.length / 4) * 2;
      const midCell = findNearestCell(
        mesh,
        river.coordinates[midIdx]!,
        river.coordinates[midIdx + 1]!,
        riverCell,
      );
      cultureId = cells.cultureId[midCell]!;
    }
    if (cultureId <= 0) {
      cultureId = state.cultures.find(isLivingCulture)?.id ?? state.cultures[0]?.id ?? 0;
    }
    river.name = generateRiverName(resolveCultureNamebase(cultureId), riverRng, usedRiverNames);
  }

  // Assign culturally matched Markov volcano names post-culture spread using a decoupled PRNG
  const volcanoRng = createPrng(deriveSeed(meta.worldSeed, 'stage:volcano-names'));
  const usedVolcanoNames = new Set<string>();
  const fallbackVolcanoCultureId =
    state.cultures.find(isLivingCulture)?.id ?? state.cultures[0]?.id ?? 0;
  for (const volcano of state.volcanoes) {
    let cultureId =
      volcano.cellId >= 0 && volcano.cellId < n ? (cells.cultureId[volcano.cellId] ?? 0) : 0;
    if (cultureId <= 0 && volcano.cellId >= 0 && volcano.cellId < n) {
      const s = mesh.cellNeighborOffsets[volcano.cellId]!;
      const e = mesh.cellNeighborOffsets[volcano.cellId + 1]!;
      for (let i = s; i < e; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        const nbCulture = cells.cultureId[nb] ?? 0;
        if (nbCulture > 0) {
          cultureId = nbCulture;
          break;
        }
      }
    }
    if (cultureId <= 0 && settlements.length > 0) {
      let bestDist = Infinity;
      for (const s of settlements) {
        const d = (s.lon - volcano.lon) ** 2 + (s.lat - volcano.lat) ** 2;
        if (d < bestDist) {
          bestDist = d;
          cultureId = s.cultureId;
        }
      }
    }
    if (cultureId <= 0) {
      cultureId = fallbackVolcanoCultureId;
    }
    volcano.name = generateVolcanoName(
      resolveCultureNamebase(cultureId),
      volcano.kind,
      volcanoRng,
      usedVolcanoNames,
    );
  }

  // 3. Place secondary settlements (provincial -> municipal -> none) with adaptive landmass spacing
  //    AND dedicated Christaller agricultural market-town distribution across fertile inland plains/savannas
  const habitableAreaFrac = Math.sqrt(Math.max(0.06, candidates.length / Math.max(1, n)));
  const baseTownSpacing =
    (diagMeters * habitableAreaFrac) /
    Math.max(8, Math.sqrt(Math.max(1, targetSettlementCount)) * 1.85);

  const provincialCountByPolity = new Map<number, number>();
  let municipalCount = 0;
  for (const s of settlements) {
    if (s.administrativeTier === 'provincial') {
      provincialCountByPolity.set(s.polityId, (provincialCountByPolity.get(s.polityId) ?? 0) + 1);
    } else if (s.administrativeTier === 'municipal') {
      municipalCount++;
    }
  }
  const maxProvincialsPerPolity = Math.min(
    6,
    Math.max(3, Math.round((targetSettlementCount / Math.max(1, polities.length)) * 0.085)),
  );
  const maxMunicipalsTotal = Math.max(polities.length * 3, Math.round(targetSettlementCount * 0.34));

  const capitalBySettlementId = new Map<number, Settlement>(settlements.map((s) => [s.id, s]));
  const capitalIsCoastalByPolity = new Map<number, boolean>();
  for (const p of polities) {
    const cap = capitalBySettlementId.get(p.capitalSettlementId);
    if (cap) {
      capitalIsCoastalByPolity.set(p.id, isCoastalLandCell(state, cap.cellId));
    }
  }
  const coastalProvCountByPolity = new Map<number, number>();
  for (const s of settlements) {
    if (s.administrativeTier === 'provincial' && isCoastalLandCell(state, s.cellId)) {
      coastalProvCountByPolity.set(s.polityId, (coastalProvCountByPolity.get(s.polityId) ?? 0) + 1);
    }
  }

  const top40HabThreshold =
    candidates.length > 0
      ? scores[candidates[Math.min(candidates.length - 1, Math.floor(candidates.length * 0.4))]!]!
      : 0;
  const fallbackLivingCultureId =
    state.cultures.find(isLivingCulture)?.id ?? state.cultures[0]?.id ?? 0;

  const placeCandidateBurg = (c: number): void => {
    const [lon, lat] = resolveSettlementAnchor(state, c, riverMouthByCell);
    const pid = cells.polityId[c]!;
    const provCount = provincialCountByPolity.get(pid) ?? 0;
    const cIsCoastal = isCoastalLandCell(state, c);
    const coastalProvCount = coastalProvCountByPolity.get(pid) ?? 0;
    const maxCoastalProv = capitalIsCoastalByPolity.get(pid) ? 1 : 2;
    let tier: AdministrativeTier = 'none';
    if (
      pid > 0 &&
      provCount < maxProvincialsPerPolity &&
      scores[c]! > 0.65 &&
      (!cIsCoastal || coastalProvCount < maxCoastalProv)
    ) {
      tier = 'provincial';
      provincialCountByPolity.set(pid, provCount + 1);
      if (cIsCoastal) {
        coastalProvCountByPolity.set(pid, coastalProvCount + 1);
      }
    } else if (municipalCount < maxMunicipalsTotal && scores[c]! > 0.52) {
      tier = 'municipal';
      municipalCount++;
    }

    const burgCultureId = cells.cultureId[c]!;
    const subCid = cells.substrateCultureId[c]!;
    const subStr = cells.substrateStrength[c]!;
    const useSubstrateToponym =
      subCid > 0 &&
      subStr >= 150 &&
      (tier === 'provincial' || scores[c]! >= top40HabThreshold) &&
      toponymRng.next() < 0.55;
    const burgNamebase = resolveCultureNamebase(
      useSubstrateToponym
        ? subCid
        : burgCultureId > 0
          ? burgCultureId
          : fallbackLivingCultureId,
    );
    const burgName = generateBurgName(burgNamebase, rng, usedSettlementNames);

    placedCells.push(c);
    placedCellSet.add(c);
    settlements.push(
      createStubSettlement(
        nextSettlementId++,
        burgName,
        c,
        lon,
        lat,
        pid,
        burgCultureId,
        meta.worldSeed,
        tier,
      ),
    );
  };

  // Stage 3A: Sparse regional hubs followed by interior agricultural market-towns (non-river, non-coast)
  if (settlements.length < targetSettlementCount) {
    const spacing0 = baseTownSpacing * 0.95;
    for (const c of candidates) {
      if (settlements.length >= targetSettlementCount) break;
      if (placedCellSet.has(c)) continue;
      if (isCellTooClose(mesh, c, placedCells, spacing0, meta.planetRadiusMeters)) continue;
      placeCandidateBurg(c);
    }
  }

  const hinterlandCap = Math.floor(targetSettlementCount * 0.78);
  if (settlements.length < hinterlandCap) {
    const marketSpacing = baseTownSpacing * 0.74;
    for (const c of candidates) {
      if (settlements.length >= hinterlandCap) break;
      if (placedCellSet.has(c)) continue;
      if (scores[c]! < 0.58 || cells.runoffFlux[c]! >= 8 || isCoastalLandCell(state, c)) continue;
      if (isCellTooClose(mesh, c, placedCells, marketSpacing, meta.planetRadiusMeters)) continue;
      placeCandidateBurg(c);
    }
  }

  // Stage 3B: Relax spacing to fill out exact targetSettlementCount
  for (const factor of [0.72, 0.52, 0.36, 0.22, 0.12, 0.06]) {
    if (settlements.length >= targetSettlementCount) break;
    const spacing = baseTownSpacing * factor;
    for (const c of candidates) {
      if (settlements.length >= targetSettlementCount) break;
      if (placedCellSet.has(c)) continue;
      if (isCellTooClose(mesh, c, placedCells, spacing, meta.planetRadiusMeters)) continue;
      placeCandidateBurg(c);
    }
  }

  // Guarantee major interior river/savanna/agricultural towns achieve `'provincial'` status
  // so kingdoms aren't governed exclusively from coastal ports.
  const settlementsByPolityId = new Map<number, Settlement[]>();
  for (const s of settlements) {
    if (s.polityId <= 0) continue;
    let list = settlementsByPolityId.get(s.polityId);
    if (!list) {
      list = [];
      settlementsByPolityId.set(s.polityId, list);
    }
    list.push(s);
  }
  for (const p of polities) {
    const pSetts = settlementsByPolityId.get(p.id);
    if (!pSetts || pSetts.length < 3) continue;
    const existingMajor = pSetts.filter(
      (s) => s.administrativeTier === 'capital' || s.administrativeTier === 'provincial',
    );
    let provCount = existingMajor.filter((s) => s.administrativeTier === 'provincial').length;
    const desiredTotalProv = Math.min(
      maxProvincialsPerPolity,
      Math.max(2, Math.round(pSetts.length * 0.09)),
    );
    if (provCount >= desiredTotalProv) continue;

    let minLon = Infinity;
    let maxLon = -Infinity;
    let minLat = Infinity;
    let maxLat = -Infinity;
    let sumLon = 0;
    let sumLat = 0;
    for (const s of pSetts) {
      if (s.lon < minLon) minLon = s.lon;
      if (s.lon > maxLon) maxLon = s.lon;
      if (s.lat < minLat) minLat = s.lat;
      if (s.lat > maxLat) maxLat = s.lat;
      sumLon += s.lon;
      sumLat += s.lat;
    }
    const centLon = sumLon / pSetts.length;
    const centLat = sumLat / pSetts.length;
    const politySpanMeters = haversineMeters(
      minLon,
      minLat,
      maxLon,
      maxLat,
      meta.planetRadiusMeters,
    );
    const heartlandBonus = (s: Settlement): number => {
      if (politySpanMeters < 1000) return 0;
      const dCent = haversineMeters(s.lon, s.lat, centLon, centLat, meta.planetRadiusMeters);
      return Math.max(0, 1 - dCent / (politySpanMeters * 0.45)) * 0.32;
    };

    const inlandAll = pSetts
      .filter(
        (s) =>
          !s.pinned &&
          s.administrativeTier !== 'capital' &&
          s.administrativeTier !== 'provincial' &&
          !isCoastalLandCell(state, s.cellId),
      )
      .sort((x, y) => {
        const sx =
          scores[x.cellId]! +
          Math.min(0.35, cells.runoffFlux[x.cellId]! / 24) -
          (cells.elevationMeters[x.cellId]! > 500 ? 0.25 : 0) +
          heartlandBonus(x);
        const sy =
          scores[y.cellId]! +
          Math.min(0.35, cells.runoffFlux[y.cellId]! / 24) -
          (cells.elevationMeters[y.cellId]! > 500 ? 0.25 : 0) +
          heartlandBonus(y);
        return sy - sx || x.id - y.id;
      });
    const lowlandInland = inlandAll.filter(
      (s) => cells.elevationMeters[s.cellId]! <= 380 && maxNeighborElev(s.cellId) <= 560,
    );
    const uplandFallback = inlandAll.filter(
      (s) => !(cells.elevationMeters[s.cellId]! <= 380 && maxNeighborElev(s.cellId) <= 560),
    );

    const targetSep = Math.max(baseTownSpacing * 1.15, politySpanMeters * 0.22);
    const promoteFromPool = (pool: Settlement[], limit: number): void => {
      for (const spacingMult of [1.0, 0.68, 0.42]) {
        const minSep = targetSep * spacingMult;
        for (const cand of pool) {
          if (provCount >= limit) break;
          if (cand.administrativeTier === 'provincial') continue;
          const tooClose = existingMajor.some(
            (m) =>
              haversineMeters(cand.lon, cand.lat, m.lon, m.lat, meta.planetRadiusMeters) < minSep,
          );
          if (tooClose) continue;
          cand.administrativeTier = 'provincial';
          existingMajor.push(cand);
          provCount++;
        }
      }
    };
    promoteFromPool(lowlandInland, desiredTotalProv);
    const minFallbackProv = Math.min(2, desiredTotalProv);
    if (provCount < minFallbackProv) {
      promoteFromPool(uplandFallback, minFallbackProv);
    }
  }

  for (const s of settlements) {
    if (!s.pinned || s.cultureId === 0) {
      s.cultureId = cells.cultureId[s.cellId]!;
    }
  }

  state.polities = polities;
  state.settlements = settlements;
  generateSubdivisions(state);
}

function createStubSettlement(
  id: number,
  name: string,
  cellId: number,
  lon: number,
  lat: number,
  polityId: number,
  cultureId: number,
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
    provinceId: 0,
    municipalityId: 0,
    cultureId,
    cultureShares: {},
    religionShares: {},
    languageShares: {},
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
