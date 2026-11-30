import { generateLanguageName } from '../naming.js';
import type { SeedLanguagesCultures } from './cultures.js';
import { buildCultureAdjacency, pickPaletteColor, resolveNamebaseById } from './resolve-culture-language-namebase.js';
import type { SeedLanguagesArgs } from './seed-languages-args.js';
import { createPrng, type Culture, deriveSeed, isLivingCulture, type Language, LANGUAGE_PALETTE } from '@fantasy-maps/core';

/**
 * Part of `seedLanguages`: `rng`, `prevById`, `retainedIds`, `retainWithAncestors`, `languages`, `reservedIds` and what goes with them.
 */
export function seedLanguagesRetainWithAncestors(args: SeedLanguagesArgs, culturesPart: SeedLanguagesCultures) {
  const { state } = args;
  const { cultures } = culturesPart;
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
  return { cultureAdj, cultureById, langById, languages };
}

export type SeedLanguagesRetainWithAncestors = ReturnType<typeof seedLanguagesRetainWithAncestors>;
