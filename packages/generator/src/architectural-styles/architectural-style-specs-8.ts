// `ARCHITECTURAL_STYLE_SPECS_8`.
import { type ArchitecturalStyleSpec, inst, ward } from './ward.js';
import type { ArchitecturalStyle } from '@fantasy-maps/core';

export const ARCHITECTURAL_STYLE_SPECS_8 = {
  
  'central-mexican': {
    style: 'central-mexican',
    category: 'historical',
    displayName: 'Central Mexican',
    streetPattern: 'processional-axial',
    tileAnchor: {
      snapAxesToIncomingRoutes: true,
      conformToShorelineAndRivers: 'quays-and-bridges',
      contourAlignment: 'cut-grid',
      footprintScaleMultiplier: 1.0,
      hasSubterraneanLayer: false,
    },
    habitationMode: 'surface',
    kinshipStructure: 'extended-clan',
    wallMaterial: 'ashlar-masonry',
    inequalityModifier: 0.1,
    habitatPreference: {
      preferredBiomes: ['temperate-grassland', 'savanna', 'mediterranean-scrub', 'wetland'],
      elevationPreference: 'highland',
      coastalAffinity: 0.2,
      riverAffinity: 0.6,
      forestAffinity: 0.25,
    },
    wards: [
      ward('residential', 'Calpulli Courtyard Quarter', 'village', 'moderate', 'modest', {
        centerBias: 0.6,
        plazaBias: 0.6,
      }),
      ward('agrarian', 'Chinampa & Milpa Belt', 'village', 'sparse', 'poor', {
        centerBias: -0.75,
        waterBias: 0.9,
      }),
      ward('sacred', 'Coatepantli Sacred Precinct', 'town', 'moderate', 'elite', {
        centerBias: 0.95,
        plazaBias: 1.0,
      }),
      ward('commercial', 'Tianquiztli Pochteca Quarter', 'town', 'dense', 'affluent', {
        centerBias: 0.5,
        plazaBias: 0.85,
        routeApproachBias: 0.9,
      }),
      ward('civic', 'Tecpan Palace Causeway Ward', 'city', 'moderate', 'elite', {
        centerBias: 0.85,
        plazaBias: 0.8,
      }),
      ward('artisanal', 'Obsidian & Featherwork Calpulli', 'city', 'dense', 'modest', {
        centerBias: -0.1,
        wallEdgeBias: 0.5,
      }),
      ward('academic', 'Calmecac Noble Precinct', 'metropolis', 'moderate', 'elite', {
        centerBias: 0.75,
        plazaBias: 0.7,
      }),
    ],
    signatureInstitutions: [
      inst('shrine', 'village', 'minor', 'dispersed'),
      inst('market', 'village', 'minor', 'landmark'),
      inst('granary', 'village', 'minor', 'compound'),
      inst('plaza', 'town', 'standard', 'landmark'),
      inst('temple', 'town', 'standard', 'landmark'),
      inst('bathhouse', 'town', 'standard', 'dispersed'),
      inst('waterworks', 'town', 'standard', 'landmark', 'wetland-or-canal'),
      inst('harbor', 'town', 'standard', 'portal', 'coastal-or-river'),
      inst('guardhouse', 'town', 'minor', 'portal'),
      inst('arena', 'city', 'major', 'landmark'),
      inst('citadel', 'city', 'major', 'compound'),
      inst('school', 'city', 'standard', 'clustered'),
      inst('guildhall', 'city', 'major', 'clustered'),
      inst('temple', 'metropolis', 'monumental', 'compound'),
      inst('palace', 'metropolis', 'monumental', 'compound'),
      inst('university', 'metropolis', 'major', 'clustered'),
      inst('garden', 'metropolis', 'major', 'compound'),
    ],
    citations: [
      'Smith, M.E. (2007) Aztec City-State Capitals',
      'Calnek, E.E. (1972) Settlement Pattern and Chinampa Agriculture at Tenochtitlan',
      'Millon, R. (1973) Urbanization at Teotihuacán, Mexico',
    ],
  },

  maya: {
    style: 'maya',
    category: 'historical',
    displayName: 'Lowland Maya',
    streetPattern: 'polycentric-causeway',
    tileAnchor: {
      snapAxesToIncomingRoutes: true,
      conformToShorelineAndRivers: 'setback-terraces',
      contourAlignment: 'follow-contours',
      footprintScaleMultiplier: 1.5,
      hasSubterraneanLayer: false,
    },
    habitationMode: 'surface',
    kinshipStructure: 'extended-clan',
    wallMaterial: 'none',
    inequalityModifier: 0.02,
    habitatPreference: {
      preferredBiomes: ['tropical-rainforest', 'tropical-seasonal-forest', 'wetland'],
      elevationPreference: 'lowland',
      coastalAffinity: 0.45,
      riverAffinity: 0.55,
      forestAffinity: 0.9,
    },
    wards: [
      ward('residential', 'Solar Forest-Garden Patio Group', 'village', 'sparse', 'modest', {
        centerBias: 0.5,
        plazaBias: 0.5,
      }),
      ward('agrarian', 'Raised Milpa & Orchard Groves', 'village', 'sparse', 'modest', {
        centerBias: -0.7,
        waterBias: 0.6,
      }),
      ward('sacred', 'Triadic Limestone Plaza Core', 'town', 'sparse', 'elite', {
        centerBias: 0.9,
        plazaBias: 1.0,
        elevationBias: 0.6,
      }),
      ward('commercial', 'Sacbe Causeway Market Group', 'town', 'moderate', 'affluent', {
        centerBias: 0.4,
        plazaBias: 0.8,
        routeApproachBias: 0.85,
      }),
      ward('civic', 'Acropolis Range-Palace Group', 'city', 'moderate', 'elite', {
        centerBias: 0.85,
        plazaBias: 0.85,
        elevationBias: 0.7,
      }),
      ward('artisanal', 'Chert, Stucco & Polychrome Group', 'city', 'sparse', 'modest', {
        centerBias: -0.2,
        wallEdgeBias: 0.4,
      }),
      ward('academic', 'E-Group Astronomical Precinct', 'metropolis', 'sparse', 'elite', {
        centerBias: 0.6,
        plazaBias: 0.8,
      }),
    ],
    signatureInstitutions: [
      inst('shrine', 'village', 'minor', 'dispersed'),
      inst('market', 'village', 'minor', 'landmark'),
      inst('harbor', 'village', 'standard', 'portal', 'coastal-or-river'),
      inst('plaza', 'town', 'standard', 'landmark'),
      inst('temple', 'town', 'standard', 'landmark'),
      inst('waterworks', 'town', 'standard', 'landmark'),
      inst('bathhouse', 'town', 'standard', 'dispersed'),
      inst('guardhouse', 'town', 'minor', 'dispersed'),
      inst('arena', 'city', 'major', 'landmark'),
      inst('observatory', 'city', 'major', 'landmark'),
      inst('scriptorium', 'city', 'standard', 'clustered'),
      inst('temple', 'metropolis', 'monumental', 'compound'),
      inst('palace', 'metropolis', 'monumental', 'compound'),
      inst('archive', 'metropolis', 'major', 'landmark'),
    ],
    citations: [
      'Canuto, M.A. et al. (2018) Ancient Lowland Maya Complexity as Revealed by Airborne Laser Scanning of Northern Guatemala (Science)',
      'Isendahl, C. & Fletcher, R. (2013) Agro-Urbanism in Maya Lowlands and Angkor',
      'Ashmore, W. (1991) Site-Planning Principles and Concepts of Directionality among the Ancient Maya',
    ],
  },
} satisfies Partial<Readonly< Record<ArchitecturalStyle, ArchitecturalStyleSpec> >>;
