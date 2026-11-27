import {
  createPrng,
  decomposeAspectId,
  deriveSeed,
  getFormatLandscapeRatio,
  PIN_ELEVATION,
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
    targetLandFrac: [0.28, 0.46],
    seaRinged: false,
    plateCount: [8, 11],
    driftScale: 0.16,
    riftClearance: 0.082,
    orogenyScale: 1.02,
    islandArcScale: 1.0,
    volcanoCount: [10, 22],
  },
  continent: {
    targetLandFrac: [0.28, 0.46],
    seaRinged: false,
    plateCount: [8, 11],
    driftScale: 0.16,
    riftClearance: 0.082,
    orogenyScale: 1.02,
    islandArcScale: 1.0,
    volcanoCount: [10, 22],
  },
  pangea: {
    targetLandFrac: [0.46, 0.62],
    seaRinged: true,
    plateCount: [6, 8],
    driftScale: 0.045,
    riftClearance: 0.015,
    orogenyScale: 0.96,
    islandArcScale: 0.72,
    volcanoCount: [10, 18],
  },
  'old-world': {
    targetLandFrac: [0.44, 0.64],
    seaRinged: false,
    plateCount: [7, 9],
    driftScale: 0.115,
    riftClearance: 0.055,
    orogenyScale: 0.88,
    islandArcScale: 0.85,
    volcanoCount: [10, 20],
  },
  shattered: {
    targetLandFrac: [0.24, 0.39],
    seaRinged: true,
    plateCount: [10, 13],
    driftScale: 0.195,
    riftClearance: 0.088,
    orogenyScale: 1.08,
    islandArcScale: 1.05,
    volcanoCount: [10, 22],
  },
  fractious: {
    targetLandFrac: [0.36, 0.56],
    seaRinged: false,
    plateCount: [10, 13],
    driftScale: 0.135,
    riftClearance: 0.056,
    orogenyScale: 1.0,
    islandArcScale: 1.05,
    volcanoCount: [12, 24],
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
  /** Optional negative carving lobe (e.g. inland gulf / Mediterranean sea / bay). */
  carve?: boolean;
  /** Optional restriction to a specific plate index (0-based) for volcanic-arc isthmuses / micro-islands. */
  plateIdx?: number;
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
  carve: boolean = false,
  plateIdx?: number,
): ProtoLobe {
  return { x, y, rx, ry, cosT: Math.cos(angle), sinT: Math.sin(angle), strength, carve, plateIdx };
}

/**
 * Fast bilinearly interpolated 2-octave domain warp table covering the expanded super-domain.
 * Cuts warp evaluation cost by ~200x while producing smooth, organic curved plate boundaries
 * and coastlines free of straight polygonal Voronoi artifacts.
 */
interface WarpGrid {
  readonly cols: number;
  readonly rows: number;
  readonly minX: number;
  readonly minY: number;
  readonly invSpanX: number;
  readonly invSpanY: number;
  readonly dx: Float32Array;
  readonly dy: Float32Array;
  readonly crustDx: Float32Array;
  readonly crustDy: Float32Array;
  readonly interior: Float32Array;
}

function buildWarpGrid(R: number, noise: ReturnType<typeof createNoise2D>): WarpGrid {
  const cols = 72;
  const rows = 44;
  const minX = -0.45 * R;
  const maxX = 1.45 * R;
  const minY = -0.45;
  const maxY = 1.45;
  const spanX = maxX - minX;
  const spanY = maxY - minY;
  const total = cols * rows;
  const dx = new Float32Array(total);
  const dy = new Float32Array(total);
  const crustDx = new Float32Array(total);
  const crustDy = new Float32Array(total);
  const interior = new Float32Array(total);

  for (let j = 0; j < rows; j++) {
    const y = minY + (j / (rows - 1)) * spanY;
    for (let i = 0; i < cols; i++) {
      const x = minX + (i / (cols - 1)) * spanX;
      const idx = j * cols + i;
      // Macro tectonic plate boundary curvature (broad sweep + medium bend)
      dx[idx] =
        0.185 * noise.fbm(x * 1.45 + 2.3, y * 1.45 - 4.1, 2) +
        0.055 * noise.fbm(x * 3.4 - 7.2, y * 3.4 + 1.9, 2);
      dy[idx] =
        0.185 * noise.fbm(x * 1.45 - 5.7, y * 1.45 + 3.4, 2) +
        0.055 * noise.fbm(x * 3.4 + 4.8, y * 3.4 - 6.1, 2);
      // Organic continental coastline warp (peninsulas, gulfs, inland bays)
      crustDx[idx] =
        0.14 * noise.fbm(x * 2.2 + 3.7, y * 2.2 - 5.1, 2) +
        0.055 * noise.fbm(x * 4.8 - 2.9, y * 4.8 + 8.3, 2);
      crustDy[idx] =
        0.14 * noise.fbm(x * 2.2 - 6.3, y * 2.2 + 2.9, 2) +
        0.055 * noise.fbm(x * 4.8 + 7.1, y * 4.8 - 3.6, 2);
      interior[idx] = 0.095 * noise.fbm(x * 3.6 + 11.2, y * 3.6 - 8.4, 2);
    }
  }

  return {
    cols,
    rows,
    minX,
    minY,
    invSpanX: (cols - 1) / spanX,
    invSpanY: (rows - 1) / spanY,
    dx,
    dy,
    crustDx,
    crustDy,
    interior,
  };
}

function sampleGrid(arr: Float32Array, g: WarpGrid, x: number, y: number): number {
  const fx = clamp((x - g.minX) * g.invSpanX, 0, g.cols - 1.0001);
  const fy = clamp((y - g.minY) * g.invSpanY, 0, g.rows - 1.0001);
  const x0 = fx | 0;
  const y0 = fy | 0;
  const tx = fx - x0;
  const ty = fy - y0;
  const r0 = y0 * g.cols + x0;
  const r1 = r0 + g.cols;
  const a = arr[r0]! + (arr[r0 + 1]! - arr[r0]!) * tx;
  const b = arr[r1]! + (arr[r1 + 1]! - arr[r1]!) * tx;
  return a + (b - a) * ty;
}

function evalProtoContinent(
  x: number,
  y: number,
  lobes: readonly ProtoLobe[],
  warp: WarpGrid,
  plateIdx: number,
): number {
  const wx = x + sampleGrid(warp.crustDx, warp, x, y);
  const wy = y + sampleGrid(warp.crustDy, warp, x, y);
  let acc = 0;
  let carveAcc = 0;

  for (let i = 0; i < lobes.length; i++) {
    const l = lobes[i]!;
    if (l.plateIdx !== undefined && l.plateIdx !== plateIdx) continue;
    const dx = wx - l.x;
    const dy = wy - l.y;
    const lx = (dx * l.cosT + dy * l.sinT) / l.rx;
    const ly = (-dx * l.sinT + dy * l.cosT) / l.ry;
    const r2 = lx * lx + ly * ly;
    if (r2 < 2.35) {
      const val = l.strength * Math.exp(-r2 * 1.42);
      if (l.carve) {
        if (val > carveAcc) carveAcc = val;
      } else if (val > acc) {
        acc = acc + (val - acc) * 0.86;
      } else {
        acc += val * 0.22;
      }
    }
  }
  const interiorVar = sampleGrid(warp.interior, warp, wx, wy);
  return clamp(acc - carveAcc * 0.92 + interiorVar, 0, 1.35);
}

