// `ARCHITECTURAL_STYLE_SPECS_2`.
import { type ArchitecturalStyleSpec, inst, ward } from './ward.js';
import type { ArchitecturalStyle } from '@fantasy-maps/core';

export const ARCHITECTURAL_STYLE_SPECS_2 = {
  
  'norse-scandinavian': {
    style: 'norse-scandinavian',
    category: 'historical',
    displayName: 'Norse & Scandinavian',
    streetPattern: 'shoreline-ribbon',
    tileAnchor: {
      snapAxesToIncomingRoutes: true,
      conformToShorelineAndRivers: 'quays-and-bridges',
      contourAlignment: 'follow-contours',
      footprintScaleMultiplier: 1.0,
      hasSubterraneanLayer: false,
    },
    habitationMode: 'surface',
    kinshipStructure: 'extended-clan',
    wallMaterial: 'earthwork',
    inequalityModifier: -0.05,
    habitatPreference: {
      preferredBiomes: ['boreal-forest', 'tundra', 'temperate-rainforest'],
      elevationPreference: 'any',
      coastalAffinity: 0.95,
      riverAffinity: 0.6,
      forestAffinity: 0.65,
    },
    wards: [
      ward('residential', 'Longhouse Strand', 'village', 'sparse', 'modest', {
        centerBias: 0.6,
        waterBias: 0.75,
      }),
      ward('agrarian', 'Outlying Pastures', 'village', 'sparse', 'poor', {
        centerBias: -0.8,
        wallEdgeBias: 0.5,
      }),
      ward('maritime', 'Kaupang Naust Cove', 'village', 'moderate', 'modest', {
        centerBias: 0.2,
        waterBias: 1.0,
        routeApproachBias: 0.8,
      }),
      ward('commercial', 'Beachhead Booth Strips', 'town', 'dense', 'affluent', {
        centerBias: 0.5,
        waterBias: 0.9,
        routeApproachBias: 0.85,
      }),
      ward('artisanal', 'Smith & Amber-Carver Yard', 'town', 'moderate', 'modest', {
        centerBias: 0.1,
        wallEdgeBias: 0.4,
      }),
      ward('military', 'Trelleborg Quadrant', 'city', 'moderate', 'elite', {
        centerBias: 0.85,
        wallEdgeBias: 0.5,
        elevationBias: 0.6,
      }),
      ward('sacred', 'Hof & Thing Mound', 'city', 'sparse', 'affluent', {
        centerBias: 0.6,
        plazaBias: 0.9,
        elevationBias: 0.5,
      }),
    ],
    signatureInstitutions: [
      inst('shrine', 'village', 'minor', 'dispersed'),
      inst('harbor', 'village', 'standard', 'portal', 'coastal-or-river'),
      inst('market', 'village', 'minor', 'landmark'),
      inst('town-hall', 'town', 'standard', 'landmark'),
      inst('plaza', 'town', 'standard', 'landmark'),
      inst('temple', 'town', 'standard', 'landmark'),
      inst('tavern', 'town', 'standard', 'dispersed'),
      inst('guardhouse', 'town', 'minor', 'portal'),
      inst('citadel', 'city', 'major', 'compound'),
      inst('parliament', 'city', 'major', 'landmark'),
      inst('naval-yard', 'city', 'major', 'portal', 'coastal-or-river'),
      inst('armory', 'city', 'standard', 'landmark'),
      inst('scriptorium', 'city', 'standard', 'landmark'),
      inst('temple', 'metropolis', 'major', 'compound'),
      inst('palace', 'metropolis', 'major', 'compound'),
      inst('racecourse', 'metropolis', 'standard', 'landmark'),
    ],
    citations: [
      'Skre, D. (2007) Kaupang in Skiringssal (Kaupang Excavation Project)',
      'Roesdahl, E. & Sindbæk, S.M. (2014) Aggersborg: The Viking-Age Settlement and Fortress',
      'Clarke, H. & Ambrosiani, B. (1991) Towns in the Viking Age',
    ],
  },

  'eastern-slavic': {
    style: 'eastern-slavic',
    category: 'historical',
    displayName: 'Eastern Slavic',
    streetPattern: 'radial-burgage',
    tileAnchor: {
      snapAxesToIncomingRoutes: true,
      conformToShorelineAndRivers: 'quays-and-bridges',
      contourAlignment: 'follow-contours',
      footprintScaleMultiplier: 1.05,
      hasSubterraneanLayer: false,
    },
    habitationMode: 'surface',
    kinshipStructure: 'extended-clan',
    wallMaterial: 'palisade',
    inequalityModifier: 0.06,
    habitatPreference: {
      preferredBiomes: ['boreal-forest', 'temperate-deciduous-forest', 'temperate-grassland'],
      elevationPreference: 'lowland',
      coastalAffinity: 0.25,
      riverAffinity: 0.95,
      forestAffinity: 0.75,
    },
    wards: [
      ward('residential', 'Pogost Timber Hamlet', 'village', 'sparse', 'modest', {
        centerBias: 0.6,
        waterBias: 0.7,
      }),
      ward('agrarian', 'Rye & Flax Sloboda', 'village', 'sparse', 'poor', {
        centerBias: -0.75,
        wallEdgeBias: 0.5,
      }),
      ward('military', 'Detinets Promontory', 'town', 'moderate', 'elite', {
        centerBias: 0.9,
        waterBias: 0.6,
        elevationBias: 0.9,
      }),
      ward('commercial', 'Torg & Posad Quarter', 'town', 'dense', 'affluent', {
        centerBias: 0.5,
        plazaBias: 0.9,
        waterBias: 0.75,
        routeApproachBias: 0.85,
      }),
      ward('maritime', 'River Pristan Landing', 'town', 'moderate', 'modest', {
        centerBias: -0.2,
        waterBias: 0.95,
      }),
      ward('artisanal', 'Kuznetsk Craft Sloboda', 'city', 'dense', 'modest', {
        centerBias: -0.2,
        wallEdgeBias: 0.7,
        routeApproachBias: 0.6,
      }),
      ward('sacred', 'Sobor & Lavra Quarter', 'city', 'moderate', 'affluent', {
        centerBias: 0.75,
        plazaBias: 0.6,
        elevationBias: 0.4,
      }),
    ],
    signatureInstitutions: [
      inst('shrine', 'village', 'minor', 'landmark'),
      inst('market', 'village', 'minor', 'landmark'),
      inst('harbor', 'village', 'standard', 'portal', 'coastal-or-river'),
      inst('plaza', 'town', 'standard', 'landmark'),
      inst('temple', 'town', 'standard', 'landmark'),
      inst('bathhouse', 'town', 'standard', 'dispersed'),
      inst('town-hall', 'town', 'standard', 'landmark'),
      inst('warehouse', 'town', 'standard', 'portal'),
      inst('citadel', 'city', 'major', 'compound'),
      inst('monastery', 'city', 'major', 'compound'),
      inst('barracks', 'city', 'standard', 'compound'),
      inst('scriptorium', 'city', 'standard', 'landmark'),
      inst('temple', 'metropolis', 'monumental', 'compound'),
      inst('palace', 'metropolis', 'major', 'compound'),
      inst('parliament', 'metropolis', 'major', 'landmark'),
      inst('guildhall', 'metropolis', 'major', 'clustered'),
    ],
    citations: [
      'Tikhomirov, M.N. (1959) The Towns of Ancient Rus',
      'Brumfield, W.C. (1993) A History of Russian Architecture',
      'Makarov, N.A. (2012) The Archaeology of Medieval Novgorod',
    ],
  },
} satisfies Partial<Readonly< Record<ArchitecturalStyle, ArchitecturalStyleSpec> >>;
