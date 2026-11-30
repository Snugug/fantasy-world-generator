import type { PeriUrbanBeltClipVoronoiCell } from './clip-voronoi-cell.js';
import type { PeriUrbanBeltPopulateParcel } from './populate-parcel.js';

/** Part of `buildPeriUrbanBelt`: Set-up. */
export function periUrbanBeltPeriUrbanBeltPart9(
  clipVoronoiCellPart: PeriUrbanBeltClipVoronoiCell, populateParcelPart: PeriUrbanBeltPopulateParcel,
) {
  const { clippedCells } = clipVoronoiCellPart;
  const { populateParcel } = populateParcelPart;
  for (let idx = 0; idx < clippedCells.length; idx++) populateParcel(idx);
}

export type PeriUrbanBeltPeriUrbanBeltPart9 = ReturnType<typeof periUrbanBeltPeriUrbanBeltPart9>;
