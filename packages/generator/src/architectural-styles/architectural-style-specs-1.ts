// `matchesSiteCondition`, `ARCHITECTURAL_STYLE_SPECS_1`.
import { type ArchitecturalStyleSpec, inst, type SignatureInstitutionContext, type SiteCondition, ward } from './ward.js';
import type { ArchitecturalStyle } from '@fantasy-maps/core';

export function matchesSiteCondition(
  condition: SiteCondition | undefined,
  context: SignatureInstitutionContext,
): boolean {
  if (condition === undefined) return true;
  const { terrainFeatures, waterFeatures, biome, administrativeTier, scaleBand } = context;

  switch (condition) {
    case 'coastal-or-river':
      return (
        terrainFeatures.includes('harbor') ||
        terrainFeatures.includes('river-crossing') ||
        terrainFeatures.includes('island')
      );
    case 'wetland-or-canal':
      return (
        biome === 'wetland' ||
        terrainFeatures.includes('canals') ||
        waterFeatures.includes('canal')
      );
    case 'arid-or-bluffs':
      return (
        biome === 'desert' ||
        biome === 'mediterranean-scrub' ||
        biome === 'savanna' ||
        biome === 'temperate-grassland' ||
        terrainFeatures.includes('bluffs') ||
        waterFeatures.includes('aqueduct') ||
        waterFeatures.includes('reservoir')
      );
    case 'caravan-crossroads':
      return (
        terrainFeatures.includes('river-crossing') ||
        administrativeTier === 'capital' ||
        administrativeTier === 'provincial' ||
        scaleBand === 'city' ||
        scaleBand === 'metropolis' ||
        ((biome === 'desert' || biome === 'savanna' || biome === 'temperate-grassland') &&
          scaleBand !== 'village')
      );
    case 'capital-only':
      return administrativeTier === 'capital';
  }
}

