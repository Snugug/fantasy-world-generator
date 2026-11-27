import {
  BIOMES,
  PIN_RELIGION,
  RELIGION_PALETTE,
  createPrng,
  deriveSeed,
  type Biome,
  type Namebase,
  type Polity,
  type PolityRegime,
  type Prng,
  type Religion,
  type ReligionExclusivity,
  type ReligionForm,
  type ReligionOutreach,
  type Route,
  type Settlement,
  type WorldState,
} from '@fantasy-maps/core';
import { haversineMeters } from './det-geo.js';
import { detExp, detLog1p, detPow } from './det-math.js';
import { resolveCultureLanguageNamebase } from './languages.js';
import { MinHeap } from './min-heap.js';
import {
  generateDeitySet,
  generateReligionName,
  generateReligionTenets,
  type ReligionNamingContext,
} from './naming.js';
import {
  buildSettlementGraph,
  isSurfaceRoute,
  type SettlementGraph,
} from './settlement-graph.js';

export type ReligionEcology =
  | 'universal'
  | 'forest'
  | 'riparian'
  | 'maritime'
  | 'highland'
  | 'arid'
  | 'tundra'
  | 'steppe';

const FOREST_RELIGION_BIOMES: ReadonlySet<Biome> = new Set<Biome>([
  'temperate-deciduous-forest',
  'temperate-rainforest',
  'boreal-forest',
  'tropical-rainforest',
  'tropical-seasonal-forest',
]);

/**
 * Classifies a religion's ecological affinity from its paradigm, tenets, sacred figures, and hearth.
 * Doctrinal faiths (`sovereign`, `communion`, `mystery`, `veneration`, generic `pantheon`) stay
 * `'universal'`, while nature- and place-bound faiths carry a concrete biome/hydrology affinity.
 */
export function deriveReligionEcology(
  r: Pick<Religion, 'form' | 'tenets' | 'deities'>,
  hearthBiome: Biome,
  hearthElev: number,
  hearthFlux: number,
  hearthHarbor: boolean,
): ReligionEcology {
  const tenets = r.tenets ?? [];
  const spheres = (r.deities ?? []).map((d) => d.sphere);
  if (r.form === 'animism') {
    if (tenets.includes('Sacred Waters') || spheres.some((s) => s.includes('Rivers'))) return 'riparian';
    if (tenets.includes('Tidal Offerings') || spheres.some((s) => s.includes('Tides'))) return 'maritime';
    if (tenets.includes('Sacred Groves') || spheres.some((s) => s.includes('Groves'))) return 'forest';
    if (tenets.includes('Highland Sanctuaries') || spheres.some((s) => s.includes('Peaks'))) return 'highland';
    if (tenets.includes('Oasis Custodianship') || spheres.some((s) => s.includes('Oases'))) return 'arid';
    if (tenets.includes('Hearth-Keeping') || spheres.some((s) => s.includes('Frost'))) return 'tundra';
    if (tenets.includes('Open-Sky Rites') || spheres.some((s) => s.includes('Sky & Thunder'))) return 'steppe';
    if (hearthFlux >= 6 || hearthBiome === 'wetland') return 'riparian';
    if (FOREST_RELIGION_BIOMES.has(hearthBiome)) return 'forest';
    if (hearthHarbor) return 'maritime';
    if (hearthElev >= 600 || hearthBiome === 'alpine') return 'highland';
    if (hearthBiome === 'desert') return 'arid';
    if (hearthBiome === 'tundra' || hearthBiome === 'ice') return 'tundra';
    if (hearthBiome === 'temperate-grassland' || hearthBiome === 'savanna') return 'steppe';
    return 'universal';
  }
  if (r.form === 'patron' || r.form === 'pantheon' || r.form === 'discipline') {
    if (tenets.includes('Tidal Offerings') || spheres.some((s) => s.includes('Tides') || s.includes('Seas'))) {
      return 'maritime';
    }
    if (tenets.includes('Highland Sanctuaries') && (hearthElev >= 600 || hearthBiome === 'alpine')) {
      return 'highland';
    }
    if (tenets.includes('Oasis Custodianship') && hearthBiome === 'desert') {
      return 'arid';
    }
  }
  return 'universal';
}

/**
 * Returns ecological compatibility `[0.16..1.12]` of a religion's ecology with a settlement's biome,
 * elevation, river flux, and coastal access. Note: riparian water-worship thrives along desert
 * river valleys (`flux >= 6`, Nile/Euphrates style) while fading in dry deserts and frozen tundra.
 */
export function ecologicalCompatibility(
  ecology: ReligionEcology,
  biome: Biome,
  elev: number,
  flux: number,
  hasHarbor: boolean,
): number {
  switch (ecology) {
    case 'universal':
      return 1.0;
    case 'riparian':
      if (flux >= 6 || biome === 'wetland') return 1.1;
      if (FOREST_RELIGION_BIOMES.has(biome) || hasHarbor) return 0.72;
      if (biome === 'desert' || biome === 'tundra' || biome === 'ice') return 0.16;
      return 0.48;
    case 'forest':
      if (FOREST_RELIGION_BIOMES.has(biome)) return 1.1;
      if (biome === 'wetland') return 0.75;
      if (biome === 'desert' || biome === 'tundra' || biome === 'ice' || biome === 'alpine') return 0.16;
      return 0.36;
    case 'maritime':
      if (hasHarbor) return 1.12;
      if (flux >= 12 || biome === 'wetland') return 0.68;
      return 0.22;
    case 'highland':
      if (elev >= 550 || biome === 'alpine') return 1.1;
      if (elev >= 300) return 0.68;
      return 0.28;
    case 'arid':
      if (biome === 'desert' || biome === 'mediterranean-scrub') return 1.1;
      if (biome === 'savanna' || biome === 'temperate-grassland') return 0.72;
      if (biome === 'tundra' || biome === 'ice' || biome === 'tropical-rainforest' || biome === 'temperate-rainforest') {
        return 0.18;
      }
      return 0.42;
    case 'tundra':
      if (biome === 'tundra' || biome === 'ice' || biome === 'boreal-forest' || biome === 'alpine') return 1.1;
      if (biome === 'temperate-deciduous-forest' || biome === 'temperate-grassland') return 0.48;
      return 0.16;
    case 'steppe':
      if (biome === 'temperate-grassland' || biome === 'savanna' || biome === 'mediterranean-scrub') return 1.1;
      if (biome === 'desert' || biome === 'tundra') return 0.55;
      if (biome === 'tropical-rainforest' || biome === 'temperate-rainforest' || biome === 'wetland' || biome === 'ice') {
        return 0.24;
      }
      return 0.5;
  }
}

const DEFAULT_EXCLUSIVITY: Readonly<Record<ReligionForm, ReligionExclusivity>> = {
  pantheon: 'pluralist',
  sovereign: 'exclusive',
  animism: 'syncretic',
  veneration: 'pluralist',
  patron: 'exclusive',
  discipline: 'syncretic',
  communion: 'exclusive',
  mystery: 'syncretic',
};

const DEFAULT_OUTREACH: Readonly<Record<ReligionForm, ReligionOutreach>> = {
  pantheon: 'communal',
  sovereign: 'missionary',
  animism: 'insular',
  veneration: 'insular',
  patron: 'communal',
  discipline: 'missionary',
  communion: 'missionary',
  mystery: 'communal',
};

const EXCLUSIVITY_EXPONENT: Readonly<Record<ReligionExclusivity, number>> = {
  exclusive: 1.4,
  pluralist: 1.0,
  syncretic: 0.86,
};

const BORDER_MULTIPLIER: Readonly<Record<ReligionOutreach, { polity: number; culture: number }>> = {
  missionary: { polity: 1.15, culture: 1.18 },
  communal: { polity: 1.45, culture: 1.65 },
  insular: { polity: 2.1, culture: 2.6 },
};

const NON_MYSTERY_FORMS: readonly ReligionForm[] = [
  'pantheon',
  'sovereign',
  'animism',
  'veneration',
  'patron',
  'discipline',
  'communion',
];

function resolveNamebaseForCulture(state: WorldState, cultureId: number | undefined): Namebase {
  return resolveCultureLanguageNamebase(state, cultureId);
}

function settlementHasHarbor(state: WorldState, s: Settlement): boolean {
  if (s.physicalForm.terrainFeatures.includes('harbor')) return true;
  const { mesh, cells } = state;
  const c = s.cellId;
  if (c < 0 || c >= mesh.cellCount) return false;
  const start = mesh.cellNeighborOffsets[c]!;
  const end = mesh.cellNeighborOffsets[c + 1]!;
  for (let i = start; i < end; i++) {
    if (cells.waterbodyId[mesh.cellNeighborIds[i]!] === 0) return true;
  }
  return false;
}

function buildNamingContext(state: WorldState, s: Settlement): ReligionNamingContext {
  const biome = BIOMES[state.cells.biomeId[s.cellId]!] as Biome | undefined;
  const elev = state.cells.elevationMeters[s.cellId] ?? 0;
  const flux = state.cells.runoffFlux[s.cellId] ?? 0;
  return {
    biome,
    hasHarbor: settlementHasHarbor(state, s),
    hasRiver: flux >= 6 || s.physicalForm.terrainFeatures.includes('river-crossing'),
    isHighland: elev >= 600 || s.physicalForm.terrainFeatures.includes('bluffs'),
    hearthName: s.name,
  };
}

