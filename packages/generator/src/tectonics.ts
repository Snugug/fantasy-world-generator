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
  /** Whether the template keeps a natural open-ocean water rim around all four map edges. */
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
    targetLandFrac: [0.30, 0.44],
    seaRinged: true,
    plateCount: [10, 12],
    driftScale: 0.15,
    riftClearance: 0.095,
    orogenyScale: 1.06,
    islandArcScale: 0.88,
    volcanoCount: [10, 22],
  },
  continent: {
    targetLandFrac: [0.30, 0.44],
    seaRinged: true,
    plateCount: [10, 12],
    driftScale: 0.15,
    riftClearance: 0.095,
    orogenyScale: 1.06,
    islandArcScale: 0.88,
    volcanoCount: [10, 22],
  },
  pangea: {
    targetLandFrac: [0.46, 0.60],
    seaRinged: true,
    plateCount: [6, 8],
    driftScale: 0.045,
    riftClearance: 0.015,
    orogenyScale: 1.10,
    islandArcScale: 0.72,
    volcanoCount: [10, 18],
  },
  'old-world': {
    targetLandFrac: [0.44, 0.64],
    seaRinged: false,
    plateCount: [7, 9],
    driftScale: 0.115,
    riftClearance: 0.055,
    orogenyScale: 0.96,
    islandArcScale: 0.85,
    volcanoCount: [10, 20],
  },
  shattered: {
    targetLandFrac: [0.24, 0.39],
    seaRinged: true,
    plateCount: [10, 13],
    driftScale: 0.185,
    riftClearance: 0.085,
    orogenyScale: 1.18,
    islandArcScale: 1.0,
    volcanoCount: [10, 22],
  },
  fractious: {
    targetLandFrac: [0.36, 0.56],
    seaRinged: false,
    plateCount: [10, 13],
    driftScale: 0.13,
    riftClearance: 0.056,
    orogenyScale: 1.14,
    islandArcScale: 1.0,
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

/**
 * Angular tectonic craton spine segment (tapered ridge/capsule rather than a round Gaussian blob)
 * or negative gulf/sea carve cutting bays and epicontinental seas into a landmass.
 */
interface CratonSpine {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** Half-width at start endpoint (canonical units). */
  r0: number;
  /** Half-width at end endpoint (canonical units) — tapering creates realistic angular peninsulas! */
  r1: number;
  strength: number;
  /** When true, carves an inland sea, bay, or epicontinental gulf into continental crust. */
  carve?: boolean;
  /** Optional restriction to a specific plate index (0-based). */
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

function makeSpine(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  r0: number,
  r1: number,
  strength: number = 1.0,
  carve: boolean = false,
  plateIdx?: number,
): CratonSpine {
  return { x0, y0, x1, y1, r0, r1, strength, carve, plateIdx };
}

/**
 * Helper to create an angular tectonic craton skeleton (main ridge + 1-2 protruding peninsular
 * arms + an indented bay/gulf carve) around `(cx, cy)` so landmasses have realistic irregular
 * continental geometry rather than smooth elliptical blobs.
 */
function addFractalCratonSpines(
  spines: CratonSpine[],
  cx: number,
  cy: number,
  scaleX: number,
  scaleY: number,
  rng: Prng,
  plateIdx?: number,
  strength: number = 1.05,
  withCarve: boolean = true,
): void {
  // Primary elongated craton axis (solid core, tapering from broad shield head to angular tail)
  const mainAng = rng.range(0, Math.PI * 2);
  const halfLen = rng.range(0.14, 0.23) * Math.sqrt(scaleX * scaleY);
  const cosA = Math.cos(mainAng);
  const sinA = Math.sin(mainAng);
  const x0 = cx - cosA * halfLen * 0.9;
  const y0 = cy - sinA * halfLen * 0.9;
  const x1 = cx + cosA * halfLen * 1.1;
  const y1 = cy + sinA * halfLen * 1.1;
  const baseR = rng.range(0.145, 0.205) * Math.sqrt(scaleX * scaleY);
  spines.push(makeSpine(x0, y0, x1, y1, baseR * 1.18, baseR * 0.72, strength * 1.12, false, plateIdx));

  // Secondary branching tectonic arm / peninsula at 55-125 degrees off the main axis
  const armCount = rng.next() < 0.7 ? 2 : 1;
  for (let a = 0; a < armCount; a++) {
    const side = a === 0 ? (rng.next() < 0.5 ? 1 : -1) : -1;
    const armAng = mainAng + side * rng.range(0.85, 2.05);
    const tAnchor = rng.range(0.18, 0.82);
    const ax0 = x0 + (x1 - x0) * tAnchor;
    const ay0 = y0 + (y1 - y0) * tAnchor;
    const armLen = rng.range(0.12, 0.22) * Math.sqrt(scaleX * scaleY);
    const ax1 = ax0 + Math.cos(armAng) * armLen;
    const ay1 = ay0 + Math.sin(armAng) * armLen;
    spines.push(
      makeSpine(
        ax0,
        ay0,
        ax1,
        ay1,
        baseR * rng.range(0.72, 0.94),
        baseR * rng.range(0.34, 0.56),
        strength * rng.range(0.98, 1.08),
        false,
        plateIdx,
      ),
    );
  }

  // Carve an organic coastal bay / epicontinental sea (Hudson Bay / Gulf / Baltic style)
  if (withCarve) {
    const carveSide = rng.next() < 0.5 ? 1 : -1;
    const perpAng = mainAng + carveSide * Math.PI * 0.5 + rng.range(-0.35, 0.35);
    const gx0 = cx + Math.cos(perpAng) * baseR * 1.45;
    const gy0 = cy + Math.sin(perpAng) * baseR * 1.45;
    const gx1 = cx + Math.cos(perpAng) * baseR * 0.52;
    const gy1 = cy + Math.sin(perpAng) * baseR * 0.52;
    spines.push(
      makeSpine(
        gx0,
        gy0,
        gx1,
        gy1,
        baseR * rng.range(0.42, 0.65),
        baseR * rng.range(0.20, 0.36),
        rng.range(0.68, 0.88),
        true,
        plateIdx,
      ),
    );
  }
}

/**
 * Fast bilinearly interpolated 2-stage iterative domain-warp table covering the super-domain.
 * Breaks circular/elliptical symmetry completely so both plate boundaries and coastlines sweep
 * with sharp, organic planetary-scale curvature while keeping 32k-cell generation fast.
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
}

function buildWarpGrid(R: number, noise: ReturnType<typeof createNoise2D>): WarpGrid {
  const cols = 80;
  const rows = 48;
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

  for (let j = 0; j < rows; j++) {
    const y = minY + (j / (rows - 1)) * spanY;
    for (let i = 0; i < cols; i++) {
      const x = minX + (i / (cols - 1)) * spanX;
      const idx = j * cols + i;

      // Plate-boundary macro sweep (smooth large-scale fault arcs, never jittery circles)
      dx[idx] =
        0.165 * noise.fbm(x * 1.35 + 2.3, y * 1.35 - 4.1, 2) +
        0.042 * noise.fbm(x * 3.0 - 7.2, y * 3.0 + 1.9, 2);
      dy[idx] =
        0.165 * noise.fbm(x * 1.35 - 5.7, y * 1.35 + 3.4, 2) +
        0.042 * noise.fbm(x * 3.0 + 4.8, y * 3.0 - 6.1, 2);

      // Two-stage iterative Quilez warp for angular, non-blobby continental silhouettes
      const qx = noise.fbm(x * 1.9 + 3.7, y * 1.9 - 5.1, 2);
      const qy = noise.fbm(x * 1.9 - 6.3, y * 1.9 + 2.9, 2);
      crustDx[idx] =
        0.18 * noise.fbm((x + 0.28 * qx) * 2.4 + 1.1, (y + 0.28 * qy) * 2.4 - 2.3, 2) +
        0.068 * noise.fbm(x * 5.2 - 2.9, y * 5.2 + 8.3, 2);
      crustDy[idx] =
        0.18 * noise.fbm((x + 0.28 * qx) * 2.4 - 4.4, (y + 0.28 * qy) * 2.4 + 5.7, 2) +
        0.068 * noise.fbm(x * 5.2 + 7.1, y * 5.2 - 3.6, 2);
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

/**
 * Evaluates distance to a tapered spine segment `(x0, y0) -> (x1, y1)` normalized by the
 * interpolated half-width `r(t)` along the segment, returning `0` on the spine and `1` at the rim.
 */
function evalSpineNormDist(px: number, py: number, s: CratonSpine): number {
  const vx = s.x1 - s.x0;
  const vy = s.y1 - s.y0;
  const l2 = vx * vx + vy * vy;
  const t = l2 > 1e-8 ? clamp(((px - s.x0) * vx + (py - s.y0) * vy) / l2, 0, 1) : 0;
  const qx = s.x0 + vx * t;
  const qy = s.y0 + vy * t;
  const r = s.r0 + (s.r1 - s.r0) * t;
  return Math.hypot(px - qx, py - qy) / Math.max(1e-4, r);
}

function evalProtoContinent(
  x: number,
  y: number,
  spines: readonly CratonSpine[],
  warp: WarpGrid,
  plateIdx: number,
): number {
  const wx = x + sampleGrid(warp.crustDx, warp, x, y);
  const wy = y + sampleGrid(warp.crustDy, warp, x, y);
  let acc = 0;
  let carveAcc = 0;

  for (let i = 0; i < spines.length; i++) {
    const s = spines[i]!;
    if (s.plateIdx !== undefined && s.plateIdx !== plateIdx) continue;
    const nd = evalSpineNormDist(wx, wy, s);
    if (nd < 1.85) {
      // Flatter craton plateau with a steeper, non-Gaussian shelf drop-off so fractal noise
      // carves sharp bays & capes instead of smooth rounded jellybean contours!
      const val = s.strength * (1 - smoothstep(0.32, 1.55, nd));
      if (s.carve) {
        if (val > carveAcc) carveAcc = val;
      } else if (val > acc) {
        acc = acc + (val - acc) * 0.88;
      } else {
        acc += val * 0.18;
      }
    }
  }
  return clamp(acc - carveAcc * 0.92, 0, 1.35);
}

/**
 * Generates emergent, Poisson-relaxed tectonic plates and angular fractal craton skeletons
 * for all five Wilson-cycle regimes. Never hardcodes Earth-clone blueprints or round ocean bubbles.
 */
function buildRegimePlatesAndCrust(
  template: TectonicTemplateId,
  R: number,
  rng: Prng,
): {
  plates: InternalPlate[];
  spines: CratonSpine[];
  hotspots: Hotspot[];
  flipX: boolean;
  flipY: boolean;
  divergentPairs: Set<number>;
} {
  const regime = TECTONIC_REGIMES[template];
  const usedNames = new Set<string>();
  const plates: InternalPlate[] = [];
  const spines: CratonSpine[] = [];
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
    subSeedSpread: number = 0.22,
  ): InternalPlate => {
    const id = plates.length + 1;
    // Directional elongated sub-seeds so plates have sweeping realistic shapes (never round bubbles!)
    const strike = rng.range(0, Math.PI);
    const cosS = Math.cos(strike);
    const sinS = Math.sin(strike);
    const seeds: PlateSeed[] = [{ x: cx, y: cy, weight }];
    const halfSpan = rng.range(subSeedSpread * 0.55, subSeedSpread);
    seeds.push({
      x: cx + cosS * halfSpan * R * 0.65,
      y: cy + sinS * halfSpan,
      weight: weight * rng.range(0.9, 1.08),
    });
    seeds.push({
      x: cx - cosS * halfSpan * R * 0.65,
      y: cy - sinS * halfSpan,
      weight: weight * rng.range(0.9, 1.08),
    });
    if (rng.next() < 0.5) {
      const perp = strike + (rng.next() < 0.5 ? 1 : -1) * rng.range(1.1, 2.0);
      const rad = rng.range(subSeedSpread * 0.35, subSeedSpread * 0.7);
      seeds.push({
        x: cx + Math.cos(perp) * rad * R * 0.6,
        y: cy + Math.sin(perp) * rad,
        weight: weight * rng.range(0.86, 1.04),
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
      omega: rng.range(-0.16, 0.16),
      pivotX: cx + rng.range(-0.2, 0.2) * R,
      pivotY: cy + rng.range(-0.2, 0.2),
      driftScale,
      coastSalt: rng.range(1.0, 60.0),
    };
    plates.push(p);
    return p;
  };

  if (template === 'continents' || template === 'continent') {
    // Truly emergent tectonic plate tessellation:
    // 1. Generate 10-12 organically relaxed plate centers across the super-domain (NO round ocean
    //    bubble plate in the middle, NO hardcoded Atlantic/Americas blueprints!).
    const cols = 4;
    const rows = 3;
    const rawPts: Array<{ x: number; y: number; interior: boolean }> = [];
    for (let gy = 0; gy < rows; gy++) {
      for (let gx = 0; gx < cols; gx++) {
        const px = ((gx + 0.5 + rng.range(-0.34, 0.34)) / cols) * (R * 1.12) - 0.06 * R;
        const py = ((gy + 0.5 + rng.range(-0.34, 0.34)) / rows) * 1.12 - 0.06;
        rawPts.push({ x: px, y: py, interior: false });
      }
    }
    // 2 Lloyd-style repulsion passes to guarantee well-proportioned interlocking plates (no tiny bubbles)
    const minSep = Math.sqrt((R * 1.12 * 1.12) / rawPts.length) * 0.72;
    for (let iter = 0; iter < 2; iter++) {
      for (let i = 0; i < rawPts.length; i++) {
        let fx = 0;
        let fy = 0;
        for (let j = 0; j < rawPts.length; j++) {
          if (i === j) continue;
          const dx = rawPts[i]!.x - rawPts[j]!.x;
          const dy = rawPts[i]!.y - rawPts[j]!.y;
          const d = Math.hypot(dx, dy) || 1e-4;
          if (d < minSep) {
            const push = (minSep - d) * 0.38;
            fx += (dx / d) * push;
            fy += (dy / d) * push;
          }
        }
        rawPts[i]!.x = clamp(rawPts[i]!.x + fx, -0.08 * R, 1.08 * R);
        rawPts[i]!.y = clamp(rawPts[i]!.y + fy, -0.08, 1.08);
      }
    }

    // 2. Coherent mantle convection spreading axis at ANY random angle (N-S, E-W, diagonal!)
    //    passing near the interior so plates on opposite sides diverge naturally along a real ridge.
    const riftAngle = rng.range(0, Math.PI);
    const riftNx = Math.cos(riftAngle); // normal to spreading ridge
    const riftNy = Math.sin(riftAngle);
    const riftTx = -riftNy; // tangent along ridge
    const riftTy = riftNx;
    const riftOx = rng.range(0.36, 0.64) * R;
    const riftOy = rng.range(0.36, 0.64);

    // Optional secondary shear / subduction drift so outer plates subduct cleanly under continents
    const globalShear = rng.range(-0.22, 0.22);

    // 3. Classify 3-5 continental plates spread across BOTH sides of the mantle upwelling axis —
    //    NOT clumped in the center! Keep plates sitting right on the spreading axis oceanic or
    //    clearly separated across the rift so genuine wide, deep-blue oceans open between continents
    //    at ANY random orientation (N-S, E-W, diagonal, or triple-junction)!
    const annotated = rawPts.map((pt, idx) => {
      const sideSigned = (pt.x - riftOx) * riftNx + (pt.y - riftOy) * riftNy;
      const u = pt.x / R;
      const v = pt.y;
      const edgeClear = Math.min(u, 1 - u, v, 1 - v);
      // Prefer plates comfortably inside the water rim AND well offset from the central spreading rift!
      const riftOffset = Math.abs(sideSigned);
      const contFit = (edgeClear > 0.09 ? 1.0 : -2.0) + Math.min(0.42, riftOffset) * 1.5 - Math.max(0, 0.20 - edgeClear) * 3.0;
      return { idx, pt, sideSigned, edgeClear, riftOffset, contFit };
    });

    const sideA = annotated
      .filter((a) => a.sideSigned > 0.07 && a.edgeClear > 0.08)
      .sort((a, b) => b.contFit - a.contFit);
    const sideB = annotated
      .filter((a) => a.sideSigned < -0.07 && a.edgeClear > 0.08)
      .sort((a, b) => b.contFit - a.contFit);

    const allSorted = [...annotated].sort((a, b) => b.contFit - a.contFit);
    const contSet = new Set<number>();
    const targetCont = rng.int(4, 5);
    const countA = clamp(rng.int(1, Math.min(3, Math.max(1, sideA.length))), 1, targetCont - 1);
    const countB = Math.max(1, targetCont - countA);

    const pickFrom = (list: typeof sideA, want: number) => {
      const pool = list.slice(0, Math.min(list.length, want + 2));
      for (let i = pool.length - 1; i > 0; i--) {
        const j = rng.int(0, i);
        const tmp = pool[i]!;
        pool[i] = pool[j]!;
        pool[j] = tmp;
      }
      for (let i = 0; i < Math.min(want, pool.length); i++) contSet.add(pool[i]!.idx);
    };
    pickFrom(sideA, countA);
    pickFrom(sideB, countB);
    for (const item of allSorted) {
      if (contSet.size >= targetCont) break;
      contSet.add(item.idx);
    }

    // 4. Create the plates with coherent mantle-convection velocities:
    //    - First assign continental plates drifting away from the primary spreading axis.
    //    - Then assign each oceanic plate (plus 4 abyssal rim plates beyond the sheet border so
    //      outward-drifting continents always meet a real oceanic plate!) physically: if an
    //      adjacent continental plate is drifting TOWARD this oceanic plate (leading active margin),
    //      the oceanic plate subducts cleanly under it (building an authentic Andean cordillera);
    //      otherwise (trailing/central rift margin) it flows passively with the spreading cell!
    const createdByRawIdx: Array<InternalPlate | undefined> = new Array(rawPts.length);
    const sideOfPlate = new Map<number, number>();
    const contSpecs: Array<{ x: number; y: number; vx: number; vy: number }> = [];

    for (let i = 0; i < rawPts.length; i++) {
      if (!contSet.has(i)) continue;
      const { pt, sideSigned } = annotated[i]!;
      const sign = sideSigned >= 0 ? 1 : -1;
      const speed = rng.range(0.58, 0.86);
      const tanDrift = rng.range(-0.28, 0.28) + globalShear;
      const vx = riftNx * sign * speed + riftTx * tanDrift;
      const vy = riftNy * sign * speed + riftTy * tanDrift;
      const p = addPlate(
        pt.x,
        pt.y,
        'continental',
        vx,
        vy,
        rng.range(0.98, 1.15),
        regime.driftScale * rng.range(0.88, 1.16),
        0.22,
      );
      createdByRawIdx[i] = p;
      sideOfPlate.set(p.id, sign);
      contSpecs.push({ x: pt.x, y: pt.y, vx, vy });
    }

    const computeOceanicVelocity = (
      px: number,
      py: number,
      sign: number,
      edgeClear: number,
      reachMult: number,
    ): [number, number] => {
      let bestLeadDot = -Infinity;
      let leadCont: { x: number; y: number; vx: number; vy: number } | null = null;
      for (const cSpec of contSpecs) {
        const dx = px - cSpec.x;
        const dy = py - cSpec.y;
        const d = Math.hypot(dx, dy) || 1;
        if (d > minSep * reachMult) continue;
        const approach = (dx * cSpec.vx + dy * cSpec.vy) / d;
        if (approach > bestLeadDot) {
          bestLeadDot = approach;
          leadCont = cSpec;
        }
      }
      if (leadCont && bestLeadDot > 0.10) {
        const toCx = leadCont.x - px;
        const toCy = leadCont.y - py;
        const toLen = Math.hypot(toCx, toCy) || 1;
        const spd = rng.range(0.38, 0.64);
        const skew = rng.range(-0.24, 0.24);
        return [(toCx / toLen) * spd - (toCy / toLen) * skew, (toCy / toLen) * spd + (toCx / toLen) * skew];
      }
      if (edgeClear < 0.24) {
        const spd = rng.range(0.26, 0.48);
        const tanDir = rng.next() < 0.5 ? 1 : -1;
        return [
          riftNx * sign * spd * 0.60 + riftTx * tanDir * spd * 0.78,
          riftNy * sign * spd * 0.60 + riftTy * tanDir * spd * 0.78,
        ];
      }
      const spd = rng.range(0.36, 0.62);
      return [
        riftNx * sign * spd + riftTx * rng.range(-0.22, 0.22),
        riftNy * sign * spd + riftTy * rng.range(-0.22, 0.22),
      ];
    };

    for (let i = 0; i < rawPts.length; i++) {
      if (contSet.has(i)) continue;
      const { pt, sideSigned, edgeClear } = annotated[i]!;
      const sign = sideSigned >= 0 ? 1 : -1;
      const [vx, vy] = computeOceanicVelocity(pt.x, pt.y, sign, edgeClear, 1.95);
      const p = addPlate(pt.x, pt.y, 'oceanic', vx, vy, rng.range(0.92, 1.08), 0, 0.26);
      createdByRawIdx[i] = p;
      sideOfPlate.set(p.id, sign);
    }

    // Add 4 lightweight abyssal rim oceanic plates beyond the sheet margins so continents drifting
    // toward any edge meet real subducting oceanic lithosphere (never an unplated void).
    const abyssalRims: Array<[number, number]> = [
      [-0.14 * R, 0.5 + rng.range(-0.12, 0.12)],
      [1.14 * R, 0.5 + rng.range(-0.12, 0.12)],
      [0.5 * R + rng.range(-0.12, 0.12) * R, 1.14],
      [0.5 * R + rng.range(-0.12, 0.12) * R, -0.14],
    ];
    for (const [ax, ay] of abyssalRims) {
      const sideSigned = (ax - riftOx) * riftNx + (ay - riftOy) * riftNy;
      const sign = sideSigned >= 0 ? 1 : -1;
      const [vx, vy] = computeOceanicVelocity(ax, ay, sign, 0, 2.35);
      addPlate(ax, ay, 'oceanic', vx, vy, 0.80, 0, 0.22);
    }

    // 5. Mark divergent spreading pairs across the primary mantle upwelling axis (plus ~65% of
    //    same-side continental pairs so 2-4 genuinely distinct continents emerge, while still
    //    naturally allowing same-side collisions or Americas-style volcanic isthmus links!).
    const contPlates = createdByRawIdx.filter((p): p is InternalPlate => p != null && p.crustKind === 'continental');
    for (let i = 0; i < contPlates.length; i++) {
      for (let j = i + 1; j < contPlates.length; j++) {
        const a = contPlates[i]!;
        const b = contPlates[j]!;
        if (sideOfPlate.get(a.id) !== sideOfPlate.get(b.id)) {
          divergentPairs.add(pairKey(a.id, b.id));
        } else if (rng.next() < 0.68) {
          divergentPairs.add(pairKey(a.id, b.id));
        }
      }
    }

    // 6. Build solid-core angular fractal craton spines per continental plate (anchored comfortably
    //    inside the water rim so outer coasts taper organically into bays & headlands, never boxy!).
    for (let pIdx = 0; pIdx < plates.length; pIdx++) {
      const p = plates[pIdx]!;
      if (p.crustKind !== 'continental') continue;
      const retroX = p.cx - p.vx * p.driftScale * 0.68;
      const retroY = p.cy - p.vy * p.driftScale * 0.68;
      const clampedX = clamp(retroX, 0.21 * R, 0.79 * R);
      const clampedY = clamp(retroY, 0.23, 0.77);
      const sizeMult = rng.range(0.94, 1.22);
      addFractalCratonSpines(
        spines,
        clampedX,
        clampedY,
        R * 0.84 * sizeMult,
        0.84 * sizeMult,
        rng,
        pIdx,
        rng.range(1.10, 1.24),
        true,
      );
    }
  } else if (template === 'pangea') {
    // Supercontinent assembly: TWO primary asymmetric plates + outer Panthalassa oceanic plates
    const cx = 0.50 * R;
    const cy = 0.50;
    const tilt = rng.range(-0.22, 0.22);
    addPlate(cx - 0.06 * R, cy + 0.22 + tilt * 0.2, 'continental', rng.range(-0.15, 0.22), -rng.range(0.45, 0.65), 1.12, regime.driftScale, 0.24);
    addPlate(cx + 0.05 * R, cy - 0.22 - tilt * 0.2, 'continental', rng.range(-0.22, 0.15), rng.range(0.45, 0.65), 1.10, regime.driftScale, 0.24);
    addPlate(0.94 * R, 0.50 + rng.range(-0.08, 0.08), 'oceanic', -rng.range(0.45, 0.68), rng.range(-0.14, 0.14), 0.94, 0, 0.22);
    addPlate(0.06 * R, 0.50 + rng.range(-0.1, 0.1), 'oceanic', rng.range(0.55, 0.80), rng.range(-0.16, 0.16), 0.96, 0, 0.22);
    addPlate(0.50 * R, 1.16, 'oceanic', rng.range(-0.15, 0.15), rng.range(0.05, 0.18), 0.92, 0, 0.24);
    addPlate(0.50 * R, -0.16, 'oceanic', rng.range(-0.15, 0.15), -rng.range(0.05, 0.18), 0.92, 0, 0.24);

    // Solid cohesive supercontinent core with jagged fractal outer coasts & eastern Tethys bay
    spines.push(
      makeSpine(cx - 0.24 * R, cy + 0.10, cx + 0.20 * R, cy + 0.16, 0.28, 0.24, 1.28),
      makeSpine(cx - 0.22 * R, cy - 0.12, cx + 0.16 * R, cy - 0.16, 0.27, 0.23, 1.26),
      makeSpine(cx - 0.12 * R, cy + 0.18, cx - 0.10 * R, cy - 0.18, 0.26, 0.26, 1.24),
    );
    addFractalCratonSpines(spines, cx - 0.04 * R, cy + 0.14, R * 0.98, 0.88, rng, undefined, 1.16, false);
    addFractalCratonSpines(spines, cx - 0.04 * R, cy - 0.14, R * 0.96, 0.86, rng, undefined, 1.14, false);
    // Classic eastern Tethys gulf carving a C-shaped Pangea
    spines.push(makeSpine(cx + 0.36 * R, cy, cx + 0.14 * R, cy + rng.range(-0.05, 0.05), 0.18, 0.10, 0.92, true));
  } else if (template === 'old-world') {
    // Eurasia + Afro-Arabia hemisphere reaching north, east & south borders, open western ocean & Mediterranean bay
    const pEurasia = addPlate(0.66 * R, 0.80, 'continental', rng.range(-0.12, 0.16), -rng.range(0.42, 0.62), 1.22, regime.driftScale * 0.65, 0.26);
    const pAfrica = addPlate(0.68 * R, 0.16, 'continental', rng.range(-0.14, 0.14), rng.range(0.48, 0.68), 1.16, regime.driftScale * 0.72, 0.24);
    addPlate(0.42 * R, 0.48 + rng.range(-0.05, 0.05), 'oceanic', -rng.range(0.28, 0.45), rng.range(0.18, 0.35), 0.74, 0, 0.16);
    const pWestN = addPlate(0.06 * R, 0.72, 'oceanic', -rng.range(0.55, 0.80), rng.range(-0.14, 0.14), 1.04, 0, 0.22);
    const pWestS = addPlate(0.08 * R, 0.24, 'oceanic', -rng.range(0.55, 0.80), rng.range(-0.14, 0.14), 1.04, 0, 0.22);
    addPlate(1.24 * R, 0.50, 'oceanic', rng.range(0.10, 0.25), rng.range(-0.10, 0.10), 0.90, 0, 0.22);
    addPlate(0.55 * R, -0.22, 'oceanic', rng.range(-0.15, 0.15), -rng.range(0.08, 0.20), 0.86, 0, 0.22);

    divergentPairs.add(pairKey(pEurasia.id, pWestN.id));
    divergentPairs.add(pairKey(pAfrica.id, pWestS.id));

    spines.push(
      makeSpine(0.36 * R, 0.78, 1.06 * R, 0.76, 0.24, 0.30, 1.16),
      makeSpine(0.86 * R, 0.86, 0.92 * R, 0.16, 0.26, 0.28, 1.12),
      makeSpine(0.44 * R, 0.18, 0.96 * R, 0.18, 0.22, 0.26, 1.10),
      // Mediterranean sea gulf opening west
      makeSpine(0.24 * R, 0.48, 0.62 * R, 0.48 + rng.range(-0.04, 0.04), 0.18, 0.10, 0.98, true),
    );
  } else if (template === 'shattered') {
    // Advanced breakup: 6-7 clearly separated angular continental fragments + active outer subduction rims
    const fragCount = rng.int(6, 7);
    const cols = 3;
    const rows = Math.ceil(fragCount / cols);
    const contPlates: InternalPlate[] = [];
    for (let i = 0; i < fragCount; i++) {
      const gx = i % cols;
      const gy = Math.floor(i / cols);
      const px = ((gx + 0.5 + rng.range(-0.18, 0.18)) / cols) * R * 0.74 + 0.13 * R;
      const py = ((gy + 0.5 + rng.range(-0.18, 0.18)) / rows) * 0.70 + 0.15;
      const dx = px - 0.5 * R;
      const dy = py - 0.5;
      const len = Math.hypot(dx, dy) || 1;
      const vx = (dx / len) * rng.range(0.62, 0.92) + rng.range(-0.18, 0.18);
      const vy = (dy / len) * rng.range(0.62, 0.92) + rng.range(-0.18, 0.18);
      const p = addPlate(px, py, 'continental', vx, vy, rng.range(0.84, 1.02), regime.driftScale, 0.12);
      contPlates.push(p);
      addFractalCratonSpines(
        spines,
        px - vx * regime.driftScale * 0.68,
        py - vy * regime.driftScale * 0.68,
        R * 0.52,
        0.52,
        rng,
        plates.length - 1,
        rng.range(1.06, 1.18),
        false,
      );
    }
    for (let i = 0; i < contPlates.length; i++) {
      for (let j = i + 1; j < contPlates.length; j++) {
        divergentPairs.add(pairKey(contPlates[i]!.id, contPlates[j]!.id));
      }
    }
    addPlate(0.00 * R, 0.50, 'oceanic', 0.82, rng.range(-0.16, 0.16), 1.06, 0, 0.22);
    addPlate(1.00 * R, 0.50, 'oceanic', -0.82, rng.range(-0.16, 0.16), 1.06, 0, 0.22);
    addPlate(0.50 * R, 1.00, 'oceanic', rng.range(-0.16, 0.16), -0.78, 1.04, 0, 0.22);
    addPlate(0.50 * R, 0.00, 'oceanic', rng.range(-0.16, 0.16), 0.78, 1.04, 0, 0.22);
  } else {
    // fractious: active tectonic mosaic across open borders (SE Asia / Aegean / Mediterranean style)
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
      const p = addPlate(px, py, 'continental', Math.cos(ang) * spd, Math.sin(ang) * spd, rng.range(0.92, 1.12), regime.driftScale, 0.18);
      contPlates.push(p);
      addFractalCratonSpines(
        spines,
        px - p.vx * regime.driftScale * 0.55,
        py - p.vy * regime.driftScale * 0.55,
        R * 0.64,
        0.64,
        rng,
        undefined,
        rng.range(1.0, 1.14),
        true,
      );
    }
    for (let i = 0; i < contPlates.length; i++) {
      for (let j = i + 1; j < contPlates.length; j++) {
        if ((i + j) % 2 === 1) divergentPairs.add(pairKey(contPlates[i]!.id, contPlates[j]!.id));
      }
    }
    addPlate(0.36 * R, 0.50 + rng.range(-0.08, 0.08), 'oceanic', rng.range(-0.45, 0.45), rng.range(-0.45, 0.45), 0.88, 0, 0.20);
    addPlate(0.74 * R, 0.48 + rng.range(-0.08, 0.08), 'oceanic', rng.range(-0.45, 0.45), rng.range(-0.45, 0.45), 0.86, 0, 0.20);
    addPlate(-0.08 * R, 0.50, 'oceanic', rng.range(0.55, 0.82), rng.range(-0.2, 0.2), 0.94, 0, 0.22);
    addPlate(1.08 * R, 0.50, 'oceanic', -rng.range(0.55, 0.82), rng.range(-0.2, 0.2), 0.94, 0, 0.22);
    addPlate(0.50 * R, 1.16, 'oceanic', rng.range(-0.2, 0.2), rng.range(0.05, 0.2), 0.88, 0, 0.22);
    addPlate(0.50 * R, -0.16, 'oceanic', rng.range(-0.2, 0.2), -rng.range(0.05, 0.2), 0.88, 0, 0.22);
  }

  // Mantle hotspots (1-3 stationary plumes whose trails align with overriding plate drift)
  const hsCount = rng.int(1, 3);
  for (let i = 0; i < hsCount; i++) {
    hotspots.push({
      x: rng.range(0.18, 0.82) * R,
      y: rng.range(0.18, 0.82),
      strength: rng.range(0.72, 1.08),
      trailLen: rng.range(0.15, 0.28),
      plateIdx: 0,
    });
  }

  return { plates, spines, hotspots, flipX, flipY, divergentPairs };
}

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
 * Runs the Emergent Fractal Plate-Tectonic Engine for the five Wilson-cycle templates,
 * writing `gen.h` (`0..100`, sea level = `20`), `cells.plateId`, `cells.crustType`,
 * `cells.seismicHazard`, `state.tectonicPlates`, `state.tectonicBoundaries`, and `state.volcanoes`.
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
  const { plates, spines, hotspots, flipX, flipY, divergentPairs } = buildRegimePlatesAndCrust(
    tpl,
    R,
    rng,
  );
  const pairKey = (a: number, b: number) => (a < b ? a * 64 + b : b * 64 + a);

  const cellX = new Float32Array(n);
  const cellY = new Float32Array(n);
  const cellU = new Float32Array(n);
  const cellV = new Float32Array(n);
  for (let c = 0; c < n; c++) {
    const u = flipX ? 1 - gen.rawNx[c]! : gen.rawNx[c]!;
    const v = flipY ? 1 - gen.rawNy[c]! : gen.rawNy[c]!;
    cellU[c] = u;
    cellV[c] = v;
    cellX[c] = u * R;
    cellY[c] = v;
  }

  for (const hs of hotspots) {
    hs.plateIdx = evalPlatePartition(hs.x, hs.y, plates, warp).bestIdx;
  }

  // 1. Assign present-day plates & multi-octave fractal retro-drifted continental crust
  const plateIdArr = cells.plateId;
  const crustTypeArr = cells.crustType;
  const slabStrengthArr = new Float32Array(n);
  const cratonThickArr = new Float32Array(n);
  const collisionOverlapArr = new Float32Array(n);

  const contPlateIndices: number[] = [];
  for (let p = 0; p < plates.length; p++) {
    if (plates[p]!.crustKind === 'continental') contPlateIndices.push(p);
  }

  const coastCutoff = tpl === 'shattered' ? 0.42 : tpl === 'pangea' ? 0.28 : 0.40;
  const shelfBand = 0.075;
  const fractalScale = tpl === 'pangea' ? 0.65 : 1.0;

  for (let c = 0; c < n; c++) {
    const x = cellX[c]!;
    const y = cellY[c]!;
    const u = cellU[c]!;
    const v = cellV[c]!;

    const basePart = evalPlatePartition(x, y, plates, warp);

    // Rich 5-octave fractal coastline signal (sculpts jagged bays, capes, peninsulas & shelf islands
    // while keeping continental craton interiors solid and non-spongy!)
    const coastMacro = noise.fbm(x * 3.1 + 1.7, y * 3.1 - 3.3, 3);
    const coastFine = detailNoise.fbm(x * 8.4 - 5.1, y * 8.4 + 4.4, 3);
    const coastMicro = detailNoise.noise2D(x * 18.0 + 2.2, y * 18.0 - 6.7);
    const fractalCoast = (0.19 * coastMacro + 0.115 * coastFine + 0.044 * coastMicro) * fractalScale;

    // Organic soft-cornered superellipse water rim falloff with strong macro coastline warp:
    // keeps the full interior at 100% continental height while ensuring coasts near the sheet
    // edges curve naturally into capes & bays — NEVER flattened straight against the frame!
    let rimFade = 1.0;
    if (regime.seaRinged) {
      const dxEdge = Math.abs(u - 0.5) * 2;
      const dyEdge = Math.abs(v - 0.5) * 2;
      const superDist = 1 - Math.pow(Math.pow(dxEdge, 2.4) + Math.pow(dyEdge, 2.4), 1 / 2.4);
      const rimWarp = 0.132 * coastMacro + 0.045 * coastFine;
      const edgeDist = superDist * 0.5 + rimWarp;
      rimFade = smoothstep(0.034, 0.185, edgeDist);
    }

    let bestContIdx = -1;
    let bestSlab = 0;
    let secondSlab = 0;
    let bestCraton = 0;

    if (rimFade > 0.02) {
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

        // Secondary rifted-margin erosion so conjugate coasts fit suggestively, never identically
        const plateErode =
          0.034 * detailNoise.noise2D(x * 6.2 + plate.coastSalt, y * 6.2 - plate.coastSalt * 0.7) +
          fractalCoast * 0.22;
        const riftedMask = smoothstep(-shelfBand, 0.046, signedMargin + plateErode);
        if (riftedMask <= 0.02) continue;

        const rawCrust = evalProtoContinent(rx, ry, spines, warp, pIdx);
        // Combine angular craton skeleton + strong 5-octave fractal coastline modulation
        const crustVal = rawCrust + fractalCoast;
        const outerMask = smoothstep(coastCutoff - 0.14, coastCutoff + 0.14, crustVal);
        const slab = riftedMask * outerMask * rimFade;

        if (slab > bestSlab) {
          secondSlab = bestSlab;
          bestSlab = slab;
          bestContIdx = pIdx;
          bestCraton = clamp((crustVal - coastCutoff) * 1.45, 0, 1);
        } else if (slab > secondSlab) {
          secondSlab = slab;
        }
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
      // Always seed ocean-spreading clearance along every boundary between divergent continental
      // plates (regardless of local edge angle) so rifted continents open into true blue oceans!
      if (isPrimaryRiftPair && vn < 0.25) {
        riftClearSeeds.push(u, v);
        riftClearInten.push(0.85, 0.85);
      }

      if (vn > 0.16 && vn >= vt * 0.58) {
        intensity = clamp(vn / 1.35, 0.2, 1.0);
        if (bothCont) {
          kind = 'convergent-collision';
          collisionSeeds.push(u, v);
          collisionInten.push(intensity, intensity);
        } else {
          kind = 'convergent-subduction';
          if (plateContU !== plateContV) {
            const ovCell = plateContU ? u : v;
            const subCell = plateContU ? v : u;
            overridingPlateId = plateIdArr[ovCell]!;
            subOverrideContSeeds.push(ovCell);
            subOverrideContInten.push(intensity);
            subOceanSeeds.push(subCell);
            subOceanInten.push(intensity);
          } else if (plateContU && plateContV) {
            collisionSeeds.push(u, v);
            collisionInten.push(intensity, intensity);
          } else {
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

  // 3. Geodesic propagation restricted to relevant crustal domains
  const subOceanField = propagateBoundaryField(mesh, cellX, cellY, subOceanSeeds, subOceanInten, 0.11, oceanicMask);
  const subContPlateMask = new Uint8Array(n);
  for (let c = 0; c < n; c++) {
    if (plates[plateIdArr[c]! - 1]!.crustKind === 'continental') subContPlateMask[c] = 1;
  }
  const subContField = propagateBoundaryField(mesh, cellX, cellY, subOverrideContSeeds, subOverrideContInten, 0.30, subContPlateMask);
  const subArcField = propagateBoundaryField(mesh, cellX, cellY, subOverrideOceanSeeds, subOverrideOceanInten, 0.13, oceanicMask);
  const collisionField = propagateBoundaryField(mesh, cellX, cellY, collisionSeeds, collisionInten, 0.26, subContPlateMask);
  const ridgeField = propagateBoundaryField(mesh, cellX, cellY, ridgeSeeds, ridgeInten, 0.25, oceanicMask);
  const riftField = propagateBoundaryField(mesh, cellX, cellY, riftSeeds, riftInten, 0.12, contMask);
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
    const u = cellU[c]!;
    const v = cellV[c]!;
    const slab = slabStrengthArr[c]!;
    const craton = cratonThickArr[c]!;
    const overlap = collisionOverlapArr[c]!;
    const crust = crustTypeArr[c]!;

    const fbmLow = noise.fbm(x * 3.1 + 7.4, y * 3.1 - 3.9, 3);
    const fbmMed = detailNoise.fbm(x * 7.6 - 2.1, y * 7.6 + 5.7, 2);
    const ridgeN = detailNoise.ridge(x * 8.4 + 1.5, y * 8.4 - 6.2, 3);
    const massifEnv = smoothstep(-0.50, 0.44, noise.fbm(x * 3.5 + 13.7, y * 3.5 - 9.2, 2));
    const arcBead = detailNoise.fbm(x * 12.0 - 4.2, y * 12.0 + 8.6, 2) * 0.5 + 0.5;

    // Base elevation from crustal type
    let h: number;
    if (slab >= 0.42) {
      const shieldHills = Math.max(0, fbmLow + 0.15) * 10.5 * (0.45 + 0.55 * craton);
      const ancientBelt =
        craton > 0.44 ? Math.pow(Math.max(0, ridgeN - 0.54) / 0.46, 1.6) * 17.5 * craton * (0.45 + 0.55 * massifEnv) : 0;
      h = 21.6 + craton * 7.4 + shieldHills + ancientBelt + fbmMed * 3.4;
    } else if (slab > 0.12) {
      // Passive continental shelf & offshore islands/archipelagos!
      const tShelf = smoothstep(0.12, 0.42, slab);
      const shelfIslands = tShelf > 0.42 ? Math.max(0, detailNoise.fbm(x * 13.5 + 4.4, y * 13.5 - 3.1, 2) - 0.34) * 14.0 : 0;
      h = 11.2 + tShelf * 11.2 + shelfIslands + fbmMed * 1.8;
    } else {
      h = 4.0 + fbmLow * 1.8 + fbmMed * 0.8;
    }

    let seis = 0;
    let volcScore = 0;
    let volcSetting = 0;

    // Mid-ocean ridge bathymetry
    const dRidge = ridgeField.dist[c]!;
    if (crust === 0 && dRidge < 0.24) {
      const iRidge = ridgeField.intensity[c]!;
      const thermal = Math.exp(-dRidge / 0.10);
      const axialNotch = dRidge < 0.014 ? -1.6 * (1 - dRidge / 0.014) : 0;
      h += (6.6 * thermal + axialNotch) * (0.65 + 0.35 * iRidge);
      seis = Math.max(seis, (64 + 38 * iRidge) * Math.exp(-dRidge / 0.03));
    }

    // Divergent-only spreading clearance: guarantees rifted continents stay separated by deep blue ocean
    const dClear = riftClearField.dist[c]!;
    if (regime.riftClearance > 0.02 && dClear < regime.riftClearance) {
      const tClear = smoothstep(regime.riftClearance, regime.riftClearance * 0.22, dClear);
      const clearFloor = tpl === 'shattered' || tpl === 'continents' || tpl === 'continent' ? 2.5 : 7.5;
      h = h * (1 - tClear) + Math.min(h, clearFloor) * tClear;
      if (tClear > 0.55) crustTypeArr[c] = 0;
    }

    // Offshore subduction trench
    const dSubOcean = subOceanField.dist[c]!;
    if (crust === 0 && dSubOcean < 0.095) {
      const iSub = subOceanField.intensity[c]!;
      const trench = Math.exp(-Math.pow((dSubOcean - 0.026) / 0.024, 2));
      h -= 3.6 * trench * iSub;
      seis = Math.max(seis, (182 + 70 * iSub) * Math.exp(-dSubOcean / 0.04));
    }

    // Andean/Rocky-style coastal subduction cordillera (crisp linear spine + foothills, leaving interior plains green!)
    const dSubCont = subContField.dist[c]!;
    if (dSubCont < 0.25 && slab > 0.28) {
      const iSub = Math.max(0.50, subContField.intensity[c]!);
      const band = Math.exp(-Math.pow((dSubCont - 0.066) / 0.052, 2));
      const piedmont = Math.exp(-dSubCont / 0.088);
      const massifFactor = (0.42 + 0.58 * massifEnv) * (0.52 + 0.80 * ridgeN);
      const alpineCrest = Math.pow(ridgeN, 2.2) * 14.0 * band;
      h += (47.0 * band * massifFactor + alpineCrest + 5.8 * piedmont * (0.5 + 0.5 * massifEnv)) * iSub * orog;
      seis = Math.max(seis, (175 + 78 * iSub) * Math.exp(-dSubCont / 0.075));

      const arcBand = Math.exp(-Math.pow((dSubCont - 0.066) / 0.038, 2));
      const vSub = arcBand * iSub * (0.45 + 0.55 * ridgeN);
      if (vSub > volcScore) {
        volcScore = vSub;
        volcSetting = 1;
      }
    }

    // Beaded oceanic volcanic island arc (only inside sea-ringed inner area if seaRinged!)
    const dArc = subArcField.dist[c]!;
    const arcRimOk = !regime.seaRinged || Math.min(u, 1 - u, v, 1 - v) > 0.09;
    if (crust === 0 && dArc < 0.12 && arcRimOk) {
      const iArc = Math.max(0.40, subArcField.intensity[c]!);
      const arcBand = Math.exp(-Math.pow((dArc - 0.042) / 0.018, 2));
      const submergedRidge = 9.5 * arcBand * iArc;
      const islandCone = smoothstep(0.56, 0.86, arcBead * 0.68 + ridgeN * 0.36);
      const emergentPeak = 22.0 * islandCone * arcBand * iArc * arcScale;
      h += submergedRidge + emergentPeak;
      seis = Math.max(seis, (152 + 70 * iArc) * Math.exp(-dArc / 0.045));

      const vArc = arcBand * iArc * islandCone;
      if (vArc > volcScore) {
        volcScore = vArc;
        volcSetting = 2;
      }
    }

    // Himalayan-style continent-continent collision belt
    const dColl = collisionField.dist[c]!;
    if ((dColl < 0.23 && slab > 0.28) || overlap > 0.05) {
      const iColl = Math.max(0.50, Math.max(collisionField.intensity[c]!, overlap * 0.9));
      const corePeak = Math.exp(-dColl / 0.050);
      const plateau = Math.exp(-dColl / 0.096);
      const massifFactor = (0.38 + 0.62 * massifEnv) * (0.54 + 0.72 * ridgeN);
      const alpineCrest = Math.pow(ridgeN, 2.2) * 13.0 * corePeak;
      h += (43.5 * corePeak * massifFactor + alpineCrest + 6.5 * plateau * (0.5 + 0.5 * massifEnv) + overlap * 9.0) * iColl * orog;
      seis = Math.max(seis, (150 + 82 * iColl) * Math.exp(-dColl / 0.075));
    }

    // Continental rift valley + uplifted shoulders
    const dRift = riftField.dist[c]!;
    if (dRift < 0.115 && slab > 0.28) {
      const iRift = riftField.intensity[c]!;
      const valley = Math.exp(-dRift / 0.02);
      const shoulder = Math.exp(-Math.pow((dRift - 0.045) / 0.025, 2));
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
    if (dTrans < 0.07) {
      const iTrans = transformField.intensity[c]!;
      const scarp = Math.exp(-dTrans / 0.020);
      h += (fbmMed > 0 ? 4.2 : -3.6) * scarp * iTrans;
      seis = Math.max(seis, (136 + 68 * iTrans) * Math.exp(-dTrans / 0.032));
    }

    // Mantle hotspot chains (age-progressed volcanic islands / continental calderas)
    if (arcRimOk) {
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
          const boost = (17.0 * swell + 21.0 * headBonus) * hs.strength;
          h += boost;
          if (headBonus > 0.35 || (swell > 0.45 && age < 0.55)) {
            const vHs = Math.max(headBonus, swell * 0.85) * hs.strength;
            if (vHs > volcScore) {
              volcScore = vHs;
              volcSetting = 4;
            }
          }
          seis = Math.max(seis, 68 * headBonus * hs.strength);
        }
      }
    }

    // Guarantee the outermost border ring stays ocean on sea-ringed templates without slicing a straight edge
    if (regime.seaRinged) {
      const rawEdge = Math.min(u, 1 - u, v, 1 - v);
      const warpedSafety = rawEdge + 0.012 * fbmMed;
      if (rawEdge < 0.018 || warpedSafety < 0.042) {
        const tRim = rawEdge < 0.014 ? 0 : smoothstep(0.014, 0.042, warpedSafety);
        h = 5.0 + (h - 5.0) * tRim;
      }
    }

    gen.h[c] = clamp(h, 0, 96);
    const seisNoise = 0.88 + 0.24 * detailNoise.noise2D(x * 9.0 + 3.1, y * 9.0 - 2.7);
    seismicArr[c] = Math.round(clamp(seis * seisNoise, 0, 255));
    volcanoCandidateScore[c] = volcScore;
    volcanoCandidateSetting[c] = volcSetting;
  }

  // 5. Crisp organic coastal detail & LIGHT smoothing (preserving angular bays, capes & peninsulas!).
  //    Note: `continents` uses our organic domain-warped `rimFade` water rim rather than radial
  //    `gen.mask()`, so continents spread naturally across the full sheet instead of clumping center!
  gen.applyCoastalDetail(6.0);
  gen.smooth(1.45);
  if (tpl === 'pangea') {
    gen.mask(1.18);
  } else if (tpl === 'shattered') {
    gen.mask(1.12);
  }

  // 6. Populate lean `TectonicPlate[]` metadata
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
      if (h[c]! >= 38) {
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
 * Finalizes volcano elevations, cleans 1-cell spikes, and ensures realistic nearshore
 * continental/insular shelf bathymetry after sea-contour calibration.
 */
export function finalizeTectonicVolcanoes(state: WorldState): void {
  const { mesh, cells } = state;

  // 1. Gently eliminate 1-cell-wide isolated coastal land spikes surrounded by >=5 sea cells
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
