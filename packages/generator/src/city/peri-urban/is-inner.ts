import type { PeriUrbanBeltPopulateParcelBodyPickInteriorCorner } from './pick-interior-corner.js';

/** Part of `periUrbanBeltPopulateParcelBody`: `isInner`, `nearRiver`, `nearRoad`. */
export function periUrbanBeltPopulateParcelBodyIsInner(pickInteriorCornerPart: PeriUrbanBeltPopulateParcelBodyPickInteriorCorner) {
  const { distRiver, distRoad, seed } = pickInteriorCornerPart;
  const isInner = seed.ringFrac < 0.34;
  const nearRiver = distRiver < 105;
  const nearRoad = distRoad < 95;
  return { isInner, nearRiver, nearRoad };
}

export type PeriUrbanBeltPopulateParcelBodyIsInner = ReturnType<typeof periUrbanBeltPopulateParcelBodyIsInner>;
