import { describe, expect, it } from 'vitest';
import {
  ARCHITECTURAL_STYLES,
  RURAL_LAND_USE_CODE,
  RURAL_SITE_KINDS,
  resolveInstitutionLabel,
  ruralSiteTypeLabel,
  type RuralSite,
  type WorldState,
} from '@fantasy-maps/core';
import {
  completeTransportNetworks,
  generateWorld,
  recomputeWorldClimate,
  rescaleWorldState,
  resolveAgrarianRegime,
  resolveMineDeposit,
  rotateWorldState,
  synthesizeRuralSiteGeometry,
  synthesizeSettlementGeometry,
} from '../src/index.js';
import { resolveParcelProduce } from '../src/city/cadastral-fields.js';

function makeSmallWorld(worldSeed = 2026): WorldState {
  return generateWorld({
    worldSeed,
    targetCellCount: 1400,
    polityCount: 4,
    settlementCount: 28,
    transportTech: {
      rail: false,
      railMaturity: 0.75,
      railTunnels: true,
      airship: false,
      teleportation: false,
    },
  });
}

describe('Agriculture, livestock, mining, and rural industry', () => {
  it('populates deterministic ruralLandUse cells and diverse ruralSites across the countryside', () => {
    const w1 = makeSmallWorld(4242);
    const w2 = makeSmallWorld(4242);

    expect(w1.cells.ruralLandUse).toBeInstanceOf(Uint8Array);
    expect(w1.cells.ruralLandUse!.length).toBe(w1.mesh.cellCount);
    expect(w1.ruralSites).toBeDefined();
    expect(w1.ruralSites!.length).toBeGreaterThan(8);

    // Bit-for-bit determinism across repeated runs
    expect(Array.from(w1.cells.ruralLandUse!)).toEqual(Array.from(w2.cells.ruralLandUse!));
    expect(w1.ruralSites).toEqual(w2.ruralSites);

    // Ocean and lake cells never receive rural land use
    for (let c = 0; c < w1.mesh.cellCount; c++) {
      if (w1.cells.elevationMeters[c]! < 0 || w1.cells.biomeId[c] === 0 || w1.cells.biomeId[c] === 1) {
        expect(w1.cells.ruralLandUse![c]).toBe(RURAL_LAND_USE_CODE.none);
      }
    }

    // Multiple distinct land-use classes and site categories are generated
    const usedClasses = new Set<number>();
    for (let c = 0; c < w1.mesh.cellCount; c++) {
      const code = w1.cells.ruralLandUse![c]!;
      if (code > 0) usedClasses.add(code);
    }
    expect(usedClasses.size).toBeGreaterThanOrEqual(4);

    const categories = new Set(w1.ruralSites!.map((s) => s.category));
    expect(categories.size).toBeGreaterThanOrEqual(4);
  });

  it('is invariant to staged transport completion and rail toggles', () => {
    const opts = {
      worldSeed: 3141,
      targetCellCount: 1200,
      polityCount: 4,
      settlementCount: 22,
      transportTech: {
        rail: true,
        railMaturity: 0.75,
        railTunnels: true,
        airship: true,
        teleportation: false,
      },
    };
    const oneGo = generateWorld(opts);
    const staged = generateWorld(opts, { stopBeforeTransport: true });
    completeTransportNetworks(staged);

    expect(Array.from(staged.cells.ruralLandUse!)).toEqual(Array.from(oneGo.cells.ruralLandUse!));
    expect(staged.ruralSites).toEqual(oneGo.ruralSites);

    // Turning rail off does not alter rural land use or countryside sites
    const noRail = generateWorld({
      ...opts,
      transportTech: {
        rail: false,
        railMaturity: 0.75,
        railTunnels: true,
        airship: false,
        teleportation: false,
      },
    });
    expect(Array.from(noRail.cells.ruralLandUse!)).toEqual(Array.from(oneGo.cells.ruralLandUse!));
    expect(noRail.ruralSites).toEqual(oneGo.ruralSites);
  });

  it('updates rural land use when climate changes and remaps rural sites on rescale and rotation', () => {
    const world = makeSmallWorld(7777);
    expect(world.ruralSites!.length).toBeGreaterThan(0);

    recomputeWorldClimate(world, { climateBand: 'subarctic', temperatureOffsetC: -8 });
    expect(world.cells.ruralLandUse!.length).toBe(world.mesh.cellCount);
    expect(world.ruralSites!.length).toBeGreaterThan(0);

    const preRemapFirst = structuredClone(world.ruralSites![0]!);
    rescaleWorldState(world, 6000);
    const postRemapFirst = world.ruralSites![0]!;
    expect(postRemapFirst.id).toBe(preRemapFirst.id);
    expect(Number.isFinite(postRemapFirst.lon)).toBe(true);
    expect(Number.isFinite(postRemapFirst.lat)).toBe(true);
    expect(
      Math.abs(postRemapFirst.lon - preRemapFirst.lon) +
        Math.abs(postRemapFirst.lat - preRemapFirst.lat),
    ).toBeGreaterThan(0);

    const preRot = structuredClone(world.ruralSites![0]!);
    rotateWorldState(world, 1);
    const postRot = world.ruralSites![0]!;
    expect(postRot.id).toBe(preRot.id);
    expect(Number.isFinite(postRot.lon)).toBe(true);
    expect(Number.isFinite(postRot.lat)).toBe(true);
  });

  it('selects culturally and climatically appropriate agrarian regimes', () => {
    expect(resolveAgrarianRegime('east-asian', 'temperate-deciduous-forest', 1200, 15, 0.01)).toBe('rice-paddy');
    expect(resolveAgrarianRegime('andean', 'alpine', 500, 3, 0.06)).toBe('hillside-terrace');
    expect(resolveAgrarianRegime('maya', 'tropical-rainforest', 1800, 5, 0.01)).toBe('agroforestry-milpa');
    expect(resolveAgrarianRegime('central-mexican', 'wetland', 900, 20, 0.01)).toBe('chinampa-beds');
    expect(resolveAgrarianRegime('greco-roman', 'mediterranean-scrub', 600, 3, 0.01)).toBe('centuriated-grid');
    expect(resolveAgrarianRegime('egyptian-mesopotamian', 'desert', 120, 25, 0.01)).toBe('irrigated-basin');
    expect(resolveAgrarianRegime('nomadic', 'temperate-grassland', 400, 2, 0.01)).toBe('pastoral-steppe');
    expect(resolveAgrarianRegime('hillside-burrow', 'temperate-deciduous-forest', 900, 4, 0.01)).toBe('bocage-paddocks');
    expect(resolveAgrarianRegime('medieval-european', 'temperate-deciduous-forest', 800, 4, 0.01)).toBe('open-field-strips');
  });

  it('localizes all 6 craft institution kinds across every architectural style', () => {
    const craftKinds = ['mill', 'bakery', 'brewery', 'smithy', 'tannery', 'kiln'] as const;
    for (const style of ARCHITECTURAL_STYLES) {
      for (const kind of craftKinds) {
        const label = resolveInstitutionLabel(kind, style, 'standard');
        expect(label.length, `${style}/${kind}`).toBeGreaterThan(2);
      }
    }
  });

  it('synthesizes valid local-meter geometry for all 13 rural site kinds', () => {
    const world = makeSmallWorld(5150);
    const landCell = world.settlements[0]?.cellId ?? 0;
    const baseLon = world.mesh.cellLon[landCell]!;
    const baseLat = world.mesh.cellLat[landCell]!;

    for (let i = 0; i < RURAL_SITE_KINDS.length; i++) {
      const kind = RURAL_SITE_KINDS[i]!;
      const site: RuralSite = {
        id: 1000 + i,
        cellId: landCell,
        lon: baseLon,
        lat: baseLat,
        polityId: world.settlements[0]?.polityId ?? -1,
        cultureId: world.settlements[0]?.cultureId ?? 0,
        style: 'medieval-european',
        nearestSettlementId: world.settlements[0]?.id ?? -1,
        kind,
        category:
          kind === 'farmstead'
            ? 'agriculture'
            : kind === 'orchard-estate' || kind === 'logging-camp'
              ? 'orchard'
              : kind === 'pastoral-ranch'
                ? 'livestock'
                : kind === 'mine' || kind === 'quarry' || kind === 'saltworks'
                  ? 'mining'
                  : 'industry',
        regime: 'open-field-strips',
        siteContext: {
          onRiver: false,
          onCoast: false,
          nearRoad: true,
          slopeGrade: 0.02,
          elevationMeters: 120,
        },
        pinned: false,
        name: `Test ${kind}`,
        specialty: 'Regional specialty',
        technique: 'Regional technique',
        goods: ['grain'],
        radiusMeters: 280,
        orientationRad: 0.35,
        siteSeed: (9000 + i * 131) >>> 0,
      };

      const geom = synthesizeRuralSiteGeometry(world, site);
      expect(geom.siteId).toBe(site.id);
      expect(geom.groundAreas.length, `${kind} should emit ground parcels`).toBeGreaterThan(0);
      expect(geom.buildings.length, `${kind} should emit functional buildings`).toBeGreaterThan(0);
      expect(geom.labels.length, `${kind} should emit a site label`).toBeGreaterThan(0);
      expect(geom.boundsMeters[2]).toBeGreaterThan(geom.boundsMeters[0]);
      expect(geom.boundsMeters[3]).toBeGreaterThan(geom.boundsMeters[1]);
    }
  });

  it('generates peri-urban agricultural belts and craft landmarks around settlements without violating urban-core invariants', () => {
    const world = makeSmallWorld(2026);
    expect(world.settlements.length).toBeGreaterThan(5);

    let settlementsWithPeriUrban = 0;
    let settlementsWithCraftInst = 0;
    const craftKinds = new Set(['mill', 'bakery', 'brewery', 'smithy', 'tannery', 'kiln']);

    for (const s of world.settlements.slice(0, 15)) {
      if (s.institutions.some((inst) => craftKinds.has(inst.kind))) {
        settlementsWithCraftInst++;
      }
      const geom = synthesizeSettlementGeometry(world, s);
      if (geom.periUrban && geom.periUrban.groundAreas.length > 0) {
        settlementsWithPeriUrban++;
        expect(geom.periUrban.boundsMeters[2]).toBeGreaterThan(geom.periUrban.boundsMeters[0]);
        expect(geom.periUrban.boundsMeters[3]).toBeGreaterThan(geom.periUrban.boundsMeters[1]);
      }
    }

    expect(settlementsWithPeriUrban).toBeGreaterThan(0);
    expect(settlementsWithCraftInst).toBeGreaterThan(0);
  });

  it('resolves gemstone and ore mine deposits, single-crop labels, olive oil/cider/wine climates, and mine access routes', () => {
    // 1. Gemstones & ores cover Diamond, Ruby & Sapphire, Emerald, Jade, Topaz, Amber, Turquoise, Lapis, Iron, Silver, Gold, Coal
    const seenDeposits = new Set<string>();
    const sampleProfiles: Array<[RuralSite['style'], 'temperate-deciduous-forest' | 'tropical-rainforest' | 'desert' | 'boreal-forest', number, number, number, boolean]> = [
      ['medieval-european', 'temperate-deciduous-forest', 1200, 11, 130, false],
      ['east-asian', 'temperate-deciduous-forest', 1100, 14, 120, false],
      ['south-asian', 'tropical-rainforest', 950, 24, 110, false],
      ['islamic-persianate', 'desert', 1000, 20, 100, false],
      ['norse-scandinavian', 'boreal-forest', 650, 6, 80, true],
    ];
    for (const [style, biome, elev, tempC, seismic, onCoast] of sampleProfiles) {
      for (let step = 0; step < 40; step++) {
        const dep = resolveMineDeposit(style, biome, elev, tempC, seismic, true, onCoast, (step + 0.5) / 40);
        seenDeposits.add(dep.specialty);
      }
    }
    for (const expected of [
      'Diamond',
      'Ruby',
      'Sapphire',
      'Emerald',
      'Turquoise',
      'Opal',
      'Jade',
      'Topaz',
      'Aquamarine',
      'Amethyst',
      'Garnet',
      'Malachite',
      'Amber',
      'Lapis Lazuli',
      'Carnelian',
      'Onyx',
      'Peridot',
      'Moonstone',
      'Tourmaline',
      'Iron Ore',
      'Gold Ore',
      'Silver Ore',
      'Coal',
    ]) {
      expect(seenDeposits.has(expected), `expected mine deposit ${expected}`).toBe(true);
    }
    for (const dep of seenDeposits) {
      expect(dep).not.toContain('&');
    }

    // Plain common English craft institution names across all styles (no vague "Yard" or obscure terms)
    const allCraftKinds = [
      'mill',
      'bakery',
      'brewery',
      'distillery',
      'smithy',
      'tannery',
      'kiln',
      'carpenter',
      'tailor',
      'jeweler',
      'general-store',
      'glassworks',
      'stonemason',
      'paper-mill',
    ] as const;
    for (const style of ARCHITECTURAL_STYLES) {
      for (const kind of allCraftKinds) {
        const label = resolveInstitutionLabel(kind, style, 'standard');
        expect(label, `${style}/${kind}`).not.toMatch(/\b(Yard|Bakehouse|Clothier|Brewhouse|Joinery|Gristmill|Provisioner)\b/i);
        expect(label, `${style}/${kind}`).not.toContain('&');
      }
      expect(resolveInstitutionLabel('manufactory', style, 'standard')).not.toMatch(/Manufactory/i);
      expect(resolveInstitutionLabel('scriptorium', style, 'standard')).not.toMatch(/Scriptorium/i);
    }

    // 2. Single-crop & climate-grounded produce: olive oil in Mediterranean, wine in warm Slavic/temperate, cider in cool orchards
    const medOlive = resolveParcelProduce('orchard', 'centuriated-grid', 'greco-roman', 'mediterranean-scrub', 17, 520, 0.55);
    expect(medOlive.label).toBe('Olive Grove');
    expect(medOlive.good).toBe('olive-oil');

    const warmSlavicVine = resolveParcelProduce('orchard', 'open-field-strips', 'eastern-slavic', 'temperate-deciduous-forest', 12.5, 780, 0.15);
    expect(warmSlavicVine.label).toBe('Wine Vineyard');
    expect(warmSlavicVine.good).toBe('wine');
    expect(warmSlavicVine.isTrellis).toBe(true);

    const coolApple = resolveParcelProduce('orchard', 'open-field-strips', 'eastern-slavic', 'temperate-deciduous-forest', 8.5, 720, 0.10);
    expect(coolApple.label).toBe('Apple Orchard');
    expect(coolApple.good).toBe('cider');

    const dairy = resolveParcelProduce('pasture', 'open-field-strips', 'eastern-slavic', 'temperate-deciduous-forest', 9.0, 720, 0.15);
    expect(dairy.label).toBe('Dairy Pasture');
    expect(dairy.label).not.toContain('Cheese');

    const outerPasture = resolveParcelProduce('pasture', 'open-field-strips', 'eastern-slavic', 'temperate-deciduous-forest', 9.0, 720, 0.98);
    expect(outerPasture.label).not.toContain('Draft');

    const draftPaddock = resolveParcelProduce('pasture', 'open-field-strips', 'eastern-slavic', 'temperate-deciduous-forest', 9.0, 720, 0.2, { isDraftPaddock: true });
    expect(draftPaddock.label).toBe('Oxen Paddock');
    expect(draftPaddock.form).toBe('Draft paddock');

    // No jargon or compound pairings in garden/field forms or countryside specialties
    const garden = resolveParcelProduce('garden', 'open-field-strips', 'eastern-slavic', 'temperate-deciduous-forest', 9.0, 720, 0.2);
    expect(garden.label.toLowerCase()).not.toContain('market');
    expect(garden.form.toLowerCase()).not.toContain('market');
    expect(resolveInstitutionLabel('mill', 'eastern-slavic', 'standard')).toBe('Flour Mill');

    // 3. Countryside mines & rural sites receive first-class terrain-routed `Route` spurs in `state.routes`
    const world = makeSmallWorld(2026);
    for (const rs of world.ruralSites ?? []) {
      expect(rs.name, `rural site name ${rs.name}`).not.toMatch(/\b(Sheepfold|Grange|Croft|Colliery|Fulling|Glasshouse|Byre)\b/i);
      expect(ruralSiteTypeLabel(rs), `rural site type ${rs.name}`).not.toMatch(/\b(Sheepfold|Grange|Croft|Colliery|Fulling|Glasshouse|Byre)\b/i);
    }
    const ruralRoutes = world.routes.filter((r) => r.toRuralSiteId !== undefined);
    expect(ruralRoutes.length).toBeGreaterThan(0);
    for (const r of ruralRoutes) {
      expect(r.medium).toBe('land');
      expect(r.surface === 'unpaved-road' || r.surface === 'trail').toBe(true);
      expect(r.coordinates.length).toBeGreaterThanOrEqual(4);
      expect((r.lengthMeters ?? 0)).toBeGreaterThan(0);
    }

    // 4. Every countryside smelter sits within 2 mesh hops of an actual ore mine (never isolated 200 km away)
    const oreMineCells = new Set(
      (world.ruralSites ?? []).filter((s) => s.kind === 'mine' && s.goods.includes('ore')).map((s) => s.cellId),
    );
    const within2Hops = new Set<number>(oreMineCells);
    for (const mc of oreMineCells) {
      const s1 = world.mesh.cellNeighborOffsets[mc]!;
      const e1 = world.mesh.cellNeighborOffsets[mc + 1]!;
      for (let k = s1; k < e1; k++) {
        const nb1 = world.mesh.cellNeighborIds[k]!;
        within2Hops.add(nb1);
        const s2 = world.mesh.cellNeighborOffsets[nb1]!;
        const e2 = world.mesh.cellNeighborOffsets[nb1 + 1]!;
        for (let j = s2; j < e2; j++) within2Hops.add(world.mesh.cellNeighborIds[j]!);
      }
    }
    for (const sm of (world.ruralSites ?? []).filter((s) => s.kind === 'smelter')) {
      expect(within2Hops.has(sm.cellId), `smelter ${sm.name} should sit within 2 hops of an ore mine`).toBe(true);
    }

    // 5. Mining settlements receive a peri-urban mine complex
    const miningTown = world.settlements.find((s) => (s.economy.surplusDeficit.ore ?? 0) > 3 || (s.economy.sectors.mining ?? 0) >= 0.16);
    if (miningTown) {
      const geom = synthesizeSettlementGeometry(world, miningTown);
      const mineGround = geom.periUrban?.groundAreas.find((g) => g.parcelForm === 'Ore mine' || g.parcelForm === 'Gem mine');
      expect(mineGround).toBeDefined();
    }
  });
});
