import type { BuildRegimePlatesArgs } from './build-regime-plates-args.js';
import {
  type ContinentTier,
  generatePlateName,
  type Hotspot,
  type InternalPlate,
  type PlateSeed,
  type RiftAxis,
} from './build-warp-grid.js';
import type { TectonicCrustKind } from '@fantasy-maps/core';

/** Part of `buildRegimePlates`: `usedNames`, `plates`, `hotspots`, `divergentPairs`, `riftAxis`, `flipX` and what goes with them. */
export function regimePlatesAddPlate(args: BuildRegimePlatesArgs) {
  const { R, rng } = args;
  const usedNames = new Set<string>();
  const plates: InternalPlate[] = [];
  const hotspots: Hotspot[] = [];
  const divergentPairs = new Set<number>();
  const riftAxis: { now: RiftAxis | null } = { now: null };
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
  return { addPlate, divergentPairs, flipX, flipY, hotspots, pairKey, plates, riftAxis };
}

export type RegimePlatesAddPlate = ReturnType<typeof regimePlatesAddPlate>;
