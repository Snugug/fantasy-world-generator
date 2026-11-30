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
  /** Minimum divergent rift clearance half-width in canonical units. */
  riftClearance: number;
  /** Relative mountain spine height multiplier. */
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
    targetLandFrac: [0.24, 0.40],
    seaRinged: true,
    plateCount: [10, 16],
    riftClearance: 0.0,
    orogenyScale: 1.24,
    islandArcScale: 0.85,
    volcanoCount: [10, 22],
  },
  continent: {
    targetLandFrac: [0.24, 0.40],
    seaRinged: true,
    plateCount: [10, 16],
    riftClearance: 0.0,
    orogenyScale: 1.24,
    islandArcScale: 0.85,
    volcanoCount: [10, 22],
  },
  pangea: {
    targetLandFrac: [0.46, 0.62],
    seaRinged: true,
    plateCount: [6, 8],
    riftClearance: 0.015,
    orogenyScale: 1.04,
    islandArcScale: 0.72,
    volcanoCount: [10, 18],
  },
  'old-world': {
    targetLandFrac: [0.44, 0.64],
    seaRinged: false,
    plateCount: [7, 9],
    riftClearance: 0.045,
    orogenyScale: 0.74,
    islandArcScale: 0.82,
    volcanoCount: [10, 20],
  },
  shattered: {
    targetLandFrac: [0.22, 0.38],
    seaRinged: true,
    plateCount: [10, 13],
    riftClearance: 0.072,
    orogenyScale: 0.96,
    islandArcScale: 1.0,
    volcanoCount: [10, 22],
  },
  fractious: {
    targetLandFrac: [0.34, 0.54],
    seaRinged: false,
    plateCount: [10, 13],
    riftClearance: 0.052,
    orogenyScale: 1.0,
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

type ContinentTier = 'primary' | 'secondary' | 'micro' | 'none';

interface InternalPlate {
  id: number; // 1..N
  name: string;
  crustKind: TectonicCrustKind;
  tier: ContinentTier;
  /** Primary spreading-axis side (+1 / -1) for `continents`, or 0 for other regimes. */
  hemisphere: -1 | 0 | 1;
  cx: number;
  cy: number;
  seeds: PlateSeed[];
  vx: number;
  vy: number;
  /** Mild Euler angular drift around (pivotX, pivotY). */
  omega: number;
  pivotX: number;
  pivotY: number;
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

function generatePlateName(rng: Prng, crustKind: TectonicCrustKind, used: Set<string>): string {
  for (let attempt = 0; attempt < 32; attempt++) {
    const base = rng.pick(PLATE_PREFIXES) + rng.pick(PLATE_SUFFIXES);
    const label = crustKind === 'oceanic' && rng.next() < 0.35 ? `${base} Basin Plate` : `${base} Plate`;
    if (!used.has(label)) {
      used.add(label);
      return label;
    }
  }
  const fallback = `Plate ${used.size + 1}`;
  used.add(fallback);
  return fallback;
}

function generateInitialVolcanoName(rng: Prng, kind: VolcanoKind, used: Set<string>): string {
  for (let attempt = 0; attempt < 32; attempt++) {
    const core = rng.pick(VOLCANO_STEMS_A) + rng.pick(VOLCANO_STEMS_B);
    let label: string;
    if (kind === 'caldera') {
      label = rng.next() < 0.65 ? `${core} Caldera` : `${core} Crater`;
    } else if (kind === 'rift-fissure') {
      label = rng.next() < 0.6 ? `${core} Fissure` : `${core} Rift`;
    } else if (kind === 'shield') {
      label = rng.next() < 0.65 ? `Mount ${core}` : `${core} Dome`;
    } else {
      label = rng.next() < 0.72 ? `Mount ${core}` : `${core} Peak`;
    }
    if (!used.has(label)) {
      used.add(label);
      return label;
    }
  }
  const suffix =
    kind === 'caldera'
      ? 'Caldera'
      : kind === 'rift-fissure'
        ? 'Fissure'
        : kind === 'shield'
          ? 'Dome'
          : 'Peak';
  for (let n = 2; n <= 99; n++) {
    const core = rng.pick(VOLCANO_STEMS_A) + rng.pick(VOLCANO_STEMS_B);
    const candidate = `${core} ${suffix} ${n}`;
    if (!used.has(candidate)) {
      used.add(candidate);
      return candidate;
    }
  }
  const fallback = `${rng.pick(VOLCANO_STEMS_A)}${rng.pick(VOLCANO_STEMS_B)} ${suffix} ${used.size + 1}`;
  used.add(fallback);
  return fallback;
}

function plateVelocityAt(plate: InternalPlate, x: number, y: number): [number, number] {
  const vx = plate.vx - plate.omega * (y - plate.pivotY);
  const vy = plate.vy + plate.omega * (x - plate.pivotX);
  return [vx, vy];
}

/**
 * Fast bilinearly interpolated domain-warp grid for organic curved plate boundaries
 * (no straight Voronoi polygons, no round ocean bubbles).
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
}

function buildWarpGrid(R: number, noise: ReturnType<typeof createNoise2D>): WarpGrid {
  const cols = 72;
  const rows = 44;
  const minX = -0.35 * R;
  const maxX = 1.35 * R;
  const minY = -0.35;
  const maxY = 1.35;
  const spanX = maxX - minX;
  const spanY = maxY - minY;
  const total = cols * rows;
  const dx = new Float32Array(total);
  const dy = new Float32Array(total);

  for (let j = 0; j < rows; j++) {
    const y = minY + (j / (rows - 1)) * spanY;
    for (let i = 0; i < cols; i++) {
      const x = minX + (i / (cols - 1)) * spanX;
      const idx = j * cols + i;
      dx[idx] =
        0.095 * noise.fbm(x * 1.35 + 2.3, y * 1.35 - 4.1, 2) +
        0.032 * noise.fbm(x * 3.1 - 7.2, y * 3.1 + 1.9, 2);
      dy[idx] =
        0.095 * noise.fbm(x * 1.35 - 5.7, y * 1.35 + 3.4, 2) +
        0.032 * noise.fbm(x * 3.1 + 4.8, y * 3.1 - 6.1, 2);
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
 * Generates emergent, Poisson-relaxed tectonic plates for all five Wilson-cycle regimes.
 * Never hardcodes Earth-clone blueprints or artificial circular ocean plates.
 */
interface RiftAxis {
  ox: number;
  oy: number;
  nx: number;
  ny: number;
  tx: number;
  ty: number;
}

function buildRegimePlates(
  template: TectonicTemplateId,
  R: number,
  rng: Prng,
): {
  plates: InternalPlate[];
  hotspots: Hotspot[];
  flipX: boolean;
  flipY: boolean;
  divergentPairs: Set<number>;
  riftAxis: RiftAxis | null;
} {
  const usedNames = new Set<string>();
  const plates: InternalPlate[] = [];
  const hotspots: Hotspot[] = [];
  const divergentPairs = new Set<number>();
  let riftAxis: RiftAxis | null = null;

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
    subSeedSpread: number = 0.22,
    tier: ContinentTier = crustKind === 'continental' ? 'secondary' : 'none',
    hemisphere: -1 | 0 | 1 = 0,
  ): InternalPlate => {
    const id = plates.length + 1;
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
      tier,
      hemisphere,
      cx,
      cy,
      seeds,
      vx,
      vy,
      omega: rng.range(-0.14, 0.14),
      pivotX: cx + rng.range(-0.2, 0.2) * R,
      pivotY: cy + rng.range(-0.2, 0.2),
    };
    plates.push(p);
    return p;
  };

  if (template === 'continents' || template === 'continent') {
    // 1. Place 2 or 3 generously separated continental centers across the interior canvas so every
    //    continent grows freely inside wide open ocean (NO cramped plates, NO straight eraser lines
    //    needed between continents!).
    const targetCont = rng.next() < 0.48 ? 2 : 3;
    const contCenters: Array<{ x: number; y: number }> = [];
    if (targetCont === 2) {
      const v1 = rng.range(0.28, 0.72);
      // Natural vertical stagger (diagonal or level) so 2-continent maps have huge visual variety
      const v2 = clamp(
        rng.next() < 0.6 ? 1 - v1 + rng.range(-0.18, 0.18) : rng.range(0.28, 0.72),
        0.26,
        0.74,
      );
      contCenters.push(
        { x: rng.range(0.19, 0.31) * R, y: v1 },
        { x: rng.range(0.69, 0.81) * R, y: v2 },
      );
    } else {
      // 3-continent wide organic triangle (randomly pointing north or south, shuffled order):
      // every pair of centers is 0.62..1.15 apart so all 3 continents sit in wide, natural open seas!
      const triFlip = rng.next() < 0.5 ? 1 : -1;
      const tri: Array<{ x: number; y: number }> = [
        {
          x: rng.range(0.15, 0.24) * R,
          y: triFlip > 0 ? rng.range(0.24, 0.44) : rng.range(0.56, 0.76),
        },
        {
          x: rng.range(0.43, 0.57) * R,
          y: triFlip > 0 ? rng.range(0.62, 0.78) : rng.range(0.22, 0.38),
        },
        {
          x: rng.range(0.76, 0.85) * R,
          y: triFlip > 0 ? rng.range(0.24, 0.46) : rng.range(0.54, 0.76),
        },
      ];
      for (let i = tri.length - 1; i > 0; i--) {
        const j = rng.int(0, i);
        const tmp = tri[i]!;
        tri[i] = tri[j]!;
        tri[j] = tmp;
      }
      contCenters.push(...tri);
    }

    // 2. Build interlocking Poisson-relaxed oceanic plates around & between the continents
    //    (NO round mid-ocean Pacific bubble, NO Earth clones).
    const oceanPts: Array<{ x: number; y: number }> = [];
    const cols = 4;
    const rows = 3;
    for (let gy = 0; gy < rows; gy++) {
      for (let gx = 0; gx < cols; gx++) {
        const px = ((gx + 0.5 + rng.range(-0.30, 0.30)) / cols) * (R * 1.06) - 0.03 * R;
        const py = ((gy + 0.5 + rng.range(-0.30, 0.30)) / rows) * 1.06 - 0.03;
        let tooClose = false;
        for (const cc of contCenters) {
          if (Math.hypot(px - cc.x, py - cc.y) < 0.28) {
            tooClose = true;
            break;
          }
        }
        if (!tooClose) oceanPts.push({ x: px, y: py });
      }
    }
    const minSep = Math.sqrt((R * 1.06 * 1.06) / (contCenters.length + oceanPts.length)) * 0.74;
    for (let iter = 0; iter < 2; iter++) {
      for (let i = 0; i < oceanPts.length; i++) {
        let fx = 0;
        let fy = 0;
        const p = oceanPts[i]!;
        for (let j = 0; j < oceanPts.length; j++) {
          if (i === j) continue;
          const dx = p.x - oceanPts[j]!.x;
          const dy = p.y - oceanPts[j]!.y;
          const d = Math.hypot(dx, dy) || 1e-4;
          if (d < minSep) {
            fx += (dx / d) * (minSep - d) * 0.35;
            fy += (dy / d) * (minSep - d) * 0.35;
          }
        }
        for (const cc of contCenters) {
          const dx = p.x - cc.x;
          const dy = p.y - cc.y;
          const d = Math.hypot(dx, dy) || 1e-4;
          if (d < 0.30) {
            fx += (dx / d) * (0.30 - d) * 0.45;
            fy += (dy / d) * (0.30 - d) * 0.45;
          }
        }
        p.x = clamp(p.x + fx, -0.05 * R, 1.05 * R);
        p.y = clamp(p.y + fy, -0.05, 1.05);
      }
    }

    // 3. Create continental plates drifting radially away from their shared centroid (plus mild
    //    shear) so leading margins subduct into outer oceanic plates while interior oceans diverge!
    let meanCx = 0;
    let meanCy = 0;
    for (const cc of contCenters) {
      meanCx += cc.x;
      meanCy += cc.y;
    }
    meanCx /= Math.max(1, contCenters.length);
    meanCy /= Math.max(1, contCenters.length);
    const globalShear = rng.range(-0.18, 0.18);
    const contSpecs: Array<{ x: number; y: number; vx: number; vy: number }> = [];
    const contPlates: InternalPlate[] = [];

    for (let i = 0; i < contCenters.length; i++) {
      const cc = contCenters[i]!;
      const dx = cc.x - meanCx;
      const dy = cc.y - meanCy;
      const dLen = Math.hypot(dx, dy) || 1;
      const rx = dx / dLen;
      const ry = dy / dLen;
      const tx = -ry;
      const ty = rx;
      const speed = rng.range(0.56, 0.84);
      const tanDrift = rng.range(-0.24, 0.24) + globalShear;
      const vx = rx * speed + tx * tanDrift;
      const vy = ry * speed + ty * tanDrift;
      const tier: ContinentTier = i === 0 ? 'primary' : 'secondary';
      const weight = rng.range(1.12, 1.26);
      const p = addPlate(cc.x, cc.y, 'continental', vx, vy, weight, 0.13, tier, (dx >= 0 ? 1 : -1) as -1 | 1);
      contPlates.push(p);
      contSpecs.push({ x: cc.x, y: cc.y, vx, vy });
    }
    for (let i = 0; i < contPlates.length; i++) {
      for (let j = i + 1; j < contPlates.length; j++) {
        divergentPairs.add(pairKey(contPlates[i]!.id, contPlates[j]!.id));
      }
    }

    // 4. Assign oceanic plate velocities physically: leading oceanic plates subduct under advancing
    //    continents while central/trailing oceanic plates spread organically.
    const computeOceanicVelocity = (
      px: number,
      py: number,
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
      if (leadCont && bestLeadDot > 0.12) {
        const toCx = leadCont.x - px;
        const toCy = leadCont.y - py;
        const toLen = Math.hypot(toCx, toCy) || 1;
        const spd = rng.range(0.38, 0.64);
        const skew = rng.range(-0.24, 0.24);
        return [(toCx / toLen) * spd - (toCy / toLen) * skew, (toCy / toLen) * spd + (toCx / toLen) * skew];
      }
      const dx = px - meanCx;
      const dy = py - meanCy;
      const dLen = Math.hypot(dx, dy) || 1;
      const spd = edgeClear < 0.24 ? rng.range(0.26, 0.48) : rng.range(0.36, 0.60);
      const skew = rng.range(-0.35, 0.35);
      return [(dx / dLen) * spd - (dy / dLen) * skew, (dy / dLen) * spd + (dx / dLen) * skew];
    };

    for (const pt of oceanPts) {
      const u = pt.x / R;
      const v = pt.y;
      const edgeClear = Math.min(u, 1 - u, v, 1 - v);
      const [vx, vy] = computeOceanicVelocity(pt.x, pt.y, edgeClear, 1.95);
      addPlate(pt.x, pt.y, 'oceanic', vx, vy, rng.range(0.90, 1.06), 0.24, 'none', (pt.x >= meanCx ? 1 : -1) as -1 | 1);
    }

    // 4 lightweight outer abyssal rim plates beyond the frame
    const abyssalRims: Array<[number, number]> = [
      [-0.14 * R, 0.5 + rng.range(-0.12, 0.12)],
      [1.14 * R, 0.5 + rng.range(-0.12, 0.12)],
      [0.5 * R + rng.range(-0.12, 0.12) * R, 1.14],
      [0.5 * R + rng.range(-0.12, 0.12) * R, -0.14],
    ];
    for (const [ax, ay] of abyssalRims) {
      const [vx, vy] = computeOceanicVelocity(ax, ay, 0, 2.35);
      addPlate(ax, ay, 'oceanic', vx, vy, 0.78, 0.22, 'none', (ax >= meanCx ? 1 : -1) as -1 | 1);
    }
  } else if (template === 'pangea') {
    const cx = 0.50 * R;
    const cy = 0.50;
    const tilt = rng.range(-0.22, 0.22);
    addPlate(cx - 0.06 * R, cy + 0.20 + tilt * 0.2, 'continental', rng.range(-0.15, 0.22), -rng.range(0.45, 0.65), 1.15, 0.24, 'primary');
    addPlate(cx + 0.05 * R, cy - 0.20 - tilt * 0.2, 'continental', rng.range(-0.22, 0.15), rng.range(0.45, 0.65), 1.12, 0.24, 'primary');
    addPlate(0.95 * R, 0.50 + rng.range(-0.08, 0.08), 'oceanic', -rng.range(0.45, 0.68), rng.range(-0.14, 0.14), 0.92, 0.22, 'none');
    addPlate(0.05 * R, 0.50 + rng.range(-0.1, 0.1), 'oceanic', rng.range(0.55, 0.80), rng.range(-0.16, 0.16), 0.94, 0.22, 'none');
    addPlate(0.50 * R, 1.16, 'oceanic', rng.range(-0.15, 0.15), rng.range(0.05, 0.18), 0.90, 0.24, 'none');
    addPlate(0.50 * R, -0.16, 'oceanic', rng.range(-0.15, 0.15), -rng.range(0.05, 0.18), 0.90, 0.24, 'none');
  } else if (template === 'old-world') {
    const pEurasia = addPlate(0.68 * R, 0.78, 'continental', rng.range(-0.12, 0.16), -rng.range(0.42, 0.62), 1.24, 0.26, 'primary');
    const pAfrica = addPlate(0.70 * R, 0.18, 'continental', rng.range(-0.14, 0.14), rng.range(0.48, 0.68), 1.16, 0.24, 'secondary');
    addPlate(0.40 * R, 0.48 + rng.range(-0.05, 0.05), 'oceanic', -rng.range(0.28, 0.45), rng.range(0.18, 0.35), 0.74, 0.16, 'none');
    const pWestN = addPlate(0.06 * R, 0.72, 'oceanic', -rng.range(0.55, 0.80), rng.range(-0.14, 0.14), 1.04, 0.22, 'none');
    const pWestS = addPlate(0.08 * R, 0.24, 'oceanic', -rng.range(0.55, 0.80), rng.range(-0.14, 0.14), 1.04, 0.22, 'none');
    addPlate(1.24 * R, 0.50, 'oceanic', rng.range(0.10, 0.25), rng.range(-0.10, 0.10), 0.90, 0.22, 'none');
    addPlate(0.55 * R, -0.22, 'oceanic', rng.range(-0.15, 0.15), -rng.range(0.08, 0.20), 0.86, 0.22, 'none');
    divergentPairs.add(pairKey(pEurasia.id, pWestN.id));
    divergentPairs.add(pairKey(pAfrica.id, pWestS.id));
  } else if (template === 'shattered') {
    const fragCount = rng.int(6, 7);
    const cols = 3;
    const rows = Math.ceil(fragCount / cols);
    const contPlates: InternalPlate[] = [];
    for (let i = 0; i < fragCount; i++) {
      const gx = i % cols;
      const gy = Math.floor(i / cols);
      const px = ((gx + 0.5 + rng.range(-0.18, 0.18)) / cols) * R * 0.72 + 0.14 * R;
      const py = ((gy + 0.5 + rng.range(-0.18, 0.18)) / rows) * 0.68 + 0.16;
      const dx = px - 0.5 * R;
      const dy = py - 0.5;
      const len = Math.hypot(dx, dy) || 1;
      const vx = (dx / len) * rng.range(0.62, 0.92) + rng.range(-0.18, 0.18);
      const vy = (dy / len) * rng.range(0.62, 0.92) + rng.range(-0.18, 0.18);
      contPlates.push(addPlate(px, py, 'continental', vx, vy, rng.range(0.84, 1.02), 0.12, 'micro'));
    }
    for (let i = 0; i < contPlates.length; i++) {
      for (let j = i + 1; j < contPlates.length; j++) {
        divergentPairs.add(pairKey(contPlates[i]!.id, contPlates[j]!.id));
      }
    }
    addPlate(0.00 * R, 0.50, 'oceanic', 0.82, rng.range(-0.16, 0.16), 1.06, 0.22, 'none');
    addPlate(1.00 * R, 0.50, 'oceanic', -0.82, rng.range(-0.16, 0.16), 1.06, 0.22, 'none');
    addPlate(0.50 * R, 1.00, 'oceanic', rng.range(-0.16, 0.16), -0.78, 1.04, 0.22, 'none');
    addPlate(0.50 * R, 0.00, 'oceanic', rng.range(-0.16, 0.16), 0.78, 1.04, 0.22, 'none');
  } else {
    // fractious: active tectonic mosaic across open borders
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
      contPlates.push(addPlate(px, py, 'continental', Math.cos(ang) * spd, Math.sin(ang) * spd, rng.range(0.92, 1.12), 0.18, 'secondary'));
    }
    for (let i = 0; i < contPlates.length; i++) {
      for (let j = i + 1; j < contPlates.length; j++) {
        if ((i + j) % 2 === 1) divergentPairs.add(pairKey(contPlates[i]!.id, contPlates[j]!.id));
      }
    }
    addPlate(0.36 * R, 0.50 + rng.range(-0.08, 0.08), 'oceanic', rng.range(-0.45, 0.45), rng.range(-0.45, 0.45), 0.88, 0.20, 'none');
    addPlate(0.74 * R, 0.48 + rng.range(-0.08, 0.08), 'oceanic', rng.range(-0.45, 0.45), rng.range(-0.45, 0.45), 0.86, 0.20, 'none');
    addPlate(-0.08 * R, 0.50, 'oceanic', rng.range(0.55, 0.82), rng.range(-0.2, 0.2), 0.94, 0.22, 'none');
    addPlate(1.08 * R, 0.50, 'oceanic', -rng.range(0.55, 0.82), rng.range(-0.2, 0.2), 0.94, 0.22, 'none');
    addPlate(0.50 * R, 1.16, 'oceanic', rng.range(-0.2, 0.2), rng.range(0.05, 0.2), 0.88, 0.22, 'none');
    addPlate(0.50 * R, -0.16, 'oceanic', rng.range(-0.2, 0.2), -rng.range(0.05, 0.2), 0.88, 0.22, 'none');
  }

  // Mantle hotspots (1-3 stationary plumes whose trails align with overriding plate drift)
  const hsCount = rng.int(1, 3);
  for (let i = 0; i < hsCount; i++) {
    hotspots.push({
      x: rng.range(0.20, 0.80) * R,
      y: rng.range(0.20, 0.80),
      strength: rng.range(0.72, 1.05),
      trailLen: rng.range(0.14, 0.25),
      plateIdx: 0,
    });
  }

  return { plates, hotspots, flipX, flipY, divergentPairs, riftAxis };
}

