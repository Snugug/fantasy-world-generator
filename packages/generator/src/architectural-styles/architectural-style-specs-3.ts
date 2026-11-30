// `ARCHITECTURAL_STYLE_SPECS_3`.
import { type ArchitecturalStyleSpec, inst, ward } from './ward.js';
import type { ArchitecturalStyle } from '@fantasy-maps/core';

export const ARCHITECTURAL_STYLE_SPECS_3 = {
  
  'islamic-persianate': {
    style: 'islamic-persianate',
    category: 'historical',
    displayName: 'Islamic & Persianate',
    streetPattern: 'cul-de-sac-tree',
    tileAnchor: {
      snapAxesToIncomingRoutes: true,
      conformToShorelineAndRivers: 'quays-and-bridges',
      contourAlignment: 'follow-contours',
      footprintScaleMultiplier: 0.9,
      hasSubterraneanLayer: false,
    },
    habitationMode: 'surface',
    kinshipStructure: 'extended-clan',
    wallMaterial: 'mudbrick',
    inequalityModifier: 0.07,
    habitatPreference: {
      preferredBiomes: ['desert', 'mediterranean-scrub', 'temperate-grassland', 'savanna'],
      elevationPreference: 'any',
      coastalAffinity: 0.45,
      riverAffinity: 0.75,
      forestAffinity: 0.1,
    },
    wards: [
      ward('residential', 'Oasis Courtyard Mahalla', 'village', 'moderate', 'modest', {
        centerBias: 0.6,
        waterBias: 0.6,
      }),
      ward('agrarian', 'Qanat Date & Orchard Plots', 'village', 'sparse', 'modest', {
        centerBias: -0.75,
        waterBias: 0.8,
      }),
      ward('commercial', 'Suq & Qaysariyya Spine', 'town', 'dense', 'affluent', {
        centerBias: 0.75,
        plazaBias: 0.85,
        routeApproachBias: 0.9,
      }),
      ward('sacred', 'Jami Mosque & Madrasa Quarter', 'town', 'moderate', 'affluent', {
        centerBias: 0.9,
        plazaBias: 0.9,
      }),
      ward('military', 'Arg & Kasbah Enclosure', 'city', 'moderate', 'elite', {
        centerBias: 0.7,
        wallEdgeBias: 0.5,
        elevationBias: 0.85,
      }),
      ward('parkland', 'Chahar-Bagh Paradise Gardens', 'city', 'sparse', 'elite', {
        centerBias: 0.3,
        plazaBias: 0.4,
        waterBias: 0.85,
      }),
      ward('artisanal', 'Darb Dye & Copperworks', 'city', 'dense', 'poor', {
        centerBias: -0.3,
        wallEdgeBias: 0.65,
        waterBias: 0.5,
      }),
      ward('academic', 'Dar al-Hikma Madrasa Precinct', 'metropolis', 'moderate', 'elite', {
        centerBias: 0.65,
        plazaBias: 0.7,
      }),
    ],
    signatureInstitutions: [
      inst('shrine', 'village', 'minor', 'dispersed'),
      inst('market', 'village', 'minor', 'landmark'),
      inst('caravanserai', 'town', 'standard', 'portal', 'caravan-crossroads'),
      inst('plaza', 'town', 'standard', 'landmark'),
      inst('temple', 'town', 'standard', 'landmark'),
      inst('bathhouse', 'town', 'standard', 'dispersed'),
      inst('waterworks', 'town', 'standard', 'landmark', 'arid-or-bluffs'),
      inst('school', 'town', 'minor', 'dispersed'),
      inst('harbor', 'town', 'standard', 'portal', 'coastal-or-river'),
      inst('citadel', 'city', 'major', 'compound'),
      inst('university', 'city', 'major', 'clustered'),
      inst('garden', 'city', 'major', 'compound'),
      inst('library', 'city', 'major', 'landmark'),
      inst('temple', 'metropolis', 'monumental', 'compound'),
      inst('palace', 'metropolis', 'monumental', 'compound'),
      inst('racecourse', 'metropolis', 'major', 'landmark'),
      inst('observatory', 'metropolis', 'major', 'landmark'),
      inst('theater', 'metropolis', 'standard', 'landmark'),
    ],
    citations: [
      'Bianca, S. (2000) Urban Form in the Arab World: Past and Present',
      'Hakim, B.S. (1986) Arabic-Islamic Cities: Building and Planning Principles',
      'Duarte, J.P. & Beirão, J.N. (2011) Towards a Methodology for Flexible Urban Design (Medina Grammars)',
    ],
  },

  'egyptian-mesopotamian': {
    style: 'egyptian-mesopotamian',
    category: 'historical',
    displayName: 'Egyptian & Mesopotamian',
    streetPattern: 'processional-axial',
    tileAnchor: {
      snapAxesToIncomingRoutes: true,
      conformToShorelineAndRivers: 'quays-and-bridges',
      contourAlignment: 'cut-grid',
      footprintScaleMultiplier: 0.95,
      hasSubterraneanLayer: false,
    },
    habitationMode: 'surface',
    kinshipStructure: 'extended-clan',
    wallMaterial: 'mudbrick',
    inequalityModifier: 0.12,
    habitatPreference: {
      preferredBiomes: ['desert', 'savanna', 'mediterranean-scrub'],
      elevationPreference: 'lowland',
      coastalAffinity: 0.35,
      riverAffinity: 1.0,
      forestAffinity: 0.05,
    },
    wards: [
      ward('residential', 'Tell Mudbrick Quarter', 'village', 'moderate', 'modest', {
        centerBias: 0.6,
        waterBias: 0.6,
        elevationBias: 0.5,
      }),
      ward('agrarian', 'Basin Irrigation Levies', 'village', 'sparse', 'poor', {
        centerBias: -0.75,
        waterBias: 0.95,
      }),
      ward('sacred', 'Temenos Sacred Enclosure', 'town', 'moderate', 'elite', {
        centerBias: 0.9,
        plazaBias: 0.85,
        elevationBias: 0.6,
      }),
      ward('commercial', 'Karum River-Quay Quarter', 'town', 'dense', 'affluent', {
        centerBias: 0.2,
        waterBias: 0.95,
        routeApproachBias: 0.85,
      }),
      ward('civic', 'Royal Palace & Granary Compound', 'city', 'moderate', 'elite', {
        centerBias: 0.85,
        plazaBias: 0.7,
      }),
      ward('artisanal', 'Brickkiln & Papyrus Quarter', 'city', 'dense', 'poor', {
        centerBias: -0.4,
        wallEdgeBias: 0.7,
        waterBias: 0.6,
      }),
      ward('academic', 'House of Life Scriptorium Ward', 'metropolis', 'moderate', 'affluent', {
        centerBias: 0.6,
        plazaBias: 0.5,
      }),
    ],
    signatureInstitutions: [
      inst('shrine', 'village', 'minor', 'dispersed'),
      inst('granary', 'village', 'minor', 'compound'),
      inst('market', 'village', 'minor', 'landmark'),
      inst('harbor', 'village', 'standard', 'portal', 'coastal-or-river'),
      inst('temple', 'town', 'standard', 'landmark'),
      inst('plaza', 'town', 'standard', 'landmark'),
      inst('waterworks', 'town', 'standard', 'landmark', 'coastal-or-river'),
      inst('guardhouse', 'town', 'minor', 'portal'),
      inst('scriptorium', 'city', 'major', 'clustered'),
      inst('citadel', 'city', 'major', 'compound'),
      inst('barracks', 'city', 'standard', 'compound'),
      inst('archive', 'city', 'standard', 'landmark'),
      inst('temple', 'metropolis', 'monumental', 'compound'),
      inst('palace', 'metropolis', 'monumental', 'compound'),
      inst('necropolis', 'metropolis', 'monumental', 'compound'),
      inst('treasury', 'metropolis', 'major', 'landmark'),
    ],
    citations: [
      'Oppenheim, A.L. (1964) Ancient Mesopotamia: Portrait of a Dead Civilization',
      'Kemp, B.J. (2006) Ancient Egypt: Anatomy of a Civilization (2nd ed.)',
      'Stone, E.C. (2007) Settlement and Society in Early Mesopotamia',
    ],
  },
} satisfies Partial<Readonly< Record<ArchitecturalStyle, ArchitecturalStyleSpec> >>;
