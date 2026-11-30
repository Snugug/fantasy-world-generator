import { computePilgrimageTraffic } from '../religions.js';
import type { SettlementOntologiesRegisterEndpoint } from './register-endpoint.js';
import type { SynthesizeSettlementOntologiesArgs } from './synthesize-settlement-ontologies-args.js';

/** Part of `synthesizeSettlementOntologies`: `settlementMap`. */
export function settlementOntologiesSettlementMap(
  args: SynthesizeSettlementOntologiesArgs, registerEndpointPart: SettlementOntologiesRegisterEndpoint,
) {
  const { state } = args;
  const { routes, settlements } = registerEndpointPart;
  // Update pilgrimage (via two-pass religion pilgrimage routing when religions exist) & military traffic
  const settlementMap = new Map(settlements.map((s) => [s.id, s]));
  for (const r of routes) {
    if (r.pinned) continue;
    const a = settlementMap.get(r.fromSettlementId);
    const b = settlementMap.get(r.toSettlementId);
    if (!a || !b) continue;
    if (state.religions.length === 0) {
      r.traffic.pilgrimage = Math.max(a.economy.sectors.pilgrimage ?? 0, b.economy.sectors.pilgrimage ?? 0);
    }
    r.traffic.military = Math.max(a.economy.sectors.garrison ?? 0, b.economy.sectors.garrison ?? 0);
  }
  if (state.religions.length > 0) {
    computePilgrimageTraffic(state);
  }
}

export type SettlementOntologiesSettlementMap = ReturnType<typeof settlementOntologiesSettlementMap>;
