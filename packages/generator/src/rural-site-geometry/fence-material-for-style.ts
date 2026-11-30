// `expandBoundsFromBuffer`, `toWorld`, `fenceMaterialForStyle`.
import type { Pt } from '../city/geom-helpers.js';
import { dequantizeCityMeters, type RuralSite, type WallMaterial } from '@fantasy-maps/core';

export function expandBoundsFromBuffer(
  buf: Int16Array,
  padM: number,
  bounds: [number, number, number, number],
): void {
  for (let i = 0; i + 1 < buf.length; i += 2) {
    const x = dequantizeCityMeters(buf[i]!);
    const y = dequantizeCityMeters(buf[i + 1]!);
    if (x - padM < bounds[0]) bounds[0] = x - padM;
    if (y - padM < bounds[1]) bounds[1] = y - padM;
    if (x + padM > bounds[2]) bounds[2] = x + padM;
    if (y + padM > bounds[3]) bounds[3] = y + padM;
  }
}

/** Transforms local complex coordinates `(lx, ly)` rotated by `ang` around `(0, 0)`. */
export function toWorld(lx: number, ly: number, cosA: number, sinA: number): Pt {
  return [lx * cosA - ly * sinA, lx * sinA + ly * cosA];
}

export function fenceMaterialForStyle(style: RuralSite['style']): WallMaterial {
  switch (style) {
    case 'greco-roman':
    case 'andean':
    case 'east-southern-african':
    case 'subterranean-hold':
      return 'dry-stone';
    case 'islamic-persianate':
    case 'egyptian-mesopotamian':
    case 'west-african':
    case 'puebloan':
      return 'mudbrick';
    default:
      return 'living-thorn';
  }
}
