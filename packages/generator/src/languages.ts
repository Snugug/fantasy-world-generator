import {
  LANGUAGE_PALETTE,
  PIN_LANGUAGE,
  createPrng,
  deriveSeed,
  isLivingCulture,
  type Culture,
  type Language,
  type Namebase,
  type Prng,
  type Settlement,
  type WorldState,
} from '@fantasy-maps/core';
import { detExp } from './det-math.js';
import { getBuiltInNamebase } from './namebases.js';
import { generateLanguageName } from './naming.js';
import { buildSettlementGraph, type SettlementGraph } from './settlement-graph.js';

/**
 * Resolves the Namebase for a culture by traversing `Culture -> primaryLanguageId -> Language ->
 * Namebase`, falling back gracefully to `culture.namebaseId` when `state.languages` is unseeded.
 */
export function resolveCultureLanguageNamebase(
  state: WorldState,
  cultureId: number | undefined,
): Namebase {
  const culture =
    cultureId !== undefined ? state.cultures.find((c) => c.id === cultureId) : undefined;
  let nbId = culture?.namebaseId;
  if (culture && culture.primaryLanguageId > 0 && state.languages.length > 0) {
    const lang = state.languages.find((l) => l.id === culture.primaryLanguageId);
    if (lang?.namebaseId) {
      nbId = lang.namebaseId;
    }
  }
  if (nbId) {
    const fromState = state.namebases.find((nb) => nb.id === nbId);
    if (fromState) return fromState;
    try {
      return getBuiltInNamebase(nbId);
    } catch {
      // fall through
    }
  }
  return state.namebases[0] ?? getBuiltInNamebase('medieval-romance');
}

function resolveNamebaseById(state: WorldState, namebaseId: string): Namebase {
  const match = state.namebases.find((nb) => nb.id === namebaseId);
  if (match) return match;
  try {
    return getBuiltInNamebase(namebaseId);
  } catch {
    return state.namebases[0] ?? getBuiltInNamebase('medieval-romance');
  }
}

function buildCultureAdjacency(state: WorldState): Map<number, Set<number>> {
  const { mesh, cells } = state;
  const adj = new Map<number, Set<number>>();
  const n = mesh.cellCount;
  for (let c = 0; c < n; c++) {
    const cid = cells.cultureId[c]!;
    if (cid <= 0) continue;
    let set = adj.get(cid);
    if (!set) {
      set = new Set<number>();
      adj.set(cid, set);
    }
    const start = mesh.cellNeighborOffsets[c]!;
    const end = mesh.cellNeighborOffsets[c + 1]!;
    for (let i = start; i < end; i++) {
      const nbCid = cells.cultureId[mesh.cellNeighborIds[i]!]!;
      if (nbCid > 0 && nbCid !== cid) {
        set.add(nbCid);
      }
    }
  }
  return adj;
}

function pickPaletteColor(usedCounts: Int32Array, seedOffset: number): string {
  let bestIdx = seedOffset % LANGUAGE_PALETTE.length;
  let bestCount = usedCounts[bestIdx]!;
  for (let i = 0; i < LANGUAGE_PALETTE.length; i++) {
    const idx = (seedOffset + i) % LANGUAGE_PALETTE.length;
    if (usedCounts[idx]! < bestCount) {
      bestCount = usedCounts[idx]!;
      bestIdx = idx;
    }
  }
  usedCounts[bestIdx] = usedCounts[bestIdx]! + 1;
  return LANGUAGE_PALETTE[bestIdx]!;
}

/**
 * Phase A (Stage 4): Seeds first-class `Language` trees (living languages, regional/cultural
 * dialects, and classical liturgical parent tongues) right after `generateCultures` and links
 * every `Culture.primaryLanguageId` (plus optional border-contact `secondaryLanguageIds`).
 */
