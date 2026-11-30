import type { PeriUrbanBeltPopulateParcelBodyArgs } from './peri-urban-belt-populate-parcel-body-args.js';
import type { PeriUrbanBeltPopulateParcelBodyPickInteriorCorner } from './pick-interior-corner.js';

/** Part of `periUrbanBeltPopulateParcelBody`: `indRole`. */
export function periUrbanBeltPopulateParcelBodyIndRole(
  given: PeriUrbanBeltPopulateParcelBodyArgs, pickInteriorCornerPart: PeriUrbanBeltPopulateParcelBodyPickInteriorCorner,
) {
  const { idx } = given;
  const { industrialCellRoles } = pickInteriorCornerPart;
  // Dedicated Peri-Urban Industrial Quarter / Railside Yard immediately outside the city walls
  const indRole = industrialCellRoles.get(idx);
  return { indRole };
}

export type PeriUrbanBeltPopulateParcelBodyIndRole = ReturnType<typeof periUrbanBeltPopulateParcelBodyIndRole>;
