import type { TectonicTemplateId } from './build-warp-grid.js';
import type { Prng } from '@fantasy-maps/core';

/** The arguments of `buildRegimePlates`, as its parts take them. */
export interface BuildRegimePlatesArgs {
  template: TectonicTemplateId;
  R: number;
  rng: Prng;
}
