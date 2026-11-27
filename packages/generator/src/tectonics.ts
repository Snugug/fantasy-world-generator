import {
  createPrng,
  decomposeAspectId,
  deriveSeed,
  getFormatLandscapeRatio,
  type LandmassTemplate,
  type MeshGraph,
  type Prng,
  type TectonicBoundary,
  type TectonicBoundaryKind,
  type TectonicCrustKind,
  type TectonicPlate,
  type Volcano,
  type VolcanoActivity,
  type VolcanoKind,
  type VolcanoTectonicSetting,
  type WorldMeta,
  type WorldState,
} from '@fantasy-maps/core';
import { MinHeap } from './min-heap.js';
import { createNoise2D } from './noise.js';
import { chaikinSmoothOpen, type Point2D } from './spline.js';

export type TectonicTemplateId =
  | 'continents'
  | 'continent'
  | 'pangea'
  | 'old-world'
  | 'shattered'
  | 'fractious';

export const TECTONIC_TEMPLATES: ReadonlySet<LandmassTemplate> = new Set<LandmassTemplate>([
  'continents',
  'continent',
  'pangea',
  'old-world',
  'shattered',
  'fractious',
]);

export interface TectonicRegimeConfig {
  /** Target land fraction range [min, max] passed to `calibrateSeaContour` — easy to tune visually. */
  targetLandFrac: [number, number];
  /** Whether the template forces a sea-ringed border around the map frame. */
  seaRinged: boolean;
  /** Super-domain plate count range [min, max]. */
  plateCount: [number, number];
  /** Base retro-drift distance in canonical sheet units. */
  driftScale: number;
  /** Minimum divergent rift clearance half-width in canonical units. */
  riftClearance: number;
  /** Relative mountain relief multiplier. */
  orogenyScale: number;
  /** Relative volcanic island arc prominence. */
  islandArcScale: number;
  /** Target volcano count range [min, max]. */
  volcanoCount: [number, number];
}

/**
 * Tunable Wilson-cycle regime presets for the five tectonic templates.
 * Target land-share ranges live here in one place so they can be refined after render inspection.
 */
export const TECTONIC_REGIMES: Readonly<Record<TectonicTemplateId, TectonicRegimeConfig>> = {
  continents: {
    targetLandFrac: [0.26, 0.50],
    seaRinged: false,
    plateCount: [9, 12],
    driftScale: 0.165,
    riftClearance: 0.068,
    orogenyScale: 1.16,
    islandArcScale: 1.05,
    volcanoCount: [10, 24],
  },
  continent: {
    targetLandFrac: [0.26, 0.50],
    seaRinged: false,
    plateCount: [9, 12],
    driftScale: 0.165,
    riftClearance: 0.068,
    orogenyScale: 1.16,
    islandArcScale: 1.05,
    volcanoCount: [10, 24],
  },
  pangea: {
    targetLandFrac: [0.46, 0.64],
    seaRinged: true,
    plateCount: [7, 9],
    driftScale: 0.055,
    riftClearance: 0.015,
    orogenyScale: 1.15,
    islandArcScale: 0.7,
    volcanoCount: [10, 20],
  },
  'old-world': {
    targetLandFrac: [0.40, 0.68],
    seaRinged: false,
    plateCount: [8, 10],
    driftScale: 0.125,
    riftClearance: 0.055,
    orogenyScale: 1.15,
    islandArcScale: 0.9,
    volcanoCount: [10, 22],
  },
  shattered: {
    targetLandFrac: [0.24, 0.44],
    seaRinged: true,
    plateCount: [11, 14],
    driftScale: 0.18,
    riftClearance: 0.062,
    orogenyScale: 1.08,
    islandArcScale: 1.2,
    volcanoCount: [10, 24],
  },
  fractious: {
    targetLandFrac: [0.32, 0.58],
    seaRinged: false,
    plateCount: [11, 14],
    driftScale: 0.14,
    riftClearance: 0.048,
    orogenyScale: 1.18,
    islandArcScale: 1.1,
    volcanoCount: [12, 26],
  },
};

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

interface PlateSeed {
  x: number;
  y: number;
  weight: number;
}

interface InternalPlate {
  id: number; // 1..N
  name: string;
  crustKind: TectonicCrustKind;
  cx: number;
  cy: number;
  seeds: PlateSeed[];
  vx: number;
  vy: number;
  /** Mild Euler angular drift around (pivotX, pivotY). */
  omega: number;
  pivotX: number;
  pivotY: number;
  /** Retro-drift multiplier specific to this plate. */
  driftScale: number;
  /** Noise phase for independent secondary coastal erosion. */
  coastSalt: number;
}

interface ProtoLobe {
  x: number;
  y: number;
  rx: number;
  ry: number;
  cosT: number;
  sinT: number;
  strength: number;
}

interface Hotspot {
  x: number;
  y: number;
  strength: number;
  trailLen: number;
  plateIdx: number;
}

const PLATE_PREFIXES = [
  'Aethel', 'Bore', 'Casp', 'Dael', 'Eryth', 'Fael', 'Gond', 'Hesper',
  'Iber', 'Jor', 'Kald', 'Laur', 'Merid', 'Norr', 'Ophir', 'Pelag',
  'Quir', 'Rhod', 'Sarm', 'Teth', 'Ural', 'Vael', 'Wester', 'Zeph',
] as const;

const PLATE_SUFFIXES = [
  'ian', 'ic', 'ean', 'or', 'is', 'an', 'al', 'on',
] as const;

const VOLCANO_STEMS_A = [
  'Ash', 'Bel', 'Cal', 'Drak', 'Et', 'Fyr', 'Gal', 'Hek',
  'Ign', 'Kar', 'Krak', 'Lav', 'Mor', 'Nar', 'Oru', 'Pel',
  'Pyr', 'Rau', 'Sar', 'Strom', 'Surt', 'Tamb', 'Tar', 'Thyr',
  'Val', 'Ves', 'Vul', 'Zor',
] as const;

const VOLCANO_STEMS_B = [
  'a', 'an', 'ar', 'ath', 'ea', 'el', 'en', 'er',
  'ia', 'ir', 'is', 'oa', 'on', 'or', 'os', 'ua', 'ul', 'ur',
] as const;

const VOLCANO_SUFFIX_FORMS: Readonly<Record<VolcanoKind, readonly string[]>> = {
  stratovolcano: ['Mount {S}', '{S} Peak', '{S} Cone', '{S}horn'],
  shield: ['{S} Dome', 'Mauna {S}', '{S} Shield', 'Mount {S}'],
  caldera: ['{S} Caldera', '{S} Crater', '{S} Basin', 'Mount {S}'],
  'rift-fissure': ['{S} Ridge', '{S} Rift', '{S} Crag', '{S} Vent'],
};

function generatePlateName(rng: Prng, crustKind: TectonicCrustKind, used: Set<string>): string {
  for (let attempt = 0; attempt < 30; attempt++) {
    const base = rng.pick(PLATE_PREFIXES) + rng.pick(PLATE_SUFFIXES);
    const full = crustKind === 'oceanic' ? `${base} Oceanic Plate` : `${base} Plate`;
    if (!used.has(full)) {
      used.add(full);
      return full;
    }
  }
  const fallback = `Plate ${used.size + 1}`;
  used.add(fallback);
  return fallback;
}

function generateVolcanoName(rng: Prng, kind: VolcanoKind, used: Set<string>): string {
  const forms = VOLCANO_SUFFIX_FORMS[kind];
  for (let attempt = 0; attempt < 40; attempt++) {
    const stem =
      rng.pick(VOLCANO_STEMS_A) +
      rng.pick(VOLCANO_STEMS_B) +
      (rng.next() < 0.35 ? rng.pick(['a', 'o', 'n', 'r', 's']) : '');
    const tpl = rng.pick(forms);
    const candidate = tpl.replace('{S}', stem);
    if (!used.has(candidate)) {
      used.add(candidate);
      return candidate;
    }
  }
  const fallback = `Mount Caldera ${used.size + 1}`;
  used.add(fallback);
  return fallback;
}

function plateVelocityAt(plate: InternalPlate, x: number, y: number): [number, number] {
  const vx = plate.vx - plate.omega * (y - plate.pivotY);
  const vy = plate.vy + plate.omega * (x - plate.pivotX);
  return [vx, vy];
}

function makeLobe(
  x: number,
  y: number,
  rx: number,
  ry: number,
  angle: number,
  strength: number = 1.0,
): ProtoLobe {
  return { x, y, rx, ry, cosT: Math.cos(angle), sinT: Math.sin(angle), strength };
}

