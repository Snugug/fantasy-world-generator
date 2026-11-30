// `ARCHITECTURAL_STYLE_SPECS_6`.
import { type ArchitecturalStyleSpec, inst, ward } from './ward.js';
import type { ArchitecturalStyle } from '@fantasy-maps/core';

export const ARCHITECTURAL_STYLE_SPECS_6 = {
  
  'west-african': {
    style: 'west-african',
    category: 'historical',
    displayName: 'West African',
    streetPattern: 'radial-burgage',
    tileAnchor: {
      snapAxesToIncomingRoutes: true,
      conformToShorelineAndRivers: 'quays-and-bridges',
      contourAlignment: 'follow-contours',
      footprintScaleMultiplier: 1.15,
      hasSubterraneanLayer: false,
    },
    habitationMode: 'surface',
    kinshipStructure: 'extended-clan',
    wallMaterial: 'earthwork',
    inequalityModifier: 0.05,
    habitatPreference: {
      preferredBiomes: ['savanna', 'tropical-seasonal-forest', 'tropical-rainforest'],
      elevationPreference: 'lowland',
      coastalAffinity: 0.45,
      riverAffinity: 0.8,
      forestAffinity: 0.5,
    },
    wards: [
      ward('residential', 'Lineage Courtyard Compound', 'village', 'sparse', 'modest', {
        centerBias: 0.6,
        plazaBias: 0.6,
      }),
      ward('agrarian', 'Yam & Oil-Palm Belt', 'village', 'sparse', 'poor', {
        centerBias: -0.75,
        waterBias: 0.5,
      }),
      ward('civic', 'Aafin Royal Courtyard', 'town', 'moderate', 'elite', {
        centerBias: 0.95,
        plazaBias: 0.9,
      }),
      ward('commercial', 'Oja Crossroads Market', 'town', 'dense', 'affluent', {
        centerBias: 0.75,
        plazaBias: 0.95,
        routeApproachBias: 0.9,
      }),
      ward('artisanal', 'Brass-Caster & Weaver Guilds', 'city', 'moderate', 'modest', {
        centerBias: 0.2,
        wallEdgeBias: 0.4,
      }),
      ward('sacred', 'Adobe Sanctuary & Griot Court', 'city', 'moderate', 'affluent', {
        centerBias: 0.7,
        plazaBias: 0.7,
      }),
      ward('military', 'Eredo & Birni Rampart Belt', 'city', 'sparse', 'modest', {
        centerBias: -0.2,
        wallEdgeBias: 0.95,
      }),
      ward('academic', 'Sankore Scholar Quarter', 'metropolis', 'moderate', 'affluent', {
        centerBias: 0.55,
        plazaBias: 0.5,
      }),
    ],
    signatureInstitutions: [
      inst('shrine', 'village', 'minor', 'dispersed'),
      inst('market', 'village', 'minor', 'landmark'),
      inst('granary', 'town', 'standard', 'compound'),
      inst('temple', 'town', 'standard', 'landmark'),
      inst('caravanserai', 'town', 'standard', 'portal', 'caravan-crossroads'),
      inst('plaza', 'town', 'standard', 'landmark'),
      inst('harbor', 'town', 'standard', 'portal', 'coastal-or-river'),
      inst('guardhouse', 'town', 'minor', 'portal'),
      inst('citadel', 'city', 'major', 'compound'),
      inst('theater', 'city', 'major', 'landmark'),
      inst('guildhall', 'city', 'standard', 'clustered'),
      inst('library', 'city', 'major', 'landmark'),
      inst('temple', 'metropolis', 'monumental', 'compound'),
      inst('palace', 'metropolis', 'monumental', 'compound'),
      inst('university', 'metropolis', 'major', 'clustered'),
    ],
    citations: [
      'Mabogunje, A.L. (1962) Yoruba Towns (Aafin–Oja Radial Morphology)',
      'Prussin, L. (1986) Hatumere: Islamic Design in West Africa',
      'Connah, G. (2015) African Civilizations: An Archaeological Perspective (3rd ed.)',
    ],
  },

  'east-southern-african': {
    style: 'east-southern-african',
    category: 'historical',
    displayName: 'East & Southern African',
    streetPattern: 'cul-de-sac-tree',
    tileAnchor: {
      snapAxesToIncomingRoutes: true,
      conformToShorelineAndRivers: 'quays-and-bridges',
      contourAlignment: 'follow-contours',
      footprintScaleMultiplier: 1.1,
      hasSubterraneanLayer: false,
    },
    habitationMode: 'surface',
    kinshipStructure: 'extended-clan',
    wallMaterial: 'dry-stone',
    inequalityModifier: 0.04,
    habitatPreference: {
      preferredBiomes: ['savanna', 'mediterranean-scrub', 'tropical-seasonal-forest'],
      elevationPreference: 'any',
      coastalAffinity: 0.75,
      riverAffinity: 0.55,
      forestAffinity: 0.25,
    },
    wards: [
      ward('residential', 'Stone Cattle-Kraal Homesteads', 'village', 'sparse', 'modest', {
        centerBias: 0.6,
        elevationBias: 0.4,
      }),
      ward('agrarian', 'Terraced Millet & Pastures', 'village', 'sparse', 'poor', {
        centerBias: -0.7,
        wallEdgeBias: 0.5,
      }),
      ward('maritime', 'Swahili Coral-Rag Mtaa', 'town', 'dense', 'affluent', {
        centerBias: 0.3,
        waterBias: 0.95,
        routeApproachBias: 0.8,
      }),
      ward('commercial', 'Monsoon Dhow & Gold Exchange', 'town', 'dense', 'affluent', {
        centerBias: 0.5,
        waterBias: 0.85,
        routeApproachBias: 0.85,
      }),
      ward('civic', 'Dzimbabwe Granite Enclosure', 'city', 'moderate', 'elite', {
        centerBias: 0.9,
        elevationBias: 0.8,
      }),
      ward('sacred', 'Conical Tower Sanctuary', 'city', 'sparse', 'elite', {
        centerBias: 0.85,
        plazaBias: 0.7,
      }),
      ward('artisanal', 'Gold-Smelting & Beadworks', 'city', 'moderate', 'modest', {
        centerBias: -0.1,
        wallEdgeBias: 0.5,
      }),
    ],
    signatureInstitutions: [
      inst('shrine', 'village', 'minor', 'dispersed'),
      inst('market', 'village', 'minor', 'landmark'),
      inst('harbor', 'village', 'standard', 'portal', 'coastal-or-river'),
      inst('temple', 'town', 'standard', 'landmark'),
      inst('waterworks', 'town', 'standard', 'landmark', 'arid-or-bluffs'),
      inst('customs-house', 'town', 'standard', 'portal', 'coastal-or-river'),
      inst('guardhouse', 'town', 'minor', 'portal'),
      inst('citadel', 'city', 'major', 'compound'),
      inst('warehouse', 'city', 'standard', 'portal'),
      inst('caravanserai', 'city', 'standard', 'portal', 'caravan-crossroads'),
      inst('school', 'city', 'standard', 'dispersed'),
      inst('temple', 'metropolis', 'monumental', 'compound'),
      inst('palace', 'metropolis', 'monumental', 'compound'),
      inst('naval-yard', 'metropolis', 'major', 'portal', 'coastal-or-river'),
      inst('treasury', 'metropolis', 'major', 'landmark'),
    ],
    citations: [
      'Pikirayi, I. (2001) The Zimbabwe Culture: Origins and Decline of Southern Zambezian States',
      'Wynne-Jones, S. & Fleisher, J. (2016) Swahili Urban Worlds (Coral-Rag Mitaa)',
      'Garlake, P.S. (1973) Great Zimbabwe',
    ],
  },
} satisfies Partial<Readonly< Record<ArchitecturalStyle, ArchitecturalStyleSpec> >>;
