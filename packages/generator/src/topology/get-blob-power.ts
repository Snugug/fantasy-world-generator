// `clamp`, `getBlobPower`, `getLinePower`, `BOUNDARY_OPEN_TEMPLATES`, `GRID_DIM`.
import type { LandmassTemplate } from '@fantasy-maps/core';

export const BOUNDARY_OPEN_TEMPLATES: ReadonlySet<LandmassTemplate> = new Set<LandmassTemplate>([
  'old-world',
  'mediterranean',
  'inland-sea',
  'peninsula',
  'isthmus',
  'taklamakan',
  'fractious',
]);

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function getBlobPower(cellCount: number): number {
  const hopScale = Math.sqrt(5000 / Math.max(500, cellCount));
  return Math.pow(0.968, hopScale);
}

export function getLinePower(cellCount: number): number {
  const hopScale = Math.sqrt(5000 / Math.max(500, cellCount));
  return Math.pow(0.85, hopScale);
}

export const GRID_DIM = 32;