function evalProtoContinent(
  x: number,
  y: number,
  lobes: readonly ProtoLobe[],
  noise: ReturnType<typeof createNoise2D>,
): number {
  const wx = x + 0.11 * noise.fbm(x * 2.1 + 3.7, y * 2.1 - 5.1, 3);
  const wy = y + 0.11 * noise.fbm(x * 2.1 - 6.3, y * 2.1 + 2.9, 3);
  let acc = 0;
  for (let i = 0; i < lobes.length; i++) {
    const l = lobes[i]!;
    const dx = wx - l.x;
    const dy = wy - l.y;
    const lx = (dx * l.cosT + dy * l.sinT) / l.rx;
    const ly = (-dx * l.sinT + dy * l.cosT) / l.ry;
    const r2 = lx * lx + ly * ly;
    if (r2 < 2.25) {
      const val = l.strength * Math.exp(-r2 * 1.45);
      if (val > acc) acc = acc + (val - acc) * 0.85;
      else acc += val * 0.25;
    }
  }
  const interiorVar = 0.08 * noise.fbm(wx * 3.8 + 11.2, wy * 3.8 - 8.4, 3);
  return clamp(acc + interiorVar, 0, 1.35);
}

/**
 * Generates plates and pre-rift proto-continental blocks for each of the five Wilson-cycle regimes.
 */
