// `ARCHITECTURAL_STYLE_SPECS_12`.
import { type ArchitecturalStyleSpec, inst, ward } from './ward.js';
import type { ArchitecturalStyle } from '@fantasy-maps/core';

export const ARCHITECTURAL_STYLE_SPECS_12 = {
  
  'naga-amphibious': {
    style: 'naga-amphibious',
    category: 'fantasy',
    displayName: 'Nāga Amphibious',
    streetPattern: 'amphibious-canal-rings',
    tileAnchor: {
      snapAxesToIncomingRoutes: false,
      conformToShorelineAndRivers: 'straddle-water',
      contourAlignment: 'follow-contours',
      footprintScaleMultiplier: 1.3,
      hasSubterraneanLayer: false,
    },
    habitationMode: 'amphibious',
    kinshipStructure: 'extended-clan',
    wallMaterial: 'none',
    inequalityModifier: 0.03,
    habitatPreference: {
      preferredBiomes: [
        'wetland',
        'tropical-rainforest',
        'tropical-seasonal-forest',
        'temperate-rainforest',
      ],
      elevationPreference: 'lowland',
      coastalAffinity: 0.95,
      riverAffinity: 0.95,
      forestAffinity: 0.4,
    },
    wards: [
      ward('residential', 'Tidal Pile-Dwellings & Kelp Courts', 'village', 'sparse', 'modest', {
        centerBias: 0.6,
        waterBias: 0.95,
      }),
      ward('agrarian', 'Submerged Kelp & Lotus Beds', 'village', 'sparse', 'modest', {
        centerBias: -0.7,
        waterBias: 1.0,
      }),
      ward('commercial', 'Reef Pearl & Amber Channel', 'town', 'moderate', 'affluent', {
        centerBias: 0.5,
        plazaBias: 0.8,
        waterBias: 1.0,
      }),
      ward('sacred', 'Flooded Lotus Court & Reef Shrine', 'town', 'sparse', 'elite', {
        centerBias: 0.95,
        plazaBias: 1.0,
        waterBias: 0.9,
      }),
      ward('maritime', 'Submerged Tidal Pens & Lock Ring', 'town', 'moderate', 'modest', {
        centerBias: 0.2,
        waterBias: 1.0,
      }),
      ward('civic', 'Submerged Pearl-Reef Acropolis', 'city', 'moderate', 'elite', {
        centerBias: 0.9,
        plazaBias: 0.85,
        waterBias: 0.95,
      }),
    ],
    signatureInstitutions: [
      inst('shrine', 'village', 'minor', 'dispersed'),
      inst('harbor', 'village', 'standard', 'portal', 'coastal-or-river'),
      inst('market', 'village', 'minor', 'landmark'),
      inst('plaza', 'town', 'standard', 'landmark'),
      inst('temple', 'town', 'standard', 'landmark'),
      inst('waterworks', 'town', 'standard', 'landmark'),
      inst('bathhouse', 'town', 'standard', 'dispersed'),
      inst('guardhouse', 'town', 'minor', 'portal'),
      inst('naval-yard', 'city', 'major', 'portal', 'coastal-or-river'),
      inst('customs-house', 'city', 'standard', 'portal', 'coastal-or-river'),
      inst('theater', 'city', 'major', 'landmark'),
      inst('academy', 'city', 'major', 'clustered'),
      inst('library', 'city', 'standard', 'landmark'),
      inst('temple', 'metropolis', 'monumental', 'compound'),
      inst('palace', 'metropolis', 'monumental', 'compound'),
      inst('racecourse', 'metropolis', 'major', 'landmark'),
    ],
    citations: [
      'Vogel, J.Ph. (1926) Indian Serpent-Lore, or the Nāgas in Hindu Legend and Art',
      'Mythic: Ryūgū-jō Dragon-Palace & Yoruba Olokun Undersea-Court Cosmologies',
      'Pelling, M. (2003) Amphibious Vernacular Architecture: Lagoon Pile-Dwellings & Floating Settlements',
    ],
  },

  'cyclopean-primordial': {
    style: 'cyclopean-primordial',
    category: 'fantasy',
    displayName: 'Cyclopean Primordial',
    streetPattern: 'processional-axial',
    tileAnchor: {
      snapAxesToIncomingRoutes: true,
      conformToShorelineAndRivers: 'quays-and-bridges',
      contourAlignment: 'cut-grid',
      footprintScaleMultiplier: 3.2,
      hasSubterraneanLayer: false,
    },
    habitationMode: 'surface',
    kinshipStructure: 'extended-clan',
    wallMaterial: 'ashlar-masonry',
    inequalityModifier: 0.16,
    habitatPreference: {
      preferredBiomes: ['desert', 'alpine', 'tundra', 'savanna'],
      elevationPreference: 'any',
      coastalAffinity: 0.3,
      riverAffinity: 0.35,
      forestAffinity: 0.05,
    },
    wards: [
      ward('residential', 'Basalt Cyclopean Hall Blocks', 'village', 'sparse', 'modest', {
        centerBias: 0.6,
        elevationBias: 0.4,
      }),
      ward('sacred', 'Titan Ziggurat & Obelisk Ring', 'town', 'sparse', 'elite', {
        centerBias: 0.95,
        plazaBias: 1.0,
        elevationBias: 0.7,
      }),
      ward('commercial', 'Astral Brass Concourse Market', 'town', 'moderate', 'affluent', {
        centerBias: 0.5,
        plazaBias: 0.85,
        routeApproachBias: 0.9,
      }),
      ward('military', 'Obsidian Bastion & Monolith Belt', 'city', 'moderate', 'elite', {
        centerBias: 0.6,
        wallEdgeBias: 0.9,
        elevationBias: 0.8,
      }),
      ward('academic', 'Geomantic Ocular Archive Ward', 'city', 'sparse', 'elite', {
        centerBias: 0.7,
        plazaBias: 0.6,
        elevationBias: 0.6,
      }),
      ward('artisanal', 'Brazen Foundry & Quarry Ward', 'city', 'moderate', 'modest', {
        centerBias: -0.4,
        wallEdgeBias: 0.7,
      }),
    ],
    signatureInstitutions: [
      inst('shrine', 'village', 'minor', 'dispersed'),
      inst('market', 'village', 'minor', 'landmark'),
      inst('warehouse', 'village', 'minor', 'portal'),
      inst('plaza', 'town', 'standard', 'landmark'),
      inst('temple', 'town', 'standard', 'landmark'),
      inst('waterworks', 'town', 'standard', 'landmark', 'arid-or-bluffs'),
      inst('guardhouse', 'town', 'minor', 'portal'),
      inst('citadel', 'city', 'major', 'compound'),
      inst('arena', 'city', 'major', 'landmark'),
      inst('observatory', 'city', 'major', 'landmark'),
      inst('barracks', 'city', 'major', 'compound'),
      inst('archive', 'city', 'major', 'landmark'),
      inst('temple', 'metropolis', 'monumental', 'compound'),
      inst('palace', 'metropolis', 'monumental', 'compound'),
      inst('university', 'metropolis', 'major', 'compound'),
      inst('racecourse', 'metropolis', 'monumental', 'landmark'),
      inst('necropolis', 'metropolis', 'monumental', 'compound'),
    ],
    citations: [
      'Snorri Sturluson (Prose Edda: Jötunheimr Utgard Citadels)',
      'Mythic: Vālmīki Rāmāyaṇa (Golden-Walled Asura Lanka) & Iram of the Pillars',
      'Trigger, B.G. (1990) Monumental Architecture: A Thermodynamic Explanation of Symbolic Behaviour',
    ],
  },
} satisfies Partial<Readonly< Record<ArchitecturalStyle, ArchitecturalStyleSpec> >>;
