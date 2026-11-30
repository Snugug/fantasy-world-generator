// `ARCHITECTURAL_STYLE_SPECS_9`.
import { type ArchitecturalStyleSpec, inst, ward } from './ward.js';
import type { ArchitecturalStyle } from '@fantasy-maps/core';

export const ARCHITECTURAL_STYLE_SPECS_9 = {
  
  andean: {
    style: 'andean',
    category: 'historical',
    displayName: 'Andean',
    streetPattern: 'terraced-contour',
    tileAnchor: {
      snapAxesToIncomingRoutes: true,
      conformToShorelineAndRivers: 'setback-terraces',
      contourAlignment: 'follow-contours',
      footprintScaleMultiplier: 1.05,
      hasSubterraneanLayer: false,
    },
    habitationMode: 'surface',
    kinshipStructure: 'extended-clan',
    wallMaterial: 'ashlar-masonry',
    inequalityModifier: 0.08,
    habitatPreference: {
      preferredBiomes: ['alpine', 'temperate-grassland', 'tundra', 'desert'],
      elevationPreference: 'highland',
      coastalAffinity: 0.35,
      riverAffinity: 0.55,
      forestAffinity: 0.1,
    },
    wards: [
      ward('residential', 'Ayllu Stone-Terrace Cluster', 'village', 'moderate', 'modest', {
        centerBias: 0.6,
        elevationBias: 0.4,
      }),
      ward('agrarian', 'Andenes Maize & Potato Terraces', 'village', 'sparse', 'poor', {
        centerBias: -0.7,
        waterBias: 0.7,
        elevationBias: 0.6,
      }),
      ward('civic', 'Haukaypata & Kallanka Core', 'town', 'moderate', 'elite', {
        centerBias: 0.95,
        plazaBias: 1.0,
      }),
      ward('commercial', 'Qhapaq Ñan Llama-Relay Ward', 'town', 'moderate', 'affluent', {
        centerBias: 0.3,
        routeApproachBias: 0.9,
      }),
      ward('sacred', 'Coricancha Ashlar Sanctuary', 'city', 'moderate', 'elite', {
        centerBias: 0.9,
        plazaBias: 0.85,
      }),
      ward('artisanal', 'Qullqa & Aqllawasi Weaver Belt', 'city', 'moderate', 'modest', {
        centerBias: -0.3,
        wallEdgeBias: 0.6,
        elevationBias: 0.8,
      }),
      ward('military', 'Pukara Ridge Bastion', 'metropolis', 'moderate', 'elite', {
        centerBias: 0.5,
        wallEdgeBias: 0.6,
        elevationBias: 0.95,
      }),
    ],
    signatureInstitutions: [
      inst('shrine', 'village', 'minor', 'dispersed'),
      inst('granary', 'village', 'minor', 'compound'),
      inst('market', 'village', 'minor', 'landmark'),
      inst('plaza', 'town', 'standard', 'landmark'),
      inst('town-hall', 'town', 'standard', 'landmark'),
      inst('temple', 'town', 'standard', 'landmark'),
      inst('waterworks', 'town', 'standard', 'landmark'),
      inst('guardhouse', 'town', 'minor', 'portal'),
      inst('citadel', 'city', 'major', 'compound'),
      inst('caravanserai', 'city', 'standard', 'portal', 'caravan-crossroads'),
      inst('observatory', 'city', 'standard', 'landmark'),
      inst('archive', 'city', 'standard', 'landmark'),
      inst('temple', 'metropolis', 'monumental', 'compound'),
      inst('palace', 'metropolis', 'monumental', 'compound'),
      inst('treasury', 'metropolis', 'major', 'landmark'),
    ],
    citations: [
      'Gasparini, G. & Margolies, L. (1980) Inca Architecture',
      'Moore, J.D. (1996) Architecture and Power in the Ancient Andes',
      'Hyslop, J. (1990) Inka Settlement Planning',
    ],
  },

  polynesian: {
    style: 'polynesian',
    category: 'historical',
    displayName: 'Polynesian & Oceanic',
    streetPattern: 'shoreline-ribbon',
    tileAnchor: {
      snapAxesToIncomingRoutes: false,
      conformToShorelineAndRivers: 'quays-and-bridges',
      contourAlignment: 'follow-contours',
      footprintScaleMultiplier: 1.45,
      hasSubterraneanLayer: false,
    },
    habitationMode: 'surface',
    kinshipStructure: 'extended-clan',
    wallMaterial: 'none',
    inequalityModifier: -0.06,
    habitatPreference: {
      preferredBiomes: ['tropical-rainforest', 'tropical-seasonal-forest', 'temperate-rainforest'],
      elevationPreference: 'lowland',
      coastalAffinity: 1.0,
      riverAffinity: 0.35,
      forestAffinity: 0.65,
    },
    wards: [
      ward('residential', 'Ahupuaʻa Paepae Terrace Group', 'village', 'sparse', 'modest', {
        centerBias: 0.5,
        waterBias: 0.7,
      }),
      ward('agrarian', 'Irrigated Loʻi Taro Valley', 'village', 'sparse', 'modest', {
        centerBias: -0.6,
        waterBias: 0.9,
        elevationBias: 0.3,
      }),
      ward('maritime', 'Halau Canoe-Beach Strip', 'village', 'moderate', 'affluent', {
        centerBias: 0.3,
        waterBias: 1.0,
      }),
      ward('sacred', 'Marae & Heiau Stone Terrace', 'town', 'sparse', 'elite', {
        centerBias: 0.85,
        plazaBias: 0.9,
        elevationBias: 0.5,
      }),
      ward('commercial', 'Coastal Fishpond & Feast Green', 'town', 'moderate', 'affluent', {
        centerBias: 0.4,
        plazaBias: 0.7,
        waterBias: 0.85,
      }),
      ward('civic', 'Aliʻi Ridge Compound', 'city', 'sparse', 'elite', {
        centerBias: 0.8,
        elevationBias: 0.75,
      }),
    ],
    signatureInstitutions: [
      inst('shrine', 'village', 'minor', 'dispersed'),
      inst('harbor', 'village', 'standard', 'portal', 'coastal-or-river'),
      inst('market', 'village', 'minor', 'landmark'),
      inst('temple', 'town', 'standard', 'landmark'),
      inst('plaza', 'town', 'standard', 'landmark'),
      inst('town-hall', 'town', 'standard', 'landmark'),
      inst('guardhouse', 'town', 'minor', 'dispersed'),
      inst('naval-yard', 'city', 'major', 'portal', 'coastal-or-river'),
      inst('observatory', 'city', 'standard', 'landmark'),
      inst('school', 'city', 'standard', 'clustered'),
      inst('temple', 'metropolis', 'monumental', 'compound'),
      inst('palace', 'metropolis', 'major', 'compound'),
      inst('racecourse', 'metropolis', 'major', 'landmark'),
    ],
    citations: [
      'Kirch, P.V. (2000) On the Road of the Winds: An Archaeological History of the Pacific Islands',
      'Kirch, P.V. (2010) How Chiefs Became Kings: Divine Kingship and the Rise of Archaic States in Ancient Hawaiʻi',
      'Green, R.C. (1986) Some Basic Components of the Ancestral Polynesian Settlement System',
    ],
  },
} satisfies Partial<Readonly< Record<ArchitecturalStyle, ArchitecturalStyleSpec> >>;