function buildRegimePlatesAndCrust(
  template: TectonicTemplateId,
  R: number,
  rng: Prng,
): {
  plates: InternalPlate[];
  lobes: ProtoLobe[];
  hotspots: Hotspot[];
  flipX: boolean;
  flipY: boolean;
  /** Optional indices of primary divergent plate pairs whose spreading ocean gets extra clearance. */
  divergentPairs: Set<number>;
} {
  const regime = TECTONIC_REGIMES[template];
  const usedNames = new Set<string>();
  const plates: InternalPlate[] = [];
  const lobes: ProtoLobe[] = [];
  const hotspots: Hotspot[] = [];
  const divergentPairs = new Set<number>();

  const flipX = rng.next() < 0.5;
  const flipY = rng.next() < 0.5;

  const pairKey = (a: number, b: number) => (a < b ? a * 64 + b : b * 64 + a);

  const addPlate = (
    cx: number,
    cy: number,
    crustKind: TectonicCrustKind,
    vx: number,
    vy: number,
    weight: number = 1.0,
    driftScale: number = regime.driftScale,
    subSeedSpread: number = 0.18,
  ): InternalPlate => {
    const id = plates.length + 1;
    const subCount = rng.int(2, 3);
    const seeds: PlateSeed[] = [{ x: cx, y: cy, weight }];
    for (let k = 1; k < subCount; k++) {
      const ang = rng.range(0, Math.PI * 2);
      const rad = rng.range(subSeedSpread * 0.45, subSeedSpread);
      seeds.push({
        x: cx + Math.cos(ang) * rad * R * 0.65,
        y: cy + Math.sin(ang) * rad,
        weight: weight * rng.range(0.88, 1.08),
      });
    }
    const p: InternalPlate = {
      id,
      name: generatePlateName(rng, crustKind, usedNames),
      crustKind,
      cx,
      cy,
      seeds,
      vx,
      vy,
      omega: rng.range(-0.22, 0.22),
      pivotX: cx + rng.range(-0.25, 0.25) * R,
      pivotY: cy + rng.range(-0.25, 0.25),
      driftScale,
      coastSalt: rng.range(1.0, 50.0),
    };
    plates.push(p);
    return p;
  };

  if (template === 'continents' || template === 'continent') {
    // Select organically between 3 Earth-like mature Wilson-cycle continental configurations:
    //   0 = Atlantic / Dual-Flank Dispersal (conjugate continents across a wide spreading ocean + flanking cordilleras)
    //   1 = Americas / Convergent-Arc & Spreading (two N/S continents linked or nearly linked by a volcanic-arc
    //       microplate isthmus + western subduction cordillera + eastern spreading ocean & distant rifted continent)
    //   2 = Indo-Pacific / Multi-Continent Basin (3-4 distinct continents around a wide central ocean with
    //       both a collision belt and curved oceanic island arcs)
    const roll = rng.next();
    const archetype = roll < 0.45 ? 0 : roll < 0.72 ? 1 : 2;

    if (archetype === 0) {
      // Atlantic-style spreading basin with conjugate western & eastern continents + subcontinents
      const riftX = rng.range(0.42, 0.58) * R;
      const westN = addPlate(
        riftX - rng.range(0.24, 0.34) * R,
        rng.range(0.64, 0.84),
        'continental',
        -rng.range(0.65, 0.95),
        rng.range(-0.18, 0.22),
        1.08,
        regime.driftScale * rng.range(0.95, 1.2),
      );
      const westS = addPlate(
        riftX - rng.range(0.22, 0.34) * R,
        rng.range(0.16, 0.36),
        'continental',
        -rng.range(0.62, 0.92),
        rng.range(-0.24, 0.14),
        1.02,
        regime.driftScale * rng.range(0.95, 1.2),
      );
      const eastN = addPlate(
        riftX + rng.range(0.24, 0.36) * R,
        rng.range(0.62, 0.84),
        'continental',
        rng.range(0.62, 0.92),
        rng.range(-0.14, 0.22),
        1.1,
        regime.driftScale * rng.range(0.95, 1.2),
      );
      const eastS = addPlate(
        riftX + rng.range(0.24, 0.36) * R,
        rng.range(0.16, 0.38),
        'continental',
        rng.range(0.58, 0.88),
        rng.range(-0.26, 0.16),
        1.04,
        regime.driftScale * rng.range(0.95, 1.2),
      );

      // Divergent pairs across the central spreading ocean
      divergentPairs.add(pairKey(westN.id, eastN.id));
      divergentPairs.add(pairKey(westN.id, eastS.id));
      divergentPairs.add(pairKey(westS.id, eastN.id));
      divergentPairs.add(pairKey(westS.id, eastS.id));
      if (rng.next() < 0.65) {
        divergentPairs.add(pairKey(westN.id, westS.id));
      }
      if (rng.next() < 0.6) {
        divergentPairs.add(pairKey(eastN.id, eastS.id));
      }

      // Flanking oceanic plates subducting under leading continental edges (Andean cordilleras & island arcs)
      addPlate(
        rng.range(-0.04, 0.06) * R,
        rng.range(0.26, 0.74),
        'oceanic',
        rng.range(0.55, 0.92),
        rng.range(-0.25, 0.25),
        0.92,
        0,
      );
      addPlate(
        rng.range(0.94, 1.04) * R,
        rng.range(0.26, 0.74),
        'oceanic',
        -rng.range(0.55, 0.92),
        rng.range(-0.25, 0.25),
        0.92,
        0,
      );
      addPlate(
        rng.range(0.32, 0.68) * R,
        rng.range(0.98, 1.12),
        'oceanic',
        rng.range(-0.35, 0.35),
        -rng.range(0.45, 0.78),
        0.86,
        0,
      );
      addPlate(
        rng.range(0.32, 0.68) * R,
        rng.range(-0.12, 0.02),
        'oceanic',
        rng.range(-0.35, 0.35),
        rng.range(0.45, 0.78),
        0.86,
        0,
      );
      // Optional oceanic microplate in one corner to generate an island arc
      addPlate(
        rng.pick([0.12, 0.88]) * R,
        rng.pick([0.12, 0.88]),
        'oceanic',
        rng.range(-0.6, 0.6),
        rng.range(-0.6, 0.6),
        0.78,
        0,
        0.12,
      );

      // Pre-rift proto-continent spanning across riftX so rifted coasts fit like South America & Africa!
      lobes.push(
        makeLobe(riftX - 0.04 * R, 0.66, 0.34 * R, 0.30, rng.range(-0.4, 0.4), 1.05),
        makeLobe(riftX + 0.05 * R, 0.34, 0.32 * R, 0.28, rng.range(-0.4, 0.4), 1.02),
        makeLobe(riftX - 0.16 * R, 0.38, 0.24 * R, 0.26, rng.range(-0.5, 0.5), 0.94),
        makeLobe(riftX + 0.18 * R, 0.68, 0.26 * R, 0.24, rng.range(-0.5, 0.5), 0.96),
      );
    } else if (archetype === 1) {
      // Americas / Convergent-Arc & Spreading:
      // Two N/S continental plates on the west with a small intervening oceanic/arc plate (Central America /
      // Caribbean style) + western Pacific subduction cordillera + eastern Atlantic spreading ocean & far continent!
      const amerX = rng.range(0.28, 0.38) * R;
      const northCont = addPlate(
        amerX + rng.range(-0.05, 0.05) * R,
        rng.range(0.74, 0.88),
        'continental',
        -rng.range(0.6, 0.85),
        rng.range(-0.15, 0.12),
        1.08,
        regime.driftScale * 0.92,
      );
      const southCont = addPlate(
        amerX + rng.range(0.02, 0.12) * R,
        rng.range(0.14, 0.28),
        'continental',
        -rng.range(0.58, 0.84),
        rng.range(-0.12, 0.18),
        1.05,
        regime.driftScale * 0.92,
      );
      // Intervening Caribbean/Cocos-style oceanic microplate between north & south continents
      addPlate(
        amerX + rng.range(-0.04, 0.06) * R,
        rng.range(0.46, 0.55),
        'oceanic',
        rng.range(0.55, 0.85),
        rng.range(-0.22, 0.22),
        0.66,
        0,
        0.1,
      );
      // Far-side rifted continent across the spreading ocean (Europe/Africa counterpart)
      const farEastN = addPlate(
        rng.range(0.76, 0.92) * R,
        rng.range(0.56, 0.80),
        'continental',
        rng.range(0.62, 0.92),
        rng.range(-0.18, 0.2),
        1.05,
        regime.driftScale * 1.15,
      );
      const farEastS = addPlate(
        rng.range(0.76, 0.94) * R,
        rng.range(0.18, 0.42),
        'continental',
        rng.range(0.56, 0.86),
        rng.range(-0.12, 0.24),
        0.96,
        regime.driftScale * 1.15,
      );

      divergentPairs.add(pairKey(northCont.id, farEastN.id));
      divergentPairs.add(pairKey(northCont.id, farEastS.id));
      divergentPairs.add(pairKey(southCont.id, farEastN.id));
      divergentPairs.add(pairKey(southCont.id, farEastS.id));

      // Pacific oceanic plates subducting beneath the western continental cordillera (Rockies + Andes)
      addPlate(0.02 * R, 0.72, 'oceanic', rng.range(0.68, 0.98), rng.range(-0.2, 0.25), 0.96, 0);
      addPlate(0.04 * R, 0.26, 'oceanic', rng.range(0.68, 0.98), rng.range(-0.2, 0.2), 0.96, 0);
      // Far eastern & polar oceanic plates
      addPlate(1.04 * R, 0.5, 'oceanic', -rng.range(0.55, 0.85), rng.range(-0.2, 0.2), 0.92, 0);
      addPlate(0.55 * R, -0.06, 'oceanic', rng.range(-0.25, 0.25), rng.range(0.42, 0.72), 0.86, 0);
      addPlate(0.55 * R, 1.06, 'oceanic', rng.range(-0.25, 0.25), -rng.range(0.42, 0.72), 0.86, 0);

      // Proto-continents arranged so N & S Americas sit west of the spreading ridge and East continent rifts east
      const midRiftX = 0.56 * R;
      lobes.push(
        makeLobe(midRiftX - 0.14 * R, 0.78, 0.28 * R, 0.24, rng.range(-0.35, 0.35), 1.06),
        makeLobe(midRiftX - 0.10 * R, 0.22, 0.24 * R, 0.25, rng.range(-0.35, 0.35), 1.04),
        makeLobe(midRiftX + 0.10 * R, 0.62, 0.28 * R, 0.28, rng.range(-0.4, 0.4), 1.02),
        makeLobe(midRiftX + 0.12 * R, 0.28, 0.22 * R, 0.22, rng.range(-0.4, 0.4), 0.94),
      );
    } else {
      // Indo-Pacific / Multi-Continent Basin:
      // 3-4 distinct continents around a wide central/southern ocean, with one active collision suture
      // and curved oceanic island arcs!
      const pNW = addPlate(
        rng.range(0.14, 0.28) * R,
        rng.range(0.68, 0.86),
        'continental',
        -rng.range(0.45, 0.78),
        rng.range(0.15, 0.42),
        1.06,
        regime.driftScale * 1.05,
      );
      const pNE = addPlate(
        rng.range(0.66, 0.84) * R,
        rng.range(0.68, 0.88),
        'continental',
        rng.range(0.32, 0.65),
        -rng.range(0.25, 0.55),
        1.12,
        regime.driftScale * 0.9,
      );
      const pSW = addPlate(
        rng.range(0.12, 0.30) * R,
        rng.range(0.14, 0.34),
        'continental',
        -rng.range(0.48, 0.82),
        -rng.range(0.25, 0.55),
        1.02,
        regime.driftScale * 1.1,
      );
      const pSE = addPlate(
        rng.range(0.68, 0.86) * R,
        rng.range(0.14, 0.32),
        'continental',
        rng.range(0.45, 0.78),
        rng.range(0.32, 0.62), // drifting northward toward pNE (India/Australia-style!)
        0.98,
        regime.driftScale * 1.05,
      );

      // Central oceanic basin plate (Indian/Pacific ocean)
      const pMidOcean = addPlate(
        rng.range(0.42, 0.58) * R,
        rng.range(0.36, 0.58),
        'oceanic',
        rng.range(-0.45, 0.45),
        rng.range(0.45, 0.78),
        0.96,
        0,
      );
      // Secondary oceanic plate along east/south margin for island arc & coastal cordillera
      addPlate(
        rng.range(0.90, 1.04) * R,
        rng.range(0.38, 0.64),
        'oceanic',
        -rng.range(0.62, 0.92),
        rng.range(-0.25, 0.25),
        0.92,
        0,
      );
      addPlate(
        rng.range(-0.04, 0.08) * R,
        rng.range(0.38, 0.64),
        'oceanic',
        rng.range(0.60, 0.90),
        rng.range(-0.25, 0.25),
        0.92,
        0,
      );
      addPlate(
        rng.range(0.38, 0.62) * R,
        -0.06,
        'oceanic',
        rng.range(-0.3, 0.3),
        rng.range(0.45, 0.78),
        0.88,
        0,
      );
      addPlate(
        rng.range(0.38, 0.62) * R,
        1.06,
        'oceanic',
        rng.range(-0.3, 0.3),
        -rng.range(0.45, 0.75),
        0.88,
        0,
      );

      divergentPairs.add(pairKey(pNW.id, pSW.id));
      divergentPairs.add(pairKey(pNW.id, pNE.id));
      divergentPairs.add(pairKey(pSW.id, pSE.id));
      divergentPairs.add(pairKey(pSW.id, pMidOcean.id));

      lobes.push(
        makeLobe(0.36 * R, 0.64, 0.24 * R, 0.24, rng.range(-0.5, 0.5), 1.02),
        makeLobe(0.68 * R, 0.72, 0.30 * R, 0.25, rng.range(-0.4, 0.4), 1.06),
        makeLobe(0.32 * R, 0.32, 0.24 * R, 0.22, rng.range(-0.5, 0.5), 1.00),
        makeLobe(0.72 * R, 0.28, 0.22 * R, 0.21, rng.range(-0.5, 0.5), 0.98),
      );
    }
  } else if (template === 'pangea') {
    // Supercontinent assembly: 4 converging continental plates sutured into one central supercontinent,
    // an eastern Tethys embayment oceanic plate, and outer Panthalassa oceanic plates.
    const cx = 0.5 * R;
    const cy = 0.5;
    addPlate(cx - 0.16 * R, cy + 0.16, 'continental', 0.42, -0.35, 1.05, regime.driftScale);
    addPlate(cx + 0.14 * R, cy + 0.18, 'continental', -0.45, -0.32, 1.02, regime.driftScale);
    addPlate(cx - 0.16 * R, cy - 0.16, 'continental', 0.46, 0.38, 1.04, regime.driftScale);
    addPlate(cx + 0.12 * R, cy - 0.18, 'continental', -0.42, 0.36, 1.0, regime.driftScale);
    // Eastern Tethys gulf oceanic plate + outer Panthalassa ring
    addPlate(0.86 * R, 0.50 + rng.range(-0.08, 0.08), 'oceanic', -0.58, rng.range(-0.18, 0.18), 0.92, 0);
    addPlate(0.06 * R, 0.50 + rng.range(-0.1, 0.1), 'oceanic', 0.62, rng.range(-0.2, 0.2), 0.92, 0);
    addPlate(0.5 * R, 1.12, 'oceanic', rng.range(-0.2, 0.2), -0.55, 0.95, 0);
    addPlate(0.5 * R, -0.12, 'oceanic', rng.range(-0.2, 0.2), 0.55, 0.95, 0);

    lobes.push(
      makeLobe(cx - 0.06 * R, cy + 0.12, 0.30 * R, 0.28, rng.range(-0.35, 0.35), 1.12),
      makeLobe(cx - 0.08 * R, cy - 0.12, 0.28 * R, 0.26, rng.range(-0.35, 0.35), 1.10),
      makeLobe(cx + 0.10 * R, cy + 0.18, 0.26 * R, 0.22, rng.range(-0.4, 0.4), 1.04),
      makeLobe(cx + 0.08 * R, cy - 0.18, 0.24 * R, 0.21, rng.range(-0.4, 0.4), 1.02),
    );
  } else if (template === 'old-world') {
    // Hemispheric Eurasian/African collision super-mass on the east/north/south borders,
    // trapped remnant Mediterranean/Tethys oceanic plate in the middle, broad western ocean!
    const pEurasiaW = addPlate(0.52 * R, 0.78, 'continental', 0.25, -0.55, 1.08, regime.driftScale * 0.7);
    const pEurasiaE = addPlate(0.92 * R, 0.72, 'continental', -0.45, -0.35, 1.15, regime.driftScale * 0.65);
    const pAfrica = addPlate(0.62 * R, 0.18, 'continental', 0.15, 0.65, 1.08, regime.driftScale * 0.75);
    const pIndia = addPlate(0.96 * R, 0.24, 'continental', -0.38, 0.72, 1.0, regime.driftScale * 0.7);
    // Trapped Tethys / Mediterranean oceanic microplate
    addPlate(0.48 * R, 0.46 + rng.range(-0.05, 0.05), 'oceanic', -0.35, 0.35, 0.72, 0, 0.12);
    // Broad western Atlantic ocean plates
    const pWestN = addPlate(0.08 * R, 0.72, 'oceanic', -0.68, rng.range(-0.18, 0.18), 1.02, 0);
    const pWestS = addPlate(0.10 * R, 0.24, 'oceanic', -0.65, rng.range(-0.2, 0.2), 1.02, 0);
    addPlate(0.52 * R, -0.22, 'oceanic', rng.range(-0.2, 0.2), 0.45, 0.85, 0);

    divergentPairs.add(pairKey(pEurasiaW.id, pWestN.id));
    divergentPairs.add(pairKey(pAfrica.id, pWestS.id));
    void pEurasiaE;
    void pIndia;

    lobes.push(
      makeLobe(0.76 * R, 0.76, 0.44 * R, 0.30, rng.range(-0.25, 0.25), 1.15),
      makeLobe(0.84 * R, 0.44, 0.30 * R, 0.30, rng.range(-0.3, 0.3), 1.10),
      makeLobe(0.64 * R, 0.16, 0.40 * R, 0.24, rng.range(-0.25, 0.25), 1.08),
      makeLobe(0.42 * R, 0.74, 0.22 * R, 0.20, rng.range(-0.4, 0.4), 0.96),
    );
  } else if (template === 'shattered') {
    // Advanced breakup: 7-9 smaller continental fragments radially rifted apart + oceanic back-arc plates
    const fragCount = rng.int(6, 8);
    const cols = 3;
    const rows = Math.ceil(fragCount / cols);
    const contPlates: InternalPlate[] = [];
    for (let i = 0; i < fragCount; i++) {
      const gx = i % cols;
      const gy = Math.floor(i / cols);
      const px = ((gx + 0.5 + rng.range(-0.22, 0.22)) / cols) * R * 0.76 + 0.12 * R;
      const py = ((gy + 0.5 + rng.range(-0.22, 0.22)) / rows) * 0.72 + 0.14;
      const dx = px - 0.5 * R;
      const dy = py - 0.5;
      const len = Math.hypot(dx, dy) || 1;
      const vx = (dx / len) * rng.range(0.55, 0.92) + rng.range(-0.2, 0.2);
      const vy = (dy / len) * rng.range(0.55, 0.92) + rng.range(-0.2, 0.2);
      const p = addPlate(px, py, 'continental', vx, vy, rng.range(0.82, 1.04), regime.driftScale, 0.11);
      contPlates.push(p);
      lobes.push(
        makeLobe(
          px - vx * regime.driftScale * 0.55,
          py - vy * regime.driftScale * 0.55,
          rng.range(0.15, 0.22) * R,
          rng.range(0.15, 0.22),
          rng.range(0, Math.PI),
          rng.range(0.95, 1.12),
        ),
      );
    }
    for (let i = 0; i < contPlates.length; i++) {
      for (let j = i + 1; j < contPlates.length; j++) {
        divergentPairs.add(pairKey(contPlates[i]!.id, contPlates[j]!.id));
      }
    }
    // Surrounding oceanic plates
    addPlate(-0.14 * R, 0.5, 'oceanic', 0.55, rng.range(-0.2, 0.2), 0.95, 0, 0.14);
    addPlate(1.14 * R, 0.5, 'oceanic', -0.55, rng.range(-0.2, 0.2), 0.95, 0, 0.14);
    addPlate(0.5 * R, 1.14, 'oceanic', rng.range(-0.25, 0.25), -0.55, 0.95, 0, 0.14);
    addPlate(0.5 * R, -0.14, 'oceanic', rng.range(-0.25, 0.25), 0.55, 0.95, 0, 0.14);
    addPlate(0.5 * R + rng.range(-0.1, 0.1) * R, 0.5 + rng.range(-0.1, 0.1), 'oceanic', rng.range(-0.5, 0.5), rng.range(-0.5, 0.5), 0.72, 0, 0.09);
  } else {
    // fractious: dense active mosaic of 12-14 alternating continental & oceanic plates across open borders
    const cols = 4;
    const rows = 3;
    for (let gy = 0; gy < rows; gy++) {
      for (let gx = 0; gx < cols; gx++) {
        const px = ((gx + 0.5 + rng.range(-0.26, 0.26)) / cols) * (R * 1.36) - 0.18 * R;
        const py = ((gy + 0.5 + rng.range(-0.26, 0.26)) / rows) * 1.36 - 0.18;
        const isCont = (gx + gy) % 2 === 0 || rng.next() < 0.35;
        const ang = rng.range(0, Math.PI * 2);
        const spd = rng.range(0.5, 0.95);
        const p = addPlate(
          px,
          py,
          isCont ? 'continental' : 'oceanic',
          Math.cos(ang) * spd,
          Math.sin(ang) * spd,
          rng.range(0.85, 1.12),
          isCont ? regime.driftScale : 0,
          0.13,
        );
        if (isCont) {
          lobes.push(
            makeLobe(
              px - p.vx * regime.driftScale * 0.55,
              py - p.vy * regime.driftScale * 0.55,
              rng.range(0.16, 0.24) * R,
              rng.range(0.15, 0.24),
              rng.range(0, Math.PI),
              rng.range(0.92, 1.12),
            ),
          );
        }
      }
    }
  }

  // Mantle hotspots (1-3 stationary plumes whose trails align opposite overriding plate drift)
  const hsCount = rng.int(1, 3);
  for (let i = 0; i < hsCount; i++) {
    const hx = rng.range(0.14, 0.86) * R;
    const hy = rng.range(0.14, 0.86);
    hotspots.push({
      x: hx,
      y: hy,
      strength: rng.range(0.75, 1.15),
      trailLen: rng.range(0.16, 0.32),
      plateIdx: 0,
    });
  }

  return { plates, lobes, hotspots, flipX, flipY, divergentPairs };
}

