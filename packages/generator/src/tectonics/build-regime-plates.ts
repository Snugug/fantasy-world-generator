// `buildRegimePlates`.
import { regimePlatesAddPlate } from './add-plate.js';
import type { BuildRegimePlatesArgs } from './build-regime-plates-args.js';
import type { Hotspot, InternalPlate, RiftAxis, TectonicTemplateId } from './build-warp-grid.js';
import { regimePlatesHsCount } from './hs-count.js';
import { regimePlatesStep3 } from './step3.js';
import type { Prng } from '@fantasy-maps/core';

export function buildRegimePlates(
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
  const args: BuildRegimePlatesArgs = { template, R, rng };
  const addPlatePart = regimePlatesAddPlate(args);
  const hsCountPart = regimePlatesHsCount(args, addPlatePart);
  const step3Part = regimePlatesStep3(args, addPlatePart, hsCountPart);
  const { divergentPairs, flipX, flipY, hotspots, plates, riftAxis } = addPlatePart;
  return { plates, hotspots, flipX, flipY, divergentPairs, riftAxis: riftAxis.now };
}