function pickPaletteColor(usedColors: Set<string>, avoidColors: ReadonlySet<string>, startIdx: number): string {
  for (let i = 0; i < RELIGION_PALETTE.length; i++) {
    const c = RELIGION_PALETTE[(startIdx + i) % RELIGION_PALETTE.length]!;
    const low = c.toLowerCase();
    if (!usedColors.has(low) && !avoidColors.has(low)) {
      usedColors.add(low);
      return c;
    }
  }
  for (let i = 0; i < RELIGION_PALETTE.length; i++) {
    const c = RELIGION_PALETTE[(startIdx + i) % RELIGION_PALETTE.length]!;
    if (!avoidColors.has(c.toLowerCase())) {
      usedColors.add(c.toLowerCase());
      return c;
    }
  }
  return RELIGION_PALETTE[startIdx % RELIGION_PALETTE.length]!;
}

function pickParadigmForHearth(
  state: WorldState,
  hearth: Settlement,
  polity: Polity | undefined,
  existingCounts: Map<ReligionForm, number>,
  rng: Prng,
): ReligionForm {
  const biome = BIOMES[state.cells.biomeId[hearth.cellId]!] as Biome;
  const elev = state.cells.elevationMeters[hearth.cellId] ?? 0;
  const flux = state.cells.runoffFlux[hearth.cellId] ?? 0;
  const regime: PolityRegime | undefined = polity?.regime;

  const weights: Record<ReligionForm, number> = {
    pantheon: 1.5,
    sovereign: 1.4,
    animism: 1.0,
    veneration: 1.1,
    patron: 0.9,
    discipline: 1.0,
    communion: 0.75,
    mystery: 0,
  };

  if (regime === 'theocracy') {
    weights.sovereign += 1.6;
    weights.patron += 0.9;
  } else if (regime === 'monarchy' || regime === 'stratocracy') {
    weights.sovereign += 0.5;
    weights.patron += 0.4;
    weights.veneration += 0.35;
  } else if (regime === 'republic' || regime === 'oligarchy' || regime === 'confederation') {
    weights.pantheon += 0.7;
    weights.discipline += 0.4;
    weights.communion += 0.35;
  } else if (regime === 'magocracy') {
    weights.discipline += 0.9;
    weights.communion += 0.85;
    weights.patron += 0.5;
  }

  if (
    biome === 'temperate-deciduous-forest' ||
    biome === 'temperate-rainforest' ||
    biome === 'tropical-rainforest' ||
    biome === 'boreal-forest' ||
    biome === 'wetland' ||
    flux >= 10
  ) {
    weights.animism += 1.2;
  } else if (biome === 'desert' || biome === 'tundra' || biome === 'ice') {
    weights.animism *= 0.55;
  }
  if (elev >= 600 || biome === 'alpine') {
    weights.discipline += 1.1;
    weights.animism += 0.6;
    weights.patron += 0.4;
  }
  if (settlementHasHarbor(state, hearth)) {
    weights.pantheon += 0.5;
    weights.patron += 0.35;
  }
  if (hearth.administrativeTier === 'none' || hearth.administrativeTier === 'municipal') {
    weights.veneration += 0.6;
    weights.animism += 0.5;
  }

  // Encourage variety across the world so worlds showcase multiple distinct paradigms
  let total = 0;
  const adjusted: Array<{ form: ReligionForm; w: number }> = [];
  for (const form of NON_MYSTERY_FORMS) {
    const count = existingCounts.get(form) ?? 0;
    const diversityFactor = count === 0 ? 1.55 : 1 / (1 + count * 1.15);
    const w = Math.max(0.05, weights[form] * diversityFactor);
    adjusted.push({ form, w });
    total += w;
  }

  let roll = rng.next() * total;
  for (const item of adjusted) {
    roll -= item.w;
    if (roll <= 0) return item.form;
  }
  return adjusted[adjusted.length - 1]!.form;
}

function rollLevers(
  form: ReligionForm,
  rng: Prng,
): { exclusivity: ReligionExclusivity; outreach: ReligionOutreach } {
  let exclusivity = DEFAULT_EXCLUSIVITY[form];
  let outreach = DEFAULT_OUTREACH[form];
  // 15% controlled historical variation
  if (form !== 'mystery' && rng.next() < 0.15) {
    if (exclusivity === 'exclusive') exclusivity = 'pluralist';
    else if (exclusivity === 'pluralist') exclusivity = rng.next() < 0.5 ? 'exclusive' : 'syncretic';
    else exclusivity = 'pluralist';
  }
  if (form !== 'mystery' && form !== 'animism' && form !== 'veneration' && rng.next() < 0.15) {
    if (outreach === 'missionary') outreach = 'communal';
    else if (outreach === 'communal') outreach = rng.next() < 0.6 ? 'missionary' : 'insular';
    else outreach = 'communal';
  }
  return { exclusivity, outreach };
}

function seedFoundingReligions(state: WorldState, graph: SettlementGraph, rng: Prng): Religion[] {
  const { settlements, polities, cultures, meta } = state;
  const pinnedReligions = state.religions.filter((r) => r.pinned && graph.idxById.has(r.centerSettlementId));
  const religions: Religion[] = pinnedReligions.map((r) => ({
    ...r,
    deities: r.deities.map((d) => ({ ...d })),
    tenets: [...r.tenets],
    holySiteSettlementIds: [...(r.holySiteSettlementIds ?? [])],
  }));

  if (settlements.length === 0) return religions;

  const reservedIds = new Set<number>(religions.map((r) => r.id));
  const usedNames = new Set<string>(religions.map((r) => r.name));
  const usedColors = new Set<string>(religions.map((r) => r.colorHex.toLowerCase()));
  const usedHearths = new Set<number>(religions.map((r) => r.centerSettlementId));
  const formCounts = new Map<ReligionForm, number>();
  for (const r of religions) {
    formCounts.set(r.form, (formCounts.get(r.form) ?? 0) + 1);
  }

  let nextId = 1;
  const allocId = (): number => {
    while (reservedIds.has(nextId)) nextId++;
    reservedIds.add(nextId);
    return nextId++;
  };

  const targetFounding = Math.min(
    settlements.length,
    Math.max(
      Math.min(4, settlements.length),
      Math.min(10, Math.round(polities.length * 0.65 + cultures.length * 0.25)),
    ),
  );

  const polityById = new Map(polities.map((p) => [p.id, p]));
  const radius = meta.planetRadiusMeters;

  // Greedy max-min distance hearth selection with incremental minDistKm (O(K * S), not O(K^2 * S))
  const nonMysteryExisting = religions.filter((r) => r.form !== 'mystery').length;
  const toAddFounding = Math.max(0, targetFounding - nonMysteryExisting);
  const minHearthDistKm = new Float64Array(settlements.length);
  minHearthDistKm.fill(Infinity);
  const updateMinHearthDist = (hearth: Settlement): void => {
    for (let i = 0; i < settlements.length; i++) {
      const s = settlements[i]!;
      const km = haversineMeters(s.lon, s.lat, hearth.lon, hearth.lat, radius) / 1000;
      if (km < minHearthDistKm[i]!) minHearthDistKm[i] = km;
    }
  };
  for (const hid of usedHearths) {
    const hIdx = graph.idxById.get(hid);
    if (hIdx !== undefined) updateMinHearthDist(settlements[hIdx]!);
  }

  for (let k = 0; k < toAddFounding; k++) {
    let bestSettlement: Settlement | null = null;
    let bestScore = -Infinity;

    for (let i = 0; i < settlements.length; i++) {
      const s = settlements[i]!;
      if (usedHearths.has(s.id)) continue;

      const minDistKm = minHearthDistKm[i]!;
      const distScore = Number.isFinite(minDistKm) ? Math.min(1200, minDistKm) : 900;
      const deg = graph.adj[i]?.length ?? 0;
      const tierBonus =
        s.administrativeTier === 'capital'
          ? 140
          : s.administrativeTier === 'provincial'
            ? 120
            : s.administrativeTier === 'municipal'
              ? 85
              : 45;
      const popBonus = Math.min(140, Math.sqrt(Math.max(100, s.population)) * 1.1);
      const hubBonus = Math.min(90, deg * 18);
      const jitter = rng.range(0, 130);
      const score = distScore + tierBonus + popBonus + hubBonus + jitter;
      if (score > bestScore) {
        bestScore = score;
        bestSettlement = s;
      }
    }

    if (!bestSettlement) break;
    usedHearths.add(bestSettlement.id);
    updateMinHearthDist(bestSettlement);

    const polity = polityById.get(bestSettlement.polityId);
    const form = pickParadigmForHearth(state, bestSettlement, polity, formCounts, rng);
    formCounts.set(form, (formCounts.get(form) ?? 0) + 1);

    const { exclusivity, outreach } = rollLevers(form, rng);
    const namebase = resolveNamebaseForCulture(state, bestSettlement.cultureId);
    const ctx = buildNamingContext(state, bestSettlement);
    const deities = generateDeitySet(namebase, form, rng, ctx);
    const name = generateReligionName(namebase, form, 'original', deities, rng, ctx, usedNames);
    const tenets = generateReligionTenets(form, exclusivity, outreach, rng, ctx);
    const id = allocId();
    const colorHex = pickPaletteColor(usedColors, new Set(), id - 1);

    religions.push({
      id,
      name,
      form,
      exclusivity,
      outreach,
      originKind: 'original',
      deities,
      tenets,
      centerSettlementId: bestSettlement.id,
      holySiteSettlementIds: [],
      originCultureId: bestSettlement.cultureId > 0 ? bestSettlement.cultureId : undefined,
      expansionism: Number(rng.range(0.85, 1.35).toFixed(3)),
      colorHex,
      isCult: false,
      pinned: false,
    });
  }

  // Seed 1..3 mystery orders in cosmopolitan/high-traffic cities when world has >= 12 settlements
  const existingMysteries = religions.filter((r) => r.form === 'mystery').length;
  const targetMysteries =
    settlements.length >= 12 ? Math.max(1, Math.min(3, Math.floor(settlements.length / 40) + 1)) : 0;
  const toAddMysteries = Math.max(0, targetMysteries - existingMysteries);

  if (toAddMysteries > 0) {
    const urbanCandidates = settlements
      .map((s, idx) => ({
        s,
        score:
          (s.population >= 4_000 ? 2 : s.population >= 2_500 ? 1 : 0) *
          (Math.sqrt(s.population) +
            (settlementHasHarbor(state, s) ? 60 : 0) +
            (graph.adj[idx]?.length ?? 0) * 18 +
            s.economy.inequality * 90 +
            rng.range(0, 40)),
      }))
      .filter((c) => c.s.population >= 2_500 && !usedHearths.has(c.s.id))
      .sort((a, b) => b.score - a.score);

    for (let m = 0; m < toAddMysteries && m < urbanCandidates.length; m++) {
      const hearth = urbanCandidates[m]!.s;
      usedHearths.add(hearth.id);
      const namebase = resolveNamebaseForCulture(state, hearth.cultureId);
      const ctx = buildNamingContext(state, hearth);
      const deities = generateDeitySet(namebase, 'mystery', rng, ctx);
      const name = generateReligionName(namebase, 'mystery', 'original', deities, rng, ctx, usedNames);
      const tenets = generateReligionTenets('mystery', 'syncretic', 'communal', rng, ctx);
      const id = allocId();
      const colorHex = pickPaletteColor(usedColors, new Set(), id - 1);

      religions.push({
        id,
        name,
        form: 'mystery',
        exclusivity: 'syncretic',
        outreach: 'communal',
        originKind: 'original',
        deities,
        tenets,
        centerSettlementId: hearth.id,
        holySiteSettlementIds: [],
        originCultureId: hearth.cultureId > 0 ? hearth.cultureId : undefined,
        expansionism: Number(rng.range(0.95, 1.3).toFixed(3)),
        colorHex,
        isCult: true,
        pinned: false,
      });
    }
  }

  return religions;
}