/**
 * Evaluates warped pre-rift distance from `(x, y)` to every plate in `plates`, returning
 * the nearest plate index, its distance, and the second-nearest distance (margin to boundary).
 */
function evalPlatePartition(
  x: number,
  y: number,
  plates: readonly InternalPlate[],
  warpNoise: ReturnType<typeof createNoise2D>,
): { bestIdx: number; bestDist: number; secondDist: number } {
  const wx = x + 0.115 * warpNoise.fbm(x * 1.9 + 2.3, y * 1.9 - 4.1, 3);
  const wy = y + 0.115 * warpNoise.fbm(x * 1.9 - 5.7, y * 1.9 + 3.4, 3);

  let bestIdx = 0;
  let bestDist = Infinity;
  let secondDist = Infinity;

  for (let p = 0; p < plates.length; p++) {
    const seeds = plates[p]!.seeds;
    let pDist = Infinity;
    for (let s = 0; s < seeds.length; s++) {
      const sd = seeds[s]!;
      const d = Math.hypot(wx - sd.x, wy - sd.y) / sd.weight;
      if (d < pDist) pDist = d;
    }
    if (pDist < bestDist) {
      secondDist = bestDist;
      bestDist = pDist;
      bestIdx = p;
    } else if (pDist < secondDist) {
      secondDist = pDist;
    }
  }
  return { bestIdx, bestDist, secondDist };
}

/**
 * Multi-source geodesic Dijkstra propagation over `MeshGraph` in canonical sheet units,
 * returning distance (clamped to `maxDist`) and inherited intensity from the nearest seed cell.
 */
function propagateBoundaryField(
  mesh: MeshGraph,
  cellX: Float32Array,
  cellY: Float32Array,
  seedCells: readonly number[],
  seedIntensity: readonly number[],
  maxDist: number,
  allowedMask?: Uint8Array,
): { dist: Float32Array; intensity: Float32Array } {
  const n = mesh.cellCount;
  const dist = new Float32Array(n);
  dist.fill(maxDist + 1);
  const intensity = new Float32Array(n);

  if (seedCells.length === 0) return { dist, intensity };

  const heap = new MinHeap();
  for (let i = 0; i < seedCells.length; i++) {
    const c = seedCells[i]!;
    const inten = seedIntensity[i]!;
    if (allowedMask && allowedMask[c] === 0) continue;
    if (dist[c]! > 0 || inten > intensity[c]!) {
      dist[c] = 0;
      intensity[c] = Math.max(intensity[c]!, inten);
      heap.push(c, 0);
    }
  }

  while (heap.size > 0) {
    const poppedKey = heap.peekKey();
    const u = heap.popId();
    const du = dist[u]!;
    if (poppedKey > du + 1e-6 || du >= maxDist) continue;
    const ux = cellX[u]!;
    const uy = cellY[u]!;
    const intenU = intensity[u]!;
    const s = mesh.cellNeighborOffsets[u]!;
    const e = mesh.cellNeighborOffsets[u + 1]!;
    for (let i = s; i < e; i++) {
      const v = mesh.cellNeighborIds[i]!;
      if (allowedMask && allowedMask[v] === 0) continue;
      const step = Math.hypot(cellX[v]! - ux, cellY[v]! - uy);
      const nd = du + step;
      if (nd < dist[v]! && nd <= maxDist) {
        dist[v] = nd;
        intensity[v] = intenU;
        heap.push(v, nd);
      }
    }
  }

  return { dist, intensity };
}

