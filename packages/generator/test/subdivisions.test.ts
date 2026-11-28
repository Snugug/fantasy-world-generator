import { describe, expect, it } from 'vitest';
import {
  PIN_MUNICIPALITY,
  PIN_POLITY,
  PIN_PROVINCE,
  SUBDIVISION_TINT_COUNT,
  createEmptyWorldState,
  createPrng,
  createWorldMeta,
  deriveSubdivisionColorHex,
  type LandmassTemplate,
  type WorldState,
} from '@fantasy-maps/core';
import {
  buildMesh,
  cloneBuiltInNamebases,
  generateMunicipalityName,
  generateProvinceName,
  generateSubdivisions,
  generateWorld,
  recomputeSubdivisions,
} from '../src/index.js';

function assertSubdivisionInvariants(world: WorldState): void {
  const { mesh, cells, polities, provinces, municipalities, settlements } = world;
  const polityIds = new Set(polities.map((p) => p.id));
  const provById = new Map(provinces.map((p) => [p.id, p]));
  const muniById = new Map(municipalities.map((m) => [m.id, m]));
  const settById = new Map(settlements.map((s) => [s.id, s]));

  // Unique positive IDs and valid parent links
  expect(provById.size).toBe(provinces.length);
  expect(muniById.size).toBe(municipalities.length);

  for (const prov of provinces) {
    expect(prov.id).toBeGreaterThan(0);
    expect(polityIds.has(prov.polityId)).toBe(true);
    expect(settById.has(prov.seatSettlementId)).toBe(true);
    expect(prov.name.trim().length).toBeGreaterThan(0);
    expect(prov.form.trim().length).toBeGreaterThan(0);
    expect(prov.fullName).toBe(`${prov.form} of ${prov.name}`);
    expect(prov.tintIndex).toBeGreaterThanOrEqual(0);
    expect(prov.tintIndex).toBeLessThan(SUBDIVISION_TINT_COUNT);
    expect(prov.colorHex).toBe(deriveSubdivisionColorHex(prov.polityId, prov.tintIndex, 'province'));
  }

  for (const muni of municipalities) {
    expect(muni.id).toBeGreaterThan(0);
    const parentProv = provById.get(muni.provinceId);
    expect(parentProv).toBeDefined();
    expect(muni.polityId).toBe(parentProv!.polityId);
    expect(settById.has(muni.seatSettlementId)).toBe(true);
    expect(muni.name.trim().length).toBeGreaterThan(0);
    expect(muni.form.trim().length).toBeGreaterThan(0);
    expect(muni.fullName).toBe(`${muni.form} of ${muni.name}`);
    expect(muni.tintIndex).toBeGreaterThanOrEqual(0);
    expect(muni.tintIndex).toBeLessThan(SUBDIVISION_TINT_COUNT);
    expect(muni.colorHex).toBe(
      deriveSubdivisionColorHex(muni.polityId, muni.tintIndex, 'municipality'),
    );
  }

  // Every polity with claimed dry land and >= 1 settlement has a capital province
  for (const polity of polities) {
    const pProvs = provinces.filter((p) => p.polityId === polity.id);
    const hasSett = settlements.some((s) => s.polityId === polity.id);
    if (hasSett) {
      expect(pProvs.length).toBeGreaterThanOrEqual(1);
      const capProvs = pProvs.filter((p) => p.isCapitalProvince);
      expect(capProvs).toHaveLength(1);
      expect(capProvs[0]!.tintIndex).toBe(0);
    }
  }

  // Every province has >= 1 municipality
  for (const prov of provinces) {
    const pMunis = municipalities.filter((m) => m.provinceId === prov.id);
    expect(pMunis.length).toBeGreaterThanOrEqual(1);
  }

  // Strict nested cell invariants
  for (let c = 0; c < mesh.cellCount; c++) {
    const isDry = cells.elevationMeters[c]! >= 0 && cells.waterbodyId[c] === -1;
    const pid = cells.polityId[c]!;
    const provId = cells.provinceId[c]!;
    const muniId = cells.municipalityId[c]!;
    if (!isDry || pid === 0) {
      expect(provId).toBe(0);
      expect(muniId).toBe(0);
    } else if (polityIds.has(pid)) {
      expect(provId).toBeGreaterThan(0);
      const prov = provById.get(provId);
      expect(prov).toBeDefined();
      expect(prov!.polityId).toBe(pid);

      expect(muniId).toBeGreaterThan(0);
      const muni = muniById.get(muniId);
      expect(muni).toBeDefined();
      expect(muni!.provinceId).toBe(provId);
      expect(muni!.polityId).toBe(pid);
    }
  }

  // Settlement back-references
  for (const s of settlements) {
    if (s.polityId > 0) {
      expect(s.provinceId).toBe(cells.provinceId[s.cellId]);
      expect(s.municipalityId).toBe(cells.municipalityId[s.cellId]);
      expect(s.provinceId).toBeGreaterThan(0);
      expect(s.municipalityId).toBeGreaterThan(0);
    } else {
      expect(s.provinceId).toBe(0);
      expect(s.municipalityId).toBe(0);
    }
  }

  // Unique province names and zero collision with polity names
  const polityNames = new Set(polities.map((p) => p.name));
  const seenProvNames = new Set<string>();
  for (const prov of provinces) {
    expect(polityNames.has(prov.name)).toBe(false);
    expect(seenProvNames.has(prov.name)).toBe(false);
    seenProvNames.add(prov.name);
  }

  const seenMuniNames = new Set<string>();
  for (const muni of municipalities) {
    expect(seenMuniNames.has(muni.name)).toBe(false);
    seenMuniNames.add(muni.name);
  }
}