function assignStateReligions(
  state: WorldState,
  religions: readonly Religion[],
  graph: SettlementGraph,
  rng: Prng,
): void {
  const { polities, settlements, meta } = state;
  if (religions.length === 0) return;

  const validIds = new Set(religions.map((r) => r.id));
  const settlementById = new Map(settlements.map((s) => [s.id, s]));
  const radius = meta.planetRadiusMeters;

  for (const p of polities) {
    if (p.pinned) {
      const cleaned: number[] = [];
      for (const rid of p.officialReligionIds ?? []) {
        if (validIds.has(rid) && !cleaned.includes(rid)) cleaned.push(rid);
      }
      if (cleaned.length === 0 && p.stateReligionId !== null && validIds.has(p.stateReligionId)) {
        cleaned.push(p.stateReligionId);
      }
      p.officialReligionIds = cleaned;
      p.stateReligionId = cleaned[0] ?? null;
      continue;
    }

    // 10% chance a merchant republic/oligarchy stays formally pluralist/secular
    if ((p.regime === 'republic' || p.regime === 'oligarchy') && rng.next() < 0.1) {
      p.officialReligionIds = [];
      p.stateReligionId = null;
      continue;
    }

    const cap = settlementById.get(p.capitalSettlementId);
    if (!cap) {
      const fallbackId = religions.find((r) => r.form !== 'mystery')?.id ?? religions[0]!.id;
      p.officialReligionIds = [fallbackId];
      p.stateReligionId = fallbackId;
      continue;
    }

    let bestId: number | null = null;
    let bestScore = -Infinity;

    for (const r of religions) {
      const hearth = settlementById.get(r.centerSettlementId);
      if (!hearth) continue;
      if (r.form === 'mystery') {
        // Only rare dark theocracies or magocracies adopt a mystery order seated in their own polity
        if (
          (p.regime !== 'theocracy' && p.regime !== 'magocracy') ||
          hearth.polityId !== p.id ||
          rng.next() >= 0.15
        ) {
          continue;
        }
      }
      const distKm = Math.max(10, haversineMeters(cap.lon, cap.lat, hearth.lon, hearth.lat, radius) / 1000);
      let score = 400 / (distKm + 80);
      if (hearth.polityId === p.id) score += 2.2;
      if (r.originCultureId === p.dominantCultureId) score += 1.4;
      if (r.form === 'sovereign') score += p.regime === 'theocracy' ? 1.2 : 0.4;
      if (r.form === 'patron' && hearth.id === cap.id) score += 2.8;
      if (r.form === 'animism') score -= 0.35;

      // Penalize adopting a place-bound religion whose ecology clashes with the polity's capital
      const hBiome = BIOMES[state.cells.biomeId[hearth.cellId]!] ?? 'temperate-grassland';
      const hElev = state.cells.elevationMeters[hearth.cellId] ?? 0;
      const hFlux = state.cells.runoffFlux[hearth.cellId] ?? 0;
      const rEcology = deriveReligionEcology(r, hBiome, hElev, hFlux, settlementHasHarbor(state, hearth));
      if (rEcology !== 'universal') {
        const capBiome = BIOMES[state.cells.biomeId[cap.cellId]!] ?? 'temperate-grassland';
        const capCompat = ecologicalCompatibility(
          rEcology,
          capBiome,
          state.cells.elevationMeters[cap.cellId] ?? 0,
          state.cells.runoffFlux[cap.cellId] ?? 0,
          settlementHasHarbor(state, cap),
        );
        if (capCompat < 0.45) {
          score -= 2.4 * (1 - capCompat);
        }
      }
      // Small deterministic tie-breaker from graph degree
      const hIdx = graph.idxById.get(hearth.id);
      if (hIdx !== undefined) score += Math.min(0.3, (graph.adj[hIdx]?.length ?? 0) * 0.05);

      if (score > bestScore) {
        bestScore = score;
        bestId = r.id;
      }
    }

    const chosen = bestId ?? religions.find((r) => r.form !== 'mystery')?.id ?? null;
    p.officialReligionIds = chosen !== null ? [chosen] : [];
    p.stateReligionId = chosen;
  }
}

function polityOfficialReligionWeight(pol: Polity | undefined, religionId: number): number {
  if (!pol) return 0;
  const list = pol.officialReligionIds;
  if (list && list.length > 0) {
    const idx = list.indexOf(religionId);
    if (idx === 0) return 1.0;
    if (idx > 0) return 0.5;
    return 0;
  }
  return pol.stateReligionId === religionId ? 1.0 : 0;
}

/**
 * Evaluates Pass 1 settlement shares to adopt co-official religions in pluralist/syncretic or
 * confederation/republic/oligarchy realms when a second compatible faith holds >= 25% of polity
 * population. Returns true if any polity's officialReligionIds changed.
 */
function assignCoOfficialReligions(
  state: WorldState,
  religions: readonly Religion[],
  passShares: readonly Record<number, number>[],
): boolean {
  const { polities, settlements } = state;
  const relById = new Map(religions.map((r) => [r.id, r]));
  let changed = false;

  for (const p of polities) {
    if (p.pinned) continue;
    const primaryId = p.officialReligionIds[0] ?? p.stateReligionId;
    if (primaryId === null) continue;
    const primary = relById.get(primaryId);
    if (!primary || primary.exclusivity === 'exclusive') continue;
    const eligibleRegime =
      p.regime === 'confederation' || p.regime === 'republic' || p.regime === 'oligarchy';
    const eligibleFaith = primary.exclusivity === 'pluralist' || primary.exclusivity === 'syncretic';
    if (!eligibleRegime && !eligibleFaith) continue;

    const popByRel = new Map<number, number>();
    let totalPop = 0;
    for (let i = 0; i < settlements.length; i++) {
      const s = settlements[i]!;
      if (s.polityId !== p.id) continue;
      const pop = Math.max(1, s.population);
      totalPop += pop;
      const sh = passShares[i] ?? {};
      for (const [k, v] of Object.entries(sh)) {
        if (v <= 0) continue;
        const rid = Number(k);
        popByRel.set(rid, (popByRel.get(rid) ?? 0) + pop * v);
      }
    }
    if (totalPop <= 0) continue;

    let bestSecondId: number | null = null;
    let bestSecondShare = 0;
    for (const [rid, pop] of popByRel.entries()) {
      if (rid === primaryId) continue;
      const rel = relById.get(rid);
      if (!rel || rel.form === 'mystery' || rel.exclusivity === 'exclusive') continue;
      const share = pop / totalPop;
      if (share >= 0.25 && (share > bestSecondShare || (share === bestSecondShare && (bestSecondId === null || rid < bestSecondId)))) {
        bestSecondShare = share;
        bestSecondId = rid;
      }
    }

    const nextOfficial = bestSecondId !== null ? [primaryId, bestSecondId] : [primaryId];
    if (
      nextOfficial.length !== p.officialReligionIds.length ||
      nextOfficial.some((id, idx) => p.officialReligionIds[idx] !== id)
    ) {
      p.officialReligionIds = nextOfficial;
      p.stateReligionId = nextOfficial[0] ?? null;
      changed = true;
    }
  }
  return changed;
}