/**
 * Generates asymmetric, staggered plates and pre-rift proto-continental blocks for each of the
 * five Wilson-cycle regimes. Never uses symmetric 2x2 grids so sutures curve naturally.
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
    subSeedSpread: number = 0.2,
  ): InternalPlate => {
    const id = plates.length + 1;
    const subCount = rng.int(2, 4);
    const seeds: PlateSeed[] = [{ x: cx, y: cy, weight }];
    for (let k = 1; k < subCount; k++) {
      const ang = rng.range(0, Math.PI * 2);
      const rad = rng.range(subSeedSpread * 0.4, subSeedSpread);
      seeds.push({
        x: cx + Math.cos(ang) * rad * R * 0.65,
        y: cy + Math.sin(ang) * rad,
        weight: weight * rng.range(0.84, 1.12),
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
      omega: rng.range(-0.18, 0.18),
      pivotX: cx + rng.range(-0.22, 0.22) * R,
      pivotY: cy + rng.range(-0.22, 0.22),
      driftScale,
      coastSalt: rng.range(1.0, 60.0),
    };
    plates.push(p);
    return p;
  };

  if (template === 'continents' || template === 'continent') {
    // 3 Earth-like mature Wilson-cycle continental configurations:
    //   0 = Atlantic Conjugate Dispersal (distinct western & eastern continents across a wide
    //       sinuous spreading ocean + rifted sub-continent/island + flanking subduction cordilleras)
    //   1 = Americas / Volcanic-Arc Isthmus & Spreading Ocean (broad North continent + tapering
    //       South continent linked or nearly linked by a curved Central-America volcanic-arc
    //       isthmus + western Pacific cordillera + eastern Atlantic ocean & rifted far continent)
    //   2 = Multi-Continent / Indo-Pacific Basin (3-4 distinct asymmetric continents around a broad
    //       central ocean with one interior Himalayan suture + beaded oceanic volcanic island arcs)
    const roll = rng.next();
    const archetype = roll < 0.42 ? 0 : roll < 0.72 ? 1 : 2;

    if (archetype === 0) {
      // Staggered Atlantic dispersal: west major continent + southern/northern offset east continents
      const riftX = rng.range(0.43, 0.56) * R;
      const stagger = rng.range(0.08, 0.16);
      const westMain = addPlate(
        riftX - rng.range(0.24, 0.33) * R,
        rng.range(0.46, 0.62),
        'continental',
        -rng.range(0.68, 0.94),
        rng.range(-0.18, 0.16),
        1.12,
        regime.driftScale * rng.range(1.0, 1.22),
        0.24,
      );
      const westSub = addPlate(
        riftX - rng.range(0.20, 0.30) * R,
        westMain.cy > 0.54 ? rng.range(0.10, 0.22) : rng.range(0.78, 0.90),
        'continental',
        -rng.range(0.58, 0.86),
        westMain.cy > 0.54 ? -rng.range(0.22, 0.42) : rng.range(0.22, 0.42),
        0.92,
        regime.driftScale * rng.range(1.0, 1.2),
        0.16,
      );
      const eastN = addPlate(
        riftX + rng.range(0.26, 0.37) * R,
        rng.range(0.64, 0.82),
        'continental',
        rng.range(0.64, 0.92),
        rng.range(-0.16, 0.14),
        1.14,
        regime.driftScale * rng.range(1.0, 1.22),
        0.22,
      );
      const eastS = addPlate(
        riftX + rng.range(0.24, 0.36) * R,
        rng.range(0.16, 0.34) - stagger * 0.25,
        'continental',
        rng.range(0.58, 0.88),
        rng.range(-0.28, 0.18),
        1.04,
        regime.driftScale * rng.range(0.95, 1.18),
        0.2,
      );

      // Divergent spreading ocean between west & east continents
      divergentPairs.add(pairKey(westMain.id, eastN.id));
      divergentPairs.add(pairKey(westMain.id, eastS.id));
      divergentPairs.add(pairKey(westSub.id, eastN.id));
      divergentPairs.add(pairKey(westSub.id, eastS.id));
      divergentPairs.add(pairKey(westMain.id, westSub.id));
      if (rng.next() < 0.65) {
        divergentPairs.add(pairKey(eastN.id, eastS.id));
      }

      // Flanking oceanic plates subducting along the outer leading continental shelves (Andean cordilleras).
      // Polar oceanic plates move gently outward/parallel so they don't build border noodles.
      addPlate(0.05 * R, rng.range(0.32, 0.68), 'oceanic', rng.range(0.68, 0.94), rng.range(-0.14, 0.14), 1.08, 0, 0.22);
      addPlate(0.95 * R, rng.range(0.32, 0.68), 'oceanic', -rng.range(0.68, 0.94), rng.range(-0.14, 0.14), 1.08, 0, 0.22);
      // Central spreading oceanic floor plate (keeps mid-ocean ridge clean)
      addPlate(riftX, rng.range(0.42, 0.58), 'oceanic', rng.range(-0.12, 0.12), rng.range(-0.12, 0.12), 0.68, 0, 0.14);
      // Polar oceanic plates (calm / gently divergent)
      addPlate(0.5 * R, 1.16, 'oceanic', rng.range(-0.18, 0.18), rng.range(0.08, 0.24), 0.88, 0, 0.22);
      addPlate(0.5 * R, -0.16, 'oceanic', rng.range(-0.18, 0.18), -rng.range(0.08, 0.24), 0.88, 0, 0.22);

      // Conjugate pre-rift proto-continent spanning riftX + inland gulf carves for natural bays
      lobes.push(
        makeLobe(riftX - 0.05 * R, 0.56, 0.34 * R, 0.32, rng.range(-0.45, 0.45), 1.08),
        makeLobe(riftX + 0.06 * R, 0.68, 0.31 * R, 0.27, rng.range(-0.4, 0.4), 1.06),
        makeLobe(riftX + 0.04 * R, 0.26, 0.27 * R, 0.24, rng.range(-0.4, 0.4), 1.02),
        makeLobe(riftX - 0.14 * R, westSub.cy, 0.20 * R, 0.19, rng.range(-0.5, 0.5), 0.96),
        // Carve a natural inland bay / sea on one coast
        makeLobe(riftX - 0.18 * R, 0.52 + rng.range(-0.12, 0.12), 0.11 * R, 0.12, rng.range(0, Math.PI), 0.72, true),
        makeLobe(riftX + 0.22 * R, 0.46 + rng.range(-0.12, 0.12), 0.12 * R, 0.11, rng.range(0, Math.PI), 0.72, true),
      );
    } else if (archetype === 1) {
      // Americas / Volcanic-Arc Isthmus & Spreading Ocean:
      // Broad Northern continent + tapering Southern continent with Caribbean/Gulf basin & sinuous
      // volcanic-arc isthmus + western Pacific subduction cordillera + eastern Atlantic & far continent!
      const amerX = rng.range(0.26, 0.35) * R;
      const northCont = addPlate(
        amerX - rng.range(0.02, 0.07) * R,
        rng.range(0.74, 0.86),
        'continental',
        -rng.range(0.64, 0.88),
        rng.range(-0.12, 0.12),
        1.14,
        regime.driftScale * 0.94,
        0.22,
      );
      const southCont = addPlate(
        amerX + rng.range(0.04, 0.12) * R,
        rng.range(0.15, 0.27),
        'continental',
        -rng.range(0.62, 0.86),
        rng.range(-0.10, 0.14),
        1.08,
        regime.driftScale * 0.94,
        0.2,
      );
      // Caribbean / Cocos oceanic microplate between N & S continents (for curved island arc!)
      const carib = addPlate(
        amerX + rng.range(0.05, 0.13) * R,
        rng.range(0.46, 0.55),
        'oceanic',
        rng.range(0.45, 0.72),
        rng.range(-0.16, 0.16),
        0.64,
        0,
        0.11,
      );
      // Far-side rifted Old-World continent across the eastern spreading ocean
      const farEastN = addPlate(
        rng.range(0.79, 0.94) * R,
        rng.range(0.58, 0.80),
        'continental',
        rng.range(0.64, 0.92),
        rng.range(-0.16, 0.16),
        1.12,
        regime.driftScale * 1.16,
        0.22,
      );
      const farEastS = addPlate(
        rng.range(0.80, 0.95) * R,
        rng.range(0.16, 0.38),
        'continental',
        rng.range(0.58, 0.86),
        rng.range(-0.14, 0.22),
        1.02,
        regime.driftScale * 1.16,
        0.2,
      );

      divergentPairs.add(pairKey(northCont.id, farEastN.id));
      divergentPairs.add(pairKey(northCont.id, farEastS.id));
      divergentPairs.add(pairKey(southCont.id, farEastN.id));
      divergentPairs.add(pairKey(southCont.id, farEastS.id));
      divergentPairs.add(pairKey(carib.id, farEastN.id));
      divergentPairs.add(pairKey(carib.id, farEastS.id));

      // Western Pacific oceanic plate subducting right along the western American shelf (Rockies + Andes!)
      addPlate(0.11 * R, 0.50, 'oceanic', rng.range(0.76, 0.98), rng.range(-0.14, 0.14), 1.18, 0, 0.22);
      // Far eastern & calm polar oceanic plates
      addPlate(1.08 * R, 0.50, 'oceanic', -rng.range(0.58, 0.86), rng.range(-0.15, 0.15), 0.94, 0, 0.2);
      addPlate(0.58 * R, 1.16, 'oceanic', rng.range(-0.14, 0.14), rng.range(0.08, 0.22), 0.86, 0, 0.2);
      addPlate(0.58 * R, -0.16, 'oceanic', rng.range(-0.14, 0.14), -rng.range(0.08, 0.22), 0.86, 0, 0.2);

      // Proto-continents: broad North America, tapering South America, far Eastern continent
      const midRiftX = 0.58 * R;
      lobes.push(
        makeLobe(midRiftX - 0.18 * R, 0.78, 0.30 * R, 0.24, rng.range(-0.25, 0.25), 1.12),
        makeLobe(midRiftX - 0.10 * R, 0.24, 0.22 * R, 0.26, rng.range(-0.3, 0.3), 1.10),
        makeLobe(midRiftX + 0.12 * R, 0.64, 0.30 * R, 0.28, rng.range(-0.35, 0.35), 1.08),
        makeLobe(midRiftX + 0.14 * R, 0.26, 0.23 * R, 0.22, rng.range(-0.35, 0.35), 1.00),
      );
      // Sinuous Central-America volcanic-arc isthmus (65% continuous land bridge, 35% narrow island-dotted strait)
      const bridgeStrength = rng.next() < 0.65 ? 0.96 : 0.72;
      const isthmusCurve = rng.range(-0.04, 0.04) * R;
      lobes.push(
        makeLobe(midRiftX - 0.16 * R + isthmusCurve, 0.56, 0.095 * R, 0.13, 0.45, bridgeStrength),
        makeLobe(midRiftX - 0.12 * R + isthmusCurve * 0.5, 0.44, 0.085 * R, 0.12, -0.4, bridgeStrength * 0.96),
      );
      // Carve Gulf of Mexico / Caribbean basin on the east side of the isthmus
      lobes.push(
        makeLobe(midRiftX - 0.03 * R, 0.54, 0.12 * R, 0.15, 0.1, 0.88, true),
      );
    } else {
      // Multi-Continent / Indo-Pacific Basin:
      // 3-4 distinct asymmetric continents around a broad central/southern ocean, with one interior
      // collision suture and beaded oceanic volcanic island arcs!
      const pNW = addPlate(
        rng.range(0.14, 0.26) * R,
        rng.range(0.68, 0.84),
        'continental',
        -rng.range(0.52, 0.80),
        rng.range(0.12, 0.36),
        1.08,
        regime.driftScale * 1.08,
        0.2,
      );
      const pNE = addPlate(
        rng.range(0.68, 0.84) * R,
        rng.range(0.68, 0.86),
        'continental',
        rng.range(0.32, 0.62),
        -rng.range(0.24, 0.48),
        1.14,
        regime.driftScale * 0.85,
        0.22,
      );
      const pSW = addPlate(
        rng.range(0.14, 0.28) * R,
        rng.range(0.16, 0.32),
        'continental',
        -rng.range(0.55, 0.82),
        -rng.range(0.24, 0.48),
        1.04,
        regime.driftScale * 1.1,
        0.18,
      );
      const pSE = addPlate(
        rng.range(0.70, 0.86) * R,
        rng.range(0.16, 0.30),
        'continental',
        rng.range(0.45, 0.72),
        rng.range(0.22, 0.48),
        0.96,
        regime.driftScale * 1.1,
        0.18,
      );

      // Broad central oceanic basin plate (Indian/Pacific ocean)
      const pMidOcean = addPlate(
        rng.range(0.43, 0.56) * R,
        rng.range(0.40, 0.58),
        'oceanic',
        rng.range(-0.22, 0.22),
        rng.range(0.48, 0.76),
        1.04,
        0,
        0.2,
      );
      // Flanking oceanic plates
      addPlate(1.06 * R, rng.range(0.38, 0.62), 'oceanic', -rng.range(0.62, 0.88), rng.range(-0.15, 0.15), 0.94, 0, 0.2);
      addPlate(-0.06 * R, rng.range(0.38, 0.62), 'oceanic', rng.range(0.62, 0.88), rng.range(-0.15, 0.15), 0.94, 0, 0.2);
      addPlate(0.50 * R, -0.16, 'oceanic', rng.range(-0.15, 0.15), -rng.range(0.08, 0.22), 0.88, 0, 0.2);
      addPlate(0.50 * R, 1.16, 'oceanic', rng.range(-0.15, 0.15), rng.range(0.08, 0.22), 0.88, 0, 0.2);

      divergentPairs.add(pairKey(pNW.id, pSW.id));
      divergentPairs.add(pairKey(pNW.id, pNE.id));
      divergentPairs.add(pairKey(pSW.id, pSE.id));
      divergentPairs.add(pairKey(pSW.id, pMidOcean.id));
      divergentPairs.add(pairKey(pNW.id, pMidOcean.id));
      divergentPairs.add(pairKey(pSE.id, pNE.id));

      lobes.push(
        makeLobe(0.32 * R, 0.68, 0.23 * R, 0.23, rng.range(-0.5, 0.5), 1.06),
        makeLobe(0.72 * R, 0.74, 0.30 * R, 0.25, rng.range(-0.4, 0.4), 1.10),
        makeLobe(0.28 * R, 0.28, 0.23 * R, 0.22, rng.range(-0.5, 0.5), 1.04),
        makeLobe(0.74 * R, 0.26, 0.21 * R, 0.20, rng.range(-0.5, 0.5), 1.00),
      );
    }
  } else if (template === 'pangea') {
    // Supercontinent assembly: TWO primary asymmetric plates (Laurasia N + Gondwana S) + one
    // smaller western accreted terrane meeting along ONE sweeping curved diagonal suture (NO '+' cross!),
    // with an eastern Tethys gulf and outer Panthalassa oceanic plates!
    const cx = 0.48 * R;
    const cy = 0.50;
    const tilt = rng.range(-0.22, 0.22);
    addPlate(
      cx - 0.06 * R,
      cy + 0.22 + tilt * 0.2,
      'continental',
      rng.range(-0.15, 0.22),
      -rng.range(0.45, 0.65),
      1.12,
      regime.driftScale,
      0.24,
    );
    addPlate(
      cx + 0.05 * R,
      cy - 0.22 - tilt * 0.2,
      'continental',
      rng.range(-0.22, 0.15),
      rng.range(0.45, 0.65),
      1.10,
      regime.driftScale,
      0.24,
    );
    // Outer Panthalassa oceanic plates + eastern Tethys embayment
    addPlate(0.92 * R, 0.50 + rng.range(-0.08, 0.08), 'oceanic', -rng.range(0.45, 0.68), rng.range(-0.14, 0.14), 0.94, 0, 0.2);
    addPlate(0.04 * R, 0.50 + rng.range(-0.1, 0.1), 'oceanic', rng.range(0.55, 0.80), rng.range(-0.16, 0.16), 0.96, 0, 0.22);
    addPlate(0.50 * R, 1.18, 'oceanic', rng.range(-0.15, 0.15), rng.range(0.05, 0.18), 0.92, 0, 0.22);
    addPlate(0.50 * R, -0.18, 'oceanic', rng.range(-0.15, 0.15), -rng.range(0.05, 0.18), 0.92, 0, 0.22);

    lobes.push(
      makeLobe(cx - 0.05 * R, cy + 0.15, 0.34 * R, 0.27, rng.range(-0.35, 0.35), 1.14),
      makeLobe(cx - 0.06 * R, cy - 0.15, 0.32 * R, 0.27, rng.range(-0.35, 0.35), 1.12),
      makeLobe(cx + 0.15 * R, cy + 0.22, 0.24 * R, 0.20, rng.range(-0.4, 0.4), 1.04),
      makeLobe(cx + 0.12 * R, cy - 0.22, 0.23 * R, 0.20, rng.range(-0.4, 0.4), 1.02),
      // Classic eastern Tethys gulf carving a C-shaped Pangea!
      makeLobe(cx + 0.22 * R, cy + rng.range(-0.06, 0.06), 0.16 * R, 0.14, rng.range(-0.2, 0.2), 0.92, true),
    );
  } else if (template === 'old-world') {
    // Eurasia + Afro-Arabia hemisphere:
    // Broad northern Eurasian plate + southern Afro-Arabian plate separated on the west by a
    // Mediterranean/Tethys inland sea opening to the western Atlantic ocean, colliding along ONE
    // sweeping curved interior Alpine–Himalayan arc (leaving eastern coastal plains low so trade
    // winds bring healthy moisture inland — NO eastern mountain wall & NO '+' cross!).
    const pEurasia = addPlate(
      0.66 * R,
      0.80,
      'continental',
      rng.range(-0.12, 0.16),
      -rng.range(0.42, 0.62),
      1.22,
      regime.driftScale * 0.65,
      0.26,
    );
    const pAfrica = addPlate(
      0.68 * R,
      0.16,
      'continental',
      rng.range(-0.14, 0.14),
      rng.range(0.48, 0.68),
      1.16,
      regime.driftScale * 0.72,
      0.24,
    );
    // Trapped western Mediterranean / Tethys oceanic microplate
    const pTethys = addPlate(
      0.42 * R,
      0.48 + rng.range(-0.05, 0.05),
      'oceanic',
      -rng.range(0.28, 0.45),
      rng.range(0.18, 0.35),
      0.74,
      0,
      0.14,
    );
    // Broad western Atlantic oceanic plates (diverging from Europe/Africa -> passive western coasts)
    const pWestN = addPlate(0.06 * R, 0.72, 'oceanic', -rng.range(0.55, 0.80), rng.range(-0.14, 0.14), 1.04, 0, 0.2);
    const pWestS = addPlate(0.08 * R, 0.24, 'oceanic', -rng.range(0.55, 0.80), rng.range(-0.14, 0.14), 1.04, 0, 0.2);
    // Calm southern & far-eastern oceanic plates (gentle passive eastern plains)
    addPlate(1.24 * R, 0.50, 'oceanic', rng.range(0.10, 0.25), rng.range(-0.10, 0.10), 0.90, 0, 0.2);
    addPlate(0.55 * R, -0.22, 'oceanic', rng.range(-0.15, 0.15), -rng.range(0.08, 0.20), 0.86, 0, 0.2);

    divergentPairs.add(pairKey(pEurasia.id, pWestN.id));
    divergentPairs.add(pairKey(pAfrica.id, pWestS.id));
    void pTethys;

    lobes.push(
      // Northern Eurasia reaching east & north
      makeLobe(0.76 * R, 0.80, 0.48 * R, 0.30, rng.range(-0.18, 0.18), 1.16),
      makeLobe(0.42 * R, 0.76, 0.24 * R, 0.20, rng.range(-0.3, 0.3), 1.02),
      // Eastern landmass & lowlands connecting north & south behind the Mediterranean
      makeLobe(0.88 * R, 0.46, 0.30 * R, 0.32, rng.range(-0.2, 0.2), 1.12),
      // Southern Afro-Arabia reaching south
      makeLobe(0.66 * R, 0.18, 0.42 * R, 0.26, rng.range(-0.2, 0.2), 1.10),
      // Carve a genuine Mediterranean inland sea bay opening toward the west!
      makeLobe(0.44 * R, 0.48 + rng.range(-0.04, 0.04), 0.21 * R, 0.13, rng.range(-0.18, 0.18), 0.96, true),
    );
  } else if (template === 'shattered') {
    // Advanced breakup: 6-7 clearly separated continental fragments/subcontinents with wide rifted
    // straits between them AND active outer subduction margins giving real coastal mountains!
    const fragCount = rng.int(6, 7);
    const cols = 3;
    const rows = Math.ceil(fragCount / cols);
    const contPlates: InternalPlate[] = [];
    for (let i = 0; i < fragCount; i++) {
      const gx = i % cols;
      const gy = Math.floor(i / cols);
      const px = ((gx + 0.5 + rng.range(-0.18, 0.18)) / cols) * R * 0.78 + 0.11 * R;
      const py = ((gy + 0.5 + rng.range(-0.18, 0.18)) / rows) * 0.74 + 0.13;
      const dx = px - 0.5 * R;
      const dy = py - 0.5;
      const len = Math.hypot(dx, dy) || 1;
      const vx = (dx / len) * rng.range(0.62, 0.92) + rng.range(-0.18, 0.18);
      const vy = (dy / len) * rng.range(0.62, 0.92) + rng.range(-0.18, 0.18);
      const p = addPlate(px, py, 'continental', vx, vy, rng.range(0.84, 1.02), regime.driftScale, 0.10);
      contPlates.push(p);
      // Restrict each fragment's proto-lobe to its own plate so fragments stay crisply separated!
      lobes.push(
        makeLobe(
          px - vx * regime.driftScale * 0.68,
          py - vy * regime.driftScale * 0.68,
          rng.range(0.145, 0.185) * R,
          rng.range(0.145, 0.185),
          rng.range(0, Math.PI),
          rng.range(1.10, 1.22),
          false,
          plates.length - 1,
        ),
      );
    }
    for (let i = 0; i < contPlates.length; i++) {
      for (let j = i + 1; j < contPlates.length; j++) {
        divergentPairs.add(pairKey(contPlates[i]!.id, contPlates[j]!.id));
      }
    }
    // Surrounding oceanic plates converging inward against the radially-drifting outer fragments ->
    // real Andean coastal mountains on the outer rims of shattered subcontinents!
    addPlate(0.00 * R, 0.50, 'oceanic', 0.82, rng.range(-0.16, 0.16), 1.06, 0, 0.18);
    addPlate(1.00 * R, 0.50, 'oceanic', -0.82, rng.range(-0.16, 0.16), 1.06, 0, 0.18);
    addPlate(0.50 * R, 1.00, 'oceanic', rng.range(-0.16, 0.16), -0.78, 1.04, 0, 0.18);
    addPlate(0.50 * R, 0.00, 'oceanic', rng.range(-0.16, 0.16), 0.78, 1.04, 0, 0.18);
    addPlate(0.50 * R + rng.range(-0.08, 0.08) * R, 0.50 + rng.range(-0.08, 0.08), 'oceanic', rng.range(-0.2, 0.2), rng.range(-0.2, 0.2), 0.74, 0, 0.09);
  } else {
    // fractious: active tectonic mosaic (SE Asia / Mediterranean / Aegean style):
    // 5-6 staggered continental blocks (some colliding, some rifting into narrow seas) +
    // 5-6 oceanic plates with beaded volcanic island arcs — NO checkerboard noodle walls!
    const contSpecs: Array<[number, number]> = [
      [0.14, 0.78],
      [0.54, 0.84],
      [0.92, 0.70],
      [0.18, 0.22],
      [0.58, 0.18],
      [0.92, 0.24],
    ];
    const contPlates: InternalPlate[] = [];
    for (const [bx, by] of contSpecs) {
      const px = (bx + rng.range(-0.08, 0.08)) * R;
      const py = by + rng.range(-0.08, 0.08);
      const ang = rng.range(0, Math.PI * 2);
      const spd = rng.range(0.45, 0.82);
      const p = addPlate(px, py, 'continental', Math.cos(ang) * spd, Math.sin(ang) * spd, rng.range(0.92, 1.12), regime.driftScale, 0.16);
      contPlates.push(p);
      lobes.push(
        makeLobe(
          px - p.vx * regime.driftScale * 0.55,
          py - p.vy * regime.driftScale * 0.55,
          rng.range(0.18, 0.25) * R,
          rng.range(0.17, 0.24),
          rng.range(0, Math.PI),
          rng.range(0.98, 1.14),
        ),
      );
    }
    // Diverge roughly half the adjacent pairs so fractious has genuine narrow seas & gulfs alongside collisions
    for (let i = 0; i < contPlates.length; i++) {
      for (let j = i + 1; j < contPlates.length; j++) {
        if ((i + j) % 2 === 1) divergentPairs.add(pairKey(contPlates[i]!.id, contPlates[j]!.id));
      }
    }
    // Interior & flanking oceanic basins
    addPlate(0.36 * R, 0.50 + rng.range(-0.08, 0.08), 'oceanic', rng.range(-0.45, 0.45), rng.range(-0.45, 0.45), 0.82, 0, 0.14);
    addPlate(0.74 * R, 0.48 + rng.range(-0.08, 0.08), 'oceanic', rng.range(-0.45, 0.45), rng.range(-0.45, 0.45), 0.80, 0, 0.14);
    addPlate(-0.08 * R, 0.50, 'oceanic', rng.range(0.55, 0.82), rng.range(-0.2, 0.2), 0.90, 0, 0.18);
    addPlate(1.08 * R, 0.50, 'oceanic', -rng.range(0.55, 0.82), rng.range(-0.2, 0.2), 0.90, 0, 0.18);
    addPlate(0.50 * R, 1.16, 'oceanic', rng.range(-0.2, 0.2), rng.range(0.05, 0.2), 0.84, 0, 0.18);
    addPlate(0.50 * R, -0.16, 'oceanic', rng.range(-0.2, 0.2), -rng.range(0.05, 0.2), 0.84, 0, 0.18);
  }

  // Mantle hotspots (1-3 stationary plumes whose trails align with overriding plate drift)
  const hsCount = rng.int(1, 3);
  for (let i = 0; i < hsCount; i++) {
    hotspots.push({
      x: rng.range(0.14, 0.86) * R,
      y: rng.range(0.14, 0.86),
      strength: rng.range(0.75, 1.12),
      trailLen: rng.range(0.16, 0.30),
      plateIdx: 0,
    });
  }

  return { plates, lobes, hotspots, flipX, flipY, divergentPairs };
}

/**
 * Evaluates warped distance from `(x, y)` to every plate using the precomputed `WarpGrid`.
 */
