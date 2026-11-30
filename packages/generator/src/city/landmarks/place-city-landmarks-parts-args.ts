import type { PlaceCityLandmarksCOREKINDS } from './core-kinds.js';
import type { PlaceCityLandmarksIsBlockedSpot } from './is-blocked-spot.js';
import type { PlaceCityLandmarksArgs } from './place-city-landmarks-args.js';

/** The arguments of `placeCityLandmarksParts`, as its parts take them. */
export interface PlaceCityLandmarksPartsArgs {
  args: PlaceCityLandmarksArgs;
  isBlockedSpotPart: PlaceCityLandmarksIsBlockedSpot;
  cORE_KINDSPart: PlaceCityLandmarksCOREKINDS;
  i: number;
}
