import type { BuildCitySiteContextArgs } from './build-city-site-context-args.js';
import type { CitySiteContextIsInRiver } from './is-in-river.js';
import type { CitySiteContextPushGateEntry } from './push-gate-entry.js';
import type { CitySiteContextScanShoreRings } from './scan-shore-rings.js';
import type { CitySiteContextWaterBearingRad } from './water-bearing-rad.js';

/** The arguments of `citySiteContextRoadConflictAt`, as its parts take them. */
export interface CitySiteContextRoadConflictAtArgs {
  args: BuildCitySiteContextArgs;
  isInRiverPart: CitySiteContextIsInRiver;
  scanShoreRingsPart: CitySiteContextScanShoreRings;
  waterBearingRadPart: CitySiteContextWaterBearingRad;
  pushGateEntryPart: CitySiteContextPushGateEntry;
}