function stateHierarchyBonus(regime: PolityRegime | undefined, tier: Settlement['administrativeTier'], form: ReligionForm): number {
  let base: number;
  switch (regime) {
    case 'theocracy':
      base = 1.15;
      break;
    case 'monarchy':
      base = 0.62;
      break;
    case 'stratocracy':
    case 'magocracy':
      base = 0.48;
      break;
    default:
      base = 0.28;
      break;
  }
  const tierMul =
    tier === 'capital' ? 1.35 : tier === 'provincial' ? 1.15 : tier === 'municipal' ? 0.95 : 0.72;
  const formMul = form === 'sovereign' ? 1.35 : form === 'patron' ? 1.1 : form === 'animism' ? 0.55 : 0.85;
  return base * tierMul * formMul;
}

/**
 * Computes raw unnormalized religious influence matrix: `raw[settlementIdx][religionIdx]`.
 */
function computeRawInfluences(
  state: WorldState,
  graph: SettlementGraph,
  religions: readonly Religion[],
): Float64Array[] {
  const { settlements, polities, cells, meta } = state;
  const sCount = settlements.length;
  const rCount = religions.length;
  const raw: Float64Array[] = Array.from({ length: sCount }, () => new Float64Array(rCount));
  if (sCount === 0 || rCount === 0) return raw;

  const polityById = new Map(polities.map((p) => [p.id, p]));
  const radius = meta.planetRadiusMeters;

  // Precompute settlement attributes
  const sBiome = new Uint8Array(sCount);
  const sElev = new Float32Array(sCount);
  const sFlux = new Float32Array(sCount);
  const sHarbor = new Uint8Array(sCount);
  const sTradeSum = new Float32Array(sCount);
  for (let i = 0; i < sCount; i++) {
    const s = settlements[i]!;
    sBiome[i] = cells.biomeId[s.cellId] ?? 0;
    sElev[i] = cells.elevationMeters[s.cellId] ?? 0;
    sFlux[i] = cells.runoffFlux[s.cellId] ?? 0;
    sHarbor[i] = settlementHasHarbor(state, s) ? 1 : 0;
    let tSum = 0;
    for (const e of graph.adj[i]!) tSum += e.trade;
    sTradeSum[i] = tSum;
  }

  const dist = new Float64Array(sCount);

  for (let ri = 0; ri < rCount; ri++) {
    const r = religions[ri]!;
    const hearthIdx = graph.idxById.get(r.centerSettlementId);
    if (hearthIdx === undefined) continue;

    const hearth = settlements[hearthIdx]!;
    const hearthBiomeId = sBiome[hearthIdx]!;
    const hearthBiome = BIOMES[hearthBiomeId] ?? 'temperate-grassland';
    const rEcology = deriveReligionEcology(
      r,
      hearthBiome,
      sElev[hearthIdx]!,
      sFlux[hearthIdx]!,
      sHarbor[hearthIdx] === 1,
    );
    const borderMul = BORDER_MULTIPLIER[r.outreach];
    const expansionism = Math.max(0.4, r.expansionism || 1);

    dist.fill(Infinity);
    dist[hearthIdx] = 0;
    const heap = new MinHeap();
    heap.push(hearthIdx, 0);

    while (heap.size > 0) {
      const d = heap.peekKey();
      const u = heap.popId();
      if (d > dist[u]!) continue;

      const su = settlements[u]!;
      const edges = graph.adj[u]!;
      for (let ei = 0; ei < edges.length; ei++) {
        const edge = edges[ei]!;
        const v = edge.toIdx;
        const sv = settlements[v]!;
        let cost = edge.baseCost;

        // Cultural & political friction (modulated by outreach & paradigm)
        const crossesPolity = su.polityId !== sv.polityId;
        const crossesCulture = su.cultureId !== sv.cultureId;
        const vPolity = polityById.get(sv.polityId);

        if (crossesPolity) {
          cost *= vPolity?.stateReligionId === r.id ? 0.78 : borderMul.polity;
        }
        if (crossesCulture) {
          if (r.form === 'animism') {
            // Animism follows ecology more than culture, but still slows across foreign peoples
            cost *= 1.45;
          } else if (r.form === 'veneration') {
            cost *= sv.cultureId === r.originCultureId ? 0.55 : 3.2;
          } else {
            cost *= borderMul.culture;
          }
        }

        // Paradigm-specific edge mechanics & ecological affinity
        const vBiome = BIOMES[sBiome[v]!] ?? 'temperate-grassland';
        const vEcoCompat =
          rEcology !== 'universal'
            ? ecologicalCompatibility(rEcology, vBiome, sElev[v]!, sFlux[v]!, sHarbor[v] === 1)
            : 1.0;

        if (r.form === 'animism') {
          cost *= vEcoCompat >= 0.85 ? 0.92 : Math.min(4.2, 1.15 / Math.max(0.22, vEcoCompat));
        } else if (r.form === 'veneration') {
          if (sv.cultureId === r.originCultureId) {
            cost *= edge.medium === 'sea' ? 0.48 : 0.45;
          } else {
            cost *= 2.4;
          }
        } else if (r.form === 'patron') {
          if (edge.medium === 'sea' || edge.medium === 'open-sea') cost *= rEcology === 'maritime' ? 1.25 : 4.0;
          else if (rEcology !== 'universal' && vEcoCompat < 0.5) cost *= 1.9;
        } else if (r.form === 'discipline') {
          if (sv.population >= 6_000 || sElev[v]! >= 600 || sv.administrativeTier !== 'none') {
            cost *= 0.6;
          } else {
            cost *= 1.35;
          }
          if (rEcology !== 'universal' && vEcoCompat < 0.5) cost *= 1.5;
        } else if (r.form === 'mystery') {
          if (edge.trade >= 0.5 || edge.medium === 'sea') cost *= 0.62;
        } else if (r.form === 'sovereign' && polityOfficialReligionWeight(vPolity, r.id) > 0) {
          cost *= polityOfficialReligionWeight(vPolity, r.id) >= 1 ? 0.72 : 0.85;
        } else if (rEcology !== 'universal' && vEcoCompat < 0.5) {
          cost *= 1.65;
        }

        const nextD = d + Math.max(1, cost);
        if (nextD < dist[v]!) {
          dist[v] = nextD;
          heap.push(v, nextD);
        }
      }
    }

    // Convert effective distance + paradigm affinities into raw influence scores
    const scaleKm =
      r.form === 'sovereign'
        ? 410 * expansionism
        : r.form === 'pantheon'
          ? 360 * expansionism
          : r.form === 'discipline'
            ? 380 * expansionism
            : r.form === 'communion'
              ? 340 * expansionism
              : r.form === 'patron'
                ? 220 * expansionism
                : r.form === 'mystery'
                  ? 240 * expansionism
                  : r.form === 'animism'
                    ? 210 * expansionism
                    : 300 * expansionism;
    const maxReachEff = scaleKm * (r.form === 'animism' ? 2.8 : r.form === 'mystery' ? 2.5 : 3.4);

    for (let i = 0; i < sCount; i++) {
      const s = settlements[i]!;
      const pol = polityById.get(s.polityId);
      const stateWeight = polityOfficialReligionWeight(pol, r.id);
      const isStateFaith = stateWeight > 0;

      // Mystery orders skip small villages (< 2500) unless state-adopted
      if (r.form === 'mystery' && s.population < 2_500 && !isStateFaith) {
        raw[i]![ri] = 0;
        continue;
      }

      const effD = dist[i]!;
      const withinReach = Number.isFinite(effD) && (effD <= maxReachEff || isStateFaith || (r.form === 'veneration' && s.cultureId === r.originCultureId));
      let score = withinReach && Number.isFinite(effD) ? detExp(-effD / scaleKm) : 0;

      if (i === hearthIdx) {
        score = Math.max(score, r.form === 'patron' ? 2.6 : r.form === 'mystery' ? 0.85 : 1.55);
      }

      let patronRadial = 1;
      const iBiome = BIOMES[sBiome[i]!] ?? 'temperate-grassland';
      const iEcoCompat =
        rEcology !== 'universal'
          ? ecologicalCompatibility(rEcology, iBiome, sElev[i]!, sFlux[i]!, sHarbor[i] === 1)
          : 1.0;

      if (r.form === 'patron') {
        const directKm = haversineMeters(hearth.lon, hearth.lat, s.lon, s.lat, radius) / 1000;
        patronRadial = detExp(-directKm / (210 * expansionism));
        score = score * 0.55 + patronRadial * 0.75 * (i === hearthIdx ? 2.0 : 1.0);
        if (rEcology !== 'universal' && i !== hearthIdx) {
          score *= 0.45 + 0.55 * iEcoCompat;
        }
      } else if (r.form === 'animism') {
        if (iEcoCompat >= 0.85 && effD < 520) {
          score += i === hearthIdx ? 0.5 : 0.28 * detExp(-effD / 360);
        } else if (iEcoCompat < 0.85) {
          score *= iEcoCompat;
        }
      } else if (r.form === 'veneration') {
        if (s.cultureId === r.originCultureId) {
          score += i === hearthIdx ? 0.45 : 0.32 * detExp(-effD / 520);
        } else {
          score *= 0.22;
        }
      } else if (r.form === 'discipline') {
        if (s.population >= 6_000 || sElev[i]! >= 600 || s.administrativeTier !== 'none') {
          score *= 1.4;
        } else if (s.population < 2_500 && sElev[i]! < 450) {
          score *= 0.45;
        }
        if (rEcology !== 'universal' && i !== hearthIdx) {
          score *= 0.55 + 0.45 * iEcoCompat;
        }
      } else if (r.form === 'pantheon') {
        score *= 1 + Math.min(0.28, sTradeSum[i]! * 0.12);
        if (rEcology !== 'universal' && i !== hearthIdx) {
          score *= 0.55 + 0.45 * iEcoCompat;
        }
      } else if (r.form === 'mystery') {
        const urbanPull =
          (s.population >= 15_000 ? 0.48 : s.population >= 6_000 ? 0.24 : 0.09) +
          (sHarbor[i] ? 0.14 : 0) +
          s.economy.inequality * 0.22 +
          Math.min(0.18, sTradeSum[i]! * 0.09);
        score *= urbanPull;
      }

      if (isStateFaith) {
        const stateBonus = stateHierarchyBonus(pol?.regime, s.administrativeTier, r.form) * stateWeight;
        // A physical patron's state authority also weakens far from its seat
        score += r.form === 'patron' ? stateBonus * (0.35 + 0.65 * patronRadial) : stateBonus;
      }

      raw[i]![ri] = score;
    }
  }

  // Communion network-density / critical-mass reinforcement (2 consensus relaxation passes)
  for (let ri = 0; ri < rCount; ri++) {
    if (religions[ri]!.form !== 'communion') continue;
    for (let pass = 0; pass < 2; pass++) {
      const shares = new Float64Array(sCount);
      for (let i = 0; i < sCount; i++) {
        let sum = 0;
        for (let k = 0; k < rCount; k++) sum += raw[i]![k]!;
        shares[i] = sum > 1e-9 ? raw[i]![ri]! / sum : 0;
      }
      const nextCol = new Float64Array(sCount);
      for (let i = 0; i < sCount; i++) {
        const edges = graph.adj[i]!;
        if (edges.length === 0) {
          nextCol[i] = raw[i]![ri]!;
          continue;
        }
        let commSum = 0;
        let strongNeighbors = 0;
        for (let ei = 0; ei < edges.length; ei++) {
          const e = edges[ei]!;
          const w = 1 / (1 + e.baseCost / 180);
          const ns = shares[e.toIdx]!;
          commSum += w * ns;
          if (ns >= 0.25) strongNeighbors++;
        }
        const resonance = Math.min(2.4, commSum);
        const clusterBonus = strongNeighbors >= 2 ? 0.35 * resonance * Math.min(2, strongNeighbors - 1) : 0;
        nextCol[i] = raw[i]![ri]! * (0.72 + 0.65 * resonance) + clusterBonus;
      }
      for (let i = 0; i < sCount; i++) {
        raw[i]![ri] = nextCol[i]!;
      }
    }
  }

  return raw;
}