describe('subdivisions generation (provinces & municipalities)', () => {
  it('is byte-exact deterministic across repeated runs', () => {
    const a = generateWorld(
      { worldSeed: 2026, template: 'continents', targetCellCount: 6000 },
      { stopBeforeTransport: true },
    );
    const b = generateWorld(
      { worldSeed: 2026, template: 'continents', targetCellCount: 6000 },
      { stopBeforeTransport: true },
    );
    expect(a.provinces).toEqual(b.provinces);
    expect(a.municipalities).toEqual(b.municipalities);
    expect(Array.from(a.cells.provinceId)).toEqual(Array.from(b.cells.provinceId));
    expect(Array.from(a.cells.municipalityId)).toEqual(Array.from(b.cells.municipalityId));
    expect(a.settlements.map((s) => [s.id, s.provinceId, s.municipalityId])).toEqual(
      b.settlements.map((s) => [s.id, s.provinceId, s.municipalityId]),
    );
  });

  it.each(['continents', 'archipelago', 'pangea', 'mediterranean'] as const)(
    'satisfies full nested partition, naming, and 6-color tint invariants on %s',
    (template: LandmassTemplate) => {
      const world = generateWorld(
        { worldSeed: 2026, template, targetCellCount: 6000 },
        { stopBeforeTransport: true },
      );
      expect(world.provinces.length).toBeGreaterThan(0);
      expect(world.municipalities.length).toBeGreaterThanOrEqual(world.provinces.length);
      assertSubdivisionInvariants(world);

      // Verify 6-color graph coloring on adjacent provinces within each polity
      const { mesh, cells, provinces } = world;
      const provById = new Map(provinces.map((p) => [p.id, p]));
      const adj = new Map<number, Set<number>>();
      for (const p of provinces) adj.set(p.id, new Set());
      for (let c = 0; c < mesh.cellCount; c++) {
        const pA = cells.provinceId[c]!;
        if (pA === 0) continue;
        const ns = mesh.cellNeighborOffsets[c]!;
        const ne = mesh.cellNeighborOffsets[c + 1]!;
        for (let i = ns; i < ne; i++) {
          const pB = cells.provinceId[mesh.cellNeighborIds[i]!]!;
          if (pB > 0 && pB !== pA && provById.get(pA)!.polityId === provById.get(pB)!.polityId) {
            adj.get(pA)!.add(pB);
          }
        }
      }
      for (const [pA, nbs] of adj.entries()) {
        if (nbs.size >= SUBDIVISION_TINT_COUNT) continue;
        const tA = provById.get(pA)!.tintIndex;
        for (const pB of nbs) {
          if (adj.get(pB)!.size < SUBDIVISION_TINT_COUNT) {
            expect(tA).not.toBe(provById.get(pB)!.tintIndex);
          }
        }
      }
    },
  );

  it('preserves pinned provinces, pinned municipalities, and PIN_PROVINCE/PIN_MUNICIPALITY cell IDs without collisions', () => {
    const world = generateWorld(
      { worldSeed: 2026, template: 'continents', targetCellCount: 5000 },
      { stopBeforeTransport: true },
    );

    const pinnedProv = world.provinces.find((p) => !p.isCapitalProvince) ?? world.provinces[0]!;
    pinnedProv.pinned = true;
    pinnedProv.name = 'Aurelia Prime';
    pinnedProv.form = 'Grand March';
    pinnedProv.fullName = 'Grand March of Aurelia Prime';
    pinnedProv.tintIndex = 4;
    pinnedProv.colorHex = '#123456';

    const pinnedMuni = world.municipalities.find((m) => m.provinceId === pinnedProv.id)!;
    pinnedMuni.pinned = true;
    pinnedMuni.name = 'Customhold';
    pinnedMuni.form = 'Free Shire';
    pinnedMuni.fullName = 'Free Shire of Customhold';
    pinnedMuni.tintIndex = 3;
    pinnedMuni.colorHex = '#654321';

    // Pin an arbitrary dry-land cell to an ID with NO pinned entity to test ID reservation
    let testCell = -1;
    for (let c = 0; c < world.mesh.cellCount; c++) {
      if (
        world.cells.elevationMeters[c]! >= 0 &&
        world.cells.waterbodyId[c] === -1 &&
        world.cells.polityId[c]! > 0 &&
        c !== world.settlements.find((s) => s.id === pinnedProv.seatSettlementId)?.cellId &&
        c !== world.settlements.find((s) => s.id === pinnedMuni.seatSettlementId)?.cellId
      ) {
        testCell = c;
        break;
      }
    }
    expect(testCell).toBeGreaterThanOrEqual(0);
    const orphanProvId = 77;
    const orphanMuniId = 555;
    world.cells.provinceId[testCell] = orphanProvId;
    world.cells.municipalityId[testCell] = orphanMuniId;
    world.cells.pinnedMask[testCell] =
      world.cells.pinnedMask[testCell]! | PIN_PROVINCE | PIN_MUNICIPALITY;

    recomputeSubdivisions(world);

    const afterProv = world.provinces.find((p) => p.id === pinnedProv.id);
    expect(afterProv).toMatchObject({
      name: 'Aurelia Prime',
      form: 'Grand March',
      fullName: 'Grand March of Aurelia Prime',
      tintIndex: 4,
      colorHex: '#123456',
      pinned: true,
    });
    // No duplicate unpinned province created for the pinned province's seat
    expect(world.provinces.filter((p) => p.seatSettlementId === pinnedProv.seatSettlementId)).toHaveLength(1);

    const afterMuni = world.municipalities.find((m) => m.id === pinnedMuni.id);
    expect(afterMuni).toMatchObject({
      name: 'Customhold',
      form: 'Free Shire',
      fullName: 'Free Shire of Customhold',
      tintIndex: 3,
      colorHex: '#654321',
      pinned: true,
    });
    expect(
      world.municipalities.filter((m) => m.seatSettlementId === pinnedMuni.seatSettlementId),
    ).toHaveLength(1);

    // Pinned cell retained its exact IDs and NO unpinned entity collided with them
    expect(world.cells.provinceId[testCell]).toBe(orphanProvId);
    expect(world.cells.municipalityId[testCell]).toBe(orphanMuniId);
    expect(world.provinces.some((p) => p.id === orphanProvId)).toBe(false);
    expect(world.municipalities.some((m) => m.id === orphanMuniId)).toBe(false);
  });

  it('handles edge cases (0-settlement polity, orphan PIN_POLITY cell, shared seat cellId) without throwing', () => {
    const meta = createWorldMeta(99, { targetCellCount: 400 });
    const mesh = buildMesh(meta);
    const state = createEmptyWorldState(meta, mesh);
    state.namebases = cloneBuiltInNamebases();
    for (let c = 0; c < mesh.cellCount; c++) {
      state.cells.elevationMeters[c] = 100;
      state.cells.waterbodyId[c] = -1;
      state.cells.polityId[c] = 1;
    }
    // Orphan PIN_POLITY cell belonging to nonexistent polity 42
    state.cells.polityId[0] = 42;
    state.cells.pinnedMask[0] = PIN_POLITY;
    // Polity 1 has 0 settlements
    state.polities.push({
      id: 1,
      name: 'Empty Realm',
      colorHex: '#3b7ea1',
      sovereignty: 'sovereign',
      suzerainPolityId: null,
      regime: 'monarchy',
      capitalSettlementId: 999,
      dominantCultureId: 0,
      officialLanguageIds: [],
      officialReligionIds: [],
      stateReligionId: null,
      pinned: false,
    });
    expect(() => generateSubdivisions(state)).not.toThrow();
    expect(state.provinces).toEqual([]);
    expect(state.municipalities).toEqual([]);
  });

  it('generates regime-aware province and municipality names honoring city-state precedence', () => {
    const base = cloneBuiltInNamebases()[0]!;
    const rng = createPrng(42);
    const used = new Set<string>(['Tirilmia']);
    const cs = generateProvinceName(base, 'oligarchy', 'Tirilm', rng, {
      isCityState: true,
      isCapitalProvince: true,
      usedNames: used,
    });
    expect(['Free Territory', 'City-District']).toContain(cs.form);
    expect(cs.name).not.toBe('Tirilmia');

    const muni = generateMunicipalityName('theocracy', 'Tirilm', rng, { isCapital: true });
    expect(muni.form).toBe('Cathedral Parish');
    expect(muni.fullName).toBe('Cathedral Parish of Tirilm');
  });
});
