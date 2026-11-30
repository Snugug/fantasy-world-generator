import type { RegimePlatesAddPlate } from './add-plate.js';
import type { BuildRegimePlatesArgs } from './build-regime-plates-args.js';
import type { RegimePlatesHsCount } from './hs-count.js';

/** Part of `buildRegimePlates`: Set-up. */
export function regimePlatesStep3(args: BuildRegimePlatesArgs, addPlatePart: RegimePlatesAddPlate, hsCountPart: RegimePlatesHsCount) {
  const { R, rng } = args;
  const { hotspots } = addPlatePart;
  const { hsCount } = hsCountPart;
  for (let i = 0; i < hsCount; i++) {
    hotspots.push({
      x: rng.range(0.20, 0.80) * R,
      y: rng.range(0.20, 0.80),
      strength: rng.range(0.72, 1.05),
      trailLen: rng.range(0.14, 0.25),
      plateIdx: 0,
    });
  }
}

export type RegimePlatesStep3 = ReturnType<typeof regimePlatesStep3>;
