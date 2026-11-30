// `spawnEmergentReligions`, `assignHolySites`.
import { haversineMeters } from '../det-geo.js';
import { generateDeitySet, generateReligionName, generateReligionTenets, type ReligionNamingContext } from '../naming.js';
import type { SettlementGraph } from '../settlement-graph.js';
import { buildNamingContext, pickPaletteColor, resolveNamebaseForCulture, settlementHasHarbor } from './ecological-compatibility.js';
import type { Prng, Religion, ReligionExclusivity, ReligionForm, ReligionOutreach, Settlement, WorldState } from '@fantasy-maps/core';

export function spawnEmergentReligions(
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

export function assignHolySites(state: WorldState, religions: Religion[]): void {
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
