// `findClassicalAncestor`, `resolveLivingLanguageId`, `assignLiturgicalLanguages`, `assignOfficialLanguages`, `hasAdjacentOceanCell`, `OFFICIAL_TIER_WEIGHT` and what goes with them.
import type { Language, Prng, Settlement, WorldState } from '@fantasy-maps/core';

function findClassicalAncestor(
  startLangId: number,
  langById: ReadonlyMap<number, Language>,
): Language | null {
  let cur = langById.get(startLangId);
  let depth = 0;
  while (cur && depth < 8) {
    if (cur.status === 'liturgical' || cur.status === 'extinct') return cur;
    cur = cur.parentLanguageId !== undefined ? langById.get(cur.parentLanguageId) : undefined;
    depth++;
  }
  return null;
}

export function resolveLivingLanguageId(
  langId: number,
  langById: ReadonlyMap<number, Language>,
  fallbackLivingId: number,
): number {
  const direct = langById.get(langId);
  if (direct && direct.status === 'living') return direct.id;
  // Look for a living daughter if pointing at a liturgical/extinct tongue
  for (const l of langById.values()) {
    if (l.status === 'living' && l.parentLanguageId === langId) return l.id;
  }
  return fallbackLivingId;
}

/**
 * Assigns `Religion.liturgicalLanguageId` (*lingua sacra*) before official languages are chosen
 * so theocracies/magocracies can adopt their faith's classical liturgical tongue administratively.
 */
export function assignLiturgicalLanguages(state: WorldState): void {
  const { religions, settlements, cultures, languages } = state;
  if (religions.length === 0 || languages.length === 0) return;

  const langById = new Map(languages.map((l) => [l.id, l]));
  const cultureById = new Map(cultures.map((c) => [c.id, c]));
  const settlementById = new Map(settlements.map((s) => [s.id, s]));
  const fallbackLangId = languages[0]!.id;

  for (const r of religions) {
    if (r.pinned && r.liturgicalLanguageId !== undefined && langById.has(r.liturgicalLanguageId)) {
      continue;
    }

    const hearth = settlementById.get(r.centerSettlementId);
    const originCulture =
      (hearth ? cultureById.get(hearth.cultureId) : undefined) ??
      (r.originCultureId !== undefined ? cultureById.get(r.originCultureId) : undefined);
    const baseLangId =
      originCulture && langById.has(originCulture.primaryLanguageId)
        ? originCulture.primaryLanguageId
        : fallbackLangId;

    if (r.form === 'animism' || r.form === 'mystery') {
      r.liturgicalLanguageId = baseLangId;
      continue;
    }

    const classical = findClassicalAncestor(baseLangId, langById);
    if (classical) {
      r.liturgicalLanguageId = classical.id;
      continue;
    }

    // Liturgical refugium fallback: if founding settlement sits on a strong subsumed/precursor
    // substrate whose culture carries a 'liturgical' tongue, adopt that lingua sacra.
    if (hearth && hearth.cellId >= 0 && hearth.cellId < state.cells.substrateCultureId.length) {
      const subCid = state.cells.substrateCultureId[hearth.cellId]!;
      const subStr = state.cells.substrateStrength[hearth.cellId]!;
      if (subCid > 0 && subStr >= 140) {
        const subCult = cultureById.get(subCid);
        const subLang =
          subCult && subCult.primaryLanguageId > 0
            ? langById.get(subCult.primaryLanguageId)
            : undefined;
        if (subLang && subLang.status === 'liturgical') {
          r.liturgicalLanguageId = subLang.id;
          continue;
        }
      }
    }

    const baseLang = langById.get(baseLangId);
    if (
      r.form === 'sovereign' &&
      baseLang?.kind === 'dialect' &&
      baseLang.parentLanguageId !== undefined &&
      langById.has(baseLang.parentLanguageId)
    ) {
      r.liturgicalLanguageId = baseLang.parentLanguageId;
      continue;
    }

    r.liturgicalLanguageId = baseLangId;
  }
}