export const ARCHITECTURAL_STYLE_SPECS_1 = {
  'greco-roman': {
    style: 'greco-roman',
    category: 'historical',
    displayName: 'Greco-Roman',
    streetPattern: 'orthogonal-grid',
    tileAnchor: {
      snapAxesToIncomingRoutes: true,
      conformToShorelineAndRivers: 'quays-and-bridges',
      contourAlignment: 'cut-grid',
      footprintScaleMultiplier: 1.0,
      hasSubterraneanLayer: false,
    },
    habitationMode: 'surface',
    kinshipStructure: 'nuclear',
    wallMaterial: 'ashlar-masonry',
    inequalityModifier: 0.08,
    habitatPreference: {
      preferredBiomes: ['mediterranean-scrub', 'temperate-deciduous-forest', 'temperate-grassland'],
      elevationPreference: 'any',
      coastalAffinity: 0.8,
      riverAffinity: 0.6,
      forestAffinity: 0.25,
    },
    wards: [
      ward('residential', 'Farmstead Vicinity', 'village', 'sparse', 'modest', {
        centerBias: 0.6,
        routeApproachBias: 0.5,
      }),
      ward('agrarian', 'Suburban Villae & Olive Groves', 'village', 'sparse', 'modest', {
        centerBias: -0.7,
        wallEdgeBias: 0.6,
      }),
      ward('civic', 'Forum & Basilica Core', 'town', 'moderate', 'elite', {
        centerBias: 0.95,
        plazaBias: 1.0,
        routeApproachBias: 0.6,
      }),
      ward('commercial', 'Cardo Macellum Insulae', 'town', 'dense', 'affluent', {
        centerBias: 0.6,
        plazaBias: 0.8,
        routeApproachBias: 0.85,
      }),
      ward('maritime', 'Emporium Harbor Quarter', 'town', 'dense', 'modest', {
        centerBias: -0.3,
        wallEdgeBias: 0.6,
        waterBias: 0.95,
        routeApproachBias: 0.7,
      }),
      ward('sacred', 'Arx Capitoline Precinct', 'city', 'moderate', 'elite', {
        centerBias: 0.8,
        plazaBias: 0.6,
        elevationBias: 0.85,
      }),
      ward('artisanal', 'Fullers & Potters Insulae', 'city', 'dense', 'poor', {
        centerBias: -0.4,
        wallEdgeBias: 0.75,
        waterBias: 0.5,
      }),
      ward('academic', 'Gymnasium & Library Quarter', 'metropolis', 'moderate', 'affluent', {
        centerBias: 0.4,
        plazaBias: 0.5,
      }),
    ],
    signatureInstitutions: [
      inst('shrine', 'village', 'minor', 'dispersed'),
      inst('market', 'village', 'minor', 'landmark'),
      inst('tavern', 'village', 'minor', 'dispersed'),
      inst('harbor', 'village', 'standard', 'portal', 'coastal-or-river'),
      inst('plaza', 'town', 'standard', 'landmark'),
      inst('town-hall', 'town', 'standard', 'landmark'),
      inst('temple', 'town', 'standard', 'landmark'),
      inst('bathhouse', 'town', 'standard', 'landmark'),
      inst('waterworks', 'town', 'standard', 'landmark', 'arid-or-bluffs'),
      inst('guardhouse', 'town', 'minor', 'portal'),
      inst('school', 'town', 'minor', 'dispersed'),
      inst('citadel', 'city', 'major', 'compound'),
      inst('theater', 'city', 'major', 'landmark'),
      inst('arena', 'city', 'major', 'landmark'),
      inst('granary', 'city', 'standard', 'compound'),
      inst('library', 'city', 'major', 'landmark'),
      inst('naval-yard', 'city', 'major', 'portal', 'coastal-or-river'),
      inst('temple', 'metropolis', 'monumental', 'compound'),
      inst('palace', 'metropolis', 'monumental', 'compound'),
      inst('parliament', 'metropolis', 'major', 'landmark'),
      inst('racecourse', 'metropolis', 'monumental', 'landmark'),
    ],
    citations: [
      'Vitruvius (De Architectura, I.4–7: cardo–decumanus orientation & forum siting)',
      'Ward-Perkins, J.B. (1974) Cities of Ancient Greece and Italy: Planning in Classical Antiquity',
      'Owens, E.J. (1991) The City in the Greek and Roman World',
    ],
  },

  'medieval-european': {
    style: 'medieval-european',
    category: 'historical',
    displayName: 'Medieval European',
    streetPattern: 'radial-burgage',
    tileAnchor: {
      snapAxesToIncomingRoutes: true,
      conformToShorelineAndRivers: 'quays-and-bridges',
      contourAlignment: 'follow-contours',
      footprintScaleMultiplier: 0.95,
      hasSubterraneanLayer: false,
    },
    habitationMode: 'surface',
    kinshipStructure: 'nuclear',
    wallMaterial: 'ashlar-masonry',
    inequalityModifier: 0.04,
    habitatPreference: {
      preferredBiomes: ['temperate-deciduous-forest', 'temperate-grassland', 'boreal-forest'],
      elevationPreference: 'any',
      coastalAffinity: 0.55,
      riverAffinity: 0.75,
      forestAffinity: 0.55,
    },
    wards: [
      ward('residential', 'Angerdorf Green', 'village', 'sparse', 'modest', {
        centerBias: 0.7,
        plazaBias: 0.8,
        routeApproachBias: 0.5,
      }),
      ward('agrarian', 'Outlying Farms', 'village', 'sparse', 'poor', {
        centerBias: -0.8,
        wallEdgeBias: 0.4,
        waterBias: 0.3,
      }),
      ward('commercial', 'Burgage Market Ribbon', 'town', 'dense', 'affluent', {
        centerBias: 0.7,
        plazaBias: 0.9,
        routeApproachBias: 0.9,
      }),
      ward('artisanal', 'Guild & Tannery Lanes', 'town', 'dense', 'modest', {
        centerBias: 0.1,
        wallEdgeBias: 0.5,
        waterBias: 0.7,
      }),
      ward('maritime', 'Quayside Wharf Ward', 'town', 'dense', 'modest', {
        centerBias: -0.3,
        wallEdgeBias: 0.7,
        waterBias: 0.95,
      }),
      ward('military', 'Bailey & Keep Ward', 'city', 'moderate', 'elite', {
        centerBias: 0.8,
        wallEdgeBias: 0.3,
        elevationBias: 0.9,
      }),
      ward('sacred', 'Cathedral Close', 'city', 'moderate', 'elite', {
        centerBias: 0.85,
        plazaBias: 0.7,
      }),
      ward('academic', 'Collegiate Quarter', 'metropolis', 'moderate', 'affluent', {
        centerBias: 0.3,
        plazaBias: 0.3,
      }),
    ],
    signatureInstitutions: [
      inst('shrine', 'village', 'minor', 'landmark'),
      inst('tavern', 'village', 'minor', 'dispersed'),
      inst('market', 'village', 'minor', 'landmark'),
      inst('harbor', 'village', 'standard', 'portal', 'coastal-or-river'),
      inst('plaza', 'town', 'standard', 'landmark'),
      inst('town-hall', 'town', 'standard', 'landmark'),
      inst('temple', 'town', 'standard', 'landmark'),
      inst('guildhall', 'town', 'standard', 'landmark'),
      inst('inn', 'town', 'standard', 'portal'),
      inst('guardhouse', 'town', 'minor', 'portal'),
      inst('school', 'town', 'minor', 'dispersed'),
      inst('citadel', 'city', 'major', 'compound'),
      inst('monastery', 'city', 'major', 'compound'),
      inst('scriptorium', 'city', 'standard', 'landmark'),
      inst('barracks', 'city', 'standard', 'compound'),
      inst('arena', 'city', 'standard', 'landmark'),
      inst('library', 'city', 'standard', 'landmark'),
      inst('temple', 'metropolis', 'monumental', 'compound'),
      inst('palace', 'metropolis', 'major', 'compound'),
      inst('racecourse', 'metropolis', 'major', 'landmark'),
      inst('university', 'metropolis', 'major', 'clustered'),
      inst('theater', 'metropolis', 'standard', 'landmark'),
    ],
    citations: [
      'Conzen, M.R.G. (1960) Alnwick, Northumberland: A Study in Town-Plan Analysis',
      'Lilley, K.D. (2002) Urban Life in the Middle Ages, 1000–1450',
      'Beresford, M. (1967) New Towns of the Middle Ages',
    ],
  },
} satisfies Partial<Readonly< Record<ArchitecturalStyle, ArchitecturalStyleSpec> >>;
