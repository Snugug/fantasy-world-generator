import type { SettlementOntologiesAddWardArgs } from './settlement-ontologies-add-ward-args.js';

/**
 * Part of `settlementOntologiesAddWard`: `state`, `cells`, `commodityProfiles`, `connectedMediums`, `cultureById`, `hearthReligionBySettlement` and what goes with them.
 */
export function settlementOntologiesAddWardCells(given: SettlementOntologiesAddWardArgs) {
  const { args, registerEndpointPart } = given;
  const { state } = args;
  const {
    cells, commodityProfiles, connectedMediums, cultureById, hearthReligionBySettlement, holySiteReligionBySettlement, medianTrade, meta,
    polityMap, railDegreeBySettlement, religionById, routeDegreeBySettlement, topManufacturers, tradeContexts,
  } = registerEndpointPart;
  return {
    cells, commodityProfiles, connectedMediums, cultureById, hearthReligionBySettlement, holySiteReligionBySettlement, medianTrade, meta,
    polityMap, railDegreeBySettlement, religionById, routeDegreeBySettlement, state, topManufacturers, tradeContexts,
  };
}

export type SettlementOntologiesAddWardCells = ReturnType<typeof settlementOntologiesAddWardCells>;