function evalPlatePartition(
  x: number,
  y: number,
  plates: readonly InternalPlate[],
  warp: WarpGrid,
): { bestIdx: number; bestDist: number; secondDist: number } {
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
  return { bestIdx, bestDist, secondDist };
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
 * Runs the Tectonics-Driven FMG Sculpting Engine for the five Wilson-cycle templates:
 *   1. Real plate-tectonic kinematics (interlocking plates, spreading axes, convergent/divergent/
 *      transform boundaries, subduction arcs, trenches, rifts, and hotspots).
 *   2. Plate-constrained Azgaar FMG Voronoi-BFS hill percolation (`sculptPlateHill`) for solid,
 *      broad, asymmetric continental cores with natural fractal coasts, offshore island clusters,
 *      and varied continental shelves (zero atoll/donut rings!).
 *   3. Boundary-guided FMG branching alpine spines (`sculptTectonicRidge`) with mountain passes
 *      and lateral spurs along real subduction cordilleras and collision sutures.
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
  const { plates, hotspots, flipX, flipY, divergentPairs } = buildRegimePlates(tpl, R, rng);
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

  // 1. Assign tectonic plates to all Voronoi cells
  const plateIdArr = cells.plateId;
  const crustTypeArr = cells.crustType;
  const plateCells: number[][] = Array.from({ length: plates.length + 1 }, () => []);
  const contPlateMask = new Uint8Array(n);
  const oceanPlateMask = new Uint8Array(n);

  for (let c = 0; c < n; c++) {
    const part = evalPlatePartition(cellX[c]!, cellY[c]!, plates, warp);
    const pid = plates[part.bestIdx]!.id;
    plateIdArr[c] = pid;
    plateCells[pid]!.push(c);
    if (plates[part.bestIdx]!.crustKind === 'continental') {
      contPlateMask[c] = 1;
    } else {
      oceanPlateMask[c] = 1;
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

      const plateContU = plateU.crustKind === 'continental';
      const plateContV = plateV.crustKind === 'continental';
      const bothCont = plateContU && plateContV;

      let kind: TectonicBoundaryKind;
      let intensity: number;
      let overridingPlateId: number | null = null;

      // On `continents`, NEVER seed `riftClearSeeds` from continental-vs-oceanic `isInterHemisphereRift`
      // boundaries (which dead-end at triple junctions and stamp rounded-end "eraser brush" bays!).
      // Inter-hemisphere ocean separation is handled by the continuous edge-to-edge fractal spreading
      // ocean (`evalRiftOceanRatio`), while `riftClearSeeds` ONLY separates directly touching
      // divergent continental plate pairs!
      const isPrimaryRiftPair =
        tpl === 'continents' || tpl === 'continent'
          ? bothCont && divergentPairs.has(pairKey(pU, pV))
          : divergentPairs.has(pairKey(pU, pV));
      if (isPrimaryRiftPair && vn < 0.25) {
        riftClearSeeds.push(u, v);
        riftClearInten.push(0.88, 0.88);
      }

      if (vn > 0.14 && vn >= vt * 0.55) {
        intensity = clamp(vn / 1.35, 0.22, 1.0);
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
      } else if (vn < -0.14 && -vn >= vt * 0.50) {
        intensity = clamp(-vn / 1.35, 0.22, 1.0);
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

  // Only clear ocean along divergent continental plate boundaries (NOT every oceanic-oceanic ridge,
  // which previously sliced dark parallel canals through continental shelves & peninsulas!).
  // If two opposite-side continental plates are separated by an intervening oceanic plate, the
  // oceanic plate itself already forms a wide natural ocean without needing extra trench slashes!

  // 3. Geodesic propagation restricted to relevant tectonic domains
  const subOceanField = propagateBoundaryField(mesh, cellX, cellY, subOceanSeeds, subOceanInten, 0.11, oceanPlateMask);
  const subContField = propagateBoundaryField(mesh, cellX, cellY, subOverrideContSeeds, subOverrideContInten, 0.24, contPlateMask);
  const subArcField = propagateBoundaryField(mesh, cellX, cellY, subOverrideOceanSeeds, subOverrideOceanInten, 0.12, oceanPlateMask);
  const collisionField = propagateBoundaryField(mesh, cellX, cellY, collisionSeeds, collisionInten, 0.22, contPlateMask);
  const ridgeField = propagateBoundaryField(mesh, cellX, cellY, ridgeSeeds, ridgeInten, 0.24, oceanPlateMask);
  const riftField = propagateBoundaryField(mesh, cellX, cellY, riftSeeds, riftInten, 0.11, contPlateMask);
  const transformField = propagateBoundaryField(mesh, cellX, cellY, transformSeeds, transformInten, 0.075);
  const riftClearField = propagateBoundaryField(
    mesh,
    cellX,
    cellY,
    riftClearSeeds,
    riftClearInten,
    regime.riftClearance * 1.45,
  );

  // 4. Tectonics-Driven FMG Voronoi-BFS Sculptor!
  //    Uses Azgaar FMG's exact cell-count-invariant `blobPower` & `linePower` FIFO BFS propagation
  //    so continents grow from solid broad interiors out to organic fractal coasts, varied shelves,
  //    and scattered offshore island clusters — ZERO atoll rings, ZERO hollow donuts!
  const hopScale = Math.sqrt(5000 / Math.max(500, n));
  const blobPower = Math.pow(0.968, hopScale);
  const contBlobPower = Math.pow(0.956, hopScale);
  const shelfBlobPower = Math.pow(0.938, hopScale);
  const islandBlobPower = Math.pow(0.930, hopScale);
  const linePower = Math.pow(0.85, hopScale);

  const bfsStamp = new Uint32Array(n);
  const bfsChange = new Float32Array(n);
  let bfsRunId = 0;
  const nextBfsId = (): number => {
    bfsRunId += 1;
    if (bfsRunId >= 0xfffffff0) {
      bfsStamp.fill(0);
      bfsRunId = 1;
    }
    return bfsRunId;
  };

  // Start with gentle deep abyssal ocean floor (3..5) so shelves emerge organically from BFS decay
  for (let c = 0; c < n; c++) {
    gen.h[c] = 3.2 + noise.fbm(cellX[c]! * 2.8 + 4.2, cellY[c]! * 2.8 - 6.1, 2) * 1.4;
  }

  // Fast nearest-cell lookup in canonical space for seeding hills/pits at exact positions
  const findNearestCell = (tx: number, ty: number, candidates?: readonly number[]): number => {
    let best = 0;
    let bestD = Infinity;
    if (candidates && candidates.length > 0) {
      for (let i = 0; i < candidates.length; i++) {
        const c = candidates[i]!;
        const dx = cellX[c]! - tx;
        const dy = cellY[c]! - ty;
        const d = dx * dx + dy * dy;
        if (d < bestD) {
          bestD = d;
          best = c;
        }
      }
      return best;
    }
    for (let c = 0; c < n; c++) {
      const dx = cellX[c]! - tx;
      const dy = cellY[c]! - ty;
      const d = dx * dx + dy * dy;
      if (d < bestD) {
        bestD = d;
        best = c;
      }
    }
    return best;
  };

  /**
   * Plate-constrained FMG Voronoi-BFS Hill: builds solid continental shields & asymmetric shelves
   * while halting cleanly at active divergent ocean rifts so continents never merge into a Pangea.
   */
  const sculptPlateHill = (
    startCell: number,
    peakH: number,
    ownerPlateId: number,
    riftBlockDist: number,
    basePow: number = blobPower,
    sharpPeak: boolean = false,
  ): void => {
    const id = nextBfsId();
    bfsStamp[startCell] = id;
    bfsChange[startCell] = peakH;
    const saltX = (id & 63) * 1.37;
    const saltY = (id & 63) * 1.13;

    const queue: number[] = [startCell];
    const touched: number[] = [startCell];
    let head = 0;

    while (head < queue.length) {
      const q = queue[head++]!;
      const curChange = bfsChange[q]!;
      const s = mesh.cellNeighborOffsets[q]!;
      const e = mesh.cellNeighborOffsets[q + 1]!;
      for (let i = s; i < e; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        if (bfsStamp[nb] === id) continue;
        bfsStamp[nb] = id;

        const fbmBias =
          1 + 0.038 * detailNoise.fbm(cellX[nb]! * 4.5 + saltX, cellY[nb]! * 4.5 - saltY, 3);
        let stepPow = basePow;
        let damp = 1.0;

        // Keep divergent continents separated on non-`continents` regimes (shattered, fractious);
        // `continents` grows each landmass independently in open ocean with ZERO eraser lines!
        if (riftBlockDist > 0 && tpl !== 'continents' && tpl !== 'continent') {
          const dRift = riftClearField.dist[nb]!;
          if (dRift < riftBlockDist) {
            const tR = smoothstep(riftBlockDist * 0.25, riftBlockDist, dRift);
            damp *= 0.28 + 0.72 * tR;
            if (dRift < riftBlockDist * 0.48) damp *= 0.30;
          }
        }

        const nbPlateId = plateIdArr[nb]!;
        if (ownerPlateId > 0 && nbPlateId !== ownerPlateId) {
          if (divergentPairs.has(pairKey(ownerPlateId, nbPlateId))) {
            if (tpl !== 'continents' && tpl !== 'continent') {
              damp *= 0.22;
            }
          } else if (plates[nbPlateId - 1]!.crustKind === 'oceanic') {
            stepPow = Math.min(basePow, shelfBlobPower);
          }
        }

        // Gentle organic oval margin damping ONLY near the outermost frame rim on `continents`
        // (because right-sized continental hills naturally taper into open ocean well inside the frame,
        // this only curves stray capes without flattening edges or bending continents into arcs!).
        if (tpl === 'continents' || tpl === 'continent') {
          const dxE = (cellU[nb]! - 0.5) * 2;
          const dyE = (cellV[nb]! - 0.5) * 2;
          const ellipDist = 1 - Math.hypot(dxE, dyE);
          const edgeWarp =
            0.14 * noise.fbm(cellX[nb]! * 2.3 + 1.5, cellY[nb]! * 2.3 - 2.4, 3) +
            0.045 * detailNoise.fbm(cellX[nb]! * 6.0 - 3.1, cellY[nb]! * 6.0 + 4.2, 2);
          const effClear = ellipDist * 0.5 + edgeWarp;
          if (effClear < 0.095) {
            damp *= 0.20 + 0.80 * smoothstep(-0.02, 0.095, effClear);
          }
        }

        const val = Math.pow(curChange, stepPow) * (0.9 + rng.next() * 0.2) * fbmBias * damp;
        bfsChange[nb] = val;
        touched.push(nb);
        if (val > 1.0) queue.push(nb);
      }
    }

    for (let i = 0; i < touched.length; i++) {
      const c = touched[i]!;
      const delta = bfsChange[c]!;
      if (delta <= 0) continue;
      const cur = gen.h[c]!;
      if (sharpPeak) {
        gen.h[c] = Math.min(96, cur + delta);
      } else {
        // Gentle continental shield dome ceiling (h <= 47): overlapping core hills build a solid,
        // confident interior (lowlands + rolling uplands) that tapers naturally into varied shelves!
        const maxShield = tpl === 'old-world' || tpl === 'pangea' ? 49.0 : 47.0;
        const headroom = Math.max(0, (maxShield - cur) / maxShield);
        const effDelta = cur < 24 ? delta : delta * (0.34 + 0.66 * headroom);
        gen.h[c] = Math.min(maxShield, cur + effDelta * (cur < 23 ? 1.0 : Math.max(0.14, headroom * 1.22)));
      }
    }
  };

  /**
   * FMG Voronoi-BFS Pit: carves organic coastal embayments, bays, and oceanic basins WITHOUT
   * punching artificial lagoon holes in the center of a continent!
   */
  const sculptPit = (startCell: number, depthH: number, pitPow: number = blobPower): void => {
    const id = nextBfsId();
    bfsStamp[startCell] = id;
    bfsChange[startCell] = depthH;
    const saltX = (id & 63) * 1.19;
    const saltY = (id & 63) * 1.43;

    const queue: number[] = [startCell];
    const touched: number[] = [startCell];
    let head = 0;

    while (head < queue.length) {
      const q = queue[head++]!;
      const curChange = bfsChange[q]!;
      const s = mesh.cellNeighborOffsets[q]!;
      const e = mesh.cellNeighborOffsets[q + 1]!;
      for (let i = s; i < e; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        if (bfsStamp[nb] === id) continue;
        bfsStamp[nb] = id;
        const fbmBias =
          1 + 0.04 * detailNoise.fbm(cellX[nb]! * 5.0 - saltX, cellY[nb]! * 5.0 + saltY, 3);
        const val = Math.pow(curChange, pitPow) * (0.9 + rng.next() * 0.2) * fbmBias;
        bfsChange[nb] = val;
        touched.push(nb);
        if (val > 1.0) queue.push(nb);
      }
    }

    for (let i = 0; i < touched.length; i++) {
      const c = touched[i]!;
      gen.h[c] = Math.max(1.5, gen.h[c]! - bfsChange[c]!);
    }
  };

  /**
   * Walks an organic jittered cell path between two cells, preferring a target zone / land.
   */
  const walkSpine = (
    fromCell: number,
    toCell: number,
    used: Set<number>,
    preferLand: boolean,
    bandMask?: Uint8Array,
  ): number[] => {
    const seg: number[] = [];
    let cur = fromCell;
    const tx = cellX[toCell]!;
    const ty = cellY[toCell]!;
    let guard = 0;
    const maxSteps = Math.ceil(Math.sqrt(n) * 3.0);

    while (cur !== toCell && guard++ < maxSteps) {
      seg.push(cur);
      used.add(cur);
      const curDist = Math.hypot(tx - cellX[cur]!, ty - cellY[cur]!);
      if (curDist < 0.015) break;

      const s = mesh.cellNeighborOffsets[cur]!;
      const e = mesh.cellNeighborOffsets[cur + 1]!;
      let bestNb = -1;
      let bestScore = Infinity;
      for (let i = s; i < e; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        if (used.has(nb) && nb !== toCell) continue;
        const d = Math.hypot(tx - cellX[nb]!, ty - cellY[nb]!);
        const progressPenalty = d > curDist * 0.98 ? 0.032 : 0;
        const waterPenalty = preferLand && gen.h[nb]! < 19.5 ? 0.07 : 0;
        const offBandPenalty = bandMask && bandMask[nb] === 0 ? 0.045 : 0;
        const jitter = (rng.next() - 0.5) * 0.026;
        const score = d * 0.85 + progressPenalty + waterPenalty + offBandPenalty + jitter;
        if (score < bestScore) {
          bestScore = score;
          bestNb = nb;
        }
      }
      if (bestNb < 0) break;
      cur = bestNb;
    }
    seg.push(toCell);
    used.add(toCell);
    return seg;
  };

  /**
   * Authentic FMG `expandRidgeAlongSpine`: sculpts a sharp, branching alpine mountain range with
   * natural passes, lateral spur ridges, and exponential `linePower` foothills along a tectonic spine!
   */
  const sculptTectonicRidge = (
    spine: readonly number[],
    peakBase: number,
    ridgeSalt: number,
    preferLand: boolean,
    volcSettingCode: number,
    volcScoreOut: Float32Array,
    volcSettingOut: Uint8Array,
  ): void => {
    if (spine.length < 3) return;
    const id = nextBfsId();
    const passPosA = rng.range(0.26, 0.46);
    const passPosB = rng.range(0.56, 0.78);

    const queue: number[] = [];
    const touched: number[] = [];

    for (let i = 0; i < spine.length; i++) {
      const c = spine[i]!;
      if (bfsStamp[c] === id) continue;
      const u = i / Math.max(1, spine.length - 1);
      const endTaper = Math.sin(Math.PI * clamp(u, 0.06, 0.94));
      const passDipA = 1 - 0.44 * Math.exp(-((u - passPosA) ** 2) / 0.0028);
      const passDipB = 1 - 0.40 * Math.exp(-((u - passPosB) ** 2) / 0.0028);
      const ridgeMod =
        0.78 +
        0.44 * detailNoise.ridge(cellX[c]! * 10.5 + ridgeSalt * 3.1, cellY[c]! * 10.5 - ridgeSalt * 2.3, 3);
      const prominence = (0.62 + 0.38 * endTaper) * passDipA * passDipB * ridgeMod;

      bfsStamp[c] = id;
      bfsChange[c] = peakBase * prominence;
      queue.push(c);
      touched.push(c);

      if (volcSettingCode > 0 && gen.h[c]! >= 19.5) {
        const vs = clamp(prominence * 0.85, 0.25, 1.0);
        if (vs > volcScoreOut[c]!) {
          volcScoreOut[c] = vs;
          volcSettingOut[c] = volcSettingCode;
        }
      }

      // Sprout natural branching lateral spur ridges (FMG signature!)
      if (i % 5 === 0 && i > 1 && i < spine.length - 2) {
        let spurCur = c;
        for (let step = 0; step < 2; step++) {
          const s = mesh.cellNeighborOffsets[spurCur]!;
          const e = mesh.cellNeighborOffsets[spurCur + 1]!;
          if (e <= s) break;
          const nb = mesh.cellNeighborIds[rng.int(s, e - 1)]!;
          if (bfsStamp[nb] === id) break;
          if (preferLand && gen.h[nb]! < 19.0) break;
          bfsStamp[nb] = id;
          bfsChange[nb] = bfsChange[spurCur]! * (0.70 + rng.next() * 0.16);
          queue.push(nb);
          touched.push(nb);
          spurCur = nb;
        }
      }
    }

    let head = 0;
    while (head < queue.length) {
      const q = queue[head++]!;
      const curVal = bfsChange[q]!;
      if (curVal <= 1.8) continue;
      const s = mesh.cellNeighborOffsets[q]!;
      const e = mesh.cellNeighborOffsets[q + 1]!;
      for (let i = s; i < e; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        if (bfsStamp[nb] === id) continue;
        const nextVal = Math.pow(curVal, linePower) * (0.87 + rng.next() * 0.26);
        if (nextVal > 1.6) {
          bfsStamp[nb] = id;
          bfsChange[nb] = nextVal;
          touched.push(nb);
          queue.push(nb);
        }
      }
    }

    for (let i = 0; i < touched.length; i++) {
      const c = touched[i]!;
      const boost = bfsChange[c]!;
      if (boost <= 0) continue;
      const factor = preferLand ? (gen.h[c]! >= 19.5 ? 1.0 : 0.08) : 1.0;
      gen.h[c] = Math.min(97, gen.h[c]! + boost * factor);
    }
  };

  // --- 4A. Sculpt solid, broad FMG continental crusts inside each continental plate ---
  let continentsStraitBlock: Uint8Array | null = null;
  if (tpl === 'continents' || tpl === 'continent') {
    // Grow EACH continent SEQUENTIALLY in wide open ocean using strictly subcritical FMG
    // Voronoi-BFS growth + SOFT-MAX lobe union (`hi + lo * blend`). Accounting for the 6-neighbor
    // BFS max-bias (~1.09x), `dragFactor ~ 0.90` keeps every continent crisp and naturally sized
    // (~13-17% each for 2 continents, ~9-12% each for 3 continents) separated by vast, sweeping,
    // irregular open oceans — ZERO Voronoi slicing, ZERO straight channels, ZERO moat rings!
    const contPlates = plates.filter((p) => p.crustKind === 'continental');
    const isThree = contPlates.length >= 3;
    const coreBlobPower = Math.pow(isThree ? 0.935 : 0.950, hopScale);
    const lobeBlobPower = Math.pow(isThree ? 0.923 : 0.938, hopScale);
    const capeBlobPower = Math.pow(isThree ? 0.910 : 0.924, hopScale);
    const dragBase = isThree ? 0.885 : 0.908;
    const maxShieldFree = 50.0;

    // Save baseline ocean floor so merging continents uses `Math.max(gen.h[c], oceanBase[c] + b)`
    // — NEVER summing two underwater continental shelves into an accidental land bridge!
    const oceanBase = Float32Array.from(gen.h);

    const sculptFreeHill = (
      target: Float32Array,
      startCell: number,
      peakH: number,
      basePow: number,
      prevLandDist: Float32Array | null,
      contIdx: number,
      maxCap = maxShieldFree,
    ): void => {
      if (prevLandDist && prevLandDist[startCell]! < 0.125) return;
      const sx = cellX[startCell]!;
      const sy = cellY[startCell]!;
      if (contIdx >= 0) {
        for (let oi = 0; oi < contPlates.length; oi++) {
          if (oi === contIdx) continue;
          const op = contPlates[oi]!;
          if (Math.hypot(sx - op.cx, sy - op.cy) < (isThree ? 0.28 : 0.34)) return;
        }
      }
      const id = nextBfsId();
      bfsStamp[startCell] = id;
      bfsChange[startCell] = peakH;
      const queue: number[] = [startCell];
      const touched: number[] = [startCell];
      let head = 0;

      while (head < queue.length) {
        const q = queue[head++]!;
        const curChange = bfsChange[q]!;
        if (curChange <= 0.9) continue;
        const s = mesh.cellNeighborOffsets[q]!;
        const e = mesh.cellNeighborOffsets[q + 1]!;
        for (let i = s; i < e; i++) {
          const nb = mesh.cellNeighborIds[i]!;
          if (bfsStamp[nb] === id) continue;
          bfsStamp[nb] = id;
          // Resolution-invariant FMG Voronoi-BFS decay (`^hopScale` on BOTH drag AND jitter so
          // 8,000-cell and 32,000-cell worlds have identical physical continent sizes!).
          const stepMul = Math.pow(dragBase * (0.87 + rng.next() * 0.26), hopScale);
          let val = Math.pow(curChange, basePow) * stepMul;
          const x = cellX[nb]!;
          const y = cellY[nb]!;
          // Keep EVERY continent (including Continent 0!) from invading another continent's basin!
          if (contIdx >= 0) {
            let minOtherCenter = Infinity;
            for (let oi = 0; oi < contPlates.length; oi++) {
              if (oi === contIdx) continue;
              const op = contPlates[oi]!;
              const dc = Math.hypot(x - op.cx, y - op.cy);
              if (dc < minOtherCenter) minOtherCenter = dc;
            }
            const basinGuard = (isThree ? 0.34 : 0.42) + 0.065 * noise.fbm(x * 2.1 - contIdx * 4.3, y * 2.1 + contIdx * 5.7, 2);
            if (minOtherCenter < basinGuard) {
              if (minOtherCenter < (isThree ? 0.24 : 0.30)) continue;
              val *= smoothstep(isThree ? 0.24 : 0.30, basinGuard, minOtherCenter);
            }
          }
          if (prevLandDist) {
            const dPrev = prevLandDist[nb]!;
            if (dPrev < 0.105) continue;
            // Wildly FBM-warped ocean clearance (0.11..0.29) measured from earlier continents'
            // outer shelf (`h >= 16.5`) so any approaching peninsula tapers organically into open
            // sea well before `applyCoastalDetail` could ever bridge two shores — ZERO straight lines!
            const clearDist =
              0.205 +
              0.090 * noise.fbm(x * 1.9 + contIdx * 7.1 + 1.9, y * 1.9 - contIdx * 5.3 - 2.4, 3) +
              0.028 * detailNoise.fbm(x * 5.0 - contIdx * 4.7, y * 5.0 + contIdx * 6.1, 2);
            if (dPrev < clearDist) {
              val *= smoothstep(0.105, clearDist, dPrev);
            }
          }
          bfsChange[nb] = val;
          if (val > 0.85) {
            touched.push(nb);
            queue.push(nb);
          }
        }
      }

      for (let i = 0; i < touched.length; i++) {
        const c = touched[i]!;
        const delta = bfsChange[c]!;
        const cur = target[c]!;
        const hi = Math.max(cur, delta);
        const lo = Math.min(cur, delta);
        const blend = lo > 8 ? 0.16 : 0.03;
        target[c] = Math.min(maxCap, hi + lo * blend);
      }
    };

    let prevLandDist: Float32Array | null = null;
    const perContLandDists: Float32Array[] = [];

    for (let contIdx = 0; contIdx < contPlates.length; contIdx++) {
      const plate = contPlates[contIdx]!;
      const buf = new Float32Array(n);
      const coreCell = findNearestCell(plate.cx, plate.cy);
      const coreX = cellX[coreCell]!;
      const coreY = cellY[coreCell]!;

      // Pick a candidate offset cell that naturally steers toward open sea (away from ALL other continents)
      const pickOpenCell = (dx: number, dy: number, minX: number, maxX: number, minY: number, maxY: number): number => {
        const baseAng = Math.atan2(dy, dx);
        const rad = Math.hypot(dx, dy);
        const clearanceAt = (cell: number): number => {
          const cx = cellX[cell]!;
          const cy = cellY[cell]!;
          let minD = prevLandDist ? prevLandDist[cell]! : Infinity;
          for (let oi = 0; oi < contPlates.length; oi++) {
            if (oi === contIdx) continue;
            const op = contPlates[oi]!;
            const dc = Math.hypot(cx - op.cx, cy - op.cy) - (isThree ? 0.16 : 0.20);
            if (dc < minD) minD = dc;
          }
          return minD;
        };
        let bestCell = findNearestCell(clamp(coreX + dx, minX, maxX), clamp(coreY + dy, minY, maxY));
        let bestD = clearanceAt(bestCell);
        if (bestD >= 0.28) return bestCell;
        for (const rot of [0.55, -0.55, 1.1, -1.1, 1.8, -1.8, 2.5, -2.5]) {
          const rx = clamp(coreX + Math.cos(baseAng + rot) * rad, minX, maxX);
          const ry = clamp(coreY + Math.sin(baseAng + rot) * rad, minY, maxY);
          const cand = findNearestCell(rx, ry);
          const d = clearanceAt(cand);
          if (d > bestD) {
            bestD = d;
            bestCell = cand;
          }
        }
        return bestCell;
      };

      // 1. Asymmetric bent continental spine (head block + offset waist + tapering tail block)
      //    instead of a single round potato blob!
      const scale = isThree ? rng.range(0.78, 0.88) : rng.range(0.95, 1.05);
      const axisAngle = rng.range(0, Math.PI);
      const axX = Math.cos(axisAngle);
      const axY = Math.sin(axisAngle);
      const pxX = -axY;
      const pxY = axX;
      const bendSign = rng.next() < 0.5 ? 1 : -1;

      // Primary continental heart slightly offset along the spine
      const headCell = pickOpenCell(
        axX * rng.range(0.03, 0.08) * scale + pxX * bendSign * rng.range(0.01, 0.05) * scale,
        axY * rng.range(0.03, 0.08) * scale + pxY * bendSign * rng.range(0.01, 0.05) * scale,
        0.13 * R,
        0.87 * R,
        0.15,
        0.85,
      );
      sculptFreeHill(buf, headCell, isThree ? rng.range(43, 49) : rng.range(46, 52), coreBlobPower, prevLandDist, contIdx);

      // 2. Curved tectonic sub-blocks (broad northern/western shoulder + bent waist + tapering tail)
      const lobeTargets: Array<{ dx: number; dy: number; peak: [number, number]; pow: number }> = [
        {
          dx: axX * rng.range(0.11, 0.19) * scale - pxX * bendSign * rng.range(0.02, 0.07) * scale,
          dy: axY * rng.range(0.11, 0.19) * scale - pxY * bendSign * rng.range(0.02, 0.07) * scale,
          peak: isThree ? [38, 45] : [41, 48],
          pow: lobeBlobPower,
        },
        {
          dx: axX * rng.range(0.01, 0.08) * scale + pxX * bendSign * rng.range(0.09, 0.16) * scale,
          dy: axY * rng.range(0.01, 0.08) * scale + pxY * bendSign * rng.range(0.09, 0.16) * scale,
          peak: isThree ? [35, 42] : [38, 45],
          pow: lobeBlobPower,
        },
        {
          dx: -axX * rng.range(0.11, 0.20) * scale + pxX * bendSign * rng.range(0.03, 0.09) * scale,
          dy: -axY * rng.range(0.11, 0.20) * scale + pxY * bendSign * rng.range(0.03, 0.09) * scale,
          peak: isThree ? [35, 42] : [38, 45],
          pow: lobeBlobPower,
        },
        {
          dx: -axX * rng.range(0.16, 0.25) * scale - pxX * bendSign * rng.range(0.02, 0.08) * scale,
          dy: -axY * rng.range(0.16, 0.25) * scale - pxY * bendSign * rng.range(0.02, 0.08) * scale,
          peak: isThree ? [29, 37] : [33, 41],
          pow: capeBlobPower,
        },
      ];

      for (const lt of lobeTargets) {
        const cell = pickOpenCell(lt.dx, lt.dy, 0.11 * R, 0.89 * R, 0.13, 0.87);
        sculptFreeHill(buf, cell, rng.range(lt.peak[0], lt.peak[1]), lt.pow, prevLandDist, contIdx);
      }

      // 3. 3 dramatic asymmetric peninsulas / capes jutting organically into the open ocean
      const capeCount = 3;
      for (let k = 0; k < capeCount; k++) {
        const ang = axisAngle + (k / capeCount) * Math.PI * 2 + rng.range(-0.42, 0.42);
        const rad = rng.range(0.16, 0.26) * scale;
        const cell = pickOpenCell(Math.cos(ang) * rad, Math.sin(ang) * rad, 0.09 * R, 0.91 * R, 0.11, 0.89);
        sculptFreeHill(buf, cell, rng.range(31, 40), capeBlobPower, prevLandDist, contIdx);
      }

      // 4. 2 open-coastline bays / gulfs (carved strictly from the OUTER shoreline inward — NEVER
      //    interior pits or enclosed lagoons! Gives Hudson Bay / Gulf of Mexico / Bay of Biscay feel!)
      const coastCells: number[] = [];
      for (let c = 0; c < n; c++) {
        const b = buf[c]!;
        if (b >= 11 && b <= 19) coastCells.push(c);
      }
      const bayCount = isThree ? 2 : 3;
      for (let bi = 0; bi < bayCount && coastCells.length > 0; bi++) {
        const bayCenter = coastCells[rng.int(0, coastCells.length - 1)]!;
        const bx = cellX[bayCenter]!;
        const by = cellY[bayCenter]!;
        const bayRad = rng.range(0.065, 0.115) * scale;
        for (let c = 0; c < n; c++) {
          if (buf[c]! <= 0) continue;
          const x = cellX[c]!;
          const y = cellY[c]!;
          const d = Math.hypot(x - bx, y - by);
          const warp = 0.024 * detailNoise.fbm(x * 7.2 + bi * 5.1 + contIdx * 3.3, y * 7.2 - bi * 4.7, 2);
          if (d + warp < bayRad) {
            const cut = smoothstep(bayRad, bayRad * 0.12, d + warp);
            buf[c] = buf[c]! * (1 - 0.78 * cut);
          }
        }
      }

      // 5. Interior-only rolling upland plateaus (`h = 50..63` -> 480-1100m Brazilian/Ethiopian
      //    highlands) strictly inside existing continental land (`buf >= 17`) — ZERO coastal bloat!
      const p1x = coreX + axX * rng.range(0.02, 0.08) * scale + pxX * rng.range(-0.04, 0.04);
      const p1y = coreY + axY * rng.range(0.02, 0.08) * scale + pxY * rng.range(-0.04, 0.04);
      const p2x = coreX - axX * rng.range(0.03, 0.10) * scale - pxX * rng.range(-0.04, 0.04);
      const p2y = coreY - axY * rng.range(0.03, 0.10) * scale - pxY * rng.range(-0.04, 0.04);
      const pRad = isThree ? 0.14 : 0.18;
      for (let c = 0; c < n; c++) {
        const b = buf[c]!;
        if (b < 17) continue;
        const x = cellX[c]!;
        const y = cellY[c]!;
        const d1 = Math.hypot(x - p1x, y - p1y);
        const d2 = Math.hypot(x - p2x, y - p2y);
        const dome = Math.max(
          Math.exp(-(d1 * d1) / (pRad * pRad)),
          0.92 * Math.exp(-(d2 * d2) / (pRad * pRad)),
        );
        const ridgeMod = 0.70 + 0.50 * detailNoise.fbm(x * 6.2 + contIdx * 3.7, y * 6.2 - contIdx * 4.1, 3);
        const interiorMask = smoothstep(17, 26, b);
        const uplift = 32.0 * dome * clamp(ridgeMod, 0.30, 1.25) * interiorMask;
        if (uplift > 0.5) {
          buf[c] = Math.min(62.5, b + uplift);
        }
      }

      // Merge via `Math.max(gen.h, oceanBase + b)` so two underwater shelves NEVER sum into a fake land bridge!
      for (let c = 0; c < n; c++) {
        const b = buf[c]!;
        if (b > 0) {
          const candH = clamp(oceanBase[c]! + b, 0, 97);
          if (candH > gen.h[c]!) gen.h[c] = candH;
        }
      }

      // Track this continent's own coastal shelf distance (so offshore islands stay on open-ocean
      // flanks and never plug a narrow strait between two continents!)
      const thisContSeeds: number[] = [];
      const thisContInts: number[] = [];
      for (let c = 0; c < n; c++) {
        if (oceanBase[c]! + buf[c]! >= 16.5) {
          thisContSeeds.push(c);
          thisContInts.push(1);
        }
      }
      if (thisContSeeds.length > 0) {
        perContLandDists.push(
          propagateBoundaryField(mesh, cellX, cellY, thisContSeeds, thisContInts, 0.35).dist,
        );
      }

      // Update geodesic distance from ALL placed continental shelves (`gen.h >= 16.5`) so
      // `applyCoastalDetail` can NEVER bridge two continents across a shallow shelf!
      if (contIdx + 1 < contPlates.length) {
        const landSeeds: number[] = [];
        const landInts: number[] = [];
        for (let c = 0; c < n; c++) {
          if (gen.h[c]! >= 16.5) {
            landSeeds.push(c);
            landInts.push(1);
          }
        }
        if (landSeeds.length > 0) {
          prevLandDist = propagateBoundaryField(mesh, cellX, cellY, landSeeds, landInts, R + 1.5).dist;
        }
      }
    }

    // Natural offshore shelf island clusters (Britain / Japan / Madagascar / Caribbean feel)
    // Only spawn on open-ocean flanks (second-nearest continent >= 0.16 away) so an island NEVER
    // plugs a strait between two continents! Also mark narrow inter-continental strait ocean cells
    // so random volcanic arcs / hotspots don't accidentally weld two continents together.
    const straitBlock = new Uint8Array(n);
    continentsStraitBlock = straitBlock;
    const shelfCells: number[] = [];
    for (let c = 0; c < n; c++) {
      let d1 = Infinity;
      let d2 = Infinity;
      for (let k = 0; k < perContLandDists.length; k++) {
        const d = perContLandDists[k]![c]!;
        if (d < d1) {
          d2 = d1;
          d1 = d;
        } else if (d < d2) {
          d2 = d;
        }
      }
      if (d2 < 0.22 && gen.h[c]! < 19.5) {
        straitBlock[c] = 1;
        continue;
      }
      const h = gen.h[c]!;
      const eu = Math.min(cellU[c]!, 1 - cellU[c]!);
      const ev = Math.min(cellV[c]!, 1 - cellV[c]!);
      if (h < 9 || h > 16.0 || eu <= 0.11 || ev <= 0.11) continue;
      if (d2 >= 0.30) shelfCells.push(c);
    }
    const islandCount = rng.int(4, 6);
    const compactIslandPow = Math.pow(0.875, hopScale);
    for (let i = 0; i < islandCount && shelfCells.length > 0; i++) {
      const c = shelfCells[rng.int(0, shelfCells.length - 1)]!;
      const ibuf = new Float32Array(n);
      sculptFreeHill(ibuf, c, rng.range(22, 30), compactIslandPow, null, -1, 34.0);
      for (let j = 0; j < n; j++) {
        if (ibuf[j]! > 0 && straitBlock[j] === 0) {
          const candH = clamp(oceanBase[j]! + ibuf[j]!, 0, 97);
          if (candH > gen.h[j]!) gen.h[j] = candH;
        }
      }
    }

    // Rim-only FBM-indented coastal water margin (leaves the entire interior 100% full height so
    // continents keep rich uplands and natural land fraction without needing ocean-draining shifts!)
    for (let c = 0; c < n; c++) {
      const u = cellU[c]!;
      const v = cellV[c]!;
      const fbmEdge = 0.028 * noise.fbm(cellX[c]! * 4.2 + 1.7, cellY[c]! * 4.2 - 2.3, 3);
      const rimDist = Math.min(u, 1 - u, v, 1 - v) + fbmEdge;
      if (rimDist < 0.12) {
        const t = smoothstep(0.032, 0.12, rimDist);
        gen.h[c] = 5.5 + (gen.h[c]! - 5.5) * t;
      }
    }
  } else if (tpl === 'pangea') {
    // Solid sprawling central supercontinent sculpted with overlapping FMG hills + eastern Tethys bay
    for (let i = 0; i < 10; i++) {
      const tx = rng.range(0.18, 0.56) * R;
      const ty = rng.range(0.18, 0.82);
      sculptPlateHill(findNearestCell(tx, ty), rng.range(44, 60), 0, 0);
    }
    for (let i = 0; i < 9; i++) {
      const tx = rng.range(0.44, 0.82) * R;
      const ty = rng.range(0.18, 0.82);
      sculptPlateHill(findNearestCell(tx, ty), rng.range(42, 58), 0, 0);
    }
    // Open-sided eastern Tethys embayment + gentle coastal bays
    for (let i = 0; i < 3; i++) {
      const tx = rng.range(0.70, 0.90) * R;
      const ty = rng.range(0.38, 0.62);
      sculptPit(findNearestCell(tx, ty), rng.range(24, 38), shelfBlobPower);
    }
  } else if (tpl === 'old-world') {
    // Eurasia + Afro-Arabia reaching N/E/S borders, open western ocean & deep Mediterranean/Black sea bays
    for (let i = 0; i < 8; i++) {
      sculptPlateHill(findNearestCell(rng.range(0.46, 0.96) * R, rng.range(0.10, 0.90)), rng.range(42, 56), 0, 0);
    }
    for (let i = 0; i < 6; i++) {
      sculptPlateHill(findNearestCell(rng.range(0.24, 0.74) * R, rng.range(0.60, 0.94)), rng.range(38, 52), 0, 0);
    }
    for (let i = 0; i < 5; i++) {
      sculptPlateHill(findNearestCell(rng.range(0.26, 0.76) * R, rng.range(0.06, 0.36)), rng.range(36, 50), 0, 0);
    }
    // Deep western Atlantic ocean + central Mediterranean & Black Sea bays bringing moisture inland
    for (let i = 0; i < 4; i++) {
      sculptPit(findNearestCell(rng.range(0.02, 0.20) * R, rng.range(0.10, 0.90)), rng.range(24, 38));
    }
    for (let i = 0; i < 4; i++) {
      sculptPit(findNearestCell(rng.range(0.22, 0.66) * R, rng.range(0.38, 0.62)), rng.range(24, 38), shelfBlobPower);
    }
  } else if (tpl === 'shattered') {
    // 6-7 clearly separated continental fragments sculpted with compact FMG hills
    for (const plate of plates) {
      if (plate.crustKind !== 'continental') continue;
      const pCells = plateCells[plate.id]!.filter((c) => {
        const eu = Math.min(cellU[c]!, 1 - cellU[c]!);
        const ev = Math.min(cellV[c]!, 1 - cellV[c]!);
        return eu > 0.12 && ev > 0.12 && riftClearField.dist[c]! >= regime.riftClearance * 0.85;
      });
      if (pCells.length === 0) continue;
      const cnt = rng.int(3, 4);
      for (let k = 0; k < cnt; k++) {
        const seed = pCells[rng.int(0, pCells.length - 1)]!;
        sculptPlateHill(seed, rng.range(32, 46), plate.id, regime.riftClearance, shelfBlobPower);
      }
    }
  } else {
    // fractious: active tectonic mosaic across open borders
    for (const plate of plates) {
      if (plate.crustKind !== 'continental') continue;
      const pCells = plateCells[plate.id]!.filter(
        (c) => riftClearField.dist[c]! >= regime.riftClearance * 0.75,
      );
      if (pCells.length === 0) continue;
      const cnt = rng.int(3, 4);
      for (let k = 0; k < cnt; k++) {
        const seed = pCells[rng.int(0, pCells.length - 1)]!;
        sculptPlateHill(seed, rng.range(34, 48), plate.id, regime.riftClearance, shelfBlobPower);
      }
    }
    for (let i = 0; i < 4; i++) {
      sculptPit(findNearestCell(rng.range(0.14, 0.86) * R, rng.range(0.14, 0.86)), rng.range(22, 34), shelfBlobPower);
    }
  }

  // --- 4B. Sculpt sharp branching FMG Mountain Ranges guided by REAL tectonic boundaries! ---
  const volcanoCandidateScore = new Float32Array(n);
  const volcanoCandidateSetting = new Uint8Array(n);
  const orog = regime.orogenyScale;

  /**
   * Finds connected clusters of land cells inside an active tectonic orogenic belt and traces
   * authentic FMG mountain spines (`sculptTectonicRidge`) with passes & lateral spurs!
   */
  const sculptBeltRanges = (
    beltMask: Uint8Array,
    peakRange: [number, number],
    maxRanges: number,
    minSpan: number,
    volcSettingCode: number,
    saltOffset: number,
  ): number => {
    const visited = new Uint8Array(n);
    const clusters: number[][] = [];
    for (let c = 0; c < n; c++) {
      if (beltMask[c] === 0 || visited[c] === 1) continue;
      visited[c] = 1;
      const q = [c];
      for (let qi = 0; qi < q.length; qi++) {
        const u = q[qi]!;
        const s = mesh.cellNeighborOffsets[u]!;
        const e = mesh.cellNeighborOffsets[u + 1]!;
        for (let i = s; i < e; i++) {
          const nb = mesh.cellNeighborIds[i]!;
          if (beltMask[nb] === 1 && visited[nb] === 0) {
            visited[nb] = 1;
            q.push(nb);
          }
        }
      }
      if (q.length >= 6) clusters.push(q);
    }

    clusters.sort((a, b) => b.length - a.length);
    let built = 0;
    const usedPlatesForCall = new Set<number>();

    for (let ci = 0; ci < clusters.length && built < maxRanges; ci++) {
      const comp = clusters[ci]!;
      const domPlate = plateIdArr[comp[0]!]!;
      if ((tpl === 'continents' || tpl === 'continent') && usedPlatesForCall.has(domPlate)) {
        continue;
      }
      // Approximate diameter endpoints of this tectonic belt cluster
      const p0 = comp[0]!;
      let endA = p0;
      let maxD = -1;
      for (const c of comp) {
        const d = Math.hypot(cellX[c]! - cellX[p0]!, cellY[c]! - cellY[p0]!);
        if (d > maxD) {
          maxD = d;
          endA = c;
        }
      }
      let endB = endA;
      maxD = -1;
      for (const c of comp) {
        const d = Math.hypot(cellX[c]! - cellX[endA]!, cellY[c]! - cellY[endA]!);
        if (d > maxD) {
          maxD = d;
          endB = c;
        }
      }
      if (maxD < minSpan) continue;

      // Pick a gently deflected interior waypoint inside the cluster so the cordillera arcs naturally
      // (mild bend <= 0.14 prevents U-turn horseshoe mountain rings!)
      const midX = 0.5 * (cellX[endA]! + cellX[endB]!);
      const midY = 0.5 * (cellY[endA]! + cellY[endB]!);
      const dx = cellX[endB]! - cellX[endA]!;
      const dy = cellY[endB]! - cellY[endA]!;
      const bend = rng.range(-0.14, 0.14);
      const wpCell = findNearestCell(midX - dy * bend, midY + dx * bend, comp);

      const used = new Set<number>();
      const s1 = walkSpine(endA, wpCell, used, true, beltMask);
      const s2 = walkSpine(wpCell, endB, used, true, beltMask);
      const spine = [...s1, ...s2.slice(1)];
      if (spine.length >= 4) {
        sculptTectonicRidge(
          spine,
          rng.range(peakRange[0], peakRange[1]) * orog,
          saltOffset + built,
          true,
          volcSettingCode,
          volcanoCandidateScore,
          volcanoCandidateSetting,
        );
        usedPlatesForCall.add(domPlate);
        built++;
      }
    }
    return built;
  };

  // 1) Leading-edge inland subduction cordilleras (Andes/Rockies style: ONLY on the continent's
  //    true advancing flank `leadAlign >= 0.35`, offset cleanly inland 0.040..0.160, NEVER wrapping
  //    into a 180-270° volcanic crater rim!)
  const subBeltMask = new Uint8Array(n);
  for (let c = 0; c < n; c++) {
    const d = subContField.dist[c]!;
    if (gen.h[c]! >= 20.5 && d >= 0.038 && d <= 0.160) {
      const p = plates[plateIdArr[c]! - 1]!;
      const vLen = Math.hypot(p.vx, p.vy);
      if (vLen > 0.05 && (tpl === 'continents' || tpl === 'continent')) {
        const relX = cellX[c]! - p.cx;
        const relY = cellY[c]! - p.cy;
        const rLen = Math.hypot(relX, relY) || 1;
        const leadAlign = (relX * p.vx + relY * p.vy) / (rLen * vLen);
        if (leadAlign < 0.35) continue;
      }
      subBeltMask[c] = 1;
    }
  }
    // Only build the E-W Alpine/Himalayan collision suture on `old-world` (no vertical coastal
    // rain-shadow wall blocking subtropical trade winds across Eurasia/Africa).
    if (tpl === 'old-world') {
      subBeltMask.fill(0);
    }
    const subRangesBuilt = sculptBeltRanges(subBeltMask, [46, 62], 4, 0.09, 1, 10);

  // 2) Continent-continent collision sutures (Himalayan/Alpine spines)
  const collBeltMask = new Uint8Array(n);
  for (let c = 0; c < n; c++) {
    if (gen.h[c]! >= 20.0 && collisionField.dist[c]! <= 0.085) {
      collBeltMask[c] = 1;
    }
  }
  const collRangesBuilt = sculptBeltRanges(collBeltMask, [50, 66], 3, 0.08, 0, 30);

  // 3) Ancient craton interior ranges (Appalachian / Ural style) on broad continents so every world
  //    has realistic interior mountain divides even on quieter passive plates!
  //    Skip on `old-world` when its E-W collision belt is already built so prevailing westerlies
  //    aren't blocked by an artificial N-S western rain-shadow wall across subtropical Eurasia/Africa.
  const targetInteriorRanges =
    tpl === 'old-world' && subRangesBuilt + collRangesBuilt >= 1
      ? 0
      : subRangesBuilt + collRangesBuilt < 2
        ? 3
        : 1;
  let interiorBuilt = 0;
  for (const plate of plates) {
    if (interiorBuilt >= targetInteriorRanges) break;
    if (plate.crustKind !== 'continental') continue;
    const landCells = plateCells[plate.id]!.filter((c) => gen.h[c]! >= 20.5);
    if (landCells.length < 20) continue;
    let bestA = -1;
    let bestB = -1;
    let bestD = 0;
    for (let attempt = 0; attempt < 30; attempt++) {
      const a = landCells[rng.int(0, landCells.length - 1)]!;
      const b = landCells[rng.int(0, landCells.length - 1)]!;
      const d = Math.hypot(cellX[b]! - cellX[a]!, cellY[b]! - cellY[a]!);
      if (d >= 0.12 && d <= 0.44 && d > bestD) {
        bestA = a;
        bestB = b;
        bestD = d;
      }
    }
    if (bestA >= 0 && bestB >= 0) {
      const midX = 0.5 * (cellX[bestA]! + cellX[bestB]!);
      const midY = 0.5 * (cellY[bestA]! + cellY[bestB]!);
      const dx = cellX[bestB]! - cellX[bestA]!;
      const dy = cellY[bestB]! - cellY[bestA]!;
      const bend = rng.range(-0.26, 0.26);
      const wpCell = findNearestCell(midX - dy * bend, midY + dx * bend, landCells);
      const used = new Set<number>();
      const s1 = walkSpine(bestA, wpCell, used, true);
      const s2 = walkSpine(wpCell, bestB, used, true);
      const peakRng: [number, number] = subRangesBuilt + collRangesBuilt < 2 ? [46, 62] : [26, 38];
      sculptTectonicRidge(
        [...s1, ...s2.slice(1)],
        rng.range(peakRng[0], peakRng[1]) * orog,
        60 + interiorBuilt,
        true,
        0,
        volcanoCandidateScore,
        volcanoCandidateSetting,
      );
      interiorBuilt++;
    }
  }

  // --- 4C. Tectonic ocean bathymetry, volcanic island arcs, rifts, hotspots & seismic hazard ---
  const seismicArr = cells.seismicHazard;
  const arcScale = regime.islandArcScale;

  for (let c = 0; c < n; c++) {
    const x = cellX[c]!;
    const y = cellY[c]!;
    const u = cellU[c]!;
    const v = cellV[c]!;
    let h = gen.h[c]!;
    const isOcean = h < 19.5;
    const fbmMed = detailNoise.fbm(x * 7.6 - 2.1, y * 7.6 + 5.7, 2);
    const ridgeN = detailNoise.ridge(x * 8.4 + 1.5, y * 8.4 - 6.2, 3);
    const arcBead = detailNoise.fbm(x * 12.0 - 4.2, y * 12.0 + 8.6, 2) * 0.5 + 0.5;

    let seis = 0;
    let volcScore = volcanoCandidateScore[c]!;
    let volcSetting = volcanoCandidateSetting[c]!;

    // Mid-ocean ridge bathymetry (stays cleanly underwater)
    const dRidge = ridgeField.dist[c]!;
    if (isOcean && dRidge < 0.22) {
      const iRidge = ridgeField.intensity[c]!;
      const thermal = Math.exp(-dRidge / 0.09);
      const axialNotch = dRidge < 0.014 ? -1.6 * (1 - dRidge / 0.014) : 0;
      h = Math.min(16.5, h + (5.8 * thermal + axialNotch) * (0.65 + 0.35 * iRidge));
      seis = Math.max(seis, (64 + 38 * iRidge) * Math.exp(-dRidge / 0.03));
    }

    // Divergent spreading clearance ONLY on non-`continents` regimes (`shattered`, `fractious`);
    // `continents` grows each continent independently in open ocean with ZERO eraser channels!
    if (tpl !== 'continents' && tpl !== 'continent' && regime.riftClearance > 0.02) {
      const dClear = riftClearField.dist[c]!;
      const pid = plateIdArr[c]!;
      const bankMod = clamp(
        0.98 + 0.56 * noise.fbm(x * 2.8 + pid * 3.7, y * 2.8 - pid * 2.9, 3),
        0.48,
        1.55,
      );
      const effClear = regime.riftClearance * bankMod;
      if (dClear < effClear) {
        const tClear = smoothstep(effClear, effClear * 0.08, dClear);
        const oceanFloor = 5.0 + Math.max(0, fbmMed) * 3.8;
        h = h * (1 - tClear) + Math.min(h, oceanFloor) * tClear;
      }
    }

    // Offshore subduction trench
    const dSubOcean = subOceanField.dist[c]!;
    if (isOcean && dSubOcean < 0.095) {
      const iSub = subOceanField.intensity[c]!;
      const trench = Math.exp(-Math.pow((dSubOcean - 0.026) / 0.024, 2));
      h -= 3.8 * trench * iSub;
      seis = Math.max(seis, (182 + 70 * iSub) * Math.exp(-dSubOcean / 0.04));
    }

    // Subduction zone seismicity & volcanic arc score on overriding continental plate
    const dSubCont = subContField.dist[c]!;
    if (dSubCont < 0.20 && !isOcean) {
      const iSub = Math.max(0.45, subContField.intensity[c]!);
      seis = Math.max(seis, (175 + 78 * iSub) * Math.exp(-dSubCont / 0.072));
      const arcBand = Math.exp(-Math.pow((dSubCont - 0.068) / 0.036, 2));
      const vSub = arcBand * iSub * (0.45 + 0.55 * ridgeN);
      if (vSub > volcScore) {
        volcScore = vSub;
        volcSetting = 1;
      }
    }

    // Beaded oceanic volcanic island arc (compact volcanic cones well inside the water rim)
    const dArc = subArcField.dist[c]!;
    const arcRimOk =
      (!regime.seaRinged || Math.min(u, 1 - u, v, 1 - v) > 0.11) &&
      (!continentsStraitBlock || continentsStraitBlock[c] === 0);
    if (isOcean && dArc < 0.11 && arcRimOk) {
      const iArc = Math.max(0.40, subArcField.intensity[c]!);
      const arcBand = Math.exp(-Math.pow((dArc - 0.040) / 0.016, 2));
      const submergedRidge = 6.5 * arcBand * iArc;
      const islandCone = smoothstep(0.62, 0.88, arcBead * 0.68 + ridgeN * 0.36);
      const emergentPeak = 20.0 * islandCone * arcBand * iArc * arcScale;
      h += submergedRidge + emergentPeak;
      seis = Math.max(seis, (152 + 70 * iArc) * Math.exp(-dArc / 0.045));
      const vArc = arcBand * iArc * islandCone;
      if (vArc > volcScore) {
        volcScore = vArc;
        volcSetting = 2;
      }
    }

    // Collision belt seismicity
    const dColl = collisionField.dist[c]!;
    if (dColl < 0.18 && !isOcean) {
      const iColl = Math.max(0.45, collisionField.intensity[c]!);
      seis = Math.max(seis, (150 + 82 * iColl) * Math.exp(-dColl / 0.072));
    }

    // Continental rift valley (gentle East-African-Rift trough + shoulders, NEVER an atoll lagoon!)
    const dRift = riftField.dist[c]!;
    if (dRift < 0.095 && !isOcean) {
      const iRift = riftField.intensity[c]!;
      const valley = Math.exp(-dRift / 0.018);
      const shoulder = Math.exp(-Math.pow((dRift - 0.040) / 0.022, 2));
      h = Math.max(21.2, h - 6.5 * valley * iRift) + 5.5 * shoulder * iRift;
      seis = Math.max(seis, (108 + 52 * iRift) * Math.exp(-dRift / 0.045));
      const vRift = (0.72 * valley + 0.48 * shoulder) * iRift;
      if (vRift > volcScore) {
        volcScore = vRift;
        volcSetting = 3;
      }
    }

    // Transform fault scarp & linear seismic zone
    const dTrans = transformField.dist[c]!;
    if (dTrans < 0.065) {
      const iTrans = transformField.intensity[c]!;
      const scarp = Math.exp(-dTrans / 0.018);
      h += (fbmMed > 0 ? 3.2 : -2.8) * scarp * iTrans;
      seis = Math.max(seis, (136 + 68 * iTrans) * Math.exp(-dTrans / 0.032));
    }

    // Mantle hotspot volcanic chains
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
        if (along >= -0.04 && along <= hs.trailLen && across < 0.055) {
          const age = clamp(along / hs.trailLen, 0, 1);
          const pulse = 0.52 + 0.48 * Math.cos(along * 74.0 + hi * 2.1);
          const swell = Math.exp(-(across * across) / 0.00048) * (1 - age * 0.72) * pulse;
          const headBonus = Math.exp(-(dx * dx + dy * dy) / 0.00072);
          const boost = (15.5 * swell + 20.0 * headBonus) * hs.strength;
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

    gen.h[c] = clamp(h, 0, 97);
    const seisNoise = 0.88 + 0.24 * detailNoise.noise2D(x * 9.0 + 3.1, y * 9.0 - 2.7);
    seismicArr[c] = Math.round(clamp(seis * seisNoise, 0, 255));
    volcanoCandidateScore[c] = volcScore;
    volcanoCandidateSetting[c] = volcSetting;
  }

  // 5. Authentic FMG coastal detail & smooth!
  //    Gives crisp multi-scale fractal bays, headlands & peninsulas while keeping interiors solid!
  gen.applyCoastalDetail(tpl === 'continents' || tpl === 'continent' ? 11.0 : 10.0);
  gen.smooth(2.0);
  if (tpl === 'pangea') {
    gen.mask(1.16);
  } else if (tpl === 'shattered') {
    gen.mask(1.12);
  } else if (regime.seaRinged) {
    // Gentle outer sea-ringed boundary guard (the FBM coastal indent mask already ran before Step 4B,
    // so mountain peaks keep their full un-squished alpine elevation!).
    for (let c = 0; c < n; c++) {
      const rawEdge = Math.min(cellU[c]!, 1 - cellU[c]!, cellV[c]!, 1 - cellV[c]!);
      if (mesh.cellBoundaryFlags[c] === 1 || rawEdge < 0.018) {
        gen.h[c] = Math.min(gen.h[c]!, 6.0);
      } else if (rawEdge < 0.055) {
        const t = smoothstep(0.018, 0.055, rawEdge);
        gen.h[c] = 5.0 + (gen.h[c]! - 5.0) * t;
      }
      // Keep existing shallow-sea cells in narrow inter-continental straits strictly underwater
      // (<= 15.0 turquoise shelf, invisible!) so `applyCoastalDetail` / `smooth` / `calibrateSeaContour`
      // never weld two capes together!
      if (continentsStraitBlock && continentsStraitBlock[c] === 1 && gen.h[c]! >= 15.8) {
        gen.h[c] = 15.0;
      }
    }
  }

  // Sync per-cell crust type from sculpted terrain
  for (let c = 0; c < n; c++) {
    const h = gen.h[c]!;
    if (h >= 20) crustTypeArr[c] = 2;
    else if (h >= 12) crustTypeArr[c] = 1;
    else crustTypeArr[c] = 0;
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
    const name = generateInitialVolcanoName(rng, kind, usedNames);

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
 * Finalizes volcano elevations and cleans 1-cell coastal spikes after sea-contour calibration.
 * Preserves natural FMG asymmetric shelf bathymetry (no artificial uniform cyan halo!).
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

  // 2. Two-ring offshore trench guard so deep abyssal cliffs don't sit directly on the beach
  //    (preserves asymmetric BFS shelves while keeping coastal terrain-surface interpolation >= 0 m).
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
