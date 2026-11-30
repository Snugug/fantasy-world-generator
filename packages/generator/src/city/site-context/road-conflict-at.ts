import type { Pt } from '../geom-helpers.js';
import type { BuildCitySiteContextArgs } from './build-city-site-context-args.js';
import type { CitySiteContextRoadConflictAtArgs } from './city-site-context-road-conflict-at-args.js';
import { citySiteContextRoadConflictAtCitySiteContextRoadConflictAtPart3 } from './city-site-context-road-conflict-at-part3.js';
import type { CitySiteContextIsInRiver } from './is-in-river.js';
import { citySiteContextRoadConflictAtLayoutAt } from './layout-at.js';
import type { CitySiteContextPushGateEntry } from './push-gate-entry.js';
import { citySiteContextRoadConflictAtRoadConflictAt } from './road-conflict-at-2.js';
import type { CitySiteContextScanShoreRings } from './scan-shore-rings.js';
import type { CitySiteContextWaterBearingRad } from './water-bearing-rad.js';

// Existing regional road corridors (city radial spokes from center to each external gate, regional
// approaches outside the hand-off circle, and the main harbor avenue). Real railways sited stations
// beside existing highways rather than dropping headhouses onto them or grazing them at shallow
// angles. Tiered preference: clear of ALL incoming routes (including trails) first; if constrained,
// clear of paved & unpaved roads (allowing a trail to yield); last resort, keep dry land & dock
// branch invariants intact.
export interface SitingRoadSeg {
  a: Pt;
  b: Pt;
  pad: number;
  isTrail: boolean;
}

/** Part of `buildCitySiteContext`: the block at `corridor`, `rux`, `ruy`, `snx`, `sny`, `toCenterDot` and what goes with them. */
export function citySiteContextRoadConflictAt(
  args: BuildCitySiteContextArgs, isInRiverPart: CitySiteContextIsInRiver, scanShoreRingsPart: CitySiteContextScanShoreRings,
  waterBearingRadPart: CitySiteContextWaterBearingRad, pushGateEntryPart: CitySiteContextPushGateEntry,
): void {
  const given: CitySiteContextRoadConflictAtArgs = { args, isInRiverPart, scanShoreRingsPart, waterBearingRadPart, pushGateEntryPart };
  const layoutAtPart = citySiteContextRoadConflictAtLayoutAt(given);
  const roadConflictAtPart = citySiteContextRoadConflictAtRoadConflictAt(layoutAtPart);
  const citySiteContextRoadConflictAtPart3Part = citySiteContextRoadConflictAtCitySiteContextRoadConflictAtPart3(layoutAtPart, roadConflictAtPart);
}
