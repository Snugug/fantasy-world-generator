import type { Pt } from '../geom-helpers.js';
import type { StreetNetworkAddCrossing } from './add-crossing.js';
import type { StreetNetworkAddSpoke } from './add-spoke.js';
import { streetNetworkCutLineCutLine } from './cut-line-2.js';
import type { StreetNetworkEnsureMainRoadConnectivity } from './ensure-main-road-connectivity.js';
import type { GenerateStreetNetworkArgs } from './generate-street-network-args.js';
import type { StreetNetworkIsInRailEminentDomain } from './is-in-rail-eminent-domain.js';
import { streetNetworkCutLineOnStreet } from './on-street.js';
import { streetNetworkCutLineRouteMainBypass } from './route-main-bypass.js';
import type { StreetNetworkCutLineArgs } from './street-network-cut-line-args.js';
import { streetNetworkCutLineTailToJunction } from './tail-to-junction.js';

export type ValidBypass = {
  pts: Pt[];
  crossings: Array<{ from: Pt; to: Pt; bridge: boolean; rails: Array<{ at: Pt; dir: Pt }> }>;
  score: number;
};

export type Join = 'joined' | { link: Pt } | { bypass: ValidBypass } | { trim: Pt[] } | null;

/**
 * Part of `generateStreetNetwork`: the block at `sb`, `blockM`, `maxStationCrossingM`, `out`, `pieces`, `isMainLine` and what goes with them.
 */
export function streetNetworkCutLine(
  args: GenerateStreetNetworkArgs, isInRailEminentDomainPart: StreetNetworkIsInRailEminentDomain, addSpokePart: StreetNetworkAddSpoke,
  ensureMainRoadConnectivityPart: StreetNetworkEnsureMainRoadConnectivity, addCrossingPart: StreetNetworkAddCrossing,
): void {
  const given: StreetNetworkCutLineArgs = {
    args, isInRailEminentDomainPart, addSpokePart, ensureMainRoadConnectivityPart, addCrossingPart,
  };
  const routeMainBypassPart = streetNetworkCutLineRouteMainBypass(given);
  const cutLinePart = streetNetworkCutLineCutLine(routeMainBypassPart);
  const tailToJunctionPart = streetNetworkCutLineTailToJunction(routeMainBypassPart);
  const onStreetPart = streetNetworkCutLineOnStreet(routeMainBypassPart, tailToJunctionPart);
}
