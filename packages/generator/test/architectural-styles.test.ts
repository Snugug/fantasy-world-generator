import { describe, expect, it } from 'vitest';
import {
  ARCHITECTURAL_STYLES,
  BIOMES,
  FANTASY_ARCHITECTURAL_STYLES,
  HISTORICAL_ARCHITECTURAL_STYLES,
  SETTLEMENT_SCALE_BANDS,
  resolveInstitutionLabel,
  resolveStyleDefaultWallTopology,
  type ArchitecturalStyle,
  type InstitutionDomain,
  type InstitutionKind,
  type WardLandUse,
} from '@fantasy-maps/core';
import {
  ARCHITECTURAL_STYLE_SPECS,
  getArchitecturalStyleSpec,
  isFantasyArchitecturalStyle,
  selectStyleSignatureInstitutions,
  selectStyleWardsForScale,
  type StreetNetworkPattern,
} from '../src/architectural-styles.js';

const CANONICAL_KIND_DOMAINS: Readonly<Record<InstitutionKind, InstitutionDomain>> = {
  palace: 'civic',
  parliament: 'civic',
  'town-hall': 'civic',
  chancellery: 'civic',
  courthouse: 'civic',
  treasury: 'civic',
  mint: 'civic',
  embassy: 'civic',
  prison: 'civic',
  granary: 'civic',
  park: 'civic',
  garden: 'civic',
  plaza: 'civic',
  racecourse: 'civic',
  arena: 'civic',
  theater: 'civic',
  bathhouse: 'civic',
  waterworks: 'civic',
  guardhouse: 'military',
  barracks: 'military',
  armory: 'military',
  'naval-yard': 'military',
  citadel: 'military',
  shrine: 'religious',
  temple: 'religious',
  monastery: 'religious',
  necropolis: 'religious',
  school: 'education',
  scriptorium: 'education',
  library: 'education',
  archive: 'education',
  academy: 'education',
  university: 'education',
  observatory: 'education',
  'arcane-spire': 'education',
  market: 'commercial',
  guildhall: 'commercial',
  bank: 'commercial',
  'customs-house': 'commercial',
  warehouse: 'commercial',
  caravanserai: 'commercial',
  harbor: 'commercial',
  tavern: 'commercial',
  inn: 'commercial',
  manufactory: 'commercial',
  'rail-station': 'commercial',
  skyport: 'commercial',
  'teleportation-circle': 'commercial',
};

const VALID_WARD_LAND_USES: ReadonlySet<WardLandUse> = new Set([
  'residential',
  'commercial',
  'artisanal',
  'industrial',
  'maritime',
  'civic',
  'sacred',
  'academic',
  'military',
  'parkland',
  'agrarian',
]);

const VALID_STREET_PATTERNS: ReadonlySet<StreetNetworkPattern> = new Set([
  'orthogonal-grid',
  'cardinal-ward-grid',
  'radial-burgage',
  'cul-de-sac-tree',
  'processional-axial',
  'mandala-concentric',
  'polycentric-causeway',
  'shoreline-ribbon',
  'seasonal-ring-camp',
  'terraced-contour',
  'subterranean-arterial',
  'arboreal-canopy-web',
  'crag-bridge-network',
  'amphibious-canal-rings',
  'cellular-hive-voronoi',
  'phyllotactic-vein-spiral',
  'geometric-gear-lattice',
]);

