import type { Pt } from '../geom-helpers.js';
import { streetNetworkAddLineBody } from './add-line-body.js';
import type { GenerateStreetNetworkArgs } from './generate-street-network-args.js';
import type { StreetNetworkIsInRailEminentDomain } from './is-in-rail-eminent-domain.js';
import type { CityStreetTier } from '@fantasy-maps/core';

/** Part of `generateStreetNetwork`: `addLine`. */
export function streetNetworkAddLine(args: GenerateStreetNetworkArgs, isInRailEminentDomainPart: StreetNetworkIsInRailEminentDomain) {
  /**
   * Clips a polyline strictly to dry land (ALL styles, including naga-amphibious!) and emits
   * exact bank-snapped bridges ONLY when an actual dry road crosses a river cleanly from dry
   * bank A to dry bank B inside the city. Zero floating or misaligned bridges!
   */
  const addLine = (
    tier: CityStreetTier,
    pts: Pt[],
    widthM: number,
    checkDry = true,
    clipToCity = true,
    allowStation = false,
  ): void => streetNetworkAddLineBody(args, isInRailEminentDomainPart, tier, pts, widthM, checkDry, clipToCity, allowStation);
  return { addLine };
}

export type StreetNetworkAddLine = ReturnType<typeof streetNetworkAddLine>;
