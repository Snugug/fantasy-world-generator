// `assignStateReligions`, `polityOfficialReligionWeight`, `assignCoOfficialReligions`, `stateHierarchyBonus`.
import { haversineMeters } from '../det-geo.js';
import type { SettlementGraph } from '../settlement-graph.js';
import { deriveReligionEcology, ecologicalCompatibility, settlementHasHarbor } from './ecological-compatibility.js';
import {
  BIOMES,
  type Polity,
  type PolityRegime,
  type Prng,
  type Religion,
  type ReligionForm,
  type Settlement,
  type WorldState,
} from '@fantasy-maps/core';

export function assignStateReligions(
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

export function polityOfficialReligionWeight(pol: Polity | undefined, religionId: number): number {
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
export function assignCoOfficialReligions(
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

export function stateHierarchyBonus(regime: PolityRegime | undefined, tier: Settlement['administrativeTier'], form: ReligionForm): number {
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