interface BoundaryEdgeSeg {
  va: number;
  vb: number;
  plateAId: number;
  plateBId: number;
  kind: TectonicBoundaryKind;
  intensity: number;
  overridingPlateId: number | null;
}

/**
 * Traces shared Voronoi edges between cells of different plates into smoothed, classified
 * `TectonicBoundary` polylines stored in canonical geographic `(lon, lat)` coordinates.
 */
function extractTectonicBoundaries(
  mesh: MeshGraph,
  plateIds: Uint8Array,
  edgeSegs: readonly BoundaryEdgeSeg[],
): TectonicBoundary[] {
  if (edgeSegs.length === 0) return [];

  // Group boundary segments by (ordered plate pair, kind, overridingPlateId)
  const groups = new Map<
    string,
    {
      plateAId: number;
      plateBId: number;
      kind: TectonicBoundaryKind;
      overridingPlateId: number | null;
      segs: BoundaryEdgeSeg[];
    }
  >();

  for (const seg of edgeSegs) {
    const a = Math.min(seg.plateAId, seg.plateBId);
    const b = Math.max(seg.plateAId, seg.plateBId);
    const key = `${a}:${b}:${seg.kind}:${seg.overridingPlateId ?? 0}`;
    let grp = groups.get(key);
    if (!grp) {
      grp = {
        plateAId: a,
        plateBId: b,
        kind: seg.kind,
        overridingPlateId: seg.overridingPlateId,
        segs: [],
      };
      groups.set(key, grp);
    }
    grp.segs.push(seg);
  }

  const out: TectonicBoundary[] = [];
  const sortedKeys = Array.from(groups.keys()).sort();

  for (const key of sortedKeys) {
    const grp = groups.get(key)!;
    // Build undirected vertex adjacency graph for this boundary group
    const adj = new Map<number, Array<{ to: number; segIdx: number }>>();
    for (let i = 0; i < grp.segs.length; i++) {
      const seg = grp.segs[i]!;
      let listA = adj.get(seg.va);
      if (!listA) adj.set(seg.va, (listA = []));
      listA.push({ to: seg.vb, segIdx: i });
      let listB = adj.get(seg.vb);
      if (!listB) adj.set(seg.vb, (listB = []));
      listB.push({ to: seg.va, segIdx: i });
    }

    const usedSeg = new Uint8Array(grp.segs.length);
    const vertices = Array.from(adj.keys()).sort((a, b) => a - b);

    // Prefer starting chains at degree-1 endpoints or triple junctions (deg != 2)
    const orderedStarts = [
      ...vertices.filter((v) => (adj.get(v)?.length ?? 0) !== 2),
      ...vertices.filter((v) => (adj.get(v)?.length ?? 0) === 2),
    ];

    for (const startV of orderedStarts) {
      const inc = adj.get(startV)!;
      for (const firstEdge of inc) {
        if (usedSeg[firstEdge.segIdx]) continue;

        const chainVerts: number[] = [startV];
        let intenSum = 0;
        let segCount = 0;
        let cur = startV;
        let nextEdge: { to: number; segIdx: number } | undefined = firstEdge;

        while (nextEdge && !usedSeg[nextEdge.segIdx]) {
          usedSeg[nextEdge.segIdx] = 1;
          intenSum += grp.segs[nextEdge.segIdx]!.intensity;
          segCount++;
          cur = nextEdge.to;
          chainVerts.push(cur);

          const nextList = adj.get(cur);
          if (!nextList || nextList.length > 2) break; // stop at triple junction
          nextEdge = nextList.find((e) => !usedSeg[e.segIdx]);
        }

        if (chainVerts.length < 3) continue;

        const rawPts: Point2D[] = chainVerts.map((v) => [mesh.vertexLon[v]!, mesh.vertexLat[v]!]);
        const smoothed = rawPts.length >= 4 ? chaikinSmoothOpen(rawPts, 1) : rawPts;
        const coords = new Float32Array(smoothed.length * 2);
        for (let i = 0; i < smoothed.length; i++) {
          coords[i * 2] = smoothed[i]![0];
          coords[i * 2 + 1] = smoothed[i]![1];
        }

        out.push({
          id: out.length + 1,
          plateAId: grp.plateAId,
          plateBId: grp.plateBId,
          kind: grp.kind,
          intensity: clamp(intenSum / Math.max(1, segCount), 0.1, 1.0),
          overridingPlateId: grp.overridingPlateId,
          coordinates: coords,
        });
      }
    }
  }

  void plateIds;
  return out;
}

/**
 * Finds the two shared Voronoi vertex IDs between adjacent Delaunay cells `a` and `b`.
 */
function findSharedVoronoiVertices(mesh: MeshGraph, a: number, b: number): [number, number] | null {
  const sA = mesh.cellVertexOffsets[a]!;
  const eA = mesh.cellVertexOffsets[a + 1]!;
  const sB = mesh.cellVertexOffsets[b]!;
  const eB = mesh.cellVertexOffsets[b + 1]!;
  let v0 = -1;
  for (let i = sA; i < eA; i++) {
    const va = mesh.cellVertexIds[i]!;
    for (let j = sB; j < eB; j++) {
      if (mesh.cellVertexIds[j] === va) {
        if (v0 < 0) v0 = va;
        else if (va !== v0) return [v0, va];
      }
    }
  }
  return null;
}

export interface TectonicHeightmapTarget {
  readonly h: Float32Array;
  readonly rawNx: Float32Array;
  readonly rawNy: Float32Array;
  applyCoastalDetail(amplitude?: number): void;
  smooth(fr?: number): void;
  mask(power: number): void;
}

/**
 * Runs the Super-Domain Kinematic Plate & Rifted-Continent Engine for the five Wilson-cycle
 * templates, writing `gen.h` (`0..100`, sea level = `20`), `cells.plateId`, `cells.crustType`,
 * `cells.seismicHazard`, `state.tectonicPlates`, `state.tectonicBoundaries`, and `state.volcanoes`.
 *
 * Returns the regime's `[minLandFrac, maxLandFrac]` for `calibrateSeaContour`.
 */
