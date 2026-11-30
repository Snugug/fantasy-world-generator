import type { PeriUrbanBeltPopulateParcelBodyPickInteriorCorner } from './pick-interior-corner.js';

/** Part of `periUrbanBeltPopulateParcelBody`: `nearMinePit`. */
export function periUrbanBeltPopulateParcelBodyNearMinePit(pickInteriorCornerPart: PeriUrbanBeltPopulateParcelBodyPickInteriorCorner) {
  const { mineCenter, stats } = pickInteriorCornerPart;
  // Rough upland grazing buffer right around a peri-urban mine pit (instead of prime plowed crops!)
  const nearMinePit =
    mineCenter !== null && Math.hypot(stats.cx - mineCenter[0], stats.cy - mineCenter[1]) < 185;
  return { nearMinePit };
}

export type PeriUrbanBeltPopulateParcelBodyNearMinePit = ReturnType<typeof periUrbanBeltPopulateParcelBodyNearMinePit>;