describe('27 Tile-Anchored Architectural Style Grammars (§10.3)', () => {
  it('provides complete 1:1 coverage across all 18 historical and 9 fantasy styles', () => {
    expect(HISTORICAL_ARCHITECTURAL_STYLES.length).toBe(18);
    expect(FANTASY_ARCHITECTURAL_STYLES.length).toBe(9);
    expect(ARCHITECTURAL_STYLES.length).toBe(27);
    expect(Object.keys(ARCHITECTURAL_STYLE_SPECS).sort()).toEqual([...ARCHITECTURAL_STYLES].sort());
    expect(Object.keys(CANONICAL_KIND_DOMAINS).length).toBe(48);

    const biomeSet = new Set(BIOMES);
    for (const style of ARCHITECTURAL_STYLES) {
      const spec = getArchitecturalStyleSpec(style);
      expect(spec.style).toBe(style);
      expect(spec.displayName.trim().length).toBeGreaterThan(0);
      expect(spec.category).toBe(isFantasyArchitecturalStyle(style) ? 'fantasy' : 'historical');
      expect(VALID_STREET_PATTERNS.has(spec.streetPattern)).toBe(true);
      expect(spec.citations.length, `${style} citations`).toBeGreaterThanOrEqual(2);
      for (const citation of spec.citations) {
        expect(citation.trim().length).toBeGreaterThan(10);
      }

      // Tile-anchoring invariants
      expect(typeof spec.tileAnchor.snapAxesToIncomingRoutes).toBe('boolean');
      expect(spec.tileAnchor.footprintScaleMultiplier).toBeGreaterThan(0);
      expect(typeof spec.tileAnchor.hasSubterraneanLayer).toBe('boolean');

      // Wall material alignment with core default wall topology
      const metroWall = resolveStyleDefaultWallTopology(style, 'metropolis', {
        administrativeTier: 'capital',
      });
      if (metroWall === 'unwalled') {
        expect(spec.wallMaterial, `${style} wallMaterial`).toBe('none');
      } else {
        expect(spec.wallMaterial, `${style} wallMaterial`).not.toBe('none');
      }

      // Habitat preferences
      expect(spec.habitatPreference.preferredBiomes.length).toBeGreaterThanOrEqual(1);
      for (const b of spec.habitatPreference.preferredBiomes) {
        expect(biomeSet.has(b)).toBe(true);
      }
      expect(spec.habitatPreference.coastalAffinity).toBeGreaterThanOrEqual(0);
      expect(spec.habitatPreference.coastalAffinity).toBeLessThanOrEqual(1);
      expect(spec.habitatPreference.riverAffinity).toBeGreaterThanOrEqual(0);
      expect(spec.habitatPreference.riverAffinity).toBeLessThanOrEqual(1);
      expect(spec.habitatPreference.forestAffinity).toBeGreaterThanOrEqual(0);
      expect(spec.habitatPreference.forestAffinity).toBeLessThanOrEqual(1);

      // Ward placement rules
      expect(spec.wards.length, `${style} wards`).toBeGreaterThanOrEqual(5);
      expect(spec.wards.some((w) => w.minScaleBand === 'village'), `${style} village ward`).toBe(
        true,
      );
      for (const w of spec.wards) {
        expect(VALID_WARD_LAND_USES.has(w.landUse)).toBe(true);
        expect(w.nameTemplate.trim().length).toBeGreaterThan(0);
        expect(SETTLEMENT_SCALE_BANDS).toContain(w.minScaleBand);
        for (const bias of [
          w.centerBias,
          w.plazaBias,
          w.wallEdgeBias,
          w.waterBias,
          w.elevationBias,
          w.routeApproachBias,
        ]) {
          expect(Number.isFinite(bias)).toBe(true);
          expect(bias).toBeGreaterThanOrEqual(-1);
          expect(bias).toBeLessThanOrEqual(1);
        }
      }

      // Signature institution rules use only the 48 canonical kinds & match their domains
      const seenKindBand = new Set<string>();
      for (const rule of spec.signatureInstitutions) {
        expect(CANONICAL_KIND_DOMAINS[rule.kind], `${style} ${rule.kind}`).toBe(rule.domain);
        const key = `${rule.kind}:${rule.minScaleBand}`;
        expect(seenKindBand.has(key), `duplicate ${key} in ${style}`).toBe(false);
        seenKindBand.add(key);
      }

      // At metropolis scale with full geographical features, all 5 domains are represented
      const fullMetroInsts = selectStyleSignatureInstitutions(style, {
        scaleBand: 'metropolis',
        terrainFeatures: ['harbor', 'river-crossing', 'canals', 'bluffs'],
        waterFeatures: ['canal', 'aqueduct', 'reservoir'],
        biome: spec.habitatPreference.preferredBiomes[0]!,
        administrativeTier: 'capital',
      });
      const domains = new Set(fullMetroInsts.map((i) => i.domain));
      expect(domains, `${style} domains`).toEqual(
        new Set(['civic', 'military', 'religious', 'education', 'commercial']),
      );
    }
  });

  it('enforces distinctive tile-anchoring, morphogenetic patterns, and household profiles', () => {
    const grecoRoman = getArchitecturalStyleSpec('greco-roman');
    expect(grecoRoman.streetPattern).toBe('orthogonal-grid');
    expect(grecoRoman.tileAnchor.snapAxesToIncomingRoutes).toBe(true);
    expect(grecoRoman.tileAnchor.contourAlignment).toBe('cut-grid');

    const naga = getArchitecturalStyleSpec('naga-amphibious');
    expect(naga.streetPattern).toBe('amphibious-canal-rings');
    expect(naga.tileAnchor.conformToShorelineAndRivers).toBe('straddle-water');
    expect(naga.habitationMode).toBe('amphibious');
    expect(naga.wallMaterial).toBe('none');

    const subterranean = getArchitecturalStyleSpec('subterranean-hold');
    expect(subterranean.streetPattern).toBe('subterranean-arterial');
    expect(subterranean.tileAnchor.hasSubterraneanLayer).toBe(true);
    expect(subterranean.tileAnchor.contourAlignment).toBe('into-cliff-face');
    expect(subterranean.habitationMode).toBe('subterranean');

    const burrow = getArchitecturalStyleSpec('hillside-burrow');
    expect(burrow.tileAnchor.hasSubterraneanLayer).toBe(true);
    expect(burrow.tileAnchor.footprintScaleMultiplier).toBeLessThan(1.0);
    expect(burrow.inequalityModifier).toBeLessThan(0);
    expect(burrow.habitationMode).toBe('burrow');

    const xianxia = getArchitecturalStyleSpec('xianxia-celestial');
    expect(xianxia.streetPattern).toBe('crag-bridge-network');
    expect(xianxia.tileAnchor.contourAlignment).toBe('summit-clusters');

    const cyclopean = getArchitecturalStyleSpec('cyclopean-primordial');
    expect(cyclopean.tileAnchor.footprintScaleMultiplier).toBeGreaterThanOrEqual(3.0);

    const hive = getArchitecturalStyleSpec('insectoid-hive');
    expect(hive.streetPattern).toBe('cellular-hive-voronoi');
    expect(hive.habitationMode).toBe('bio-hive');
    expect(hive.kinshipStructure).toBe('eusocial-brood');
    expect(hive.wallMaterial).toBe('chitin-resin');
    expect(hive.inequalityModifier).toBeGreaterThan(0);

    const flora = getArchitecturalStyleSpec('living-flora');
    expect(flora.streetPattern).toBe('phyllotactic-vein-spiral');
    expect(flora.habitationMode).toBe('living-flora');
    expect(flora.kinshipStructure).toBe('symbiotic');
    expect(flora.wallMaterial).toBe('living-thorn');
    expect(flora.inequalityModifier).toBeLessThan(0);

    const clockwork = getArchitecturalStyleSpec('clockwork-automaton');
    expect(clockwork.streetPattern).toBe('geometric-gear-lattice');
    expect(clockwork.tileAnchor.snapAxesToIncomingRoutes).toBe(true);
    expect(clockwork.tileAnchor.contourAlignment).toBe('cut-grid');
    expect(clockwork.tileAnchor.footprintScaleMultiplier).toBe(1.05);
    expect(clockwork.tileAnchor.hasSubterraneanLayer).toBe(true);
    expect(clockwork.wallMaterial).toBe('brass-lattice');
    expect(clockwork.inequalityModifier).toBe(-0.35);
  });

  it('scales wards and signature institutions across village -> town -> city -> metropolis', () => {
    const prohibitedVillageKinds = new Set<InstitutionKind>([
      'racecourse',
      'arena',
      'palace',
      'parliament',
      'citadel',
      'university',
    ]);

    for (const style of ARCHITECTURAL_STYLES) {
      const villageWards = selectStyleWardsForScale(style, 'village');
      const metropolisWards = selectStyleWardsForScale(style, 'metropolis');
      expect(villageWards.length).toBeGreaterThanOrEqual(1);
      expect(metropolisWards.length).toBeGreaterThan(villageWards.length);

      const villageInsts = selectStyleSignatureInstitutions(style, {
        scaleBand: 'village',
        terrainFeatures: ['harbor', 'river-crossing'],
        waterFeatures: [],
        biome: 'temperate-deciduous-forest',
      });
      expect(villageInsts.length).toBeGreaterThanOrEqual(2);
      for (const inst of villageInsts) {
        expect(prohibitedVillageKinds.has(inst.kind), `${style} village ${inst.kind}`).toBe(false);
      }
    }

    const romanVillage = selectStyleSignatureInstitutions('greco-roman', {
      scaleBand: 'village',
      terrainFeatures: ['harbor'],
      waterFeatures: [],
      biome: 'mediterranean-scrub',
    });
    expect(romanVillage.some((i) => i.kind === 'racecourse')).toBe(false);
    expect(romanVillage.some((i) => i.kind === 'palace')).toBe(false);
    expect(romanVillage.some((i) => i.kind === 'shrine')).toBe(true);

    const romanMetro = selectStyleSignatureInstitutions('greco-roman', {
      scaleBand: 'metropolis',
      terrainFeatures: ['harbor', 'bluffs'],
      waterFeatures: ['aqueduct'],
      biome: 'mediterranean-scrub',
      administrativeTier: 'capital',
    });
    expect(romanMetro.some((i) => i.kind === 'racecourse')).toBe(true);
    expect(romanMetro.some((i) => i.kind === 'palace')).toBe(true);
    expect(romanMetro.some((i) => i.kind === 'arena')).toBe(true);
    expect(romanMetro.length).toBeGreaterThan(romanVillage.length);
  });

  it('gates hydro, coastal, caravan, and capital institutions on site terrain & biome', () => {
    // Central Mexican chinampas waterworks require wetlands or canals, never dry grassland bluffs
    const dryAztecTown = selectStyleSignatureInstitutions('central-mexican', {
      scaleBand: 'town',
      terrainFeatures: ['bluffs'],
      waterFeatures: [],
      biome: 'temperate-grassland',
    });
    expect(dryAztecTown.some((i) => i.kind === 'waterworks')).toBe(false);

    const wetlandAztecTown = selectStyleSignatureInstitutions('central-mexican', {
      scaleBand: 'town',
      terrainFeatures: ['canals'],
      waterFeatures: [],
      biome: 'wetland',
    });
    const aztecHydro = wetlandAztecTown.find((i) => i.kind === 'waterworks');
    expect(aztecHydro).toBeDefined();
    expect(aztecHydro!.localizedLabel).toBe('Dike & Canal Aqueduct');

    const canalFeatureOnlyAztecTown = selectStyleSignatureInstitutions('central-mexican', {
      scaleBand: 'town',
      terrainFeatures: [],
      waterFeatures: ['canal'],
      biome: 'temperate-grassland',
    });
    expect(canalFeatureOnlyAztecTown.some((i) => i.kind === 'waterworks')).toBe(true);

    // Landlocked towns across maritime styles omit harbor and naval-yard
    const maritimeStyles: ArchitecturalStyle[] = [
      'greco-roman',
      'norse-scandinavian',
      'southeast-asian',
      'polynesian',
      'naga-amphibious',
    ];
    for (const style of maritimeStyles) {
      const landlockedCity = selectStyleSignatureInstitutions(style, {
        scaleBand: 'city',
        terrainFeatures: ['bluffs'],
        waterFeatures: [],
        biome: 'temperate-grassland',
      });
      expect(landlockedCity.some((i) => i.kind === 'harbor'), `${style} landlocked harbor`).toBe(
        false,
      );
      expect(
        landlockedCity.some((i) => i.kind === 'naval-yard'),
        `${style} landlocked naval-yard`,
      ).toBe(false);

      const coastalCity = selectStyleSignatureInstitutions(style, {
        scaleBand: 'city',
        terrainFeatures: ['harbor'],
        waterFeatures: [],
        biome: 'tropical-rainforest',
      });
      expect(coastalCity.some((i) => i.kind === 'harbor'), `${style} coastal harbor`).toBe(true);
    }

    // Nomadic baliq citadel & royal ordu palace only materialize for capitals
    const nonCapitalNomadicCity = selectStyleSignatureInstitutions('nomadic', {
      scaleBand: 'metropolis',
      terrainFeatures: [],
      waterFeatures: [],
      biome: 'temperate-grassland',
      administrativeTier: 'none',
    });
    expect(nonCapitalNomadicCity.some((i) => i.kind === 'citadel')).toBe(false);
    expect(nonCapitalNomadicCity.some((i) => i.kind === 'palace')).toBe(false);

    const capitalNomadicCity = selectStyleSignatureInstitutions('nomadic', {
      scaleBand: 'metropolis',
      terrainFeatures: [],
      waterFeatures: [],
      biome: 'temperate-grassland',
      administrativeTier: 'capital',
    });
    expect(capitalNomadicCity.some((i) => i.kind === 'citadel')).toBe(true);
    expect(capitalNomadicCity.some((i) => i.kind === 'palace')).toBe(true);
  });

  it('resolves culturally authentic localized labels cleanly via resolveInstitutionLabel', () => {
    const romanMetro = selectStyleSignatureInstitutions('greco-roman', {
      scaleBand: 'metropolis',
      terrainFeatures: ['harbor', 'bluffs'],
      waterFeatures: ['aqueduct'],
      biome: 'mediterranean-scrub',
    });
    const romanRacecourse = romanMetro.find((i) => i.kind === 'racecourse');
    expect(romanRacecourse?.localizedLabel).toBe('Circus / Hippodrome');
    expect(resolveInstitutionLabel('racecourse', 'greco-roman', romanRacecourse!.defaultScale)).toBe(
      'Circus / Hippodrome',
    );

    const mayaCity = selectStyleSignatureInstitutions('maya', {
      scaleBand: 'city',
      terrainFeatures: [],
      waterFeatures: ['reservoir'],
      biome: 'tropical-rainforest',
    });
    const mayaArena = mayaCity.find((i) => i.kind === 'arena');
    expect(mayaArena?.localizedLabel).toBe('Pitz Ball-Court');
    expect(resolveInstitutionLabel('arena', 'maya', mayaArena!.defaultScale)).toBe(
      'Pitz Ball-Court',
    );

    const hiveMetro = selectStyleSignatureInstitutions('insectoid-hive', {
      scaleBand: 'metropolis',
      terrainFeatures: [],
      waterFeatures: [],
      biome: 'savanna',
    });
    const hiveTemple = hiveMetro.find((i) => i.kind === 'temple');
    const hiveGranary = hiveMetro.find((i) => i.kind === 'granary');
    expect(hiveMetro.filter((i) => i.kind === 'temple')).toHaveLength(1);
    expect(hiveTemple?.localizedLabel).toBe('Queen Spire Cathedral');
    expect(hiveGranary?.localizedLabel).toBe('Fungus-Garden Silos');
    expect(resolveInstitutionLabel('temple', 'insectoid-hive', hiveTemple!.defaultScale)).toBe(
      'Queen Spire Cathedral',
    );

    const floraMetro = selectStyleSignatureInstitutions('living-flora', {
      scaleBand: 'metropolis',
      terrainFeatures: ['river-crossing'],
      waterFeatures: [],
      biome: 'temperate-rainforest',
    });
    const floraRacecourse = floraMetro.find((i) => i.kind === 'racecourse');
    const floraTemple = floraMetro.find((i) => i.kind === 'temple');
    expect(floraMetro.filter((i) => i.kind === 'temple')).toHaveLength(1);
    expect(floraRacecourse?.localizedLabel).toBe('Pollinator Glideway');
    expect(floraTemple?.localizedLabel).toBe('World-Root Conservatory');
    expect(resolveInstitutionLabel('temple', 'living-flora', floraTemple!.defaultScale)).toBe(
      'World-Root Conservatory',
    );

    const clockworkMetro = selectStyleSignatureInstitutions('clockwork-automaton', {
      scaleBand: 'metropolis',
      terrainFeatures: ['harbor'],
      waterFeatures: [],
      biome: 'temperate-grassland',
    });
    const clockworkTemple = clockworkMetro.find((i) => i.kind === 'temple');
    const clockworkPalace = clockworkMetro.find((i) => i.kind === 'palace');
    const clockworkPlaza = clockworkMetro.find((i) => i.kind === 'plaza');
    expect(clockworkTemple?.localizedLabel).toBe('Prime Clockwork Cathedral');
    expect(clockworkPalace?.localizedLabel).toBe('Prime Directive Core');
    expect(clockworkPlaza?.localizedLabel).toBe('Central Gear-Hub Concourse');
    expect(
      resolveInstitutionLabel('temple', 'clockwork-automaton', clockworkTemple!.defaultScale),
    ).toBe('Prime Clockwork Cathedral');
  });
});
