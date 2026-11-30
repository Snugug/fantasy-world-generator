import { computeSettlementCommodityProfiles } from '../rail.js';
import { computeSettlementTradeContexts, topManufacturerIds } from '../settlement-commerce.js';
import type { SynthesizeSettlementOntologiesArgs } from './synthesize-settlement-ontologies-args.js';
import type { Culture, Polity, Religion, RouteMedium } from '@fantasy-maps/core';

/**
 * Part of `synthesizeSettlementOntologies`: `meta`, `cells`, `settlements`, `polities`, `routes`, `polityMap` and what goes with them.
 */
export function settlementOntologiesRegisterEndpoint(args: SynthesizeSettlementOntologiesArgs) {
  const { state } = args;
  const { meta, cells, settlements, polities, routes } = state;
  const polityMap = new Map<number, Polity>(polities.map((p) => [p.id, p]));
  const cultureById = new Map<number, Culture>(state.cultures.map((c) => [c.id, c]));
  const religionById = new Map<number, Religion>(state.religions.map((r) => [r.id, r]));
  const hearthReligionBySettlement = new Map<number, Religion>();
  const holySiteReligionBySettlement = new Map<number, Religion>();
  for (const r of state.religions) {
    if (r.form !== 'mystery') {
      if (!hearthReligionBySettlement.has(r.centerSettlementId)) {
        hearthReligionBySettlement.set(r.centerSettlementId, r);
      }
      for (const hsId of r.holySiteSettlementIds ?? []) {
        if (!holySiteReligionBySettlement.has(hsId)) {
          holySiteReligionBySettlement.set(hsId, r);
        }
      }
    }
  }
  // Transit mediums per settlement (institutions only); trade flux comes from throughput below
  const connectedMediums = new Map<number, Set<RouteMedium>>();
  const routeDegreeBySettlement = new Map<number, number>();
  const registerEndpoint = (sid: number, medium: RouteMedium): void => {
    let set = connectedMediums.get(sid);
    if (!set) {
      set = new Set<RouteMedium>();
      connectedMediums.set(sid, set);
    }
    set.add(medium);
    routeDegreeBySettlement.set(sid, (routeDegreeBySettlement.get(sid) ?? 0) + 1);
  };
  const commodityProfiles = computeSettlementCommodityProfiles(state);
  const railDegreeBySettlement = new Map<number, number>();
  for (const r of routes) {
    registerEndpoint(r.fromSettlementId, r.medium);
    registerEndpoint(r.toSettlementId, r.medium);
    if (r.medium === 'rail') {
      railDegreeBySettlement.set(
        r.fromSettlementId,
        (railDegreeBySettlement.get(r.fromSettlementId) ?? 0) + 1,
      );
      railDegreeBySettlement.set(
        r.toSettlementId,
        (railDegreeBySettlement.get(r.toSettlementId) ?? 0) + 1,
      );
    }
  }
  // Land, sea and river routes only: nothing below that feeds sectors reads a transit network.
  const tradeContexts = computeSettlementTradeContexts(state);
  const topManufacturers = topManufacturerIds(state);
  const positiveTrades = settlements
    .map((st) => st.economy.tradeThroughput)
    .filter((v) => v > 0)
    .sort((a, b) => a - b);
  const medianTrade =
    positiveTrades.length > 0 ? positiveTrades[Math.floor(positiveTrades.length / 2)]! : 0;
  return {
    cells, commodityProfiles, connectedMediums, cultureById, hearthReligionBySettlement, holySiteReligionBySettlement, medianTrade, meta,
    polityMap, railDegreeBySettlement, religionById, routeDegreeBySettlement, routes, settlements, topManufacturers, tradeContexts,
  };
}

export type SettlementOntologiesRegisterEndpoint = ReturnType<typeof settlementOntologiesRegisterEndpoint>;
