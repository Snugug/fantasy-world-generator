// `seedFoundingReligions`.
import { haversineMeters } from '../det-geo.js';
import { generateDeitySet, generateReligionName, generateReligionTenets } from '../naming.js';
import type { SettlementGraph } from '../settlement-graph.js';
import { buildNamingContext, pickPaletteColor, resolveNamebaseForCulture, settlementHasHarbor } from './ecological-compatibility.js';
import { pickParadigmForHearth, rollLevers } from './pick-paradigm-for-hearth.js';
import type { Prng, Religion, ReligionForm, Settlement, WorldState } from '@fantasy-maps/core';

export function seedFoundingReligions(state: WorldState, graph: SettlementGraph, rng: Prng): Religion[] {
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
