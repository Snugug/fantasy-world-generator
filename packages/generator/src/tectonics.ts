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
    targetLandFrac: [0.27, 0.37],
    seaRinged: true,
    plateCount: [10, 16],
    riftClearance: 0.095,
    orogenyScale: 1.14,
    islandArcScale: 0.85,
    volcanoCount: [10, 22],
  },
  continent: {
    targetLandFrac: [0.27, 0.37],
    seaRinged: true,
    plateCount: [10, 16],
    riftClearance: 0.095,
    orogenyScale: 1.14,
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

function generateVolcanoName(rng: Prng, kind: VolcanoKind, used: Set<string>): string {
  for (let attempt = 0; attempt < 32; attempt++) {
    const core = rng.pick(VOLCANO_STEMS_A) + rng.pick(VOLCANO_STEMS_B);
    let label: string;
    if (kind === 'caldera') {
      label = rng.next() < 0.65 ? `${core} Caldera` : `Lake ${core}`;
    } else if (kind === 'rift-fissure') {
      label = rng.next() < 0.6 ? `${core} Fissure` : `${core} Rift`;
    } else if (kind === 'shield') {
      label = rng.next() < 0.55 ? `Mauna ${core}` : `Mount ${core}`;
    } else {
      label = rng.next() < 0.72 ? `Mount ${core}` : `${core} Peak`;
    }
    if (!used.has(label)) {
      used.add(label);
      return label;
    }
  }
  const fallback = `Mount Volc-${used.size + 1}`;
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
    // 1. Organically relaxed 4x3 interlocking plate grid (NO round ocean bubble, NO Earth clones)
    const cols = 4;
    const rows = 3;
    const rawPts: Array<{ x: number; y: number }> = [];
    for (let gy = 0; gy < rows; gy++) {
      for (let gx = 0; gx < cols; gx++) {
        const px = ((gx + 0.5 + rng.range(-0.32, 0.32)) / cols) * (R * 1.06) - 0.03 * R;
        const py = ((gy + 0.5 + rng.range(-0.32, 0.32)) / rows) * 1.06 - 0.03;
        rawPts.push({ x: px, y: py });
      }
    }
    const minSep = Math.sqrt((R * 1.06 * 1.06) / rawPts.length) * 0.74;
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
        rawPts[i]!.x = clamp(rawPts[i]!.x + fx, -0.05 * R, 1.05 * R);
        rawPts[i]!.y = clamp(rawPts[i]!.y + fy, -0.05, 1.05);
      }
    }

    // 2. Coherent mantle convection spreading axis across N-S and diagonal angles (avoiding flat
    //    E-W splits that pinch continents into skinny top/bottom strips on widescreen 16:9 maps!),
    //    passing near the interior so BOTH hemispheres have generous continental room.
    const riftAngle = rng.range(-0.36 * Math.PI, 0.36 * Math.PI);
    const riftNx = Math.cos(riftAngle);
    const riftNy = Math.sin(riftAngle);
    const riftTx = -riftNy;
    const riftTy = riftNx;
    const riftOx = rng.range(0.44, 0.56) * R;
    const riftOy = rng.range(0.44, 0.56);
    const globalShear = rng.range(-0.18, 0.18);
    riftAxis = { ox: riftOx, oy: riftOy, nx: riftNx, ny: riftNy, tx: riftTx, ty: riftTy };

    // 3. Classify 2-3 chunky, well-spaced interior continental plates balanced across BOTH sides
    //    of the spreading axis so EVERY continent has broad interior room — NEVER pinched against
    //    the water rim into a thin curved banana/atoll arc, and NEVER a Pangea + tiny island!
    const annotated = rawPts.map((pt, idx) => {
      const sideSigned = (pt.x - riftOx) * riftNx + (pt.y - riftOy) * riftNy;
      const u = pt.x / R;
      const v = pt.y;
      const edgeClear = Math.min(u, 1 - u, v, 1 - v);
      const dxE = Math.abs((u - 0.5) / 0.38);
      const dyE = Math.abs((v - 0.5) / 0.36);
      const ellipR = Math.pow(Math.pow(dxE, 3.0) + Math.pow(dyE, 3.0), 1 / 3.0);
      const riftOffset = Math.abs(sideSigned);
      // Strongly prefer plates well inside the superellipse water rim and cleanly offset from the rift
      const contFit =
        (ellipR < 0.88 ? 1.8 : -2.8) -
        ellipR * 1.6 +
        Math.min(0.42, riftOffset) * 1.8 -
        Math.max(0, 0.20 - edgeClear) * 4.0;
      return { idx, pt, sideSigned, edgeClear, ellipR, riftOffset, contFit };
    });

    const sideA = annotated
      .filter((a) => a.sideSigned > 0.08 && a.ellipR < 0.94)
      .sort((a, b) => b.contFit - a.contFit);
    const sideB = annotated
      .filter((a) => a.sideSigned < -0.08 && a.ellipR < 0.94)
      .sort((a, b) => b.contFit - a.contFit);
    const allSorted = [...annotated].sort((a, b) => b.contFit - a.contFit);

    const contIndices: number[] = [];
    const contSet = new Set<number>();
    // 2 or 3 well-spaced major continental plates give each continent full breadth without
    // squeezing a 4th plate into a skinny curved sliver against the northern/southern edge
    const targetCont = rng.next() < 0.45 ? 2 : 3;
    const countA = targetCont === 2 ? 1 : rng.next() < 0.5 ? 2 : 1;
    const countB = targetCont - countA;

    const minContSep = targetCont === 2 ? 0.48 : 0.40;
    const isFarEnough = (idx: number): boolean => {
      const pt = rawPts[idx]!;
      for (const prev of contIndices) {
        if (Math.hypot(pt.x - rawPts[prev]!.x, pt.y - rawPts[prev]!.y) < minContSep) {
          return false;
        }
      }
      return true;
    };

    const pickFrom = (list: typeof sideA, want: number) => {
      const pool = list.slice(0, Math.min(list.length, want + 2));
      // Mild shuffle among top interior candidates for seed variety without picking cramped edge plates
      if (pool.length >= 2 && rng.next() < 0.5) {
        const tmp = pool[0]!;
        pool[0] = pool[1]!;
        pool[1] = tmp;
      }
      let picked = 0;
      for (let i = 0; i < pool.length && picked < want; i++) {
        const idx = pool[i]!.idx;
        if (!contSet.has(idx) && isFarEnough(idx)) {
          contSet.add(idx);
          contIndices.push(idx);
          picked++;
        }
      }
      // Fallback without minContSep if a hemisphere had only tightly packed plates
      for (let i = 0; i < list.length && picked < want; i++) {
        const idx = list[i]!.idx;
        if (!contSet.has(idx)) {
          contSet.add(idx);
          contIndices.push(idx);
          picked++;
        }
      }
    };
    pickFrom(sideA, countA);
    pickFrom(sideB, countB);
    for (const item of allSorted) {
      if (contSet.size >= targetCont) break;
      if (!contSet.has(item.idx) && isFarEnough(item.idx)) {
        contSet.add(item.idx);
        contIndices.push(item.idx);
      }
    }
    for (const item of allSorted) {
      if (contSet.size >= targetCont) break;
      if (!contSet.has(item.idx)) {
        contSet.add(item.idx);
        contIndices.push(item.idx);
      }
    }

    // Balance continental tiers across BOTH sides of the primary ocean rift:
    // the side with fewer plates gets primary weight so both hemispheres carry genuine major continents
    const tierByRawIdx = new Map<number, ContinentTier>();
    const contsA = contIndices.filter((i) => annotated[i]!.sideSigned >= 0);
    const contsB = contIndices.filter((i) => annotated[i]!.sideSigned < 0);
    for (const group of [contsA, contsB]) {
      if (group.length === 1) {
        tierByRawIdx.set(group[0]!, 'primary');
      } else if (group.length >= 2) {
        tierByRawIdx.set(group[0]!, 'primary');
        for (let k = 1; k < group.length; k++) {
          tierByRawIdx.set(group[k]!, 'secondary');
        }
      }
    }
    // Slight natural asymmetry between 2-continent worlds (e.g. 58/42 instead of identical twins)
    if (contsA.length === 1 && contsB.length === 1) {
      if (rng.next() < 0.5) tierByRawIdx.set(contsB[0]!, 'secondary');
      else tierByRawIdx.set(contsA[0]!, 'secondary');
    }

    // 4. Create continental plates first (drifting away from the primary spreading axis), then
    //    assign oceanic plates physically: leading oceanic plates subduct cleanly under advancing
    //    continents while trailing/central oceanic plates flow passively with the spreading cell.
    const createdByRawIdx: Array<InternalPlate | undefined> = new Array(rawPts.length);
    const sideOfPlate = new Map<number, number>();
    const contSpecs: Array<{ x: number; y: number; vx: number; vy: number }> = [];

    for (let i = 0; i < rawPts.length; i++) {
      if (!contSet.has(i)) continue;
      const { pt, sideSigned } = annotated[i]!;
      const sign = sideSigned >= 0 ? 1 : -1;
      const tier = tierByRawIdx.get(i) ?? 'secondary';
      // Gently nudge outer continental plate centers inward so every continent has full interior room
      const px = clamp(pt.x, 0.22 * R, 0.78 * R);
      const py = clamp(pt.y, 0.27, 0.73);
      const speed = rng.range(0.56, 0.84);
      const tanDrift = rng.range(-0.26, 0.26) + globalShear;
      const vx = riftNx * sign * speed + riftTx * tanDrift;
      const vy = riftNy * sign * speed + riftTy * tanDrift;
      const weight = tier === 'primary' ? rng.range(1.18, 1.32) : rng.range(1.06, 1.18);
      // Compact sub-seed spread (0.14/0.11 instead of 0.25/0.21) keeps continental plates chunky
      // and broad rather than skinny curved strips
      const p = addPlate(px, py, 'continental', vx, vy, weight, tier === 'primary' ? 0.14 : 0.11, tier, sign as -1 | 1);
      createdByRawIdx[i] = p;
      sideOfPlate.set(p.id, sign);
      contSpecs.push({ x: px, y: py, vx, vy });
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
      if (leadCont && bestLeadDot > 0.12) {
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
      const spd = rng.range(0.36, 0.60);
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
      const p = addPlate(pt.x, pt.y, 'oceanic', vx, vy, rng.range(0.90, 1.06), 0.25, 'none', sign as -1 | 1);
      createdByRawIdx[i] = p;
      sideOfPlate.set(p.id, sign);
    }

    // 4 lightweight outer abyssal rim plates beyond the frame so outward-drifting continents
    // always meet real subducting oceanic lithosphere (never an unplated sheet edge).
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
      addPlate(ax, ay, 'oceanic', vx, vy, 0.78, 0.22, 'none', sign as -1 | 1);
    }

    // 5. Mark divergent spreading pairs across the primary rift AND same-side continental pairs
    //    when a hemisphere has >=2 plates vs 1 opposite plate (preventing 80/20 Pangea-bias while
    //    still allowing occasional same-side collisions or isthmuses on balanced 2v2 worlds!)
    const contPlates = createdByRawIdx.filter((p): p is InternalPlate => p != null && p.crustKind === 'continental');
    const sideCountA = contPlates.filter((p) => sideOfPlate.get(p.id) === 1).length;
    const sideCountB = contPlates.filter((p) => sideOfPlate.get(p.id) === -1).length;
    for (let i = 0; i < contPlates.length; i++) {
      for (let j = i + 1; j < contPlates.length; j++) {
        const a = contPlates[i]!;
        const b = contPlates[j]!;
        const sA = sideOfPlate.get(a.id)!;
        const sB = sideOfPlate.get(b.id)!;
        if (sA !== sB) {
          divergentPairs.add(pairKey(a.id, b.id));
        } else {
          const ownCount = sA === 1 ? sideCountA : sideCountB;
          const oppCount = sA === 1 ? sideCountB : sideCountA;
          if (ownCount > oppCount || rng.next() < 0.85) {
            divergentPairs.add(pairKey(a.id, b.id));
          }
        }
      }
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
  const { plates, hotspots, flipX, flipY, divergentPairs, riftAxis } = buildRegimePlates(tpl, R, rng);
  const pairKey = (a: number, b: number) => (a < b ? a * 64 + b : b * 64 + a);

  // Build continuous, edge-to-edge meandering S-curved fractal sea axes for `continents`:
  //   1) The primary inter-hemisphere ocean-spreading axis (`riftAxis`), and
  //   2) Any secondary sea axis separating two divergent continental plates on the SAME hemisphere
  //      (running from the primary ocean all the way out to the outer sea — NEVER stopping at a
  //      triple junction, so ZERO straight-edged rounded-end "eraser brush" bays can EVER form!).
  interface FractalSeaChannel {
    ox: number;
    oy: number;
    nx: number;
    ny: number;
    tx: number;
    ty: number;
    hemiGate: -1 | 0 | 1;
    amp1: number;
    amp2: number;
    phase1: number;
    phase2: number;
    salt: number;
    widthScale: number;
  }
  const seaChannels: FractalSeaChannel[] = [];
  if (riftAxis) {
    seaChannels.push({
      ...riftAxis,
      hemiGate: 0,
      amp1: rng.range(0.035, 0.072) * (rng.next() < 0.5 ? 1 : -1),
      amp2: rng.range(0.015, 0.038) * (rng.next() < 0.5 ? 1 : -1),
      phase1: rng.range(0, Math.PI * 2),
      phase2: rng.range(0, Math.PI * 2),
      salt: 11.3,
      widthScale: 0.62,
    });
    const contList = plates.filter((p) => p.crustKind === 'continental');
    for (let i = 0; i < contList.length; i++) {
      for (let j = i + 1; j < contList.length; j++) {
        const a = contList[i]!;
        const b = contList[j]!;
        if (a.hemisphere === 0 || a.hemisphere !== b.hemisphere) continue;
        if (!divergentPairs.has(pairKey(a.id, b.id))) continue;
        const dx = b.cx - a.cx;
        const dy = b.cy - a.cy;
        const len = Math.hypot(dx, dy) || 1;
        const nx = dx / len;
        const ny = dy / len;
        seaChannels.push({
          ox: 0.5 * (a.cx + b.cx),
          oy: 0.5 * (a.cy + b.cy),
          nx,
          ny,
          tx: -ny,
          ty: nx,
          hemiGate: a.hemisphere,
          amp1: rng.range(0.030, 0.062) * (rng.next() < 0.5 ? 1 : -1),
          amp2: rng.range(0.015, 0.032) * (rng.next() < 0.5 ? 1 : -1),
          phase1: rng.range(0, Math.PI * 2),
          phase2: rng.range(0, Math.PI * 2),
          salt: 27.1 + i * 7.3 + j * 4.1,
          widthScale: 0.54,
        });
      }
    }
  }

  const evalRiftOceanRatio = (x: number, y: number): number => {
    if (seaChannels.length === 0) return 99;
    let minRatio = 99;
    const primary = seaChannels[0]!;
    const primaryAcross = (x - primary.ox) * primary.nx + (y - primary.oy) * primary.ny;
    for (let ci = 0; ci < seaChannels.length; ci++) {
      const ch = seaChannels[ci]!;
      // Gate secondary same-hemisphere sea channels smoothly to their own hemisphere so they
      // open cleanly into the primary spreading ocean without slicing across the opposite continent!
      if (ch.hemiGate !== 0) {
        const hemiSigned = primaryAcross * ch.hemiGate;
        if (hemiSigned < -0.05) continue;
      }
      const along = (x - ch.ox) * ch.tx + (y - ch.oy) * ch.ty;
      const across = (x - ch.ox) * ch.nx + (y - ch.oy) * ch.ny;
      const meander =
        ch.amp1 * Math.sin(along * 2.9 + ch.phase1) +
        ch.amp2 * Math.sin(along * 6.3 + ch.phase2) +
        0.072 * noise.fbm(x * 2.3 + ch.salt, y * 2.3 - ch.salt * 0.6, 3) +
        0.032 * detailNoise.fbm(x * 5.8 - ch.salt * 0.4, y * 5.8 + ch.salt * 0.8, 2);
      const signed = across - meander;
      const sideSeed = signed >= 0 ? ch.salt : -ch.salt * 1.43;
      const bankNoise =
        0.95 +
        0.54 * noise.fbm(x * 3.0 + sideSeed, y * 3.0 - sideSeed * 0.7, 3) +
        0.30 * detailNoise.fbm(x * 6.8 - sideSeed * 0.5, y * 6.8 + sideSeed * 0.9, 3);
      const bankMod = clamp(bankNoise, 0.40, 1.56);
      const mouthFlare = 1 + 0.34 * along * along;
      const halfWidth = regime.riftClearance * ch.widthScale * mouthFlare * bankMod;
      let r = Math.abs(signed) / Math.max(0.018, halfWidth);
      if (ch.hemiGate !== 0) {
        const hemiSigned = primaryAcross * ch.hemiGate;
        const gateT = smoothstep(-0.05, 0.08, hemiSigned);
        r = r / Math.max(0.08, gateT);
      }
      if (r < minRatio) minRatio = r;
    }
    return minRatio;
  };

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

        // Keep divergent continents separated organically via continuous S-curved fractal sea
        // channels (`evalRiftOceanRatio`) — ZERO Euclidean capsule walls, ZERO straight Voronoi cuts!
        if (riftBlockDist > 0) {
          if (tpl === 'continents' || tpl === 'continent') {
            const oceanRatio = evalRiftOceanRatio(cellX[nb]!, cellY[nb]!);
            if (oceanRatio < 1.30) {
              damp *= 0.18 + 0.82 * smoothstep(0.32, 1.30, oceanRatio);
            }
            if (oceanRatio < 0.45) continue;
          } else {
            const dRift = riftClearField.dist[nb]!;
            if (dRift < riftBlockDist) {
              const tR = smoothstep(riftBlockDist * 0.25, riftBlockDist, dRift);
              damp *= 0.28 + 0.72 * tR;
              if (dRift < riftBlockDist * 0.48) damp *= 0.30;
            }
          }
        }

        const nbPlateId = plateIdArr[nb]!;
        if (ownerPlateId > 0 && nbPlateId !== ownerPlateId) {
          if (divergentPairs.has(pairKey(ownerPlateId, nbPlateId))) {
            // On `continents`, let the meandering fractal sea channel shape the coast organically
            // (no straight Voronoi wall!). On other regimes, gently damp across divergent pairs.
            if (tpl !== 'continents' && tpl !== 'continent') {
              damp *= 0.22;
            }
          } else if (plates[nbPlateId - 1]!.crustKind === 'oceanic') {
            // Natural shelf taper into neighboring oceanic crust
            stepPow = Math.min(
              basePow,
              tpl === 'continents' || tpl === 'continent' ? Math.pow(0.86, hopScale) : shelfBlobPower,
            );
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
      const factor = preferLand ? (gen.h[c]! >= 19.5 ? 1.0 : 0.30) : 1.0;
      gen.h[c] = Math.min(97, gen.h[c]! + boost * factor);
    }
  };

  // --- 4A. Sculpt solid, broad FMG continental crusts inside each continental plate ---
  if (tpl === 'continents' || tpl === 'continent') {
    // Compute distance from every continental cell to its own plate boundary so we anchor each
    // continent at its TRUE deepest interior heart (never near a rift or pinched corner!).
    const plateEdgeSeeds: number[] = [];
    const plateEdgeInten: number[] = [];
    for (let u = 0; u < n; u++) {
      const pU = plateIdArr[u]!;
      if (plates[pU - 1]!.crustKind !== 'continental') continue;
      const s = mesh.cellNeighborOffsets[u]!;
      const e = mesh.cellNeighborOffsets[u + 1]!;
      for (let i = s; i < e; i++) {
        if (plateIdArr[mesh.cellNeighborIds[i]!] !== pU) {
          plateEdgeSeeds.push(u);
          plateEdgeInten.push(1.0);
          break;
        }
      }
    }
    const plateEdgeField = propagateBoundaryField(mesh, cellX, cellY, plateEdgeSeeds, plateEdgeInten, 0.55, contPlateMask);
    // Right-sized continental BFS decay powers so each continent naturally reaches ~10-16% of the
    // map (~29-33% total land) and tapers organically into wide open ocean & irregular shelves!
    const coreBlobPower = Math.pow(0.942, hopScale);
    const lobeBlobPower = Math.pow(0.931, hopScale);
    const capeBlobPower = Math.pow(0.916, hopScale);

    // Count continental plates per hemisphere so a 1-vs-2 split stays balanced (never 80/10/10!)
    const hemiCounts = new Map<number, number>();
    for (const pl of plates) {
      if (pl.crustKind === 'continental') {
        hemiCounts.set(pl.hemisphere, (hemiCounts.get(pl.hemisphere) ?? 0) + 1);
      }
    }

    for (const plate of plates) {
      if (plate.crustKind !== 'continental') continue;
      const ownHemiCount = hemiCounts.get(plate.hemisphere) ?? 1;
      const oppHemiCount = hemiCounts.get(-plate.hemisphere) ?? 1;
      const isLoneVsPair = ownHemiCount === 1 && oppHemiCount >= 2;
      const isPairVsLone = ownHemiCount >= 2 && oppHemiCount === 1;
      const pCells = plateCells[plate.id]!;
      const safeCells = pCells.filter((c) => {
        const er = Math.hypot((cellU[c]! - 0.5) / 0.37, (cellV[c]! - 0.5) / 0.35);
        return er < 1.0 && evalRiftOceanRatio(cellX[c]!, cellY[c]!) >= 1.25;
      });
      const fallbackCells =
        safeCells.length >= 16
          ? safeCells
          : pCells.filter((c) => {
              const er = Math.hypot((cellU[c]! - 0.5) / 0.42, (cellV[c]! - 0.5) / 0.39);
              return er < 1.0 && evalRiftOceanRatio(cellX[c]!, cellY[c]!) >= 0.85;
            });
      if (fallbackCells.length === 0) continue;

      // Pick the TRUE deepest interior cell (maximizing clearance from map rim, sea channels, & plate boundary)
      let coreCell = fallbackCells[0]!;
      let bestDepth = -Infinity;
      for (let i = 0; i < fallbackCells.length; i++) {
        const c = fallbackCells[i]!;
        const edgeMargin = Math.min(cellU[c]!, 1 - cellU[c]!, cellV[c]!, 1 - cellV[c]!);
        const seaClear = Math.min(3.5, evalRiftOceanRatio(cellX[c]!, cellY[c]!)) * 0.09;
        const depthScore =
          Math.min(0.24, plateEdgeField.dist[c]!) * 1.2 +
          seaClear * 1.5 +
          Math.min(0.24, edgeMargin) * 1.3;
        if (depthScore > bestDepth) {
          bestDepth = depthScore;
          coreCell = c;
        }
      }
      const coreX = cellX[coreCell]!;
      const coreY = cellY[coreCell]!;

      const isPrimary = plate.tier === 'primary';
      // 1. Broad, solid continental shield heart anchored on the deepest interior cell
      const corePeak = isLoneVsPair ? rng.range(38, 45) : rng.range(43, 51);
      sculptPlateHill(
        coreCell,
        corePeak,
        plate.id,
        regime.riftClearance,
        isLoneVsPair ? lobeBlobPower : coreBlobPower,
      );

      // 2. Asymmetric strike-axis body lobes (broad head + tapering tail + shoulder) so every
      //    continent has a natural, weighty, non-circular, non-atoll geographic silhouette!
      const axisAngle = rng.range(0, Math.PI);
      const axX = Math.cos(axisAngle);
      const axY = Math.sin(axisAngle);
      const pxX = -axY;
      const pxY = axX;
      const scale = isLoneVsPair ? 0.86 : 1.0;
      const shoulderSign = rng.next() < 0.5 ? 1 : -1;
      const lobeTargets: Array<{ dx: number; dy: number; peak: [number, number]; pow: number }> = [
        // Broad head lobe along +axis
        {
          dx: axX * rng.range(0.07, 0.13) * scale + pxX * rng.range(-0.03, 0.03),
          dy: axY * rng.range(0.07, 0.13) * scale + pxY * rng.range(-0.03, 0.03),
          peak: isLoneVsPair ? [33, 40] : isPrimary || isPairVsLone ? [37, 45] : [34, 42],
          pow: lobeBlobPower,
        },
        // Shoulder lobe flanking the broad head (creates South America / Africa / NA broad-to-narrow taper!)
        {
          dx: axX * rng.range(0.02, 0.08) * scale + pxX * shoulderSign * rng.range(0.06, 0.11) * scale,
          dy: axY * rng.range(0.02, 0.08) * scale + pxY * shoulderSign * rng.range(0.06, 0.11) * scale,
          peak: isLoneVsPair ? [31, 38] : isPrimary || isPairVsLone ? [35, 43] : [32, 40],
          pow: lobeBlobPower,
        },
        // Tapering tail lobe along -axis
        {
          dx: -axX * rng.range(0.08, 0.15) * scale + pxX * rng.range(-0.04, 0.04),
          dy: -axY * rng.range(0.08, 0.15) * scale + pxY * rng.range(-0.04, 0.04),
          peak: isLoneVsPair ? [29, 36] : isPrimary || isPairVsLone ? [33, 41] : [30, 38],
          pow: lobeBlobPower,
        },
      ];
      if ((isPrimary && !isLoneVsPair) || isPairVsLone) {
        // Extra sub-region mass on primary & paired-hemisphere continents
        const flankSign = rng.next() < 0.65 ? -shoulderSign : shoulderSign;
        lobeTargets.push({
          dx: -axX * rng.range(0.01, 0.07) + pxX * flankSign * rng.range(0.06, 0.11),
          dy: -axY * rng.range(0.01, 0.07) + pxY * flankSign * rng.range(0.06, 0.11),
          peak: [31, 39],
          pow: lobeBlobPower,
        });
      }

      for (const lt of lobeTargets) {
        const cand = findNearestCell(coreX + lt.dx, coreY + lt.dy, fallbackCells);
        sculptPlateHill(
          cand,
          rng.range(lt.peak[0], lt.peak[1]),
          plate.id,
          regime.riftClearance,
          lt.pow,
        );
      }

      // 3. 1-2 asymmetric coastal peninsulas / capes jutting organically into the sea
      const outerLobes = fallbackCells.filter((c) => {
        const d = Math.hypot(cellX[c]! - coreX, cellY[c]! - coreY);
        return d >= 0.11 * scale && d <= 0.21 * scale;
      });
      const capeCount = isPrimary ? 2 : 1;
      for (let k = 0; k < capeCount && outerLobes.length > 0; k++) {
        const capeCell = outerLobes[rng.int(0, outerLobes.length - 1)]!;
        sculptPlateHill(
          capeCell,
          rng.range(24, 33),
          plate.id,
          regime.riftClearance,
          capeBlobPower,
        );
      }
    }

    // Natural offshore shelf island clusters (Britain / Japan / Madagascar / Caribbean feel)
    const shelfCells: number[] = [];
    for (let c = 0; c < n; c++) {
      const h = gen.h[c]!;
      const eu = Math.min(cellU[c]!, 1 - cellU[c]!);
      const ev = Math.min(cellV[c]!, 1 - cellV[c]!);
      if (h >= 9 && h <= 16.5 && eu > 0.11 && ev > 0.11 && riftClearField.dist[c]! > regime.riftClearance * 0.7) {
        shelfCells.push(c);
      }
    }
    const islandCount = rng.int(3, 5);
    for (let i = 0; i < islandCount && shelfCells.length > 0; i++) {
      const c = shelfCells[rng.int(0, shelfCells.length - 1)]!;
      sculptPlateHill(c, rng.range(24, 34), 0, regime.riftClearance * 0.6, islandBlobPower);
    }

    // Apply gentle FBM-inset coastal water rim BEFORE mountain sculpting so coastlines indent
    // organically near the frame (never flat edges!) while preserving outer continent balance & peaks!
    gen.mask(2.35);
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

    // Organic ocean separation: on `continents`, use ONLY the continuous edge-to-edge S-curved
    // fractal sea channels (`evalRiftOceanRatio`) — ZERO Euclidean `riftClearField` capsules,
    // ZERO dead-end stubs, ZERO straight parallel cliffs, ZERO rounded-end eraser brush tips!
    if (tpl === 'continents' || tpl === 'continent') {
      const oceanRatio = evalRiftOceanRatio(x, y);
      if (oceanRatio < 1.38) {
        const uO = 1 - clamp(oceanRatio / 1.38, 0, 1);
        const sO = uO * uO * (3 - 2 * uO);
        const isletKeep =
          uO < 0.68 && detailNoise.ridge(x * 11.5 + 2.4, y * 11.5 - 3.8, 2) > 0.80 ? 0.38 : 1.0;
        const effO = sO * isletKeep;
        h = Math.max(4.5 + Math.max(0, fbmMed) * 3.0, h * (1 - 0.78 * effO) - 13.0 * effO);
      }
    } else if (regime.riftClearance > 0.02) {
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
    const arcRimOk = !regime.seaRinged || Math.min(u, 1 - u, v, 1 - v) > 0.11;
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
  gen.applyCoastalDetail(tpl === 'continents' || tpl === 'continent' ? 10.6 : 10.0);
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