export function seedLanguages(state: WorldState): void {
  const { cultures } = state;
  if (cultures.length === 0) {
    state.languages = state.languages.filter((l) => l.pinned);
    return;
  }

  const rng = createPrng(deriveSeed(state.meta.worldSeed, 'stage:languages:seed'));
  const prevById = new Map(state.languages.map((l) => [l.id, l]));

  // Retain explicitly pinned languages AND any language referenced by a pinned culture (plus ancestors)
  const retainedIds = new Set<number>();
  const retainWithAncestors = (lid: number | undefined): void => {
    let cur = lid;
    let guard = 0;
    while (cur !== undefined && cur > 0 && guard < 12) {
      if (retainedIds.has(cur)) break;
      const lang = prevById.get(cur);
      if (!lang) break;
      retainedIds.add(cur);
      cur = lang.parentLanguageId;
      guard++;
    }
  };
  for (const l of state.languages) {
    if (l.pinned) retainWithAncestors(l.id);
  }
  for (const c of cultures) {
    if (!c.pinned) continue;
    retainWithAncestors(c.primaryLanguageId);
    for (const sid of c.secondaryLanguageIds ?? []) retainWithAncestors(sid);
  }

  const languages: Language[] = [];
  const reservedIds = new Set<number>();
  const usedNames = new Set<string>();
  const paletteCounts = new Int32Array(LANGUAGE_PALETTE.length);

  for (const l of state.languages) {
    if (!retainedIds.has(l.id)) continue;
    languages.push({ ...l });
    reservedIds.add(l.id);
    usedNames.add(l.name);
    const pIdx = LANGUAGE_PALETTE.findIndex((hex) => hex.toLowerCase() === l.colorHex.toLowerCase());
    if (pIdx >= 0) paletteCounts[pIdx] = paletteCounts[pIdx]! + 1;
  }

  let nextLangId = 1;
  const allocId = (): number => {
    while (reservedIds.has(nextLangId)) nextLangId++;
    reservedIds.add(nextLangId);
    return nextLangId++;
  };

  const cultureAdj = buildCultureAdjacency(state);
  const retainedById = new Map(languages.map((l) => [l.id, l]));

  // Pass 1: Seed non-living (extinct / subsumed) cultures' classical/extinct tongues first
  // so they never become lead = group[0] for living dialects sharing a namebase.
  for (const c of cultures) {
    if (isLivingCulture(c)) continue;
    if (c.pinned && c.primaryLanguageId > 0 && retainedById.has(c.primaryLanguageId)) {
      const lang = retainedById.get(c.primaryLanguageId)!;
      c.namebaseId = lang.namebaseId;
      continue;
    }
    const base = resolveNamebaseById(state, c.namebaseId);
    const langStatus =
      c.status === 'subsumed' || c.expansionism >= 1.15 ? 'liturgical' : 'extinct';
    const id = allocId();
    const name = generateLanguageName(base, rng, usedNames, {
      kind: 'language',
      status: langStatus,
      cultureType: c.cultureType,
    });
    languages.push({
      id,
      name,
      kind: 'language',
      status: langStatus,
      namebaseId: base.id,
      originCultureId: c.id,
      colorHex: pickPaletteColor(paletteCounts, id - 1),
      pinned: false,
    });
    c.primaryLanguageId = id;
    c.namebaseId = base.id;
  }

  // Pass 2: Group living cultures that still need a primaryLanguageId by namebaseId
  const groups = new Map<string, Culture[]>();
  for (const c of cultures) {
    if (!isLivingCulture(c)) continue;
    if (c.pinned && c.primaryLanguageId > 0 && retainedById.has(c.primaryLanguageId)) {
      const lang = retainedById.get(c.primaryLanguageId)!;
      c.namebaseId = lang.namebaseId;
      continue;
    }
    let list = groups.get(c.namebaseId);
    if (!list) {
      list = [];
      groups.set(c.namebaseId, list);
    }
    list.push(c);
  }

  const sortedGroupKeys = Array.from(groups.keys()).sort();
  for (const nbId of sortedGroupKeys) {
    const group = groups.get(nbId)!;
    // Sort major/higher-expansionism cultures first so metropolitan standards anchor on major peoples
    group.sort((a, b) => b.expansionism - a.expansionism || a.id - b.id);
    const base = resolveNamebaseById(state, nbId);

    if (group.length === 1) {
      const c = group[0]!;
      let parentId: number | undefined;
      let rootName: string | undefined;

      // Major heartland cultures frequently preserve an older classical/liturgical parent tongue
      if (c.expansionism >= 1.15 && rng.next() < 0.45) {
        const livingName = generateLanguageName(base, rng, usedNames, {
          kind: 'language',
          status: 'living',
          cultureType: c.cultureType,
        });
        const classicalName = generateLanguageName(base, rng, usedNames, {
          kind: 'language',
          status: 'liturgical',
          parentName: livingName,
        });
        const classicalId = allocId();
        languages.push({
          id: classicalId,
          name: classicalName,
          kind: 'language',
          status: 'liturgical',
          namebaseId: base.id,
          originCultureId: c.id,
          colorHex: pickPaletteColor(paletteCounts, classicalId - 1),
          pinned: false,
        });
        parentId = classicalId;
        rootName = livingName;
      }

      const id = allocId();
      const name =
        rootName ??
        generateLanguageName(base, rng, usedNames, {
          kind: 'language',
          status: 'living',
          cultureType: c.cultureType,
        });
      languages.push({
        id,
        name,
        kind: 'language',
        status: 'living',
        ...(parentId !== undefined ? { parentLanguageId: parentId } : {}),
        namebaseId: base.id,
        originCultureId: c.id,
        colorHex: pickPaletteColor(paletteCounts, id - 1),
        pinned: false,
      });
      c.primaryLanguageId = id;
      c.namebaseId = base.id;
      continue;
    }

    // Multiple cultures sharing a Namebase sound preset: create a shared parent (classical or living)
    const lead = group[0]!;
    const useClassicalParent = rng.next() < 0.6;
    const baseTongueName = generateLanguageName(base, rng, usedNames, {
      kind: 'language',
      status: 'living',
      cultureType: lead.cultureType,
    });

    let parentLang: Language;
    let startIdx = 0;

    if (useClassicalParent) {
      const classicalName = generateLanguageName(base, rng, usedNames, {
        kind: 'language',
        status: 'liturgical',
        parentName: baseTongueName,
      });
      const classicalId = allocId();
      parentLang = {
        id: classicalId,
        name: classicalName,
        kind: 'language',
        status: 'liturgical',
        namebaseId: base.id,
        originCultureId: lead.id,
        colorHex: pickPaletteColor(paletteCounts, classicalId - 1),
        pinned: false,
      };
      languages.push(parentLang);

      // Lead culture gets the primary living daughter language
      const leadLangId = allocId();
      const leadLang: Language = {
        id: leadLangId,
        name: baseTongueName,
        kind: 'language',
        status: 'living',
        parentLanguageId: classicalId,
        namebaseId: base.id,
        originCultureId: lead.id,
        colorHex: pickPaletteColor(paletteCounts, leadLangId - 1),
        pinned: false,
      };
      languages.push(leadLang);
      lead.primaryLanguageId = leadLangId;
      lead.namebaseId = base.id;
      startIdx = 1;
    } else {
      const parentId = allocId();
      parentLang = {
        id: parentId,
        name: baseTongueName,
        kind: 'language',
        status: 'living',
        namebaseId: base.id,
        originCultureId: lead.id,
        colorHex: pickPaletteColor(paletteCounts, parentId - 1),
        pinned: false,
      };
      languages.push(parentLang);
      lead.primaryLanguageId = parentId;
      lead.namebaseId = base.id;
      startIdx = 1;
    }

    const assignedInGroup: Array<{ culture: Culture; langId: number }> = [
      { culture: lead, langId: lead.primaryLanguageId },
    ];

    for (let i = startIdx; i < group.length; i++) {
      const c = group[i]!;
      const neighbors = cultureAdj.get(c.id);
      const sharedCandidate = assignedInGroup.find(
        (prev) =>
          prev.culture.cultureType === c.cultureType &&
          Boolean(neighbors?.has(prev.culture.id)),
      );
      if (sharedCandidate && rng.next() < 0.35) {
        c.primaryLanguageId = sharedCandidate.langId;
        c.namebaseId = base.id;
        assignedInGroup.push({ culture: c, langId: sharedCandidate.langId });
        continue;
      }

      const dialectId = allocId();
      const dialectParentId =
        parentLang.status === 'living' ? parentLang.id : lead.primaryLanguageId;
      const dialectParentName =
        parentLang.status === 'living' ? parentLang.name : baseTongueName;
      const dialectName = generateLanguageName(base, rng, usedNames, {
        kind: 'dialect',
        status: 'living',
        parentName: dialectParentName,
        cultureType: c.cultureType,
      });
      languages.push({
        id: dialectId,
        name: dialectName,
        kind: 'dialect',
        status: 'living',
        parentLanguageId: dialectParentId,
        namebaseId: base.id,
        originCultureId: c.id,
        colorHex: pickPaletteColor(paletteCounts, dialectId - 1),
        pinned: false,
      });
      c.primaryLanguageId = dialectId;
      c.namebaseId = base.id;
      assignedInGroup.push({ culture: c, langId: dialectId });
    }
  }

  // Attach optional border-contact secondaryLanguageIds for minority cultures adjacent to major cultures
  const cultureById = new Map(cultures.map((c) => [c.id, c]));
  const langById = new Map(languages.map((l) => [l.id, l]));
  for (const c of cultures) {
    if (c.pinned) continue;
    if (c.expansionism >= 1.0) continue;
    const nbs = cultureAdj.get(c.id);
    if (!nbs || nbs.size === 0) continue;
    let bestMajor: Culture | null = null;
    for (const nbId of nbs) {
      const nb = cultureById.get(nbId);
      if (!nb || nb.primaryLanguageId === c.primaryLanguageId) continue;
      if (nb.expansionism < 1.0) continue;
      const nbLang = langById.get(nb.primaryLanguageId);
      if (!nbLang || nbLang.status !== 'living') continue;
      if (!bestMajor || nb.expansionism > bestMajor.expansionism || (nb.expansionism === bestMajor.expansionism && nb.id < bestMajor.id)) {
        bestMajor = nb;
      }
    }
    if (bestMajor) {
      c.secondaryLanguageIds = [bestMajor.primaryLanguageId];
    } else {
      delete c.secondaryLanguageIds;
    }
  }

  state.languages = languages;
}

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

