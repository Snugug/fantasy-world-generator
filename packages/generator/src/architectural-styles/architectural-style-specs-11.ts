// `ARCHITECTURAL_STYLE_SPECS_11`.
import { type ArchitecturalStyleSpec, inst, ward } from './ward.js';
import type { ArchitecturalStyle } from '@fantasy-maps/core';

export const ARCHITECTURAL_STYLE_SPECS_11 = {
  
  'sylvan-canopy': {
    style: 'sylvan-canopy',
    category: 'fantasy',
    displayName: 'Sylvan Canopy',
    streetPattern: 'arboreal-canopy-web',
    tileAnchor: {
      snapAxesToIncomingRoutes: false,
      conformToShorelineAndRivers: 'kampung-stilts',
      contourAlignment: 'follow-contours',
      footprintScaleMultiplier: 1.5,
      hasSubterraneanLayer: false,
    },
    habitationMode: 'canopy',
    kinshipStructure: 'communal',
    wallMaterial: 'none',
    inequalityModifier: -0.16,
    habitatPreference: {
      preferredBiomes: [
        'temperate-rainforest',
        'temperate-deciduous-forest',
        'tropical-rainforest',
        'boreal-forest',
      ],
      elevationPreference: 'any',
      coastalAffinity: 0.2,
      riverAffinity: 0.55,
      forestAffinity: 1.0,
    },
    wards: [
      ward('residential', 'Flet & Bough-Deck Tiers', 'village', 'sparse', 'modest', {
        centerBias: 0.6,
        elevationBias: 0.5,
      }),
      ward('parkland', 'Heart-Glade Basin & Fern Floor', 'village', 'sparse', 'modest', {
        centerBias: 0.9,
        plazaBias: 1.0,
        waterBias: 0.7,
      }),
      ward('sacred', 'Heart-Tree Canopy Crown', 'town', 'sparse', 'elite', {
        centerBias: 0.95,
        plazaBias: 0.9,
        elevationBias: 0.8,
      }),
      ward('artisanal', 'Bowyer & Star-Silk Loom Boughs', 'town', 'moderate', 'affluent', {
        centerBias: 0.2,
      }),
      ward('commercial', 'Living-Root Span Exchange', 'town', 'moderate', 'affluent', {
        centerBias: 0.3,
        waterBias: 0.6,
        routeApproachBias: 0.7,
      }),
      ward('academic', 'Lore-Singer Crown Observatory', 'city', 'sparse', 'elite', {
        centerBias: 0.7,
        elevationBias: 0.9,
      }),
    ],
    signatureInstitutions: [
      inst('shrine', 'village', 'minor', 'dispersed'),
      inst('market', 'village', 'minor', 'landmark'),
      inst('plaza', 'town', 'standard', 'landmark'),
      inst('town-hall', 'town', 'standard', 'landmark'),
      inst('temple', 'town', 'standard', 'landmark'),
      inst('guardhouse', 'town', 'minor', 'dispersed'),
      inst('garden', 'town', 'standard', 'compound'),
      inst('theater', 'city', 'major', 'landmark'),
      inst('library', 'city', 'major', 'landmark'),
      inst('guildhall', 'city', 'standard', 'clustered'),
      inst('barracks', 'city', 'standard', 'compound'),
      inst('temple', 'metropolis', 'monumental', 'compound'),
      inst('palace', 'metropolis', 'monumental', 'compound'),
      inst('parliament', 'metropolis', 'major', 'landmark'),
      inst('university', 'metropolis', 'major', 'clustered'),
      inst('racecourse', 'metropolis', 'major', 'landmark'),
    ],
    citations: [
      'Lowman, M.D. & Rinker, H.B. (2004) Forest Canopies (Arboreal Walkways & Crown Ecology)',
      'Coomaraswamy, A.K. (1928) Yakṣas: Sacred Banyan & Tree-Spirit Groves',
      'Folkloric: Japanese Kodama Sacred Woods & Lothlórien Talans/Flets',
    ],
  },

  'xianxia-celestial': {
    style: 'xianxia-celestial',
    category: 'fantasy',
    displayName: 'Xianxia Celestial Sect',
    streetPattern: 'crag-bridge-network',
    tileAnchor: {
      snapAxesToIncomingRoutes: true,
      conformToShorelineAndRivers: 'setback-terraces',
      contourAlignment: 'summit-clusters',
      footprintScaleMultiplier: 1.2,
      hasSubterraneanLayer: false,
    },
    habitationMode: 'surface',
    kinshipStructure: 'extended-clan',
    wallMaterial: 'ashlar-masonry',
    inequalityModifier: 0.12,
    habitatPreference: {
      preferredBiomes: [
        'alpine',
        'temperate-rainforest',
        'boreal-forest',
        'temperate-deciduous-forest',
      ],
      elevationPreference: 'highland',
      coastalAffinity: 0.2,
      riverAffinity: 0.5,
      forestAffinity: 0.6,
    },
    wards: [
      ward('residential', 'Foothill Outer-Disciple Terrace', 'village', 'moderate', 'modest', {
        centerBias: -0.3,
        elevationBias: 0.3,
        routeApproachBias: 0.8,
      }),
      ward('agrarian', 'Spirit-Herb & Tea Cliff Plots', 'village', 'sparse', 'modest', {
        centerBias: -0.7,
        waterBias: 0.6,
        elevationBias: 0.5,
      }),
      ward('sacred', 'Bagua Peak & Jade Guan Core', 'town', 'sparse', 'elite', {
        centerBias: 0.95,
        plazaBias: 1.0,
        elevationBias: 0.95,
      }),
      ward('academic', 'Alchemy Pill & Sutra Peak', 'town', 'moderate', 'affluent', {
        centerBias: 0.7,
        elevationBias: 0.85,
      }),
      ward('commercial', 'Mountain-Pass Spirit Market', 'town', 'dense', 'affluent', {
        centerBias: 0.1,
        wallEdgeBias: 0.7,
        routeApproachBias: 0.95,
      }),
      ward('military', 'Cliff-Gate Sword-Trials Ridge', 'city', 'moderate', 'elite', {
        centerBias: 0.4,
        wallEdgeBias: 0.85,
        elevationBias: 0.9,
      }),
      ward('parkland', 'Hot-Spring Cloud-Pine Terrace', 'city', 'sparse', 'elite', {
        centerBias: 0.5,
        waterBias: 0.8,
        elevationBias: 0.7,
      }),
    ],
    signatureInstitutions: [
      inst('shrine', 'village', 'minor', 'dispersed'),
      inst('market', 'village', 'minor', 'landmark'),
      inst('inn', 'village', 'minor', 'portal'),
      inst('plaza', 'town', 'standard', 'landmark'),
      inst('temple', 'town', 'standard', 'landmark'),
      inst('monastery', 'town', 'standard', 'compound'),
      inst('bathhouse', 'town', 'standard', 'dispersed'),
      inst('guardhouse', 'town', 'minor', 'portal'),
      inst('citadel', 'city', 'major', 'compound'),
      inst('arena', 'city', 'major', 'landmark'),
      inst('observatory', 'city', 'major', 'landmark'),
      inst('library', 'city', 'major', 'landmark'),
      inst('caravanserai', 'city', 'standard', 'portal', 'caravan-crossroads'),
      inst('temple', 'metropolis', 'monumental', 'compound'),
      inst('palace', 'metropolis', 'monumental', 'compound'),
      inst('university', 'metropolis', 'major', 'compound'),
      inst('racecourse', 'metropolis', 'major', 'landmark'),
    ],
    citations: [
      'Li Jie (1103) Yingzao Fashi (Song State Building Standards for Bracketed Timber Pavilions)',
      'Verellen, F. (1995) The Beyond Within: Grotto-Heavens (Dongtian) in Taoist Ritual and Cosmology',
      'Miller, T. (2015) Sacred Mountains and Suspended Cliff-Monastery Architecture in East Asia',
    ],
  },
} satisfies Partial<Readonly< Record<ArchitecturalStyle, ArchitecturalStyleSpec> >>;
