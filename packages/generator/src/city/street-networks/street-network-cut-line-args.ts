import type { StreetNetworkAddCrossing } from './add-crossing.js';
import type { StreetNetworkAddSpoke } from './add-spoke.js';
import type { StreetNetworkEnsureMainRoadConnectivity } from './ensure-main-road-connectivity.js';
import type { GenerateStreetNetworkArgs } from './generate-street-network-args.js';
import type { StreetNetworkIsInRailEminentDomain } from './is-in-rail-eminent-domain.js';

/** The arguments of `streetNetworkCutLine`, as its parts take them. */
export interface StreetNetworkCutLineArgs {
  args: GenerateStreetNetworkArgs;
  isInRailEminentDomainPart: StreetNetworkIsInRailEminentDomain;
  addSpokePart: StreetNetworkAddSpoke;
  ensureMainRoadConnectivityPart: StreetNetworkEnsureMainRoadConnectivity;
  addCrossingPart: StreetNetworkAddCrossing;
}
