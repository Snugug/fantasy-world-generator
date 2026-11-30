// `ARCHITECTURAL_STYLE_SPECS_4`.
import { type ArchitecturalStyleSpec, inst, ward } from './ward.js';
import type { ArchitecturalStyle } from '@fantasy-maps/core';

export const ARCHITECTURAL_STYLE_SPECS_4 = {
  
  'south-asian': {
    style: 'south-asian',
    category: 'historical',
    displayName: 'South Asian',
    streetPattern: 'mandala-concentric',
    tileAnchor: {
      snapAxesToIncomingRoutes: true,
      conformToShorelineAndRivers: 'quays-and-bridges',
      contourAlignment: 'follow-contours',
      footprintScaleMultiplier: 1.0,
      hasSubterraneanLayer: false,
    },
    habitationMode: 'surface',
    kinshipStructure: 'extended-clan',
    wallMaterial: 'ashlar-masonry',
    inequalityModifier: 0.14,
    habitatPreference: {
      preferredBiomes: ['tropical-seasonal-forest', 'savanna', 'tropical-rainforest', 'wetland'],
      elevationPreference: 'lowland',
      coastalAffinity: 0.65,
      riverAffinity: 0.9,
      forestAffinity: 0.45,
    },
    wards: [
      ward('residential', 'Crossroads Tank Village', 'village', 'moderate', 'modest', {
        centerBias: 0.6,
        waterBias: 0.7,
      }),
      ward('agrarian', 'Tank-Irrigated Paddy Belt', 'village', 'sparse', 'poor', {
        centerBias: -0.8,
        waterBias: 0.85,
      }),
      ward('sacred', 'Prakara Gopuram Enclosure', 'town', 'moderate', 'elite', {
        centerBias: 0.95,
        plazaBias: 0.9,
      }),
      ward('commercial', 'Rajapatha Chauk Bazaar', 'town', 'dense', 'affluent', {
        centerBias: 0.65,
        plazaBias: 0.85,
        routeApproachBias: 0.9,
      }),
      ward('artisanal', 'Vastu Craft Pada Ward', 'city', 'dense', 'modest', {
        centerBias: -0.1,
        wallEdgeBias: 0.5,
        waterBias: 0.4,
      }),
      ward('academic', 'Vihara & Matha Precinct', 'city', 'moderate', 'affluent', {
        centerBias: 0.4,
        plazaBias: 0.4,
      }),
      ward('military', 'Durg Citadel & Gate Ward', 'metropolis', 'moderate', 'elite', {
        centerBias: 0.6,
        wallEdgeBias: 0.6,
        elevationBias: 0.8,
      }),
    ],
    signatureInstitutions: [
      inst('shrine', 'village', 'minor', 'dispersed'),
      inst('market', 'village', 'minor', 'landmark'),
      inst('harbor', 'village', 'standard', 'portal', 'coastal-or-river'),
      inst('temple', 'town', 'standard', 'landmark'),
      inst('plaza', 'town', 'standard', 'landmark'),
      inst('waterworks', 'town', 'standard', 'landmark', 'arid-or-bluffs'),
      inst('monastery', 'town', 'standard', 'compound'),
      inst('guardhouse', 'town', 'minor', 'portal'),
      inst('citadel', 'city', 'major', 'compound'),
      inst('arena', 'city', 'standard', 'landmark'),
      inst('theater', 'city', 'standard', 'landmark'),
      inst('guildhall', 'city', 'major', 'clustered'),
      inst('library', 'city', 'major', 'landmark'),
      inst('temple', 'metropolis', 'monumental', 'compound'),
      inst('palace', 'metropolis', 'monumental', 'compound'),
      inst('university', 'metropolis', 'major', 'compound'),
      inst('observatory', 'metropolis', 'major', 'landmark'),
    ],
    citations: [
      'Dutt, B.B. (1925) Town Planning in Ancient India (Śilpaśāstra & Vāstu Puruṣa Maṇḍala)',
      'Michell, G. (1993) The Hindu Temple & Temple Towns of South India',
      'Champakalakshmi, R. (1996) Trade, Ideology and Urbanization: South India',
    ],
  },

  'southeast-asian': {
    style: 'southeast-asian',
    category: 'historical',
    displayName: 'Southeast Asian',
    streetPattern: 'mandala-concentric',
    tileAnchor: {
      snapAxesToIncomingRoutes: true,
      conformToShorelineAndRivers: 'kampung-stilts',
      contourAlignment: 'follow-contours',
      footprintScaleMultiplier: 1.25,
      hasSubterraneanLayer: false,
    },
    habitationMode: 'surface',
    kinshipStructure: 'extended-clan',
    wallMaterial: 'earthwork',
    inequalityModifier: 0.13,
    habitatPreference: {
      preferredBiomes: ['tropical-rainforest', 'tropical-seasonal-forest', 'wetland'],
      elevationPreference: 'lowland',
      coastalAffinity: 0.75,
      riverAffinity: 0.95,
      forestAffinity: 0.7,
    },
    wards: [
      ward('residential', 'Kampung River-Stilt Ribbon', 'village', 'sparse', 'modest', {
        centerBias: 0.5,
        waterBias: 0.95,
      }),
      ward('agrarian', 'Bunded Rice-Paddy Dispersion', 'village', 'sparse', 'poor', {
        centerBias: -0.75,
        waterBias: 0.85,
      }),
      ward('sacred', 'Cosmic Mandala Temple-Mountain', 'town', 'moderate', 'elite', {
        centerBias: 0.95,
        plazaBias: 0.9,
        elevationBias: 0.5,
      }),
      ward('commercial', 'Floating Market & Quay Ward', 'town', 'dense', 'affluent', {
        centerBias: 0.3,
        waterBias: 1.0,
        routeApproachBias: 0.8,
      }),
      ward('civic', 'Moated Royal Thom Enclosure', 'city', 'moderate', 'elite', {
        centerBias: 0.85,
        plazaBias: 0.8,
        waterBias: 0.6,
      }),
      ward('maritime', 'Estuary Junk & Spice Harbor', 'city', 'dense', 'modest', {
        centerBias: -0.3,
        wallEdgeBias: 0.5,
        waterBias: 1.0,
      }),
      ward('artisanal', 'Bronze & Lacquer Kampung', 'city', 'moderate', 'modest', {
        centerBias: -0.1,
        waterBias: 0.6,
      }),
    ],
    signatureInstitutions: [
      inst('shrine', 'village', 'minor', 'dispersed'),
      inst('market', 'village', 'minor', 'landmark'),
      inst('harbor', 'village', 'standard', 'portal', 'coastal-or-river'),
      inst('temple', 'town', 'standard', 'landmark'),
      inst('monastery', 'town', 'standard', 'compound'),
      inst('waterworks', 'town', 'standard', 'landmark'),
      inst('plaza', 'town', 'standard', 'landmark'),
      inst('guardhouse', 'town', 'minor', 'portal'),
      inst('citadel', 'city', 'major', 'compound'),
      inst('naval-yard', 'city', 'major', 'portal', 'coastal-or-river'),
      inst('customs-house', 'city', 'standard', 'portal', 'coastal-or-river'),
      inst('scriptorium', 'city', 'standard', 'landmark'),
      inst('temple', 'metropolis', 'monumental', 'compound'),
      inst('palace', 'metropolis', 'monumental', 'compound'),
      inst('racecourse', 'metropolis', 'major', 'landmark'),
      inst('park', 'metropolis', 'major', 'compound'),
    ],
    citations: [
      'Fletcher, R. et al. (2008) The Greater Angkor Project: Low-Density Urbanism',
      'Wheatley, P. (1983) Nagara and Commandery: Origins of the Southeast Asian Urban Traditions',
      'Reid, A. (1993) Southeast Asia in the Age of Commerce, Vol. 2: Expansion and Crisis',
    ],
  },
} satisfies Partial<Readonly< Record<ArchitecturalStyle, ArchitecturalStyleSpec> >>;