export function generateTectonicTopology(
  state: WorldState,
  gen: TectonicHeightmapTarget,
  meta: WorldMeta,
): [number, number] {
  const tpl = meta.params.template as TectonicTemplateId;
  const regime = TECTONIC_REGIMES[tpl];
  const { mesh, cells } = state;
  const n = mesh.cellCount;

  const formatId =
    meta.params.formatId ?? decomposeAspectId(meta.params.aspectPreset ?? '16:9').format;
  const R = getFormatLandscapeRatio(formatId);

  const rng = createPrng(deriveSeed(meta.worldSeed, 'stage:tectonics'));
  const nameRng = createPrng(deriveSeed(meta.worldSeed, 'stage:tectonics-names'));
  const noise = createNoise2D(deriveSeed(meta.worldSeed, 'stage:tectonics-noise'));
  const detailNoise = createNoise2D(deriveSeed(meta.worldSeed, 'stage:tectonics-detail'));

  const { plates, lobes, hotspots, flipX, flipY, divergentPairs } = buildRegimePlatesAndCrust(
    tpl,
    R,
    rng,
  );
  const pairKey = (a: number, b: number) => (a < b ? a * 64 + b : b * 64 + a);

  // Canonical sheet coordinates in [0, R] x [0, 1] (respecting per-seed flip so templates aren't static)
  const cellX = new Float32Array(n);
  const cellY = new Float32Array(n);
  for (let c = 0; c < n; c++) {
    const u = flipX ? 1 - gen.rawNx[c]! : gen.rawNx[c]!;
    const v = flipY ? 1 - gen.rawNy[c]! : gen.rawNy[c]!;
    cellX[c] = u * R;
    cellY[c] = v;
  }

  // Resolve hotspot plate ownership
  for (const hs of hotspots) {
    hs.plateIdx = evalPlatePartition(hs.x, hs.y, plates, noise).bestIdx;
  }

  // 1. Assign present-day plates & retro-drifted continental crust
  const plateIdArr = cells.plateId;
  const crustTypeArr = cells.crustType;
  const slabStrengthArr = new Float32Array(n);
  const cratonThickArr = new Float32Array(n);
  const collisionOverlapArr = new Float32Array(n);

  const contPlateIndices: number[] = [];
  for (let p = 0; p < plates.length; p++) {
    if (plates[p]!.crustKind === 'continental') contPlateIndices.push(p);
  }

  const coastCutoff = tpl === 'shattered' ? 0.34 : tpl === 'pangea' ? 0.26 : 0.38;
  const shelfBand = 0.055;

  for (let c = 0; c < n; c++) {
    const x = cellX[c]!;
    const y = cellY[c]!;

    // Underlying oceanic/mantle plate partition (keeps mid-ocean ridges centered in spreading basins!)
    const basePart = evalPlatePartition(x, y, plates, noise);

    let bestContIdx = -1;
    let bestSlab = 0;
    let secondSlab = 0;
    let bestCraton = 0;

    for (let k = 0; k < contPlateIndices.length; k++) {
      const pIdx = contPlateIndices[k]!;
      const plate = plates[pIdx]!;
      const [vx, vy] = plateVelocityAt(plate, x, y);
      const rx = x - plate.driftScale * vx;
      const ry = y - plate.driftScale * vy;

      const retroPart = evalPlatePartition(rx, ry, plates, noise);
      // Signed margin inside this plate at t=0: positive inside, negative outside
      const signedMargin =
        retroPart.bestIdx === pIdx
          ? retroPart.secondDist - retroPart.bestDist
          : retroPart.bestDist - evalSinglePlateDist(rx, ry, plate, noise);

      // Independent secondary coastal erosion so conjugate margins fit suggestively, never identically
      const coastErode =
        0.022 * detailNoise.fbm(x * 5.2 + plate.coastSalt, y * 5.2 - plate.coastSalt * 0.7, 3);
      const riftedMask = smoothstep(-shelfBand, 0.045, signedMargin + coastErode);
      if (riftedMask <= 0.02) continue;

      const rawCrust = evalProtoContinent(rx, ry, lobes, noise);
      const crustWithDetail = rawCrust + 0.08 * detailNoise.fbm(x * 4.4 + plate.coastSalt, y * 4.4, 3);
      const outerMask = smoothstep(coastCutoff - 0.14, coastCutoff + 0.16, crustWithDetail);
      const slab = riftedMask * outerMask;

      if (slab > bestSlab) {
        secondSlab = bestSlab;
        bestSlab = slab;
        bestContIdx = pIdx;
        bestCraton = clamp((crustWithDetail - coastCutoff) * 1.4, 0, 1);
      } else if (slab > secondSlab) {
        secondSlab = slab;
      }
    }

    if (bestContIdx >= 0 && bestSlab > 0.28) {
      plateIdArr[c] = plates[bestContIdx]!.id;
      slabStrengthArr[c] = bestSlab;
      cratonThickArr[c] = bestCraton;
      crustTypeArr[c] = bestSlab >= 0.56 ? 2 : 1; // 2 = continental, 1 = shelf/margin
      if (secondSlab > 0.28) {
        collisionOverlapArr[c] = Math.min(bestSlab, secondSlab);
      }
    } else {
      plateIdArr[c] = plates[basePart.bestIdx]!.id;
      slabStrengthArr[c] = bestSlab;
      cratonThickArr[c] = 0;
      crustTypeArr[c] = bestSlab > 0.12 ? 1 : 0;
    }
  }

  // 2. Classify plate-boundary edges and seed geodesic geological fields
  const subOceanSeeds: number[] = [];
  const subOceanInten: number[] = [];
  const subOverrideContSeeds: number[] = [];
  const subOverrideContInten: number[] = [];
  const subOverrideOceanSeeds: number[] = [];
  const subOverrideOceanInten: number[] = [];
  const collisionSeeds: number[] = [];
  const collisionInten: number[] = [];
  const ridgeSeeds: number[] = [];
  const ridgeInten: number[] = [];
  const riftSeeds: number[] = [];
  const riftInten: number[] = [];
  const transformSeeds: number[] = [];
  const transformInten: number[] = [];
  const riftClearSeeds: number[] = [];
  const riftClearInten: number[] = [];

  const oceanicMask = new Uint8Array(n);
  const contMask = new Uint8Array(n);
  for (let c = 0; c < n; c++) {
    if (crustTypeArr[c] === 0) oceanicMask[c] = 1;
    else contMask[c] = 1;
  }

  const boundaryEdgeSegs: BoundaryEdgeSeg[] = [];

  for (let u = 0; u < n; u++) {
    const pU = plateIdArr[u]!;
    const s = mesh.cellNeighborOffsets[u]!;
    const e = mesh.cellNeighborOffsets[u + 1]!;
    for (let i = s; i < e; i++) {
      const v = mesh.cellNeighborIds[i]!;
      if (v <= u) continue;
      const pV = plateIdArr[v]!;
      if (pU === pV) continue;

      const plateU = plates[pU - 1]!;
      const plateV = plates[pV - 1]!;
      const mx = 0.5 * (cellX[u]! + cellX[v]!);
      const my = 0.5 * (cellY[u]! + cellY[v]!);
      let nx = cellX[v]! - cellX[u]!;
      let ny = cellY[v]! - cellY[u]!;
      const nLen = Math.hypot(nx, ny) || 1e-6;
      nx /= nLen;
      ny /= nLen;

      const [vxU, vyU] = plateVelocityAt(plateU, mx, my);
      const [vxV, vyV] = plateVelocityAt(plateV, mx, my);
      const dvx = vxU - vxV;
      const dvy = vyU - vyV;
      // vn > 0: U moves toward V (convergence); vn < 0: diverging
      const vn = dvx * nx + dvy * ny;
      const vt = Math.abs(dvx * ny - dvy * nx);

      const cU = crustTypeArr[u]!;
      const cV = crustTypeArr[v]!;
      const bothCont = cU >= 1 && cV >= 1;
      const bothOcean = cU === 0 && cV === 0;

      let kind: TectonicBoundaryKind;
      let intensity: number;
      let overridingPlateId: number | null = null;

      const isPrimaryRiftPair = divergentPairs.has(pairKey(pU, pV));

      if (vn > 0.14 && vn >= vt * 0.55) {
        intensity = clamp(vn / 1.35, 0.2, 1.0);
        if (bothCont) {
          kind = 'convergent-collision';
          collisionSeeds.push(u, v);
          collisionInten.push(intensity, intensity);
        } else {
          kind = 'convergent-subduction';
          if (bothOcean) {
            // Older/denser oceanic plate subducts (deterministic tie-break by id + speed)
            const uOverrides = (pU + pV) % 2 === 0 ? pU > pV : pU < pV;
            const ovCell = uOverrides ? u : v;
            const subCell = uOverrides ? v : u;
            overridingPlateId = plateIdArr[ovCell]!;
            subOverrideOceanSeeds.push(ovCell);
            subOverrideOceanInten.push(intensity);
            subOceanSeeds.push(subCell);
            subOceanInten.push(intensity);
          } else {
            // Continental plate overrides oceanic plate
            const ovCell = cU >= 1 ? u : v;
            const subCell = cU >= 1 ? v : u;
            overridingPlateId = plateIdArr[ovCell]!;
            subOverrideContSeeds.push(ovCell);
            subOverrideContInten.push(intensity);
            subOceanSeeds.push(subCell);
            subOceanInten.push(intensity);
          }
        }
      } else if (vn < -0.14 && -vn >= vt * 0.52) {
        intensity = clamp(-vn / 1.35, 0.2, 1.0);
        if (bothCont) {
          kind = 'divergent-rift';
          riftSeeds.push(u, v);
          riftInten.push(intensity, intensity);
        } else {
          kind = 'divergent-ridge';
          ridgeSeeds.push(u, v);
          ridgeInten.push(intensity, intensity);
        }
        if (isPrimaryRiftPair) {
          riftClearSeeds.push(u, v);
          riftClearInten.push(intensity, intensity);
        }
      } else {
        kind = 'transform';
        intensity = clamp(Math.max(vt, Math.abs(vn)) / 1.35, 0.18, 1.0);
        transformSeeds.push(u, v);
        transformInten.push(intensity, intensity);
      }

      const sharedVerts = findSharedVoronoiVertices(mesh, u, v);
      if (sharedVerts) {
        boundaryEdgeSegs.push({
          va: sharedVerts[0],
          vb: sharedVerts[1],
          plateAId: pU,
          plateBId: pV,
          kind,
          intensity,
          overridingPlateId,
        });
      }
    }
  }

  // 3. Geodesic propagation of boundary relief, bathymetry, and seismic hazard
  const subOceanField = propagateBoundaryField(mesh, cellX, cellY, subOceanSeeds, subOceanInten, 0.12);
  const subContField = propagateBoundaryField(
    mesh,
    cellX,
    cellY,
    subOverrideContSeeds,
    subOverrideContInten,
    0.22,
  );
  const subArcField = propagateBoundaryField(
    mesh,
    cellX,
    cellY,
    subOverrideOceanSeeds,
    subOverrideOceanInten,
    0.16,
    oceanicMask,
  );
  const collisionField = propagateBoundaryField(mesh, cellX, cellY, collisionSeeds, collisionInten, 0.26);
  const ridgeField = propagateBoundaryField(mesh, cellX, cellY, ridgeSeeds, ridgeInten, 0.28, oceanicMask);
  const riftField = propagateBoundaryField(mesh, cellX, cellY, riftSeeds, riftInten, 0.14);
  const transformField = propagateBoundaryField(mesh, cellX, cellY, transformSeeds, transformInten, 0.09);
  const riftClearField = propagateBoundaryField(
    mesh,
    cellX,
    cellY,
    riftClearSeeds,
    riftClearInten,
    regime.riftClearance * 1.4,
  );

  // 4. Synthesize FMG heightmap `gen.h` (0..100, sea level = 20) & per-cell `seismicHazard` (0..255)
  const seismicArr = cells.seismicHazard;
  const volcanoCandidateScore = new Float32Array(n);
  const volcanoCandidateSetting = new Uint8Array(n); // 1=subduction-arc, 2=island-arc, 3=rift, 4=hotspot

  const orog = regime.orogenyScale;
  const arcScale = regime.islandArcScale;

  for (let c = 0; c < n; c++) {
    const x = cellX[c]!;
    const y = cellY[c]!;
    const slab = slabStrengthArr[c]!;
    const craton = cratonThickArr[c]!;
    const overlap = collisionOverlapArr[c]!;
    const crust = crustTypeArr[c]!;

    const fbmLow = noise.fbm(x * 3.1 + 7.4, y * 3.1 - 3.9, 4);
    const fbmMed = detailNoise.fbm(x * 7.8 - 2.1, y * 7.8 + 5.7, 3);
    const ridgeN = detailNoise.ridge(x * 8.6 + 1.5, y * 8.6 - 6.2, 4);

    // Base elevation from crustal type (oceanic abyss vs passive shelf vs continental craton)
    let h: number;
    if (slab >= 0.42) {
      // Continental crust: lowland-rich shield (h ≈ 23..40 -> 30..400m) + ancient eroded fold belts
      const shieldHills = Math.max(0, fbmLow + 0.18) * 15 * (0.45 + 0.55 * craton);
      const ancientBelt =
        craton > 0.48 ? Math.pow(Math.max(0, ridgeN - 0.58) / 0.42, 1.6) * 22.0 * craton : 0;
      h = 22.0 + craton * 12.0 + shieldHills + ancientBelt + fbmMed * 4.5;
    } else if (slab > 0.12) {
      // Passive continental shelf & slope (-220m .. +15m)
      const tShelf = smoothstep(0.12, 0.42, slab);
      h = 5.0 + tShelf * 17.5 + fbmMed * 2.4;
    } else {
      // Oceanic lithosphere: abyssal plain (~h=3.5 -> -3,200m)
      h = 3.5 + fbmLow * 1.8 + fbmMed * 0.9;
    }

    // Mid-ocean ridge bathymetry: centered ridge crest (~h=10 -> -1,400m) deepening thermally away
    const dRidge = ridgeField.dist[c]!;
    let seis = 0;
    let volcScore = 0;
    let volcSetting = 0;

    if (crust === 0 && dRidge < 0.27) {
      const iRidge = ridgeField.intensity[c]!;
      const thermal = Math.exp(-dRidge / 0.11);
      const axialNotch = dRidge < 0.016 ? -1.8 * (1 - dRidge / 0.016) : 0;
      h += (7.2 * thermal + axialNotch) * (0.65 + 0.35 * iRidge);
      seis = Math.max(seis, (68 + 42 * iRidge) * Math.exp(-dRidge / 0.032));
    }

    // Divergent-only spreading clearance: guarantees conjugate continents stay separated by real ocean
    const dClear = riftClearField.dist[c]!;
    if (regime.riftClearance > 0.02 && dClear < regime.riftClearance) {
      const tClear = smoothstep(regime.riftClearance, regime.riftClearance * 0.25, dClear);
      h = h * (1 - tClear) + Math.min(h, 9.5) * tClear;
      if (tClear > 0.55) crustTypeArr[c] = 0;
    }

    // Offshore subduction trench (subducting oceanic side)
    const dSubOcean = subOceanField.dist[c]!;
    if (crust === 0 && dSubOcean < 0.09) {
      const iSub = subOceanField.intensity[c]!;
      const trench = Math.exp(-dSubOcean / 0.026);
      h -= 3.8 * trench * iSub;
      seis = Math.max(seis, (185 + 70 * iSub) * Math.exp(-dSubOcean / 0.042));
    }

    // Andean-style coastal subduction cordillera (overriding continental side)
    const dSubCont = subContField.dist[c]!;
    if (dSubCont < 0.22 && slab > 0.22) {
      const iSub = Math.max(0.45, subContField.intensity[c]!);
      // Peak cordillera sits slightly inland (~0.04..0.07) with sharp alpine ridges & natural passes
      const band = Math.exp(-Math.pow((dSubCont - 0.048) / 0.052, 2));
      const broadRise = Math.exp(-dSubCont / 0.12);
      const passMod = 0.55 + 0.72 * ridgeN;
      h += (40.0 * band * passMod + 13.0 * broadRise) * iSub * orog;
      seis = Math.max(seis, (175 + 78 * iSub) * Math.exp(-dSubCont / 0.062));

      const arcBand = Math.exp(-Math.pow((dSubCont - 0.052) / 0.032, 2));
      const vSub = arcBand * iSub * (0.55 + 0.45 * ridgeN);
      if (vSub > volcScore) {
        volcScore = vSub;
        volcSetting = 1; // subduction-arc
      }
    }

    // Oceanic volcanic island arc (Japan / Indonesia / Central America volcanic bridge!)
    const dArc = subArcField.dist[c]!;
    if (crust === 0 && dArc < 0.15) {
      const iArc = Math.max(0.42, subArcField.intensity[c]!);
      const arcBand = Math.exp(-Math.pow((dArc - 0.046) / 0.022, 2));
      const chainMod = smoothstep(0.18, 0.76, ridgeN * 0.72 + (fbmLow + 0.5) * 0.48);
      const uplift = (14.0 + 32.0 * chainMod) * arcBand * iArc * arcScale;
      h += uplift;
      seis = Math.max(seis, (165 + 75 * iArc) * Math.exp(-dArc / 0.052));

      const vArc = arcBand * iArc * chainMod;
      if (vArc > volcScore) {
        volcScore = vArc;
        volcSetting = 2; // island-arc
      }
    }

    // Himalayan-style continent-continent collision belt + elevated back-plateau
    const dColl = collisionField.dist[c]!;
    if (dColl < 0.26 || overlap > 0.05) {
      const iColl = Math.max(0.45, Math.max(collisionField.intensity[c]!, overlap * 0.95));
      const corePeak = Math.exp(-dColl / 0.062);
      const plateau = Math.exp(-dColl / 0.16);
      const passMod = 0.54 + 0.74 * ridgeN;
      h += (44.0 * corePeak * passMod + 16.0 * plateau + overlap * 18.0) * iColl * orog;
      seis = Math.max(seis, (155 + 82 * iColl) * Math.exp(-dColl / 0.088));
    }

    // Continental rift valley (East African Rift / Red Sea) + uplifted shoulders
    const dRift = riftField.dist[c]!;
    if (dRift < 0.13 && slab > 0.25) {
      const iRift = riftField.intensity[c]!;
      const valley = Math.exp(-dRift / 0.02);
      const shoulder = Math.exp(-Math.pow((dRift - 0.048) / 0.026, 2));
      h += (-15.0 * valley + 12.0 * shoulder) * iRift;
      seis = Math.max(seis, (110 + 55 * iRift) * Math.exp(-dRift / 0.048));

      const vRift = (0.75 * valley + 0.5 * shoulder) * iRift;
      if (vRift > volcScore) {
        volcScore = vRift;
        volcSetting = 3; // rift
      }
    }

    // Transform fault scarp & linear seismic zone
    const dTrans = transformField.dist[c]!;
    if (dTrans < 0.085) {
      const iTrans = transformField.intensity[c]!;
      const scarp = Math.exp(-dTrans / 0.022);
      h += (fbmMed > 0 ? 5.5 : -4.5) * scarp * iTrans;
      seis = Math.max(seis, (145 + 72 * iTrans) * Math.exp(-dTrans / 0.036));
    }

    // Mantle hotspot chains (age-progressed volcanic islands / continental calderas)
    for (let hi = 0; hi < hotspots.length; hi++) {
      const hs = hotspots[hi]!;
      const plate = plates[hs.plateIdx]!;
      const [pvx, pvy] = plateVelocityAt(plate, hs.x, hs.y);
      const pLen = Math.hypot(pvx, pvy) || 1;
      // Trail extends along overriding plate's drift direction (older islands carried downstream)
      const dirX = pvx / pLen;
      const dirY = pvy / pLen;
      const dx = x - hs.x;
      const dy = y - hs.y;
      const along = dx * dirX + dy * dirY;
      const across = Math.abs(-dx * dirY + dy * dirX);
      if (along >= -0.045 && along <= hs.trailLen && across < 0.065) {
        const age = clamp(along / hs.trailLen, 0, 1);
        const pulse = 0.55 + 0.45 * Math.cos(along * 78.0 + hi * 2.1);
        const swell = Math.exp(-(across * across) / 0.00055) * (1 - age * 0.72) * pulse;
        const headBonus = Math.exp(-(dx * dx + dy * dy) / 0.00085);
        const boost = (18.0 * swell + 22.0 * headBonus) * hs.strength;
        h += boost;
        if (headBonus > 0.35 || (swell > 0.45 && age < 0.55)) {
          const vHs = Math.max(headBonus, swell * 0.85) * hs.strength;
          if (vHs > volcScore) {
            volcScore = vHs;
            volcSetting = 4; // hotspot
          }
        }
        seis = Math.max(seis, 72 * headBonus * hs.strength);
      }
    }

    gen.h[c] = clamp(h, 0, 99);
    const seisNoise = 0.88 + 0.24 * detailNoise.fbm(x * 9.0 + 3.1, y * 9.0 - 2.7, 2);
    seismicArr[c] = Math.round(clamp(seis * seisNoise, 0, 255));
    volcanoCandidateScore[c] = volcScore;
    volcanoCandidateSetting[c] = volcSetting;
  }

  // 5. Fine organic coastal detail, gentle smoothing, and sea-ringed margin falloff where required
  gen.applyCoastalDetail(8.5);
  gen.smooth(2.6);
  if (regime.seaRinged) {
    gen.mask(tpl === 'pangea' ? 1.55 : 1.28);
  }

  // 6. Populate lean `TectonicPlate[]` metadata (only plates present in visible sheet)
  const plateCounts = new Uint32Array(plates.length + 1);
  for (let c = 0; c < n; c++) {
    plateCounts[plateIdArr[c]!] = plateCounts[plateIdArr[c]!]! + 1;
  }

  state.tectonicPlates = [];
  for (const p of plates) {
    const cnt = plateCounts[p.id]!;
    if (cnt === 0) continue;
    // Normalize velocity vector to unit-ish scale (0..1)
    const speed = Math.hypot(p.vx, p.vy) || 1;
    const normScale = Math.min(1, speed);
    const outVx = (flipX ? -p.vx : p.vx) * (normScale / speed);
    const outVy = (flipY ? -p.vy : p.vy) * (normScale / speed);
    state.tectonicPlates.push({
      id: p.id,
      name: p.name,
      crustKind: p.crustKind,
      velocityX: Math.round(outVx * 1000) / 1000,
      velocityY: Math.round(outVy * 1000) / 1000,
      cellFraction: cnt / n,
    });
  }

  // 7. Extract smoothed `TectonicBoundary[]` polylines
  state.tectonicBoundaries = extractTectonicBoundaries(mesh, plateIdArr, boundaryEdgeSegs);

  // 8. Place well-spaced, named `Volcano[]` along subduction arcs, island arcs, rifts, and hotspots
  state.volcanoes = selectVolcanoes(
    mesh,
    cellX,
    cellY,
    gen.h,
    plateIdArr,
    crustTypeArr,
    volcanoCandidateScore,
    volcanoCandidateSetting,
    regime.volcanoCount,
    nameRng,
  );

  return regime.targetLandFrac;
}

