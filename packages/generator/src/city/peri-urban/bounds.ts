import type { PeriUrbanBeltPushCanopy } from './push-canopy.js';
import { expandBounds } from './split-poly-across-segments.js';

/** Part of `buildPeriUrbanBelt`: `bounds`. */
export function periUrbanBeltBounds(pushCanopyPart: PeriUrbanBeltPushCanopy) {
  const { canopyMaxQx, canopyMaxQy, canopyMinQx, canopyMinQy, enclosures, groundAreas, periBuildings, waterLines } = pushCanopyPart;
  const bounds: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const g of groundAreas) {
    if (g.kind !== 'canopy-zone') expandBounds(g.ring, 0, bounds);
  }
  if (canopyMinQx.now <= canopyMaxQx.now) {
    expandBounds(Int16Array.of(canopyMinQx.now, canopyMinQy.now, canopyMaxQx.now, canopyMaxQy.now), 0, bounds);
  }
  for (const wl of waterLines) expandBounds(wl.coords, wl.widthMeters, bounds);
  for (const enc of enclosures) expandBounds(enc.coords, enc.thicknessMeters, bounds);
  for (const b of periBuildings) expandBounds(b.ring, 0, bounds);
  return { bounds };
}

export type PeriUrbanBeltBounds = ReturnType<typeof periUrbanBeltBounds>;