function evalPlatePartition(
  x: number,
  y: number,
  plates: readonly InternalPlate[],
  warp: WarpGrid,
): { bestIdx: number; bestDist: number; secondDist: number; wx: number; wy: number } {
  const wx = x + sampleGrid(warp.dx, warp, x, y);
  const wy = y + sampleGrid(warp.dy, warp, x, y);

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
  return { bestIdx, bestDist, secondDist, wx, wy };
}

function evalSinglePlateDistWarped(wx: number, wy: number, plate: InternalPlate): number {
  const seeds = plate.seeds;
  let pDist = Infinity;
  for (let s = 0; s < seeds.length; s++) {
    const sd = seeds[s]!;
    const d = Math.hypot(wx - sd.x, wy - sd.y) / sd.weight;
    if (d < pDist) pDist = d;
  }
  return pDist;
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
  edgeSegs: readonly BoundaryEdgeSeg[],
): TectonicBoundary[] {
  if (edgeSegs.length === 0) return [];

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
          if (!nextList || nextList.length > 2) break;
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

  return out;
}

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

  const warp = buildWarpGrid(R, noise);
  const { plates, lobes, hotspots, flipX, flipY, divergentPairs } = buildRegimePlatesAndCrust(
    tpl,
    R,
    rng,
  );
  const pairKey = (a: number, b: number) => (a < b ? a * 64 + b : b * 64 + a);

  // Canonical sheet coordinates in [0, R] x [0, 1]
  const cellX = new Float32Array(n);
  const cellY = new Float32Array(n);
  for (let c = 0; c < n; c++) {
    const u = flipX ? 1 - gen.rawNx[c]! : gen.rawNx[c]!;
    const v = flipY ? 1 - gen.rawNy[c]! : gen.rawNy[c]!;
    cellX[c] = u * R;
    cellY[c] = v;
  }

  for (const hs of hotspots) {
    hs.plateIdx = evalPlatePartition(hs.x, hs.y, plates, warp).bestIdx;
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

  const coastCutoff = tpl === 'shattered' ? 0.38 : tpl === 'pangea' ? 0.28 : 0.38;
  const shelfBand = 0.082;

  for (let c = 0; c < n; c++) {
    const x = cellX[c]!;
    const y = cellY[c]!;

    const basePart = evalPlatePartition(x, y, plates, warp);
    // Shared multi-scale organic coastal irregularity (computed once per cell for speed!)
    const coastMicro =
      0.055 * detailNoise.fbm(x * 4.5 + 1.7, y * 4.5 - 3.3, 2) +
      0.028 * detailNoise.fbm(x * 9.2 - 5.1, y * 9.2 + 4.4, 2);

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

      const retroPart = evalPlatePartition(rx, ry, plates, warp);
      const signedMargin =
        retroPart.bestIdx === pIdx
          ? retroPart.secondDist - retroPart.bestDist
          : retroPart.bestDist - evalSinglePlateDistWarped(retroPart.wx, retroPart.wy, plate);

      // Independent secondary coastal erosion so conjugate margins fit suggestively, never identically
      const plateErode =
        0.026 * detailNoise.noise2D(x * 5.4 + plate.coastSalt, y * 5.4 - plate.coastSalt * 0.7) +
        coastMicro * 0.35;
      const riftedMask = smoothstep(-shelfBand, 0.048, signedMargin + plateErode);
      if (riftedMask <= 0.02) continue;

      const rawCrust = evalProtoContinent(rx, ry, lobes, warp, pIdx);
      const crustWithDetail = rawCrust + coastMicro * 1.15;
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
      crustTypeArr[c] = bestSlab >= 0.56 ? 2 : 1;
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
      const vn = dvx * nx + dvy * ny;
      const vt = Math.abs(dvx * ny - dvy * nx);

      const cU = crustTypeArr[u]!;
      const cV = crustTypeArr[v]!;
      const bothCont = cU >= 1 && cV >= 1;
      const plateContU = plateU.crustKind === 'continental';
      const plateContV = plateV.crustKind === 'continental';

      let kind: TectonicBoundaryKind;
      let intensity: number;
      let overridingPlateId: number | null = null;

      const isPrimaryRiftPair = divergentPairs.has(pairKey(pU, pV));

      if (vn > 0.16 && vn >= vt * 0.58) {
        intensity = clamp(vn / 1.35, 0.2, 1.0);
        if (bothCont) {
          kind = 'convergent-collision';
          collisionSeeds.push(u, v);
          collisionInten.push(intensity, intensity);
        } else {
          kind = 'convergent-subduction';
          if (plateContU !== plateContV) {
            // Oceanic plate subducts beneath continental plate (Wadati-Benioff slab melts inland
            // even when the trench lies 80-150 km offshore on the overriding plate's shelf!).
            const ovCell = plateContU ? u : v;
            const subCell = plateContU ? v : u;
            overridingPlateId = plateIdArr[ovCell]!;
            subOverrideContSeeds.push(ovCell);
            subOverrideContInten.push(intensity);
            subOceanSeeds.push(subCell);
            subOceanInten.push(intensity);
          } else if (plateContU && plateContV) {
            // Converging continental plates meeting across a narrow shelf/sea -> collision / cordillera
            collisionSeeds.push(u, v);
            collisionInten.push(intensity, intensity);
          } else {
            // True ocean-ocean subduction -> beaded volcanic island arc
            const uOverrides = (pU + pV) % 2 === 0 ? pU > pV : pU < pV;
            const ovCell = uOverrides ? u : v;
            const subCell = uOverrides ? v : u;
            overridingPlateId = plateIdArr[ovCell]!;
            subOverrideOceanSeeds.push(ovCell);
            subOverrideOceanInten.push(intensity);
            subOceanSeeds.push(subCell);
            subOceanInten.push(intensity);
          }
        }
      } else if (vn < -0.15 && -vn >= vt * 0.52) {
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
        if (isPrimaryRiftPair && vn < 0.08) {
          riftClearSeeds.push(u, v);
          riftClearInten.push(Math.max(0.5, intensity), Math.max(0.5, intensity));
        }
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

  // 3. Geodesic propagation restricted to relevant crustal domains (faster & sharper!)
  const subOceanField = propagateBoundaryField(mesh, cellX, cellY, subOceanSeeds, subOceanInten, 0.11, oceanicMask);
  // Note: subContField propagates across the overriding continental plate including its coastal shelf
  // so offshore trenches still raise an inland Andean/Rocky Mountain cordillera!
  const subContPlateMask = new Uint8Array(n);
  for (let c = 0; c < n; c++) {
    if (plates[plateIdArr[c]! - 1]!.crustKind === 'continental') subContPlateMask[c] = 1;
  }
  const subContField = propagateBoundaryField(mesh, cellX, cellY, subOverrideContSeeds, subOverrideContInten, 0.32, subContPlateMask);
  const subArcField = propagateBoundaryField(mesh, cellX, cellY, subOverrideOceanSeeds, subOverrideOceanInten, 0.14, oceanicMask);
  const collisionField = propagateBoundaryField(mesh, cellX, cellY, collisionSeeds, collisionInten, 0.28, subContPlateMask);
  const ridgeField = propagateBoundaryField(mesh, cellX, cellY, ridgeSeeds, ridgeInten, 0.26, oceanicMask);
  const riftField = propagateBoundaryField(mesh, cellX, cellY, riftSeeds, riftInten, 0.13, contMask);
  const transformField = propagateBoundaryField(mesh, cellX, cellY, transformSeeds, transformInten, 0.08);
  const riftClearField = propagateBoundaryField(
    mesh,
    cellX,
    cellY,
    riftClearSeeds,
    riftClearInten,
    regime.riftClearance * 1.35,
  );

  // 4. Synthesize FMG heightmap `gen.h` (0..100, sea level = 20) & per-cell `seismicHazard` (0..255)
  const seismicArr = cells.seismicHazard;
  const volcanoCandidateScore = new Float32Array(n);
  const volcanoCandidateSetting = new Uint8Array(n);

  const orog = regime.orogenyScale;
  const arcScale = regime.islandArcScale;

  for (let c = 0; c < n; c++) {
    const x = cellX[c]!;
    const y = cellY[c]!;
    const slab = slabStrengthArr[c]!;
    const craton = cratonThickArr[c]!;
    const overlap = collisionOverlapArr[c]!;
    const crust = crustTypeArr[c]!;

    const fbmLow = noise.fbm(x * 3.1 + 7.4, y * 3.1 - 3.9, 3);
    const fbmMed = detailNoise.fbm(x * 7.4 - 2.1, y * 7.4 + 5.7, 2);
    const ridgeN = detailNoise.ridge(x * 8.2 + 1.5, y * 8.2 - 6.2, 3);
    // Along-strike massif envelope: creates distinct mountain massifs separated by realistic passes/saddles
    const massifEnv = smoothstep(-0.52, 0.42, noise.fbm(x * 3.4 + 13.7, y * 3.4 - 9.2, 2));
    // High-contrast beading noise for volcanic island arcs (discrete islands, never continuous noodles!)
    const arcBead = detailNoise.fbm(x * 11.5 - 4.2, y * 11.5 + 8.6, 2) * 0.5 + 0.5;

    // Base elevation from crustal type
    let h: number;
    if (slab >= 0.42) {
      // Continental crust: broad river lowlands + natural shield uplands (Appalachians / Urals / Brazilian Highlands)
      const shieldHills = Math.max(0, fbmLow + 0.18) * 12.5 * (0.48 + 0.52 * craton);
      const ancientBelt =
        craton > 0.42 ? Math.pow(Math.max(0, ridgeN - 0.52) / 0.48, 1.55) * 21.0 * craton * (0.45 + 0.55 * massifEnv) : 0;
      h = 21.8 + craton * 8.8 + shieldHills + ancientBelt + fbmMed * 3.8;
    } else if (slab > 0.12) {
      // Passive continental shelf & coastal slope
      const tShelf = smoothstep(0.12, 0.42, slab);
      h = 11.5 + tShelf * 11.0 + fbmMed * 1.8;
    } else {
      // Oceanic lithosphere: abyssal plain (~h=4.0 -> -3,000m)
      h = 4.0 + fbmLow * 1.8 + fbmMed * 0.8;
    }

    let seis = 0;
    let volcScore = 0;
    let volcSetting = 0;

    // Mid-ocean ridge bathymetry: centered ridge crest deepening thermally away
    const dRidge = ridgeField.dist[c]!;
    if (crust === 0 && dRidge < 0.25) {
      const iRidge = ridgeField.intensity[c]!;
      const thermal = Math.exp(-dRidge / 0.105);
      const axialNotch = dRidge < 0.015 ? -1.6 * (1 - dRidge / 0.015) : 0;
      h += (6.8 * thermal + axialNotch) * (0.65 + 0.35 * iRidge);
      seis = Math.max(seis, (66 + 40 * iRidge) * Math.exp(-dRidge / 0.032));
    }

    // Divergent-only spreading clearance: guarantees conjugate continents stay separated by real ocean
    const dClear = riftClearField.dist[c]!;
    if (regime.riftClearance > 0.02 && dClear < regime.riftClearance) {
      const tClear = smoothstep(regime.riftClearance, regime.riftClearance * 0.22, dClear);
      const clearFloor = tpl === 'shattered' ? 2.5 : 8.5;
      h = h * (1 - tClear) + Math.min(h, clearFloor) * tClear;
      if (tClear > 0.55) crustTypeArr[c] = 0;
    }

    // Offshore subduction trench (offset slightly offshore so it doesn't cliff right at the beach!)
    const dSubOcean = subOceanField.dist[c]!;
    if (crust === 0 && dSubOcean < 0.095) {
      const iSub = subOceanField.intensity[c]!;
      const trench = Math.exp(-Math.pow((dSubOcean - 0.026) / 0.024, 2));
      h -= 3.6 * trench * iSub;
      seis = Math.max(seis, (182 + 70 * iSub) * Math.exp(-dSubOcean / 0.042));
    }

    // Andean/Rocky-style coastal subduction cordillera (crisp alpine spine + foothills, leaving broad interior lowlands!)
    const dSubCont = subContField.dist[c]!;
    if (dSubCont < 0.29 && slab > 0.28) {
      const iSub = Math.max(0.54, subContField.intensity[c]!);
      const band = Math.exp(-Math.pow((dSubCont - 0.082) / 0.072, 2));
      const piedmont = Math.exp(-dSubCont / 0.12);
      const massifFactor = (0.45 + 0.55 * massifEnv) * (0.52 + 0.78 * ridgeN);
      const alpineCrest = Math.pow(ridgeN, 2.4) * 14.0 * band;
      h += (49.0 * band * massifFactor + alpineCrest + 8.5 * piedmont * (0.5 + 0.5 * massifEnv)) * iSub * orog;
      seis = Math.max(seis, (175 + 78 * iSub) * Math.exp(-dSubCont / 0.085));

      const arcBand = Math.exp(-Math.pow((dSubCont - 0.082) / 0.045, 2));
      const vSub = arcBand * iSub * (0.45 + 0.55 * ridgeN);
      if (vSub > volcScore) {
        volcScore = vSub;
        volcSetting = 1;
      }
    }

    // Beaded oceanic volcanic island arc (Japan / Aleutians / Lesser Antilles):
    // Mostly a submerged shallow volcanic ridge with discrete emergent volcanic island chains!
    const dArc = subArcField.dist[c]!;
    if (crust === 0 && dArc < 0.13) {
      const iArc = Math.max(0.40, subArcField.intensity[c]!);
      const arcBand = Math.exp(-Math.pow((dArc - 0.044) / 0.019, 2));
      const submergedRidge = 10.5 * arcBand * iArc;
      const islandCone = smoothstep(0.52, 0.82, arcBead * 0.68 + ridgeN * 0.36);
      const emergentPeak = 23.0 * islandCone * arcBand * iArc * arcScale;
      h += submergedRidge + emergentPeak;
      seis = Math.max(seis, (158 + 72 * iArc) * Math.exp(-dArc / 0.048));

      const vArc = arcBand * iArc * islandCone;
      if (vArc > volcScore) {
        volcScore = vArc;
        volcSetting = 2;
      }
    }

    // Himalayan-style continent-continent collision belt + foothills/plateaus (modulated massifs, NO uniform white walls!)
    const dColl = collisionField.dist[c]!;
    if ((dColl < 0.24 && slab > 0.28) || overlap > 0.05) {
      const iColl = Math.max(0.48, Math.max(collisionField.intensity[c]!, overlap * 0.9));
      const corePeak = Math.exp(-dColl / 0.056);
      const plateau = Math.exp(-dColl / 0.12);
      const massifFactor = (0.38 + 0.62 * massifEnv) * (0.54 + 0.68 * ridgeN);
      h += (44.0 * corePeak * massifFactor + 8.5 * plateau * (0.5 + 0.5 * massifEnv) + overlap * 10.0) * iColl * orog;
      seis = Math.max(seis, (150 + 82 * iColl) * Math.exp(-dColl / 0.085));
    }

    // Continental rift valley + uplifted shoulders
    const dRift = riftField.dist[c]!;
    if (dRift < 0.12 && slab > 0.26) {
      const iRift = riftField.intensity[c]!;
      const valley = Math.exp(-dRift / 0.02);
      const shoulder = Math.exp(-Math.pow((dRift - 0.046) / 0.025, 2));
      h += (-13.0 * valley + 10.0 * shoulder * (0.5 + 0.5 * massifEnv)) * iRift;
      seis = Math.max(seis, (108 + 52 * iRift) * Math.exp(-dRift / 0.045));

      const vRift = (0.72 * valley + 0.48 * shoulder) * iRift;
      if (vRift > volcScore) {
        volcScore = vRift;
        volcSetting = 3;
      }
    }

    // Transform fault scarp & linear seismic zone
    const dTrans = transformField.dist[c]!;
    if (dTrans < 0.075) {
      const iTrans = transformField.intensity[c]!;
      const scarp = Math.exp(-dTrans / 0.020);
      h += (fbmMed > 0 ? 4.5 : -3.8) * scarp * iTrans;
      seis = Math.max(seis, (140 + 70 * iTrans) * Math.exp(-dTrans / 0.034));
    }

    // Mantle hotspot chains (age-progressed volcanic islands / continental calderas)
    for (let hi = 0; hi < hotspots.length; hi++) {
      const hs = hotspots[hi]!;
      const plate = plates[hs.plateIdx]!;
      const [pvx, pvy] = plateVelocityAt(plate, hs.x, hs.y);
      const pLen = Math.hypot(pvx, pvy) || 1;
      const dirX = pvx / pLen;
      const dirY = pvy / pLen;
      const dx = x - hs.x;
      const dy = y - hs.y;
      const along = dx * dirX + dy * dirY;
      const across = Math.abs(-dx * dirY + dy * dirX);
      if (along >= -0.045 && along <= hs.trailLen && across < 0.065) {
        const age = clamp(along / hs.trailLen, 0, 1);
        const pulse = 0.52 + 0.48 * Math.cos(along * 74.0 + hi * 2.1);
        const swell = Math.exp(-(across * across) / 0.00055) * (1 - age * 0.72) * pulse;
        const headBonus = Math.exp(-(dx * dx + dy * dy) / 0.00085);
        const boost = (17.5 * swell + 21.5 * headBonus) * hs.strength;
        h += boost;
        if (headBonus > 0.35 || (swell > 0.45 && age < 0.55)) {
          const vHs = Math.max(headBonus, swell * 0.85) * hs.strength;
          if (vHs > volcScore) {
            volcScore = vHs;
            volcSetting = 4;
          }
        }
        seis = Math.max(seis, 70 * headBonus * hs.strength);
      }
    }

    gen.h[c] = clamp(h, 0, 96);
    const seisNoise = 0.88 + 0.24 * detailNoise.noise2D(x * 9.0 + 3.1, y * 9.0 - 2.7);
    seismicArr[c] = Math.round(clamp(seis * seisNoise, 0, 255));
    volcanoCandidateScore[c] = volcScore;
    volcanoCandidateSetting[c] = volcSetting;
  }

  // 5. Fine organic coastal detail, gentle smoothing, nearshore continental shelf, and sea-ringed falloff
  gen.applyCoastalDetail(7.8);
  gen.smooth(2.4);
  if (regime.seaRinged) {
    gen.mask(tpl === 'pangea' ? 1.55 : 1.25);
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
  state.tectonicBoundaries = extractTectonicBoundaries(mesh, boundaryEdgeSegs);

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
    const sc = scores[c]!;
    if (sc < 0.22) continue;
    if (h[c]! < 21.5) continue;

    let isPeak = true;
    const s = mesh.cellNeighborOffsets[c]!;
    const e = mesh.cellNeighborOffsets[c + 1]!;
    for (let i = s; i < e; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      if (scores[nb]! > sc + 0.04) {
        isPeak = false;
        break;
      }
    }
    if (isPeak) {
      candidates.push(c);
      inCand[c] = 1;
    }
  }

  if (candidates.length < targetRange[0]) {
    for (let c = 0; c < n; c++) {
      if (inCand[c] || mesh.cellBoundaryFlags[c] === 1) continue;
      if (h[c]! >= 23 && scores[c]! >= 0.08) {
        candidates.push(c);
        inCand[c] = 1;
      }
    }
  }

  if (candidates.length < targetRange[0]) {
    for (let c = 0; c < n; c++) {
      if (inCand[c] || mesh.cellBoundaryFlags[c] === 1) continue;
      if (h[c]! >= 40) {
        candidates.push(c);
        inCand[c] = 1;
      }
    }
  }

  candidates.sort((a, b) => scores[b]! + h[b]! * 0.006 - (scores[a]! + h[a]! * 0.006));

  const targetCount = rng.int(targetRange[0], targetRange[1]);
  const chosen: number[] = [];
  const usedNames = new Set<string>();
  const volcanoes: Volcano[] = [];

  for (const minDist of [0.115, 0.072, 0.042]) {
    if (chosen.length >= targetCount) break;
    const minDistSq = minDist * minDist;
    for (let i = 0; i < candidates.length && chosen.length < targetCount; i++) {
      const c = candidates[i]!;
      if (chosen.includes(c)) continue;
      const cx = cellX[c]!;
      const cy = cellY[c]!;
      let tooClose = false;
      for (let j = 0; j < chosen.length; j++) {
        const o = chosen[j]!;
        const dx = cx - cellX[o]!;
        const dy = cy - cellY[o]!;
        if (dx * dx + dy * dy < minDistSq) {
          tooClose = true;
          break;
        }
      }
      if (tooClose) continue;
      chosen.push(c);
    }
  }

  for (let i = 0; i < chosen.length; i++) {
    const c = chosen[i]!;
    const sc = scores[c]!;
    const settingCode = settings[c]!;
    const tectonicSetting: VolcanoTectonicSetting = SETTING_MAP[settingCode] ?? 'subduction-arc';
    const isOceanic = crustTypeArr[c] === 0;

    let kind: VolcanoKind;
    if (tectonicSetting === 'rift') {
      kind = rng.next() < 0.72 ? 'rift-fissure' : 'caldera';
    } else if (tectonicSetting === 'hotspot') {
      kind = isOceanic ? 'shield' : rng.next() < 0.65 ? 'caldera' : 'shield';
    } else if (tectonicSetting === 'island-arc') {
      kind = rng.next() < 0.78 ? 'stratovolcano' : 'caldera';
    } else {
      kind = rng.next() < 0.82 ? 'stratovolcano' : 'caldera';
    }

    const activeProb = sc > 0.5 ? 0.72 : sc > 0.3 ? 0.5 : 0.3;
    const activity: VolcanoActivity = rng.next() < activeProb ? 'active' : 'dormant';
    const name = generateVolcanoName(rng, kind, usedNames);

    volcanoes.push({
      id: i + 1,
      name,
      cellId: c,
      lon: mesh.cellLon[c]!,
      lat: mesh.cellLat[c]!,
      kind,
      activity,
      tectonicSetting,
      elevationMeters: Math.max(400, Math.round(h[c]! * 45)),
      plateId: plateIdArr[c]!,
    });
  }

  return volcanoes;
}

/**
 * Finalizes volcano elevations & guarantees every placed volcano sits on dry land above sea level
 * after `calibrateSeaContour`, `cleanUpCoastline`, and `fmgHeightToMeters` have completed.
 * Also applies a realistic nearshore continental/insular shelf floor to sea cells directly
 * adjacent to land so deep abyssal trenches sit offshore rather than at the beach edge.
 */
export function finalizeTectonicVolcanoes(state: WorldState): void {
  const { mesh, cells } = state;

  // 1. Gently eliminate 1-cell-wide isolated coastal land spikes surrounded by >=5 sea cells
  //    (prevents unnatural razor filaments & keeps coastal elevation interpolation smooth).
  for (let pass = 0; pass < 2; pass++) {
    const demote: number[] = [];
    for (let c = 0; c < mesh.cellCount; c++) {
      if ((cells.pinnedMask[c]! & PIN_ELEVATION) !== 0) continue;
      if (cells.elevationMeters[c]! < 0) continue;
      let landNb = 0;
      const s = mesh.cellNeighborOffsets[c]!;
      const e = mesh.cellNeighborOffsets[c + 1]!;
      for (let i = s; i < e; i++) {
        if (cells.elevationMeters[mesh.cellNeighborIds[i]!]! >= 0) landNb++;
      }
      if (landNb <= 1) demote.push(c);
    }
    if (demote.length === 0) break;
    for (const c of demote) cells.elevationMeters[c] = -60;
  }

  // 2. Gentle two-ring continental/insular shelf floor so deep abyssal trenches stay offshore
  //    rather than plunging straight from the beach edge.
  const ring1 = new Uint8Array(mesh.cellCount);
  for (let c = 0; c < mesh.cellCount; c++) {
    if (cells.elevationMeters[c]! >= 0) continue;
    const s = mesh.cellNeighborOffsets[c]!;
    const e = mesh.cellNeighborOffsets[c + 1]!;
    for (let i = s; i < e; i++) {
      if (cells.elevationMeters[mesh.cellNeighborIds[i]!]! >= 0) {
        ring1[c] = 1;
        break;
      }
    }
    if (ring1[c] && (cells.pinnedMask[c]! & PIN_ELEVATION) === 0 && cells.elevationMeters[c]! < -160) {
      cells.elevationMeters[c] = -160 + (cells.elevationMeters[c]! + 160) * 0.08;
    }
  }
  for (let c = 0; c < mesh.cellCount; c++) {
    if (cells.elevationMeters[c]! >= 0 || ring1[c]) continue;
    const s = mesh.cellNeighborOffsets[c]!;
    const e = mesh.cellNeighborOffsets[c + 1]!;
    for (let i = s; i < e; i++) {
      if (ring1[mesh.cellNeighborIds[i]!]) {
        if ((cells.pinnedMask[c]! & PIN_ELEVATION) === 0 && cells.elevationMeters[c]! < -420) {
          cells.elevationMeters[c] = -420 + (cells.elevationMeters[c]! + 420) * 0.12;
        }
        break;
      }
    }
  }

  if (state.volcanoes.length === 0) return;

  const kept: Volcano[] = [];
  for (const v of state.volcanoes) {
    let cid = v.cellId;
    if (cells.elevationMeters[cid]! < 15) {
      let bestNb = -1;
      let bestElev = 15;
      const s = mesh.cellNeighborOffsets[cid]!;
      const e = mesh.cellNeighborOffsets[cid + 1]!;
      for (let i = s; i < e; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        if (mesh.cellBoundaryFlags[nb] === 1) continue;
        const elev = cells.elevationMeters[nb]!;
        if (elev > bestElev) {
          bestElev = elev;
          bestNb = nb;
        }
      }
      if (bestNb < 0) continue;
      cid = bestNb;
    }

    if (cells.elevationMeters[cid]! < 240) {
      cells.elevationMeters[cid] = Math.max(cells.elevationMeters[cid]!, 320 + ((v.id * 137) % 480));
    }

    kept.push({
      ...v,
      id: kept.length + 1,
      cellId: cid,
      lon: mesh.cellLon[cid]!,
      lat: mesh.cellLat[cid]!,
      elevationMeters: Math.round(cells.elevationMeters[cid]!),
      plateId: cells.plateId[cid]!,
    });
  }
  state.volcanoes = kept;
}
