import { settlementOntologiesAddWardAddWard } from './add-ward-2.js';
import { settlementOntologiesAddWardCells } from './cells.js';
import { settlementOntologiesAddWardIsScholarlyHub } from './is-scholarly-hub.js';
import { settlementOntologiesAddWardRawSectors } from './raw-sectors.js';
import type { SettlementOntologiesRegisterEndpoint } from './register-endpoint.js';
import type { SettlementOntologiesAddWardArgs } from './settlement-ontologies-add-ward-args.js';
import type { SynthesizeSettlementOntologiesArgs } from './synthesize-settlement-ontologies-args.js';
import { settlementOntologiesAddWardWallTopology } from './wall-topology.js';
import type { Settlement } from '@fantasy-maps/core';

/**
 * Part of `synthesizeSettlementOntologies`: the block at `rng`, `polity`, `features`, `tradeContext`, `landTrade`, `seaTrade` and what goes with them.
 */
export function settlementOntologiesAddWard(
  args: SynthesizeSettlementOntologiesArgs, registerEndpointPart: SettlementOntologiesRegisterEndpoint, s: Settlement,
): void {
  const given: SettlementOntologiesAddWardArgs = { args, registerEndpointPart, s };
  const cellsPart = settlementOntologiesAddWardCells(given);
  if (s.pinned) return;
  const wallTopologyPart = settlementOntologiesAddWardWallTopology(given, cellsPart);
  const isScholarlyHubPart = settlementOntologiesAddWardIsScholarlyHub(given, cellsPart, wallTopologyPart);
  const addWardPart = settlementOntologiesAddWardAddWard(given, wallTopologyPart, isScholarlyHubPart);
  const rawSectorsPart = settlementOntologiesAddWardRawSectors(given, cellsPart, wallTopologyPart, isScholarlyHubPart, addWardPart);
}