function evalSinglePlateDist(
  x: number,
  y: number,
  plate: InternalPlate,
  warpNoise: ReturnType<typeof createNoise2D>,
): number {
  const wx = x + 0.115 * warpNoise.fbm(x * 1.9 + 2.3, y * 1.9 - 4.1, 3);
  const wy = y + 0.115 * warpNoise.fbm(x * 1.9 - 5.7, y * 1.9 + 3.4, 3);
  let pDist = Infinity;
  for (let s = 0; s < plate.seeds.length; s++) {
    const sd = plate.seeds[s]!;
    const d = Math.hypot(wx - sd.x, wy - sd.y) / sd.weight;
    if (d < pDist) pDist = d;
  }
  return pDist;
}

const SETTING_MAP: readonly VolcanoTectonicSetting[] = [
  'subduction-arc',
  'subduction-arc',
  'island-arc',
  'rift',
  'hotspot',
];

function selectVolcanoes(
  mesh: MeshGraph,
  cellX: Float32Array,
  cellY: Float32Array,
  h: Float32Array,
  plateIdArr: Uint8Array,
  crustTypeArr: Uint8Array,
  scores: Float32Array,
  settings: Uint8Array,
  targetRange: [number, number],
  rng: Prng,
): Volcano[] {
  const n = mesh.cellCount;
  const candidates: number[] = [];
  const inCand = new Uint8Array(n);

  for (let c = 0; c < n; c++) {
    if (mesh.cellBoundaryFlags[c] === 1) continue;
    if (scores[c]! >= 0.16 && h[c]! >= 21.5) {
      candidates.push(c);
      inCand[c] = 1;
    }
  }

  // Secondary candidates: active high-elevation arc/rift/cordillera peaks if primary arc cells are sparse
  if (candidates.length < targetRange[1] * 2) {
    for (let c = 0; c < n; c++) {
      if (inCand[c] || mesh.cellBoundaryFlags[c] === 1) continue;
      if ((scores[c]! >= 0.05 && h[c]! >= 24) || h[c]! >= 52) {
        candidates.push(c);
        inCand[c] = 1;
      }
    }
  }

  candidates.sort((a, b) => scores[b]! * 1.4 + h[b]! / 120 - (scores[a]! * 1.4 + h[a]! / 120));

  const targetCount = rng.int(targetRange[0], targetRange[1]);
  const minSpacing = candidates.length > 40 ? 0.088 : 0.06;
  const picked: number[] = [];
  const usedNames = new Set<string>();
  const out: Volcano[] = [];

  for (const c of candidates) {
    if (picked.length >= targetCount) break;
    const cx = cellX[c]!;
    const cy = cellY[c]!;
    let tooClose = false;
    for (let i = 0; i < picked.length; i++) {
      const p = picked[i]!;
      if (Math.hypot(cx - cellX[p]!, cy - cellY[p]!) < minSpacing) {
        tooClose = true;
        break;
      }
    }
    if (tooClose) continue;
    picked.push(c);

    // Raise local volcanic peak modestly so volcanoes sit on credible cones
    const peakBoost = rng.range(8, 16);
    h[c] = Math.min(97, Math.max(h[c]!, 34) + peakBoost);

    const settingCode = settings[c]!;
    const setting: VolcanoTectonicSetting = SETTING_MAP[settingCode] ?? 'subduction-arc';
    const isCont = crustTypeArr[c]! >= 1;

    let kind: VolcanoKind;
    if (setting === 'hotspot') {
      kind = isCont ? (rng.next() < 0.6 ? 'caldera' : 'shield') : 'shield';
    } else if (setting === 'rift') {
      kind = rng.next() < 0.6 ? 'rift-fissure' : 'shield';
    } else if (setting === 'island-arc') {
      kind = rng.next() < 0.8 ? 'stratovolcano' : 'caldera';
    } else {
      kind = rng.next() < 0.78 ? 'stratovolcano' : 'caldera';
    }

    const activity: VolcanoActivity = rng.next() < 0.65 ? 'active' : 'dormant';
    const name = generateVolcanoName(rng, kind, usedNames);

    // Approximate meter elevation matching fmgHeightToMeters (synced exactly after generateTopology converts h)
    const t = Math.min(1, Math.max(0, (h[c]! - 20) / 80));
    const approxElev = Math.round(6 + Math.pow(t, 2.2) * 4080);

    out.push({
      id: out.length + 1,
      name,
      kind,
      activity,
      tectonicSetting: setting,
      cellId: c,
      lon: mesh.cellLon[c]!,
      lat: mesh.cellLat[c]!,
      elevationMeters: approxElev,
      plateId: plateIdArr[c]!,
    });
  }

  return out;
}

/**
 * Syncs volcano `elevationMeters` and `(lon, lat)` with final post-calibrated `cells.elevationMeters`
 * and drops any volcano whose cell fell underwater after coastal cleanup.
 */
export function finalizeTectonicVolcanoes(state: WorldState): void {
  if (state.volcanoes.length === 0) return;
  const { mesh, cells } = state;
  const kept: Volcano[] = [];
  for (const v of state.volcanoes) {
    const elev = cells.elevationMeters[v.cellId]!;
    if (elev < 160) {
      // Lift volcano cone cell to a credible volcanic peak if calibration/cleanup nudged it down
      cells.elevationMeters[v.cellId] = Math.max(260, Math.min(2400, v.elevationMeters * 0.55));
    }
    v.elevationMeters = Math.round(cells.elevationMeters[v.cellId]!);
    v.lon = mesh.cellLon[v.cellId]!;
    v.lat = mesh.cellLat[v.cellId]!;
    kept.push(v);
  }
  state.volcanoes = kept;
}
