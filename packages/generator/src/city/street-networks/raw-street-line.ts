// `RailStationAnchor`, `RawStreetLine`, `StreetNetworkResult`, `angularDist`, `RAIL_BRIDGE_PARAPET_M`.
import type { Pt } from '../geom-helpers.js';
import type { CityLandmarkFeature, CityRailCrossing, CityStreetSegment, CityStreetTier } from '@fantasy-maps/core';

/** Width of a railway bridge's parapet and the deck beside the track, each side, metres. E. */
export const RAIL_BRIDGE_PARAPET_M = 1.5;

export interface RailStationAnchor {
  pos: Pt;
  angleRad: number;
  isThrough: boolean;
  mode: 'terminus' | 'through' | 'central';
  sideNormal: Pt;
}

/** A street line as laid out, in local metres. */
export interface RawStreetLine {
  tier: CityStreetTier;
  pts: Pt[];
  widthM: number;
  freight?: boolean;
  /** Drawn over a railway the street crosses (core CityStreetSegment.railCrossing); `carries`: the tier of the street it carries. */
  railCrossing?: CityRailCrossing;
  carries?: CityStreetTier;
}

export interface StreetNetworkResult {
  streets: CityStreetSegment[];
  rawLines: RawStreetLine[];
  gatePoints: Array<{ pos: Pt; angleRad: number }>;
  railAnchor: RailStationAnchor | null;
  /** Connects placed key institutions (transit hubs & major/monumental landmarks) to the main paved road network. */
  connectKeyLandmarks?: (landmarks: ReadonlyArray<CityLandmarkFeature>) => void;
}

export function angularDist(a: number, b: number): number {
  return Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
}
