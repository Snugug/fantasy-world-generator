import type { SettlementOntologiesRegisterEndpoint } from './register-endpoint.js';
import type { SynthesizeSettlementOntologiesArgs } from './synthesize-settlement-ontologies-args.js';
import type { Settlement } from '@fantasy-maps/core';

/** The arguments of `settlementOntologiesAddWard`, as its parts take them. */
export interface SettlementOntologiesAddWardArgs {
  args: SynthesizeSettlementOntologiesArgs;
  registerEndpointPart: SettlementOntologiesRegisterEndpoint;
  s: Settlement;
}