function normalizeSettlementShares(
  state: WorldState,
  religions: readonly Religion[],
  raw: readonly Float64Array[],
  writeToSettlements: boolean,
): Array<Record<number, number>> {
  const { settlements, polities } = state;
  const polityById = new Map(polities.map((p) => [p.id, p]));
  const result: Array<Record<number, number>> = new Array(settlements.length);
  const rCount = religions.length;

  for (let i = 0; i < settlements.length; i++) {
    const s = settlements[i]!;
    if (writeToSettlements && s.pinned && Object.keys(s.religionShares).length > 0) {
      result[i] = { ...s.religionShares };
      continue;
    }

    const pol = polityById.get(s.polityId);
    const weights = new Float64Array(rCount);
    let total = 0;
    let maxRaw = 0;
    for (let ri = 0; ri < rCount; ri++) {
      if (raw[i]![ri]! > maxRaw) maxRaw = raw[i]![ri]!;
    }
    const minRawThreshold = Math.min(0.04, maxRaw * 0.15);
    for (let ri = 0; ri < rCount; ri++) {
      const v = raw[i]![ri]!;
      if (v <= 0 || v < minRawThreshold) continue;
      const exp = EXCLUSIVITY_EXPONENT[religions[ri]!.exclusivity];
      const w = detPow(v, exp);
      weights[ri] = w;
      total += w;
    }

    // Fallback: if all scores underflowed to 0, assign 100% to polity state religion or first non-mystery
    if (total <= 1e-12) {
      const fallbackId =
        pol?.stateReligionId ?? religions.find((r) => r.form !== 'mystery')?.id ?? religions[0]?.id ?? 1;
      const shares = { [fallbackId]: 1 };
      result[i] = shares;
      if (writeToSettlements) s.religionShares = shares;
      continue;
    }

    // Initial normalized shares + mystery cap (5..25% unless state-adopted)
    const shares = new Float64Array(rCount);
    let cappedTotal = 0;
    let uncappedTotal = 0;
    for (let ri = 0; ri < rCount; ri++) {
      const sh = weights[ri]! / total;
      const r = religions[ri]!;
      if (r.form === 'mystery' && pol?.stateReligionId !== r.id) {
        const cap = Math.min(0.25, Math.max(0.05, 0.08 + s.economy.inequality * 0.22));
        if (sh > cap) {
          shares[ri] = cap;
          cappedTotal += cap;
          continue;
        }
      }
      shares[ri] = sh;
      uncappedTotal += sh;
    }
    if (cappedTotal > 0 && uncappedTotal > 1e-9) {
      const scale = (1 - cappedTotal) / uncappedTotal;
      for (let ri = 0; ri < rCount; ri++) {
        const r = religions[ri]!;
        if (r.form === 'mystery' && pol?.stateReligionId !== r.id && shares[ri]! >= 0.05) {
          const cap = Math.min(0.25, Math.max(0.05, 0.08 + s.economy.inequality * 0.22));
          if (Math.abs(shares[ri]! - cap) < 1e-9) continue;
        }
        shares[ri] = shares[ri]! * scale;
      }
    }

    // Drop dust (< 0.03), always keeping at least the single strongest faith
    let bestIdx = 0;
    for (let ri = 1; ri < rCount; ri++) {
      if (shares[ri]! > shares[bestIdx]!) bestIdx = ri;
    }
    let keptSum = 0;
    for (let ri = 0; ri < rCount; ri++) {
      if (ri !== bestIdx && shares[ri]! < 0.03) {
        shares[ri] = 0;
      } else {
        keptSum += shares[ri]!;
      }
    }

    // Re-enforce mystery cap so mystery orders stay true minorities (never #1 plurality unless state-adopted)
    const out: Record<number, number> = {};
    let roundedSum = 0;
    let topRid = religions[bestIdx]!.id;
    let topVal = -1;
    const entries: Array<{ rid: number; val: number; isCappedMystery: boolean }> = [];

    for (let ri = 0; ri < rCount; ri++) {
      if (shares[ri]! <= 0) continue;
      const r = religions[ri]!;
      let val = shares[ri]! / keptSum;
      const isCappedMystery = r.form === 'mystery' && pol?.stateReligionId !== r.id;
      if (isCappedMystery && val > 0.25) val = 0.25;
      entries.push({ rid: r.id, val, isCappedMystery });
    }

    // Ensure non-state mystery orders stay true minorities (never #1 plurality, and combined <= 25%)
    const maxNonMyst = entries
      .filter((e) => !e.isCappedMystery)
      .reduce((m, e) => (e.val > m ? e.val : m), 0);
    if (maxNonMyst > 0) {
      let totalMyst = 0;
      for (const e of entries) {
        if (e.isCappedMystery) {
          if (e.val > maxNonMyst * 0.8) {
            e.val = Math.min(0.25, maxNonMyst * 0.8);
          }
          totalMyst += e.val;
        }
      }
      if (totalMyst > 0.25) {
        const mScale = 0.25 / totalMyst;
        for (const e of entries) {
          if (e.isCappedMystery) e.val *= mScale;
        }
      }
    }

    // Re-normalize non-mystery entries if any mystery was clamped to 0.25
    const entrySum = entries.reduce((acc, e) => acc + e.val, 0);
    if (Math.abs(entrySum - 1) > 1e-9) {
      const nonMystSum = entries.filter((e) => !e.isCappedMystery).reduce((acc, e) => acc + e.val, 0);
      const mystSum = entrySum - nonMystSum;
      if (nonMystSum > 1e-9) {
        const scale = (1 - mystSum) / nonMystSum;
        for (const e of entries) {
          if (!e.isCappedMystery) e.val *= scale;
        }
      } else {
        for (const e of entries) e.val /= entrySum;
      }
    }

    for (const e of entries) {
      const rounded = Math.round(e.val * 10_000) / 10_000;
      out[e.rid] = rounded;
      roundedSum += rounded;
      if (!e.isCappedMystery && rounded > topVal) {
        topVal = rounded;
        topRid = e.rid;
      }
    }
    if (topVal < 0) topRid = entries[0]!.rid;
    const residual = Math.round((1 - roundedSum) * 10_000) / 10_000;
    if (residual !== 0) {
      out[topRid] = Math.round((out[topRid]! + residual) * 10_000) / 10_000;
    }

    result[i] = out;
    if (writeToSettlements) s.religionShares = out;
  }

  return result;
}

