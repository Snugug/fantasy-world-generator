// `recomputeSubdivisions`.
import { generateSubdivisions } from './generate-subdivisions.js';
import type { WorldState } from '@fantasy-maps/core';

/**
 * Selective recompute entrypoint for Group 2 entity editing. Preserves pinned provinces,
 * pinned municipalities, and `PIN_PROVINCE` / `PIN_MUNICIPALITY` cell assignments.
 */
export function recomputeSubdivisions(state: WorldState): void {
  generateSubdivisions(state);
}
