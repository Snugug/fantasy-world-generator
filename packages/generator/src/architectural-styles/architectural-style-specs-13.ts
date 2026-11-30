// `ARCHITECTURAL_STYLE_SPECS_13`, `ARCHITECTURAL_STYLE_SPECS_14`, `ARCHITECTURAL_STYLE_SPECS`.
import { ARCHITECTURAL_STYLE_SPECS_1 } from './architectural-style-specs-1.js';
import { ARCHITECTURAL_STYLE_SPECS_10 } from './architectural-style-specs-10.js';
import { ARCHITECTURAL_STYLE_SPECS_11 } from './architectural-style-specs-11.js';
import { ARCHITECTURAL_STYLE_SPECS_12 } from './architectural-style-specs-12.js';
import { ARCHITECTURAL_STYLE_SPECS_2 } from './architectural-style-specs-2.js';
import { ARCHITECTURAL_STYLE_SPECS_3 } from './architectural-style-specs-3.js';
import { ARCHITECTURAL_STYLE_SPECS_4 } from './architectural-style-specs-4.js';
import { ARCHITECTURAL_STYLE_SPECS_5 } from './architectural-style-specs-5.js';
import { ARCHITECTURAL_STYLE_SPECS_6 } from './architectural-style-specs-6.js';
import { ARCHITECTURAL_STYLE_SPECS_7 } from './architectural-style-specs-7.js';
import { ARCHITECTURAL_STYLE_SPECS_8 } from './architectural-style-specs-8.js';
import { ARCHITECTURAL_STYLE_SPECS_9 } from './architectural-style-specs-9.js';
import { type ArchitecturalStyleSpec, inst, ward } from './ward.js';
import type { ArchitecturalStyle } from '@fantasy-maps/core';