function spawnEmergentReligions(
  state: WorldState,
  graph: SettlementGraph,
  religions: Religion[],
  pass1Shares: readonly Record<number, number>[],
  rng: Prng,
): boolean {
  const { settlements, meta } = state;
  if (settlements.length < 10) return false;

  const radius = meta.planetRadiusMeters;
  const usedIds = new Set(religions.map((r) => r.id));
  const usedNames = new Set(religions.map((r) => r.name));
  const usedColors = new Set(religions.map((r) => r.colorHex.toLowerCase()));
  const usedHearths = new Set(religions.map((r) => r.centerSettlementId));
  let nextId = 1;
  const allocId = (): number => {
    while (usedIds.has(nextId)) nextId++;
    usedIds.add(nextId);
    return nextId++;
  };

  let spawned = false;

  // 1. Schisms (0..2): widespread sovereign/pantheon faiths split in prosperous distant cities
  const pluralityCounts = new Map<number, number>();
  for (let i = 0; i < settlements.length; i++) {
    let bestRid = 0;
    let bestShare = 0;
    for (const [k, v] of Object.entries(pass1Shares[i]!)) {
      if (v > bestShare) {
        bestShare = v;
        bestRid = Number(k);
      }
    }
    if (bestRid > 0) pluralityCounts.set(bestRid, (pluralityCounts.get(bestRid) ?? 0) + 1);
  }

  const schismParents = religions
    .filter(
      (r) =>
        (r.form === 'sovereign' || r.form === 'pantheon') &&
        r.originKind === 'original' &&
        (pluralityCounts.get(r.id) ?? 0) >= 8,
    )
    .sort((a, b) => (pluralityCounts.get(b.id) ?? 0) - (pluralityCounts.get(a.id) ?? 0));

  let schismCount = 0;
  for (const parent of schismParents) {
    if (schismCount >= 2) break;
    const pHearthIdx = graph.idxById.get(parent.centerSettlementId);
    if (pHearthIdx === undefined) continue;
    const pHearth = settlements[pHearthIdx]!;

    let bestCand: Settlement | null = null;
    let bestScore = -Infinity;
    for (let i = 0; i < settlements.length; i++) {
      const s = settlements[i]!;
      if (usedHearths.has(s.id)) continue;
      const share = pass1Shares[i]![parent.id] ?? 0;
      if (share < 0.3) continue;
      if (s.population < 5_000 && s.administrativeTier !== 'capital' && s.administrativeTier !== 'provincial') continue;
      const distKm = haversineMeters(pHearth.lon, pHearth.lat, s.lon, s.lat, radius) / 1000;
      const foreignPolity = s.polityId !== pHearth.polityId;
      if (distKm < 260 && !foreignPolity) continue;

      const score = distKm * 0.6 + Math.sqrt(s.population) * 1.4 + (foreignPolity ? 220 : 0) + share * 180;
      if (score > bestScore) {
        bestScore = score;
        bestCand = s;
      }
    }

    if (!bestCand) continue;
    usedHearths.add(bestCand.id);
    const id = allocId();
    const namebase = resolveNamebaseForCulture(state, bestCand.cultureId);
    const ctx: ReligionNamingContext = { ...buildNamingContext(state, bestCand), parentName: parent.name };
    const deities = generateDeitySet(namebase, parent.form, rng, ctx);
    const name = generateReligionName(namebase, parent.form, 'schism', deities, rng, ctx, usedNames);
    const exclusivity: ReligionExclusivity = parent.exclusivity === 'exclusive' ? 'exclusive' : 'pluralist';
    const outreach: ReligionOutreach = parent.outreach;
    const tenets = generateReligionTenets(parent.form, exclusivity, outreach, rng, ctx);
    const colorHex = pickPaletteColor(usedColors, new Set([parent.colorHex.toLowerCase()]), id - 1);

    religions.push({
      id,
      name,
      form: parent.form,
      exclusivity,
      outreach,
      originKind: 'schism',
      parentReligionId: parent.id,
      deities,
      tenets,
      centerSettlementId: bestCand.id,
      holySiteSettlementIds: [],
      originCultureId: bestCand.cultureId > 0 ? bestCand.cultureId : undefined,
      expansionism: Number(Math.max(0.75, parent.expansionism * 0.92).toFixed(3)),
      colorHex,
      isCult: false,
      pinned: false,
    });
    schismCount++;
    spawned = true;
  }

  // 2. Syncretic branches (0..2): trade crossroads where two non-exclusive, non-mystery faiths collide
  const relById = new Map(religions.map((r) => [r.id, r]));
  const crossroads: Array<{ s: Settlement; a: Religion; b: Religion; score: number }> = [];
  for (let i = 0; i < settlements.length; i++) {
    const s = settlements[i]!;
    if (usedHearths.has(s.id) || s.population < 3_500) continue;
    const sorted = Object.entries(pass1Shares[i]!)
      .map(([k, v]) => ({ r: relById.get(Number(k)), v }))
      .filter((x): x is { r: Religion; v: number } => Boolean(x.r && x.r.form !== 'mystery' && x.r.exclusivity !== 'exclusive'))
      .sort((a, b) => b.v - a.v);
    if (sorted.length < 2) continue;
    const first = sorted[0]!;
    const second = sorted[1]!;
    if (first.v >= 0.25 && second.v >= 0.25) {
      const deg = graph.adj[i]?.length ?? 0;
      crossroads.push({
        s,
        a: first.r,
        b: second.r,
        score: (first.v + second.v) * 100 + deg * 25 + Math.sqrt(s.population) * 0.8,
      });
    }
  }
  crossroads.sort((x, y) => y.score - x.score);

  let syncreticCount = 0;
  for (const cr of crossroads) {
    if (syncreticCount >= 2) break;
    if (usedHearths.has(cr.s.id)) continue;
    usedHearths.add(cr.s.id);
    const id = allocId();
    const form: ReligionForm = cr.a.form === 'discipline' || cr.b.form === 'discipline' ? 'discipline' : 'pantheon';
    const namebase = resolveNamebaseForCulture(state, cr.s.cultureId);
    const ctx: ReligionNamingContext = {
      ...buildNamingContext(state, cr.s),
      parentName: cr.a.name,
      secondaryParentName: cr.b.name,
    };
    const deities = generateDeitySet(namebase, form, rng, ctx);
    const name = generateReligionName(namebase, form, 'syncretic', deities, rng, ctx, usedNames);
    const tenets = generateReligionTenets(form, 'syncretic', 'communal', rng, ctx);
    const avoid = new Set([cr.a.colorHex.toLowerCase(), cr.b.colorHex.toLowerCase()]);
    const colorHex = pickPaletteColor(usedColors, avoid, id - 1);

    religions.push({
      id,
      name,
      form,
      exclusivity: 'syncretic',
      outreach: 'communal',
      originKind: 'syncretic',
      parentReligionId: cr.a.id,
      secondaryParentReligionId: cr.b.id,
      deities,
      tenets,
      centerSettlementId: cr.s.id,
      holySiteSettlementIds: [],
      originCultureId: cr.s.cultureId > 0 ? cr.s.cultureId : undefined,
      expansionism: Number(rng.range(0.8, 1.1).toFixed(3)),
      colorHex,
      isCult: false,
      pinned: false,
    });
    syncreticCount++;
    spawned = true;
  }

  return spawned;
}

function assignHolySites(state: WorldState, religions: Religion[]): void {
  const { settlements, polities, cells } = state;
  const polityById = new Map(polities.map((p) => [p.id, p]));

  for (const r of religions) {
    if (r.pinned && r.holySiteSettlementIds.length > 0) continue;
    r.holySiteSettlementIds = [];
    if (r.form === 'mystery') continue;

    let pluralityCount = 0;
    const candidates: Array<{ id: number; score: number }> = [];

    for (const s of settlements) {
      const share = s.religionShares[r.id] ?? 0;
      if (share <= 0) continue;

      let isPlurality = true;
      for (const [k, v] of Object.entries(s.religionShares)) {
        if (Number(k) !== r.id && v > share) {
          isPlurality = false;
          break;
        }
      }
      if (isPlurality) pluralityCount++;
      if (s.id === r.centerSettlementId) continue;
      if (share < 0.35) continue;

      const pol = polityById.get(s.polityId);
      const isAdoptingCapital = s.administrativeTier === 'capital' && pol?.stateReligionId === r.id;
      const elev = cells.elevationMeters[s.cellId] ?? 0;
      let score = share * 100 + Math.sqrt(s.population) * 0.9;
      if (isAdoptingCapital) score += pol?.regime === 'theocracy' ? 240 : 150;
      if (r.form === 'discipline' && elev >= 600) score += 130;
      if (r.form === 'pantheon' && settlementHasHarbor(state, s)) score += 90;
      if (s.administrativeTier === 'provincial') score += 50;

      if (isAdoptingCapital || s.population >= 6_000 || (r.form === 'discipline' && elev >= 600)) {
        candidates.push({ id: s.id, score });
      }
    }

    if (pluralityCount < 4) continue;
    candidates.sort((a, b) => b.score - a.score);
    const maxSites = Math.min(3, Math.floor(pluralityCount / 5) + 1);
    r.holySiteSettlementIds = candidates.slice(0, maxSites).map((c) => c.id);
  }
}

