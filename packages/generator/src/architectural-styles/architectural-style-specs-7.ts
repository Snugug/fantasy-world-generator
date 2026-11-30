// `ARCHITECTURAL_STYLE_SPECS_7`.
import { type ArchitecturalStyleSpec, inst, ward } from './ward.js';
import type { ArchitecturalStyle } from '@fantasy-maps/core';

export const ARCHITECTURAL_STYLE_SPECS_7 = {
  
  mississippian: {
    style: 'mississippian',
    category: 'historical',
    displayName: 'Mississippian',
    streetPattern: 'cardinal-ward-grid',
    tileAnchor: {
      snapAxesToIncomingRoutes: true,
      conformToShorelineAndRivers: 'setback-terraces',
      contourAlignment: 'follow-contours',
      footprintScaleMultiplier: 1.3,
      hasSubterraneanLayer: false,
    },
    habitationMode: 'surface',
    kinshipStructure: 'extended-clan',
    wallMaterial: 'palisade',
    inequalityModifier: 0.05,
    habitatPreference: {
      preferredBiomes: ['temperate-deciduous-forest', 'wetland', 'temperate-grassland'],
      elevationPreference: 'lowland',
      coastalAffinity: 0.25,
      riverAffinity: 0.95,
      forestAffinity: 0.55,
    },
    wards: [
      ward('residential', 'Riparian Pole-Thatch Hamlet', 'village', 'sparse', 'modest', {
        centerBias: 0.6,
        waterBias: 0.75,
      }),
      ward('agrarian', 'Alluvial Maize & Squash Ridges', 'village', 'sparse', 'poor', {
        centerBias: -0.75,
        waterBias: 0.85,
      }),
      ward('sacred', 'Platform-Mound & Grand Plaza', 'town', 'sparse', 'elite', {
        centerBias: 0.95,
        plazaBias: 1.0,
        elevationBias: 0.6,
      }),
      ward('commercial', 'Chunkey Yard & Shell-Bead Mart', 'town', 'moderate', 'affluent', {
        centerBias: 0.5,
        plazaBias: 0.85,
        routeApproachBias: 0.8,
      }),
      ward('military', 'Bastioned Palisade Belt', 'city', 'moderate', 'modest', {
        centerBias: 0.2,
        wallEdgeBias: 0.95,
      }),
      ward('artisanal', 'Flint-Knapper & Copper Quarter', 'city', 'moderate', 'modest', {
        centerBias: -0.2,
        wallEdgeBias: 0.5,
        waterBias: 0.4,
      }),
      ward('academic', 'Woodhenge Solar Precinct', 'metropolis', 'sparse', 'elite', {
        centerBias: 0.4,
        plazaBias: 0.5,
        elevationBias: 0.4,
      }),
    ],
    signatureInstitutions: [
      inst('shrine', 'village', 'minor', 'dispersed'),
      inst('granary', 'village', 'minor', 'compound'),
      inst('market', 'village', 'minor', 'landmark'),
      inst('harbor', 'village', 'standard', 'portal', 'coastal-or-river'),
      inst('plaza', 'town', 'standard', 'landmark'),
      inst('town-hall', 'town', 'standard', 'landmark'),
      inst('temple', 'town', 'standard', 'landmark'),
      inst('guardhouse', 'town', 'minor', 'portal'),
      inst('citadel', 'city', 'major', 'compound'),
      inst('arena', 'city', 'major', 'landmark'),
      inst('observatory', 'city', 'major', 'landmark'),
      inst('warehouse', 'city', 'standard', 'portal'),
      inst('temple', 'metropolis', 'monumental', 'compound'),
      inst('parliament', 'metropolis', 'major', 'landmark'),
      inst('palace', 'metropolis', 'major', 'compound'),
    ],
    citations: [
      'Pauketat, T.R. (2004) Ancient Cahokia and the Mississippians',
      'Birch, J. (2012) Coalescent Communities: Settlement Aggregation in Iroquoian and Mississippian Worlds',
      'Dalan, R.A. et al. (2003) Envisioning Cahokia: A Landscape Perspective',
    ],
  },

  puebloan: {
    style: 'puebloan',
    category: 'historical',
    displayName: 'Ancestral Puebloan',
    streetPattern: 'terraced-contour',
    tileAnchor: {
      snapAxesToIncomingRoutes: true,
      conformToShorelineAndRivers: 'setback-terraces',
      contourAlignment: 'follow-contours',
      footprintScaleMultiplier: 0.85,
      hasSubterraneanLayer: true,
    },
    habitationMode: 'surface',
    kinshipStructure: 'extended-clan',
    wallMaterial: 'roomblock-perimeter',
    inequalityModifier: -0.14,
    habitatPreference: {
      preferredBiomes: ['desert', 'temperate-grassland', 'mediterranean-scrub'],
      elevationPreference: 'highland',
      coastalAffinity: 0.05,
      riverAffinity: 0.65,
      forestAffinity: 0.1,
    },
    wards: [
      ward('residential', 'Unit-Pueblo Canyon Cluster', 'village', 'moderate', 'modest', {
        centerBias: 0.7,
        elevationBias: 0.5,
      }),
      ward('agrarian', 'Check-Dam Arroyo Gardens', 'village', 'sparse', 'modest', {
        centerBias: -0.7,
        waterBias: 0.85,
      }),
      ward('sacred', 'Great Kiva Plaza Core', 'town', 'moderate', 'affluent', {
        centerBias: 0.9,
        plazaBias: 1.0,
      }),
      ward('commercial', 'Turquoise & Macaw Road Court', 'town', 'moderate', 'affluent', {
        centerBias: 0.4,
        plazaBias: 0.75,
        routeApproachBias: 0.9,
      }),
      ward('civic', 'Terraced Great-House Roomblock', 'city', 'dense', 'elite', {
        centerBias: 0.95,
        plazaBias: 0.9,
        wallEdgeBias: 0.5,
      }),
      ward('artisanal', 'Corrugated-Ware & Loom Terrace', 'city', 'dense', 'modest', {
        centerBias: 0.1,
        wallEdgeBias: 0.4,
      }),
    ],
    signatureInstitutions: [
      inst('shrine', 'village', 'minor', 'dispersed'),
      inst('granary', 'village', 'minor', 'compound'),
      inst('market', 'village', 'minor', 'landmark'),
      inst('plaza', 'town', 'standard', 'landmark'),
      inst('temple', 'town', 'standard', 'landmark'),
      inst('waterworks', 'town', 'standard', 'landmark', 'arid-or-bluffs'),
      inst('guardhouse', 'town', 'minor', 'portal'),
      inst('parliament', 'city', 'major', 'landmark'),
      inst('observatory', 'city', 'standard', 'landmark'),
      inst('caravanserai', 'city', 'standard', 'portal', 'caravan-crossroads'),
      inst('temple', 'metropolis', 'monumental', 'compound'),
      inst('palace', 'metropolis', 'monumental', 'compound'),
      inst('barracks', 'metropolis', 'standard', 'compound'),
    ],
    citations: [
      'Lekson, S.H. (1986) Great Pueblo Architecture of Chaco Canyon, New Mexico',
      'Fowles, S.M. (2013) An Archaeology of Doings: Secularism and the Study of Pueblo Religion',
      'Mills, B.J. (2002) Recent Research on Chaco: Changing Views on Economy, Ritual, and Society',
    ],
  },
} satisfies Partial<Readonly< Record<ArchitecturalStyle, ArchitecturalStyleSpec> >>;