/**
 * Assigns `Polity.officialLanguageIds` (monolingual, bilingual/multilingual, classical co-official
 * in theocracies/magocracies, or empty `[]` de facto only). Respects `polity.pinned`.
 */
export function assignOfficialLanguages(state: WorldState, rng: Prng): void {
  const { polities, settlements, cultures, languages, religions } = state;
  if (polities.length === 0 || languages.length === 0) return;

  const langById = new Map(languages.map((l) => [l.id, l]));
  const cultureById = new Map(cultures.map((c) => [c.id, c]));
  const relById = new Map(religions.map((r) => [r.id, r]));
  const fallbackLivingId =
    languages.find((l) => l.status === 'living')?.id ?? languages[0]!.id;

  for (const p of polities) {
    if (p.pinned) {
      p.officialLanguageIds = (p.officialLanguageIds ?? []).filter((lid) => langById.has(lid));
      continue;
    }

    const popByLang = new Map<number, number>();
    let totalPop = 0;
    for (const s of settlements) {
      if (s.polityId !== p.id) continue;
      const c = cultureById.get(s.cultureId);
      const lid = resolveLivingLanguageId(
        c?.primaryLanguageId ?? fallbackLivingId,
        langById,
        fallbackLivingId,
      );
      const pop = Math.max(1, s.population);
      popByLang.set(lid, (popByLang.get(lid) ?? 0) + pop);
      totalPop += pop;
    }

    if (totalPop <= 0) {
      const domCulture = cultureById.get(p.dominantCultureId);
      const domLangId = resolveLivingLanguageId(
        domCulture?.primaryLanguageId ?? fallbackLivingId,
        langById,
        fallbackLivingId,
      );
      p.officialLanguageIds = [domLangId];
      continue;
    }

    const ranked = Array.from(popByLang.entries())
      .map(([id, pop]) => ({ id, share: pop / totalPop }))
      .sort((a, b) => b.share - a.share || a.id - b.id);

    const top = ranked[0]!;
    const second = ranked[1];
    const third = ranked[2];

    const isDecentralized =
      p.regime === 'republic' || p.regime === 'confederation' || p.regime === 'oligarchy';
    if (isDecentralized && top.share >= 0.72 && rng.next() < 0.25) {
      p.officialLanguageIds = [];
      continue;
    }

    const official: number[] = [top.id];
    const secondThreshold = p.regime === 'confederation' || p.regime === 'republic' ? 0.12 : 0.2;
    if (second && second.share >= secondThreshold) {
      official.push(second.id);
    }
    if (third && p.regime === 'confederation' && third.share >= 0.15) {
      official.push(third.id);
    }

    if ((p.regime === 'theocracy' || p.regime === 'magocracy') && rng.next() < 0.45) {
      const stateRelId = p.officialReligionIds[0] ?? p.stateReligionId;
      const stateRel = stateRelId !== null ? relById.get(stateRelId) : undefined;
      const relLit =
        stateRel?.liturgicalLanguageId !== undefined
          ? langById.get(stateRel.liturgicalLanguageId)
          : undefined;
      const classical =
        relLit?.status === 'liturgical'
          ? relLit
          : findClassicalAncestor(top.id, langById);
      if (classical && !official.includes(classical.id)) {
        official.push(classical.id);
      }
    }

    p.officialLanguageIds = official;
  }
}

export function hasAdjacentOceanCell(state: WorldState, s: Settlement): boolean {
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

export const OFFICIAL_TIER_WEIGHT: Readonly<Record<Settlement['administrativeTier'], number>> = {
  capital: 0.35,
  provincial: 0.22,
  municipal: 0.12,
  none: 0.05,
};

export const OFFICIAL_SLOT_SCALE = [1.0, 0.6, 0.4] as const;