/**
 * Runs one reverse-Dijkstra pass from a religion's holy destinations and accumulates pilgrimage flow
 * onto graph edges. O(R * E log V), < 0.3 ms on typical worlds.
 */
function accumulatePilgrimagePass(
  state: WorldState,
  graph: SettlementGraph,
  routeFlows: Float64Array,
): void {
  const { settlements, religions } = state;
  const sCount = settlements.length;
  if (sCount === 0 || religions.length === 0) return;

  const dist = new Float64Array(sCount);
  const parentNode = new Int32Array(sCount);
  const parentRoute = new Int32Array(sCount);

  for (const r of religions) {
    if (r.form === 'mystery') continue;
    const hearthIdx = graph.idxById.get(r.centerSettlementId);
    if (hearthIdx === undefined) continue;

    const patronBoost = r.form === 'patron' ? 1.6 : 1.0;

    // Multi-source reverse Dijkstra from hearth (0 cost) + elevated holy sites (slight preference offset)
    dist.fill(Infinity);
    parentNode.fill(-1);
    parentRoute.fill(-1);
    const heap = new MinHeap();
    dist[hearthIdx] = 0;
    heap.push(hearthIdx, 0);

    for (const hsId of r.holySiteSettlementIds) {
      const hsIdx = graph.idxById.get(hsId);
      if (hsIdx === undefined || hsIdx === hearthIdx) continue;
      // Offset ensures nearby pilgrims go to local holy see while hearth remains primary draw
      const offset = 120;
      if (offset < dist[hsIdx]!) {
        dist[hsIdx] = offset;
        heap.push(hsIdx, offset);
      }
    }

    while (heap.size > 0) {
      const d = heap.peekKey();
      const u = heap.popId();
      if (d > dist[u]!) continue;
      const edges = graph.adj[u]!;
      for (let ei = 0; ei < edges.length; ei++) {
        const edge = edges[ei]!;
        const v = edge.toIdx;
        const nd = d + Math.max(1, edge.baseCost);
        if (nd < dist[v]!) {
          dist[v] = nd;
          parentNode[v] = u;
          parentRoute[v] = edge.routeIdx;
          heap.push(v, nd);
        }
      }
    }

    for (let i = 0; i < sCount; i++) {
      if (parentNode[i] === -1) continue;
      const s = settlements[i]!;
      const share = s.religionShares[r.id] ?? 0;
      if (share < 0.15) continue;
      const d = dist[i]!;
      if (!Number.isFinite(d)) continue;
      const demand = Math.sqrt(Math.max(100, s.population)) * share * patronBoost * detExp(-d / 950);
      if (demand <= 1e-4) continue;

      let cur = i;
      let steps = 0;
      while (parentNode[cur] !== -1 && steps < sCount) {
        const rIdx = parentRoute[cur]!;
        if (rIdx >= 0) {
          routeFlows[rIdx] = routeFlows[rIdx]! + demand;
        }
        cur = parentNode[cur]!;
        steps++;
      }
    }
  }
}

/**
 * Two-pass pilgrimage routing:
 * 1) Surface pass over Phase 1 routes (`land`/`river`/`sea`, using `surfaceBeforeRail ?? surface`),
 *    updating ONLY unpinned surface routes so surface traffic stays invariant to transportTech toggles.
 * 2) Transit pass (only when rail/airship/teleportation routes exist) over all active routes,
 *    updating ONLY unpinned transit routes.
 */
export function computePilgrimageTraffic(state: WorldState): void {
  const { routes } = state;
  if (routes.length === 0 || state.religions.length === 0) return;

  // Pass 1: Surface routes only
  const surfaceGraph = buildSettlementGraph(state, false);
  const surfaceFlows = new Float64Array(routes.length);
  accumulatePilgrimagePass(state, surfaceGraph, surfaceFlows);

  let maxSurface = 0;
  for (let i = 0; i < routes.length; i++) {
    if (isSurfaceRoute(routes[i]!) && surfaceFlows[i]! > maxSurface) {
      maxSurface = surfaceFlows[i]!;
    }
  }
  const surfaceDenom = maxSurface > 0 ? detLog1p(maxSurface) : 1;
  for (let i = 0; i < routes.length; i++) {
    const r = routes[i]!;
    if (r.pinned || !isSurfaceRoute(r)) continue;
    r.traffic.pilgrimage = maxSurface > 0 ? Number((detLog1p(surfaceFlows[i]!) / surfaceDenom).toFixed(4)) : 0;
  }

  // Pass 2: Transit routes (rail, airship, teleportation) if any exist
  let hasTransit = false;
  for (let i = 0; i < routes.length; i++) {
    if (!isSurfaceRoute(routes[i]!)) {
      hasTransit = true;
      break;
    }
  }
  if (!hasTransit) return;

  const allGraph = buildSettlementGraph(state, true);
  const allFlows = new Float64Array(routes.length);
  accumulatePilgrimagePass(state, allGraph, allFlows);

  let maxAll = 0;
  for (let i = 0; i < routes.length; i++) {
    if (allFlows[i]! > maxAll) maxAll = allFlows[i]!;
  }
  const allDenom = maxAll > 0 ? detLog1p(maxAll) : 1;
  for (let i = 0; i < routes.length; i++) {
    const r = routes[i]!;
    if (r.pinned || isSurfaceRoute(r)) continue;
    r.traffic.pilgrimage = maxAll > 0 ? Number((detLog1p(allFlows[i]!) / allDenom).toFixed(4)) : 0;
  }
}

/**
 * Projects full, unbounded settlement religion shares onto `WorldCells` using Dial's 4-bucket
 * integer Dijkstra and CSR typed arrays (`religionShareOffsets` / `religionShareIds` /
 * `religionShareWeights`), with an uninhabited-island nearest-settlement fallback so 100% of dry
 * land cells receive valid faiths. Respects `PIN_RELIGION`.
 */
