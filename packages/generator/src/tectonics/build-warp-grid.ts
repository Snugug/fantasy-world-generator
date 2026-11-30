// `TectonicTemplateId`, `TectonicRegimeConfig`, `clamp`, `smoothstep`, `PlateSeed`, `ContinentTier` and what goes with them.
import { createNoise2D } from '../noise.js';
import type { LandmassTemplate, Prng, TectonicCrustKind, VolcanoKind } from '@fantasy-maps/core';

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

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

export interface PlateSeed {
  x: number;
  y: number;
  weight: number;
}

export type ContinentTier = 'primary' | 'secondary' | 'micro' | 'none';

export interface InternalPlate {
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

export interface Hotspot {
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

export function generatePlateName(rng: Prng, crustKind: TectonicCrustKind, used: Set<string>): string {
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

export function generateInitialVolcanoName(rng: Prng, kind: VolcanoKind, used: Set<string>): string {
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

export function plateVelocityAt(plate: InternalPlate, x: number, y: number): [number, number] {
  const vx = plate.vx - plate.omega * (y - plate.pivotY);
  const vy = plate.vy + plate.omega * (x - plate.pivotX);
  return [vx, vy];
}

/**
 * Fast bilinearly interpolated domain-warp grid for organic curved plate boundaries
 * (no straight Voronoi polygons, no round ocean bubbles).
 */
export interface WarpGrid {
  readonly cols: number;
  readonly rows: number;
  readonly minX: number;
  readonly minY: number;
  readonly invSpanX: number;
  readonly invSpanY: number;
  readonly dx: Float32Array;
  readonly dy: Float32Array;
}

export function buildWarpGrid(R: number, noise: ReturnType<typeof createNoise2D>): WarpGrid {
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

export function sampleGrid(arr: Float32Array, g: WarpGrid, x: number, y: number): number {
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
export interface RiftAxis {
  ox: number;
  oy: number;
  nx: number;
  ny: number;
  tx: number;
  ty: number;
}
