// `ARCHITECTURAL_STYLE_SPECS_5`.
import { type ArchitecturalStyleSpec, inst, ward } from './ward.js';
import type { ArchitecturalStyle } from '@fantasy-maps/core';

export const ARCHITECTURAL_STYLE_SPECS_5 = {
  
  'east-asian': {
    style: 'east-asian',
    category: 'historical',
    displayName: 'East Asian',
    streetPattern: 'cardinal-ward-grid',
    tileAnchor: {
      snapAxesToIncomingRoutes: true,
      conformToShorelineAndRivers: 'quays-and-bridges',
      contourAlignment: 'cut-grid',
      footprintScaleMultiplier: 1.0,
      hasSubterraneanLayer: false,
    },
    habitationMode: 'surface',
    kinshipStructure: 'extended-clan',
    wallMaterial: 'earthwork',
    inequalityModifier: 0.11,
    habitatPreference: {
      preferredBiomes: [
        'temperate-deciduous-forest',
        'temperate-rainforest',
        'tropical-seasonal-forest',
        'temperate-grassland',
      ],
      elevationPreference: 'lowland',
      coastalAffinity: 0.65,
      riverAffinity: 0.9,
      forestAffinity: 0.4,
    },
    wards: [
      ward('residential', 'Cun Canal & Bamboo Cluster', 'village', 'moderate', 'modest', {
        centerBias: 0.6,
        waterBias: 0.7,
      }),
      ward('agrarian', 'Irrigated Terrace & Tea Fields', 'village', 'sparse', 'poor', {
        centerBias: -0.8,
        waterBias: 0.8,
      }),
      ward('civic', 'Imperial Axis & Yamen Quarter', 'town', 'moderate', 'elite', {
        centerBias: 0.95,
        plazaBias: 0.85,
      }),
      ward('commercial', 'Walled Fang Market Ward', 'town', 'dense', 'affluent', {
        centerBias: 0.45,
        plazaBias: 0.7,
        waterBias: 0.6,
        routeApproachBias: 0.9,
      }),
      ward('artisanal', 'Kiln & Silk-Loom Fang', 'city', 'dense', 'modest', {
        centerBias: -0.2,
        wallEdgeBias: 0.6,
        waterBias: 0.65,
      }),
      ward('academic', 'Hanlin & Examination Precinct', 'city', 'moderate', 'affluent', {
        centerBias: 0.7,
        plazaBias: 0.6,
      }),
      ward('parkland', 'Scholar Rockery Garden Ward', 'city', 'sparse', 'elite', {
        centerBias: 0.5,
        waterBias: 0.75,
      }),
      ward('military', 'Jōkamachi Citadel & Post Ward', 'metropolis', 'moderate', 'elite', {
        centerBias: 0.8,
        elevationBias: 0.7,
      }),
    ],
    signatureInstitutions: [
      inst('shrine', 'village', 'minor', 'dispersed'),
      inst('market', 'village', 'minor', 'landmark'),
      inst('tavern', 'village', 'minor', 'dispersed'),
      inst('harbor', 'village', 'standard', 'portal', 'coastal-or-river'),
      inst('temple', 'town', 'standard', 'landmark'),
      inst('town-hall', 'town', 'standard', 'landmark'),
      inst('caravanserai', 'town', 'standard', 'portal', 'caravan-crossroads'),
      inst('bathhouse', 'town', 'standard', 'dispersed'),
      inst('school', 'town', 'minor', 'dispersed'),
      inst('guardhouse', 'town', 'minor', 'portal'),
      inst('citadel', 'city', 'major', 'compound'),
      inst('garden', 'city', 'major', 'compound'),
      inst('guildhall', 'city', 'major', 'clustered'),
      inst('theater', 'city', 'major', 'clustered'),
      inst('manufactory', 'city', 'major', 'clustered'),
      inst('library', 'city', 'major', 'landmark'),
      inst('temple', 'metropolis', 'monumental', 'compound'),
      inst('palace', 'metropolis', 'monumental', 'compound'),
      inst('university', 'metropolis', 'major', 'compound'),
      inst('racecourse', 'metropolis', 'major', 'landmark'),
      inst('chancellery', 'metropolis', 'major', 'compound', 'capital-only'),
    ],
    citations: [
      'Steinhardt, N.S. (1990) Chinese Imperial City Planning (Kaogongji & Li-Fang Grammars)',
      'Xiong, V.C. (2000) Sui-Tang Chang’an: A Study in the Urban History of Medieval China',
      'Hall, J.W. (1955) The Castle Town and Japan’s Modern Urbanization (Jōkamachi)',
    ],
  },

  nomadic: {
    style: 'nomadic',
    category: 'historical',
    displayName: 'Steppe & Nomadic',
    streetPattern: 'seasonal-ring-camp',
    tileAnchor: {
      snapAxesToIncomingRoutes: false,
      conformToShorelineAndRivers: 'setback-terraces',
      contourAlignment: 'follow-contours',
      footprintScaleMultiplier: 1.35,
      hasSubterraneanLayer: false,
    },
    habitationMode: 'mobile-camp',
    kinshipStructure: 'extended-clan',
    wallMaterial: 'earthwork',
    inequalityModifier: -0.08,
    habitatPreference: {
      preferredBiomes: ['temperate-grassland', 'desert', 'savanna', 'tundra'],
      elevationPreference: 'any',
      coastalAffinity: 0.05,
      riverAffinity: 0.45,
      forestAffinity: 0.05,
    },
    wards: [
      ward('residential', 'Kuriyen Ger-Ring Camp', 'village', 'sparse', 'modest', {
        centerBias: 0.7,
        plazaBias: 0.8,
        waterBias: 0.5,
      }),
      ward('agrarian', 'Seasonal Horse-Herd Pastures', 'village', 'sparse', 'modest', {
        centerBias: -0.8,
        waterBias: 0.6,
      }),
      ward('commercial', 'Caravan & Horse-Fair Ground', 'town', 'moderate', 'affluent', {
        centerBias: 0.2,
        wallEdgeBias: 0.5,
        routeApproachBias: 0.9,
      }),
      ward('artisanal', 'Felt, Bow & Saddle Camps', 'town', 'sparse', 'modest', {
        centerBias: -0.1,
        wallEdgeBias: 0.4,
      }),
      ward('civic', 'Ordu Pavilion & Baliq Core', 'city', 'moderate', 'elite', {
        centerBias: 0.95,
        plazaBias: 0.9,
      }),
      ward('sacred', 'Ovoo & Monastic Ger Precinct', 'city', 'sparse', 'affluent', {
        centerBias: 0.7,
        elevationBias: 0.75,
      }),
    ],
    signatureInstitutions: [
      inst('shrine', 'village', 'minor', 'dispersed'),
      inst('market', 'village', 'minor', 'landmark'),
      inst('temple', 'town', 'standard', 'landmark'),
      inst('caravanserai', 'town', 'standard', 'portal', 'caravan-crossroads'),
      inst('town-hall', 'town', 'standard', 'landmark'),
      inst('monastery', 'city', 'major', 'compound'),
      inst('scriptorium', 'city', 'standard', 'landmark'),
      inst('barracks', 'city', 'standard', 'compound'),
      inst('armory', 'city', 'standard', 'landmark'),
      inst('citadel', 'city', 'major', 'compound', 'capital-only'),
      inst('temple', 'metropolis', 'major', 'compound'),
      inst('palace', 'metropolis', 'monumental', 'compound', 'capital-only'),
      inst('racecourse', 'metropolis', 'major', 'landmark'),
      inst('embassy', 'metropolis', 'standard', 'clustered', 'capital-only'),
      inst('archive', 'metropolis', 'standard', 'landmark', 'capital-only'),
    ],
    citations: [
      'Bemmann, J. et al. (2010) Mongolian-German Karakorum Expedition: Excavations in the Craft-Quarters',
      'Allsen, T.T. (1997) Commodity and Exchange in the Mongol Empire (Ordu & Baliq Centers)',
      'Rogers, J.D. (2012) Inner Asian States and Empires: Theories and Synthesis',
    ],
  },
} satisfies Partial<Readonly< Record<ArchitecturalStyle, ArchitecturalStyleSpec> >>;