export function projectReligionsToCells(state: WorldState): void {
  const { mesh, cells, settlements } = state;
  const n = mesh.cellCount;

  const prevOffsets = cells.religionShareOffsets;
  const prevIds = cells.religionShareIds;
  const prevWeights = cells.religionShareWeights;
  const hasPrevCsr = prevOffsets.length === n + 1;

  if (settlements.length === 0 || state.religions.length === 0) {
    const newOffsets = new Uint32Array(n + 1);
    let totalPinned = 0;
    for (let c = 0; c < n; c++) {
      const isDry = cells.elevationMeters[c]! >= 0 && cells.waterbodyId[c] === -1;
      const keep = isDry && (cells.pinnedMask[c]! & PIN_RELIGION) !== 0;
      if (!keep) {
        cells.religionId[c] = 0;
      } else if (hasPrevCsr) {
        totalPinned += prevOffsets[c + 1]! - prevOffsets[c]!;
      }
      newOffsets[c + 1] = totalPinned;
    }
    const newIds = new Uint16Array(totalPinned);
    const newWeights = new Uint8Array(totalPinned);
    if (totalPinned > 0 && hasPrevCsr) {
      for (let c = 0; c < n; c++) {
        const dst = newOffsets[c]!;
        const cnt = newOffsets[c + 1]! - dst;
        if (cnt === 0) continue;
        const src = prevOffsets[c]!;
        for (let k = 0; k < cnt; k++) {
          newIds[dst + k] = prevIds[src + k]!;
          newWeights[dst + k] = prevWeights[src + k]!;
        }
      }
    }
    cells.religionShareOffsets = newOffsets;
    cells.religionShareIds = newIds;
    cells.religionShareWeights = newWeights;
    return;
  }

  // Precompute unbounded sorted religion CSR per settlement (all faiths with share > 0)
  const sCount = settlements.length;
  const sOffsets = new Uint32Array(sCount + 1);
  const sIdsList: number[] = [];
  const sWeightsList: number[] = [];
  const sPolity = new Uint16Array(sCount);
  for (let i = 0; i < sCount; i++) {
    const s = settlements[i]!;
    sPolity[i] = s.polityId;
    const sorted = Object.entries(s.religionShares)
      .map(([k, v]) => [Number(k), v] as const)
      .filter(([, v]) => v > 0)
      .sort((a, b) => b[1] - a[1] || a[0] - b[0]);
    for (let k = 0; k < sorted.length; k++) {
      const [rid, share] = sorted[k]!;
      sIdsList.push(rid);
      sWeightsList.push(Math.min(255, Math.max(1, Math.round(share * 255))));
    }
    sOffsets[i + 1] = sIdsList.length;
  }
  const sIds = Uint16Array.from(sIdsList);
  const sWeights = Uint8Array.from(sWeightsList);

  // Dial's 4-bucket integer Dijkstra with pre-allocated Int32Array buckets (zero JS array churn)
  const INF = 0x3fffffff;
  const dist = new Int32Array(n);
  dist.fill(INF);
  const owner = new Int32Array(n);
  owner.fill(-1);
  const bCap = Math.max(256, n);
  const b0 = new Int32Array(bCap);
  const b1 = new Int32Array(bCap);
  const b2 = new Int32Array(bCap);
  const b3 = new Int32Array(bCap);
  const buckets = [b0, b1, b2, b3] as const;
  const bLen = new Int32Array(4);
  let queued = 0;

  for (let i = 0; i < sCount; i++) {
    const c = settlements[i]!.cellId;
    if (c < 0 || c >= n) continue;
    if (cells.elevationMeters[c]! < 0 || cells.waterbodyId[c] !== -1) continue;
    if (dist[c]! > 0) {
      dist[c] = 0;
      owner[c] = i;
      b0[bLen[0]!] = c;
      bLen[0] = bLen[0]! + 1;
      queued++;
    }
  }

  const elevArr = cells.elevationMeters;
  const wbArr = cells.waterbodyId;
  const polArr = cells.polityId;
  const offsets = mesh.cellNeighborOffsets;
  const nbIds = mesh.cellNeighborIds;

  let curDist = 0;
  while (queued > 0) {
    const slot = curDist & 3;
    const len = bLen[slot]!;
    if (len === 0) {
      curDist++;
      continue;
    }
    const bucket = buckets[slot]!;
    bLen[slot] = 0;
    for (let bi = 0; bi < len; bi++) {
      const c = bucket[bi]!;
      queued--;
      if (dist[c]! < curDist) continue;
      const ownIdx = owner[c]!;
      const ownPol = sPolity[ownIdx]!;
      const start = offsets[c]!;
      const end = offsets[c + 1]!;
      for (let i = start; i < end; i++) {
        const nb = nbIds[i]!;
        if (elevArr[nb]! < 0 || wbArr[nb] !== -1) continue;
        const nd = curDist + (polArr[nb] === ownPol ? 2 : 3);
        if (nd < dist[nb]!) {
          dist[nb] = nd;
          owner[nb] = ownIdx;
          const nSlot = nd & 3;
          const nPos = bLen[nSlot]!;
          if (nPos < bCap) {
            buckets[nSlot]![nPos] = nb;
            bLen[nSlot] = nPos + 1;
            queued++;
          }
        }
      }
    }
    curDist++;
  }

  const pinArr = cells.pinnedMask;
  const relArr = cells.religionId;
  const cellLon = mesh.cellLon;
  const cellLat = mesh.cellLat;

  // Pre-extract settlement coordinates into flat arrays for fast uninhabited-island lookup
  const sLon = new Float64Array(sCount);
  const sLat = new Float64Array(sCount);
  let meanLat = 0;
  for (let i = 0; i < sCount; i++) {
    sLon[i] = settlements[i]!.lon;
    sLat[i] = settlements[i]!.lat;
    meanLat += sLat[i]!;
  }
  meanLat /= Math.max(1, sCount);
  // Cheap deterministic cos(meanLat) approximation (squared equirectangular metric, zero trig per cell)
  const radLat = (meanLat * Math.PI) / 180;
  const cosLat = Math.max(0.2, 1 - (radLat * radLat) / 2 + (radLat * radLat * radLat * radLat) / 24);
  const cosLatSq = cosLat * cosLat;

  // Pass 1: resolve island owners & compute CSR offsets
  const newOffsets = new Uint32Array(n + 1);
  let totalEntries = 0;
  for (let c = 0; c < n; c++) {
    if (elevArr[c]! < 0 || wbArr[c] !== -1) {
      relArr[c] = 0;
      newOffsets[c + 1] = totalEntries;
      continue;
    }
    if ((pinArr[c]! & PIN_RELIGION) !== 0) {
      if (hasPrevCsr) {
        const cnt = prevOffsets[c + 1]! - prevOffsets[c]!;
        totalEntries += cnt > 0 ? cnt : relArr[c]! > 0 ? 1 : 0;
      } else if (relArr[c]! > 0) {
        totalEntries += 1;
      }
      newOffsets[c + 1] = totalEntries;
      continue;
    }

    let ownIdx = owner[c]!;
    if (ownIdx < 0) {
      const lon = cellLon[c]!;
      const lat = cellLat[c]!;
      let bestDist = Infinity;
      for (let i = 0; i < sCount; i++) {
        const dLon = lon - sLon[i]!;
        const dLat = lat - sLat[i]!;
        const d2 = dLon * dLon * cosLatSq + dLat * dLat;
        if (d2 < bestDist) {
          bestDist = d2;
          ownIdx = i;
        }
      }
      owner[c] = ownIdx;
    }
    if (ownIdx >= 0) {
      totalEntries += sOffsets[ownIdx + 1]! - sOffsets[ownIdx]!;
    }
    newOffsets[c + 1] = totalEntries;
  }

  // Pass 2: pack flat CSR arrays
  const newIds = new Uint16Array(totalEntries);
  const newWeights = new Uint8Array(totalEntries);
  for (let c = 0; c < n; c++) {
    const dst = newOffsets[c]!;
    const dstEnd = newOffsets[c + 1]!;
    if (dst === dstEnd) {
      if (elevArr[c]! < 0 || wbArr[c] !== -1 || (pinArr[c]! & PIN_RELIGION) === 0) {
        relArr[c] = 0;
      }
      continue;
    }
    if ((pinArr[c]! & PIN_RELIGION) !== 0) {
      if (hasPrevCsr && prevOffsets[c + 1]! - prevOffsets[c]! === dstEnd - dst) {
        const src = prevOffsets[c]!;
        for (let k = 0; k < dstEnd - dst; k++) {
          newIds[dst + k] = prevIds[src + k]!;
          newWeights[dst + k] = prevWeights[src + k]!;
        }
      } else {
        newIds[dst] = relArr[c]!;
        newWeights[dst] = 255;
      }
      continue;
    }
    const ownIdx = owner[c]!;
    const src = sOffsets[ownIdx]!;
    const cnt = dstEnd - dst;
    relArr[c] = sIds[src]!;
    for (let k = 0; k < cnt; k++) {
      newIds[dst + k] = sIds[src + k]!;
      newWeights[dst + k] = sWeights[src + k]!;
    }
  }

  cells.religionShareOffsets = newOffsets;
  cells.religionShareIds = newIds;
  cells.religionShareWeights = newWeights;
}

function runSpreadAndFinalize(state: WorldState, graph: SettlementGraph, allowEmergence: boolean, rng: Prng): void {
  const religions = state.religions;
  if (religions.length === 0 || state.settlements.length === 0) return;

  // Pass 1 spread
  const rawPass1 = computeRawInfluences(state, graph, religions);
  const pass1Shares = normalizeSettlementShares(state, religions, rawPass1, false);

  const coOfficialChanged = assignCoOfficialReligions(state, religions, pass1Shares);
  const spawned = allowEmergence
    ? spawnEmergentReligions(state, graph, religions, pass1Shares, rng)
    : false;

  if (spawned || coOfficialChanged) {
    const rawPass2 = computeRawInfluences(state, graph, religions);
    normalizeSettlementShares(state, religions, rawPass2, true);
  } else {
    normalizeSettlementShares(state, religions, rawPass1, true);
  }

  assignHolySites(state, religions);
  computePilgrimageTraffic(state);
  projectReligionsToCells(state);
}

/**
 * Generates religions, state religions, multi-faith settlement compositions, emergent schisms &
 * syncretic branches, holy sites, pilgrimage traffic, and cell projections on Phase 1 routes.
 */
export function generateReligions(state: WorldState): void {
  if (state.settlements.length === 0) {
    state.religions = state.religions.filter((r) => r.pinned);
    projectReligionsToCells(state);
    return;
  }

  const rng = createPrng(deriveSeed(state.meta.worldSeed, 'stage:religions'));
  const graph = buildSettlementGraph(state, false);
  state.religions = seedFoundingReligions(state, graph, rng);
  assignStateReligions(state, state.religions, graph, rng);
  runSpreadAndFinalize(state, graph, true, rng);
}

/**
 * Selectively recomputes religious spread, holy sites, pilgrimage, and cell projections from the
 * current `state.religions` (and pinned polities/settlements/cells) without spawning extra faiths.
 * Falls back to full `generateReligions(state)` if `state.religions` is empty.
 */
export function recomputeReligions(state: WorldState): void {
  if (state.religions.length === 0) {
    generateReligions(state);
    return;
  }
  const rng = createPrng(deriveSeed(state.meta.worldSeed, 'stage:religions:recompute'));
  const graph = buildSettlementGraph(state, false);
  assignStateReligions(state, state.religions, graph, rng);
  runSpreadAndFinalize(state, graph, false, rng);
}