function resolveLivingLanguageId(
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
function assignLiturgicalLanguages(state: WorldState): void {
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
function assignOfficialLanguages(state: WorldState, rng: Prng): void {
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

function hasAdjacentOceanCell(state: WorldState, s: Settlement): boolean {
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

const OFFICIAL_TIER_WEIGHT: Readonly<Record<Settlement['administrativeTier'], number>> = {
  capital: 0.35,
  provincial: 0.22,
  municipal: 0.12,
  none: 0.05,
};

const OFFICIAL_SLOT_SCALE = [1.0, 0.6, 0.4] as const;

/**
 * Computes normalized per-settlement spoken `languageShares` (summing strictly to 1.0 across
 * living languages) on Phase 1 pre-industrial routes. Respects `settlement.pinned`.
 */
function computeSpokenLanguageShares(state: WorldState, graph: SettlementGraph): void {
  const { settlements, polities, cultures, languages } = state;
  if (settlements.length === 0 || languages.length === 0) return;

  const langById = new Map(languages.map((l) => [l.id, l]));
  const livingIds = new Set(languages.filter((l) => l.status === 'living').map((l) => l.id));
  if (livingIds.size === 0) {
    for (const l of languages) livingIds.add(l.id);
  }
  const fallbackLivingId = livingIds.values().next().value as number;

  const cultureById = new Map(cultures.map((c) => [c.id, c]));
  const polityById = new Map(polities.map((p) => [p.id, p]));
  const sCount = settlements.length;

  const primaryLiving = new Int32Array(sCount);
  const isHarbor = new Uint8Array(sCount);
  for (let i = 0; i < sCount; i++) {
    const s = settlements[i]!;
    const c = cultureById.get(s.cultureId);
    primaryLiving[i] = resolveLivingLanguageId(
      c?.primaryLanguageId ?? fallbackLivingId,
      langById,
      fallbackLivingId,
    );
    isHarbor[i] = hasAdjacentOceanCell(state, s) ? 1 : 0;
  }

  for (let i = 0; i < sCount; i++) {
    const s = settlements[i]!;
    if (s.pinned && Object.keys(s.languageShares ?? {}).length > 0) {
      continue;
    }

    const weights = new Map<number, number>();
    const addWeight = (lid: number, delta: number): void => {
      if (delta <= 0 || !livingIds.has(lid)) return;
      weights.set(lid, (weights.get(lid) ?? 0) + delta);
    };

    // 1. Local cultural vernacular (driven by multi-cultural cultureShares when present)
    const localLid = primaryLiving[i]!;
    const cultShareEntries = Object.entries(s.cultureShares ?? {}).filter(([, v]) => v > 0);
    if (cultShareEntries.length > 0) {
      for (const [cidKey, cShare] of cultShareEntries) {
        const cult = cultureById.get(Number(cidKey));
        if (!cult) continue;
        const cLid = resolveLivingLanguageId(cult.primaryLanguageId, langById, fallbackLivingId);
        addWeight(cLid, cShare * 1.0);
        for (const secId of cult.secondaryLanguageIds ?? []) {
          addWeight(secId, cShare * 0.15);
        }
      }
    } else {
      const c = cultureById.get(s.cultureId);
      addWeight(localLid, 1.0);
      for (const secId of c?.secondaryLanguageIds ?? []) {
        addWeight(secId, 0.15);
      }
    }

    // 2. State official language administrative prestige
    const pol = polityById.get(s.polityId);
    if (pol && pol.officialLanguageIds.length > 0) {
      const tierBase = OFFICIAL_TIER_WEIGHT[s.administrativeTier];
      let livingSlot = 0;
      for (const lid of pol.officialLanguageIds) {
        if (!livingIds.has(lid)) continue;
        const slotMul = OFFICIAL_SLOT_SCALE[Math.min(livingSlot, OFFICIAL_SLOT_SCALE.length - 1)]!;
        addWeight(lid, tierBase * slotMul);
        livingSlot++;
      }
    }

    // 3. Trade-route, port & border contact (1-hop, plus attenuated 2-hop for major ports/capitals)
    const edges = graph.adj[i] ?? [];
    const sPop = Math.max(500, s.population);
    const allowTwoHop = isHarbor[i] === 1 || s.administrativeTier === 'capital';

    for (let ei = 0; ei < edges.length; ei++) {
      const e1 = edges[ei]!;
      const j = e1.toIdx;
      const nb = settlements[j]!;
      const nbLid = primaryLiving[j]!;
      const tradeFactor = Math.max(0, Math.min(1, e1.trade));
      const popRatio = Math.sqrt(Math.max(200, nb.population) / sPop);
      const isPortOrBorder =
        e1.medium === 'sea' ||
        e1.medium === 'river' ||
        nb.polityId !== s.polityId ||
        isHarbor[i] === 1;
      const mul = isPortOrBorder ? 1.35 : 1.0;
      const contact = Math.min(
        0.45,
        detExp(-e1.baseCost / 420) * (0.4 + 0.6 * tradeFactor) * popRatio * mul,
      );
      addWeight(nbLid, contact * 0.42);

      if (allowTwoHop) {
        const edges2 = graph.adj[j] ?? [];
        for (let e2i = 0; e2i < edges2.length; e2i++) {
          const e2 = edges2[e2i]!;
          const k = e2.toIdx;
          if (k === i) continue;
          const nb2 = settlements[k]!;
          const nb2Lid = primaryLiving[k]!;
          if (nb2Lid === localLid) continue;
          const totalCost = e1.baseCost + e2.baseCost;
          const t2 = Math.max(0, Math.min(1, Math.min(e1.trade, e2.trade)));
          const c2 = Math.min(
            0.2,
            detExp(-totalCost / 420) * (0.35 + 0.65 * t2) * Math.sqrt(Math.max(200, nb2.population) / sPop),
          );
          addWeight(nb2Lid, c2 * 0.22);
        }
      }
    }

    // Normalize, prune noise < 4%, and round strictly to 1.0000
    let sum = 0;
    for (const v of weights.values()) sum += v;
    if (sum <= 0) {
      s.languageShares = { [localLid]: 1 };
      continue;
    }

    const entries = Array.from(weights.entries())
      .map(([id, w]) => ({ id, share: w / sum }))
      .sort((a, b) => b.share - a.share || a.id - b.id);

    const kept = entries.filter((e, idx) => idx === 0 || e.share >= 0.04);
    let keptSum = 0;
    for (const e of kept) keptSum += e.share;

    const out: Record<number, number> = {};
    let roundedSum = 0;
    for (let k = 0; k < kept.length; k++) {
      const e = kept[k]!;
      const val = Number((e.share / keptSum).toFixed(4));
      out[e.id] = val;
      roundedSum += val;
    }
    const topId = kept[0]!.id;
    const diff = Number((1 - roundedSum).toFixed(4));
    if (diff !== 0) {
      out[topId] = Number((out[topId]! + diff).toFixed(4));
    }
    s.languageShares = out;
  }
}

/**
 * Projects settlement `languageShares` onto `WorldCells` CSR typed arrays using Dial's 4-bucket
 * integer Dijkstra + uninhabited-island nearest-settlement fallback. Respects `PIN_LANGUAGE`.
 */
export function projectLanguagesToCells(state: WorldState): void {
  const { mesh, cells, settlements } = state;
  const n = mesh.cellCount;

  const prevOffsets = cells.languageShareOffsets;
  const prevIds = cells.languageShareIds;
  const prevWeights = cells.languageShareWeights;
  const hasPrevCsr = prevOffsets.length === n + 1;

  if (settlements.length === 0 || state.languages.length === 0) {
    const newOffsets = new Uint32Array(n + 1);
    let totalPinned = 0;
    for (let c = 0; c < n; c++) {
      const isDry = cells.elevationMeters[c]! >= 0 && cells.waterbodyId[c] === -1;
      const keep = isDry && (cells.pinnedMask[c]! & PIN_LANGUAGE) !== 0;
      if (!keep) {
        cells.languageId[c] = 0;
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
    cells.languageShareOffsets = newOffsets;
    cells.languageShareIds = newIds;
    cells.languageShareWeights = newWeights;
    return;
  }

  const sCount = settlements.length;
  const sPolity = new Uint16Array(sCount);
  const sOffsets = new Uint32Array(sCount + 1);
  const sIdList: number[] = [];
  const sWeightList: number[] = [];
  const fallbackLangId =
    state.languages.find((l) => l.status === 'living')?.id ?? state.languages[0]!.id;

  for (let i = 0; i < sCount; i++) {
    const s = settlements[i]!;
    sPolity[i] = s.polityId;
    const entries = Object.entries(s.languageShares ?? {})
      .map(([k, v]) => [Number(k), v] as const)
      .filter(([, v]) => v > 0)
      .sort((a, b) => b[1] - a[1] || a[0] - b[0]);

    if (entries.length === 0) {
      sIdList.push(fallbackLangId);
      sWeightList.push(255);
    } else {
      for (const [lid, share] of entries) {
        sIdList.push(lid);
        sWeightList.push(Math.max(1, Math.min(255, Math.round(share * 255))));
      }
    }
    sOffsets[i + 1] = sIdList.length;
  }

  const sIds = new Uint16Array(sIdList);
  const sWeights = new Uint8Array(sWeightList);

  const dist = new Int32Array(n);
  dist.fill(0x3fffffff);
  const owner = new Int32Array(n);
  owner.fill(-1);

  const bCap = Math.max(16, n * 2);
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
  const langArr = cells.languageId;
  const cellLon = mesh.cellLon;
  const cellLat = mesh.cellLat;

  const sLon = new Float64Array(sCount);
  const sLat = new Float64Array(sCount);
  let meanLat = 0;
  for (let i = 0; i < sCount; i++) {
    sLon[i] = settlements[i]!.lon;
    sLat[i] = settlements[i]!.lat;
    meanLat += sLat[i]!;
  }
  meanLat /= Math.max(1, sCount);
  const radLat = (meanLat * Math.PI) / 180;
  const cosLat = Math.max(0.2, 1 - (radLat * radLat) / 2 + (radLat * radLat * radLat * radLat) / 24);
  const cosLatSq = cosLat * cosLat;

  const newOffsets = new Uint32Array(n + 1);
  let totalEntries = 0;
  for (let c = 0; c < n; c++) {
    if (elevArr[c]! < 0 || wbArr[c] !== -1) {
      langArr[c] = 0;
      newOffsets[c + 1] = totalEntries;
      continue;
    }
    if ((pinArr[c]! & PIN_LANGUAGE) !== 0) {
      if (hasPrevCsr) {
        const cnt = prevOffsets[c + 1]! - prevOffsets[c]!;
        totalEntries += cnt > 0 ? cnt : langArr[c]! > 0 ? 1 : 0;
      } else if (langArr[c]! > 0) {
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

  const newIds = new Uint16Array(totalEntries);
  const newWeights = new Uint8Array(totalEntries);
  for (let c = 0; c < n; c++) {
    const dst = newOffsets[c]!;
    const dstEnd = newOffsets[c + 1]!;
    if (dst === dstEnd) {
      if (elevArr[c]! < 0 || wbArr[c] !== -1 || (pinArr[c]! & PIN_LANGUAGE) === 0) {
        langArr[c] = 0;
      }
      continue;
    }
    if ((pinArr[c]! & PIN_LANGUAGE) !== 0) {
      if (hasPrevCsr && prevOffsets[c + 1]! - prevOffsets[c]! === dstEnd - dst) {
        const src = prevOffsets[c]!;
        for (let k = 0; k < dstEnd - dst; k++) {
          newIds[dst + k] = prevIds[src + k]!;
          newWeights[dst + k] = prevWeights[src + k]!;
        }
      } else {
        newIds[dst] = langArr[c]!;
        newWeights[dst] = 255;
      }
      continue;
    }
    const ownIdx = owner[c]!;
    const src = sOffsets[ownIdx]!;
    const cnt = dstEnd - dst;
    langArr[c] = sIds[src]!;
    for (let k = 0; k < cnt; k++) {
      newIds[dst + k] = sIds[src + k]!;
      newWeights[dst + k] = sWeights[src + k]!;
    }
  }

  cells.languageShareOffsets = newOffsets;
  cells.languageShareIds = newIds;
  cells.languageShareWeights = newWeights;
}

/**
 * Phase B (Stage 5): Assigns liturgical languages, country official languages, Phase 1 spoken
 * settlement language shares, and cell CSR projections.
 */
export function generateLanguagesSpread(state: WorldState): void {
  if (state.languages.length === 0 && state.cultures.length > 0) {
    seedLanguages(state);
  }
  if (state.languages.length === 0) {
    projectLanguagesToCells(state);
    return;
  }
  const rng = createPrng(deriveSeed(state.meta.worldSeed, 'stage:languages:spread'));
  const graph = buildSettlementGraph(state, false);
  assignLiturgicalLanguages(state);
  assignOfficialLanguages(state, rng);
  computeSpokenLanguageShares(state, graph);
  projectLanguagesToCells(state);
}

/**
 * Selectively recomputes liturgical languages, official languages, spoken settlement shares, and
 * cell projections from the current `state.languages` while preserving pinned entities and cells.
 * Re-seeds languages if `state.languages` is empty.
 */
export function recomputeLanguages(state: WorldState): void {
  if (state.languages.length === 0) {
    seedLanguages(state);
  }
  if (state.languages.length === 0) {
    projectLanguagesToCells(state);
    return;
  }
  const rng = createPrng(deriveSeed(state.meta.worldSeed, 'stage:languages:recompute'));
  const graph = buildSettlementGraph(state, false);
  assignLiturgicalLanguages(state);
  assignOfficialLanguages(state, rng);
  computeSpokenLanguageShares(state, graph);
  projectLanguagesToCells(state);
}
