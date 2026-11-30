// `synthesizeSettlementOntologies`.
import { settlementOntologiesAddWard } from './add-ward.js';
import { settlementOntologiesRegisterEndpoint } from './register-endpoint.js';
import { settlementOntologiesSettlementMap } from './settlement-map.js';
import type { SynthesizeSettlementOntologiesArgs } from './synthesize-settlement-ontologies-args.js';
import type { WorldState } from '@fantasy-maps/core';

export function synthesizeSettlementOntologies(state: WorldState): void {
  const args: SynthesizeSettlementOntologiesArgs = { state };
  const registerEndpointPart = settlementOntologiesRegisterEndpoint(args);
  const { settlements } = registerEndpointPart;
  for (const s of settlements) {
    settlementOntologiesAddWard(args, registerEndpointPart, s);
  }
  const settlementMapPart = settlementOntologiesSettlementMap(args, registerEndpointPart);
}
