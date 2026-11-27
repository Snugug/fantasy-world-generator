import { describe, expect, it } from 'vitest';
import {
  PIN_LANGUAGE,
  validateSettlementInvariants,
} from '@fantasy-maps/core';
import {
  DEFAULT_NAMEBASES,
  completeTransportNetworks,
  generateWorld,
  recomputeLanguages,
} from '../src/index.js';

const EARTH_LANGUAGE_LABELS = new Set(DEFAULT_NAMEBASES.map((nb) => nb.name.toLowerCase()));

describe('First-class languages — generation, roles, spread & pinning', () => {
  const world = generateWorld({ worldSeed: 2026, template: 'continents', targetCellCount: 4_000 });

  it('produces byte-exact identical languages, shares, and cell projections on repeated generation', () => {
    const again = generateWorld({ worldSeed: 2026, template: 'continents', targetCellCount: 4_000 });
    expect(again.languages).toEqual(world.languages);
    expect(again.polities.map((p) => p.officialLanguageIds)).toEqual(
      world.polities.map((p) => p.officialLanguageIds),
    );
    expect(again.religions.map((r) => r.liturgicalLanguageId)).toEqual(
      world.religions.map((r) => r.liturgicalLanguageId),
    );
    expect(again.settlements.map((s) => s.languageShares)).toEqual(
      world.settlements.map((s) => s.languageShares),
    );
    expect(Array.from(again.cells.languageId)).toEqual(Array.from(world.cells.languageId));
  });

  it('links every culture to a valid language with acyclic parent trees, valid dialects, and in-world names', () => {
    const byId = new Map(world.languages.map((l) => [l.id, l]));
    expect(world.languages.length).toBeGreaterThan(0);

    for (const c of world.cultures) {
      const lang = byId.get(c.primaryLanguageId);
      expect(lang).toBeDefined();
      expect(lang!.namebaseId).toBe(c.namebaseId);
    }

    for (const l of world.languages) {
      expect(l.name.length).toBeGreaterThanOrEqual(3);
      expect(EARTH_LANGUAGE_LABELS.has(l.name.toLowerCase())).toBe(false);
      if (l.kind === 'dialect') {
        expect(l.parentLanguageId).toBeDefined();
        expect(byId.has(l.parentLanguageId!)).toBe(true);
      }
      const seen = new Set<number>([l.id]);
      let cur = l.parentLanguageId;
      while (cur !== undefined) {
        expect(seen.has(cur)).toBe(false);
        seen.add(cur);
        cur = byId.get(cur)?.parentLanguageId;
      }
    }
  });

  it('computes living-only settlement languageShares summing to 1.0 and 100% dry-land cell coverage', () => {
    const livingIds = new Set(world.languages.filter((l) => l.status === 'living').map((l) => l.id));
    expect(livingIds.size).toBeGreaterThan(0);

    let multilingualSettlements = 0;
    for (const s of world.settlements) {
      expect(validateSettlementInvariants(s, { requireLanguageShares: true })).toEqual([]);
      const keys = Object.keys(s.languageShares).map(Number);
      if (keys.length >= 2) multilingualSettlements++;
      for (const lid of keys) {
        expect(livingIds.has(lid)).toBe(true);
      }
    }
    expect(multilingualSettlements).toBeGreaterThan(0);

    for (let c = 0; c < world.mesh.cellCount; c++) {
      const isDry = world.cells.elevationMeters[c]! >= 0 && world.cells.waterbodyId[c] === -1;
      if (isDry) {
        expect(livingIds.has(world.cells.languageId[c]!)).toBe(true);
      } else {
        expect(world.cells.languageId[c]).toBe(0);
      }
    }
  });

  it('assigns realistic official languages & religions across polities and liturgical tongues to religions', () => {
    const byId = new Map(world.languages.map((l) => [l.id, l]));
    for (const r of world.religions) {
      expect(r.liturgicalLanguageId).toBeDefined();
      expect(byId.has(r.liturgicalLanguageId!)).toBe(true);
    }

    // Check across several seeds that polities include official, multilingual, and synced officialReligionIds
    let sawMonolingual = false;
    let sawMultilingualOrDeFacto = false;
    let sawLiturgicalClassical = false;
    for (const seed of [2026, 7, 42, 1337]) {
      const w = generateWorld({
        worldSeed: seed,
        template: 'continents',
        targetCellCount: 3_000,
        transportTech: { rail: false, airship: false, teleportation: false },
      });
      const langById = new Map(w.languages.map((l) => [l.id, l]));
      for (const p of w.polities) {
        expect(p.officialReligionIds[0] ?? null).toBe(p.stateReligionId);
        if (p.officialLanguageIds.length === 1) sawMonolingual = true;
        if (p.officialLanguageIds.length === 0 || p.officialLanguageIds.length >= 2) {
          sawMultilingualOrDeFacto = true;
        }
        for (const lid of p.officialLanguageIds) {
          expect(langById.has(lid)).toBe(true);
        }
      }
      for (const r of w.religions) {
        const lit = r.liturgicalLanguageId !== undefined ? langById.get(r.liturgicalLanguageId) : undefined;
        if (lit?.status === 'liturgical') sawLiturgicalClassical = true;
      }
    }
    expect(sawMonolingual).toBe(true);
    expect(sawMultilingualOrDeFacto).toBe(true);
    expect(sawLiturgicalClassical).toBe(true);
  });

  it('keeps Phase 1 languageShares and cell projections invariant across transportTech toggles and staged reveal', () => {
    const noRail = generateWorld({
      worldSeed: 2026,
      template: 'continents',
      targetCellCount: 4_000,
      transportTech: { rail: false, airship: false, teleportation: false },
    });
    expect(noRail.settlements.map((s) => s.languageShares)).toEqual(
      world.settlements.map((s) => s.languageShares),
    );
    expect(Array.from(noRail.cells.languageId)).toEqual(Array.from(world.cells.languageId));

    const staged = generateWorld(
      { worldSeed: 2026, template: 'continents', targetCellCount: 4_000 },
      { stopBeforeTransport: true },
    );
    completeTransportNetworks(staged);
    expect(staged.languages).toEqual(world.languages);
    expect(staged.settlements.map((s) => s.languageShares)).toEqual(
      world.settlements.map((s) => s.languageShares),
    );
  });

  it('preserves pinned languages, polities, religions, settlements, and PIN_LANGUAGE cells across recomputeLanguages, and recovers when empty', () => {
    const copy = generateWorld({
      worldSeed: 2026,
      template: 'continents',
      targetCellCount: 4_000,
      transportTech: { rail: false, airship: false, teleportation: false },
    });
    const living = copy.languages.filter((l) => l.status === 'living');
    expect(living.length).toBeGreaterThanOrEqual(2);
    const firstLang = living[0]!;
    const secondLang = living[1]!;

    firstLang.pinned = true;
    firstLang.name = 'Custom Tongue';

    const pol = copy.polities[0]!;
    pol.pinned = true;
    pol.officialLanguageIds = [secondLang.id];

    const rel = copy.religions[0]!;
    rel.pinned = true;
    rel.liturgicalLanguageId = secondLang.id;

    const st = copy.settlements[0]!;
    st.pinned = true;
    st.languageShares = { [secondLang.id]: 1 };

    const dryCell = copy.settlements[1]!.cellId;
    copy.cells.pinnedMask[dryCell] = (copy.cells.pinnedMask[dryCell] ?? 0) | PIN_LANGUAGE;
    copy.cells.languageId[dryCell] = secondLang.id;

    recomputeLanguages(copy);

    expect(copy.languages.find((l) => l.id === firstLang.id)?.name).toBe('Custom Tongue');
    expect(pol.officialLanguageIds).toEqual([secondLang.id]);
    expect(rel.liturgicalLanguageId).toBe(secondLang.id);
    expect(st.languageShares).toEqual({ [secondLang.id]: 1 });
    expect(copy.cells.languageId[dryCell]).toBe(secondLang.id);

    // Empty-languages fallback rebuilds cleanly
    const blank = generateWorld({
      worldSeed: 2026,
      template: 'continents',
      targetCellCount: 3_000,
      transportTech: { rail: false, airship: false, teleportation: false },
    });
    blank.languages = [];
    recomputeLanguages(blank);
    expect(blank.languages.length).toBeGreaterThan(0);
    for (const s of blank.settlements) {
      expect(validateSettlementInvariants(s, { requireLanguageShares: true })).toEqual([]);
    }
  });
});