const ARCHITECTURAL_STYLE_SPECS_13 = {
  
  'insectoid-hive': {
    style: 'insectoid-hive',
    category: 'fantasy',
    displayName: 'Insectoid Hive',
    streetPattern: 'cellular-hive-voronoi',
    tileAnchor: {
      snapAxesToIncomingRoutes: true,
      conformToShorelineAndRivers: 'setback-terraces',
      contourAlignment: 'follow-contours',
      footprintScaleMultiplier: 0.8,
      hasSubterraneanLayer: true,
    },
    habitationMode: 'bio-hive',
    kinshipStructure: 'eusocial-brood',
    wallMaterial: 'chitin-resin',
    inequalityModifier: 0.18,
    habitatPreference: {
      preferredBiomes: ['savanna', 'tropical-seasonal-forest', 'desert', 'temperate-grassland'],
      elevationPreference: 'any',
      coastalAffinity: 0.1,
      riverAffinity: 0.35,
      forestAffinity: 0.3,
    },
    wards: [
      ward('residential', 'Hexagonal Worker Brood-Comb', 'village', 'dense', 'modest', {
        centerBias: 0.6,
      }),
      ward('agrarian', 'Subsurface Fungus-Garden Galleries', 'village', 'moderate', 'modest', {
        centerBias: -0.4,
        waterBias: 0.5,
        elevationBias: -0.6,
      }),
      ward('civic', 'Waggle-Dance Pheromone Plaza', 'town', 'moderate', 'affluent', {
        centerBias: 0.9,
        plazaBias: 1.0,
      }),
      ward('commercial', 'Resin & Amber Forager Gate', 'town', 'dense', 'affluent', {
        centerBias: 0.3,
        wallEdgeBias: 0.8,
        routeApproachBias: 0.95,
      }),
      ward('military', 'Mandible Soldier Rampart Ring', 'town', 'moderate', 'elite', {
        centerBias: 0.1,
        wallEdgeBias: 0.95,
      }),
      ward('sacred', 'Queen Spire & Royal Brood Cathedral', 'city', 'dense', 'elite', {
        centerBias: 1.0,
        plazaBias: 0.8,
        elevationBias: 0.9,
      }),
      ward('academic', 'Pheromone Memory & Sun-Compass Vaults', 'city', 'moderate', 'affluent', {
        centerBias: 0.6,
        plazaBias: 0.5,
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
      inst('citadel', 'town', 'standard', 'compound'),
      inst('guardhouse', 'town', 'minor', 'portal'),
      inst('barracks', 'city', 'major', 'compound'),
      inst('arena', 'city', 'standard', 'landmark'),
      inst('archive', 'city', 'major', 'landmark'),
      inst('observatory', 'city', 'standard', 'landmark'),
      inst('warehouse', 'city', 'standard', 'portal'),
      inst('temple', 'metropolis', 'monumental', 'compound'),
      inst('palace', 'metropolis', 'monumental', 'compound'),
      inst('parliament', 'metropolis', 'major', 'landmark'),
      inst('racecourse', 'metropolis', 'major', 'landmark'),
    ],
    citations: [
      'Turner, J.S. (2000) The Extended Organism: The Physiology of Animal-Built Structures (Macrotermes Mounds)',
      'Seeley, T.D. (2010) Honeybee Democracy & Hexagonal Comb Architecture',
      'Hölldobler, B. & Wilson, E.O. (2009) The Superorganism (Leafcutter Fungus-Garden Cities)',
    ],
  },

  'living-flora': {
    style: 'living-flora',
    category: 'fantasy',
    displayName: 'Living Flora',
    streetPattern: 'phyllotactic-vein-spiral',
    tileAnchor: {
      snapAxesToIncomingRoutes: false,
      conformToShorelineAndRivers: 'setback-terraces',
      contourAlignment: 'follow-contours',
      footprintScaleMultiplier: 1.4,
      hasSubterraneanLayer: false,
    },
    habitationMode: 'living-flora',
    kinshipStructure: 'symbiotic',
    wallMaterial: 'living-thorn',
    inequalityModifier: -0.22,
    habitatPreference: {
      preferredBiomes: [
        'tropical-rainforest',
        'temperate-rainforest',
        'temperate-deciduous-forest',
        'wetland',
      ],
      elevationPreference: 'lowland',
      coastalAffinity: 0.3,
      riverAffinity: 0.85,
      forestAffinity: 0.95,
    },
    wards: [
      ward('residential', 'Phyllotactic Petal-Grove Pods', 'village', 'sparse', 'modest', {
        centerBias: 0.6,
      }),
      ward('agrarian', 'Nitrogen-Fixer & Nectar Glades', 'village', 'sparse', 'modest', {
        centerBias: -0.7,
        waterBias: 0.7,
      }),
      ward('parkland', 'Sun-Canopy Pollination Court', 'town', 'sparse', 'modest', {
        centerBias: 0.8,
        plazaBias: 0.9,
      }),
      ward('sacred', 'World-Root Conservatory Core', 'town', 'sparse', 'elite', {
        centerBias: 0.95,
        plazaBias: 1.0,
        waterBias: 0.6,
      }),
      ward('commercial', 'Seed, Sap & Nectar Exchange', 'town', 'moderate', 'affluent', {
        centerBias: 0.4,
        plazaBias: 0.85,
        waterBias: 0.7,
      }),
      ward('academic', 'Botanical Lore & Mycelial Synod', 'city', 'sparse', 'affluent', {
        centerBias: 0.7,
        plazaBias: 0.6,
      }),
      ward('military', 'Ironwood Thorn-Bastion Perimeter', 'city', 'moderate', 'modest', {
        centerBias: -0.1,
        wallEdgeBias: 0.95,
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
      inst('waterworks', 'town', 'standard', 'landmark'),
      inst('bathhouse', 'town', 'standard', 'dispersed'),
      inst('guardhouse', 'town', 'minor', 'dispersed'),
      inst('citadel', 'city', 'major', 'compound'),
      inst('observatory', 'city', 'major', 'landmark'),
      inst('garden', 'city', 'major', 'compound'),
      inst('library', 'city', 'standard', 'landmark'),
      inst('temple', 'metropolis', 'monumental', 'compound'),
      inst('palace', 'metropolis', 'monumental', 'compound'),
      inst('parliament', 'metropolis', 'major', 'landmark'),
      inst('university', 'metropolis', 'major', 'clustered'),
      inst('racecourse', 'metropolis', 'major', 'landmark'),
    ],
    citations: [
      'Prusinkiewicz, P. & Lindenmayer, A. (1990) The Algorithmic Beauty of Plants (Phyllotaxis & L-Systems)',
      'Vogel, S. (2012) The Life of a Leaf (Vascular Leaf-Vein Networks)',
      'Ludwig, F. et al. (2012) Living Architecture: Baubotanik & Khasi Living Root Bridges',
    ],
  },
} satisfies Partial<Readonly< Record<ArchitecturalStyle, ArchitecturalStyleSpec> >>;

const ARCHITECTURAL_STYLE_SPECS_14 = {
  
  'clockwork-automaton': {
    style: 'clockwork-automaton',
    category: 'fantasy',
    displayName: 'Clockwork Automaton',
    streetPattern: 'geometric-gear-lattice',
    tileAnchor: {
      snapAxesToIncomingRoutes: true,
      conformToShorelineAndRivers: 'quays-and-bridges',
      contourAlignment: 'cut-grid',
      footprintScaleMultiplier: 1.05,
      hasSubterraneanLayer: true,
    },
    habitationMode: 'surface',
    kinshipStructure: 'communal',
    wallMaterial: 'brass-lattice',
    inequalityModifier: -0.35,
    habitatPreference: {
      preferredBiomes: ['temperate-grassland', 'alpine', 'desert', 'tundra'],
      elevationPreference: 'any',
      coastalAffinity: 0.4,
      riverAffinity: 0.7,
      forestAffinity: 0.1,
    },
    wards: [
      ward('residential', 'Tessellated Brass Chassis Quadrants', 'village', 'moderate', 'modest', {
        centerBias: 0.5,
      }),
      ward('artisanal', 'Mainspring Gear & Hydraulic Ring', 'village', 'dense', 'modest', {
        centerBias: 0.2,
        waterBias: 0.65,
        routeApproachBias: 0.75,
      }),
      ward('civic', 'Central Gear-Hub & Prime Directive Core', 'town', 'moderate', 'modest', {
        centerBias: 1.0,
        plazaBias: 1.0,
      }),
      ward('sacred', 'Prime Clockwork Cathedral & Calibration Hub', 'town', 'moderate', 'modest', {
        centerBias: 1.0,
        plazaBias: 1.0,
      }),
      ward('commercial', 'Standardized Allocation & Barge-Lock Ward', 'town', 'dense', 'modest', {
        centerBias: 0.4,
        plazaBias: 0.8,
        waterBias: 0.7,
        routeApproachBias: 0.9,
      }),
      ward('military', 'Interlocking Brass-Lattice Bastion Ring', 'town', 'moderate', 'modest', {
        centerBias: 0.2,
        wallEdgeBias: 0.95,
      }),
      ward('industrial', 'Mainspring Foundry & Conduit Rings', 'city', 'dense', 'modest', {
        centerBias: -0.3,
        wallEdgeBias: 0.7,
        waterBias: 0.75,
        elevationBias: -0.5,
      }),
      ward('academic', 'Logic Engine & Astrometric Orrery Sector', 'city', 'moderate', 'modest', {
        centerBias: 0.75,
        plazaBias: 0.7,
        elevationBias: 0.5,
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
      inst('waterworks', 'town', 'standard', 'landmark'),
      inst('bathhouse', 'town', 'standard', 'dispersed'),
      inst('citadel', 'town', 'standard', 'compound'),
      inst('guardhouse', 'town', 'minor', 'portal'),
      inst('manufactory', 'city', 'major', 'clustered'),
      inst('arena', 'city', 'standard', 'landmark'),
      inst('theater', 'city', 'standard', 'landmark'),
      inst('observatory', 'city', 'major', 'landmark'),
      inst('barracks', 'city', 'standard', 'compound'),
      inst('temple', 'metropolis', 'monumental', 'compound'),
      inst('palace', 'metropolis', 'monumental', 'compound'),
      inst('parliament', 'metropolis', 'major', 'landmark'),
      inst('university', 'metropolis', 'major', 'compound'),
      inst('racecourse', 'metropolis', 'major', 'landmark'),
    ],
    citations: [
      'Mayr, O. (1986) Authority, Liberty, & Automatic Machinery in Early Modern Europe',
      'Price, D.J. de S. (1974) Gears from the Greeks: The Antikythera Mechanism',
      'Mythic/Planar: Mechanus & Regulus Modron Clockwork Ring Cosmology (Grubb, J. 1987)',
    ],
  },
} satisfies Partial<Readonly< Record<ArchitecturalStyle, ArchitecturalStyleSpec> >>;

export const ARCHITECTURAL_STYLE_SPECS: Readonly<
  Record<ArchitecturalStyle, ArchitecturalStyleSpec>
> = { ...ARCHITECTURAL_STYLE_SPECS_1, ...ARCHITECTURAL_STYLE_SPECS_2, ...ARCHITECTURAL_STYLE_SPECS_3, ...ARCHITECTURAL_STYLE_SPECS_4, ...ARCHITECTURAL_STYLE_SPECS_5, ...ARCHITECTURAL_STYLE_SPECS_6, ...ARCHITECTURAL_STYLE_SPECS_7, ...ARCHITECTURAL_STYLE_SPECS_8, ...ARCHITECTURAL_STYLE_SPECS_9, ...ARCHITECTURAL_STYLE_SPECS_10, ...ARCHITECTURAL_STYLE_SPECS_11, ...ARCHITECTURAL_STYLE_SPECS_12, ...ARCHITECTURAL_STYLE_SPECS_13, ...ARCHITECTURAL_STYLE_SPECS_14 };
