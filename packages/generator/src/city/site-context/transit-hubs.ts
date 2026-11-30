import type { Pt } from '../geom-helpers.js';
import type { BuildCitySiteContextArgs } from './build-city-site-context-args.js';
import type { CitySiteContextDeflectLocalRailPolyline } from './deflect-local-rail-polyline.js';
import type { CitySiteContextIsInRiver } from './is-in-river.js';
import type { CitySiteContextPushGateEntry } from './push-gate-entry.js';
import type { CitySiteContextScanShoreRings } from './scan-shore-rings.js';
import { stationOutline } from './station-outline.js';
import type { CityTransitHubs } from '@fantasy-maps/core';

/** Part of `buildCitySiteContext`: `teleportHubMeters`, `teleportDeflectRadiusM`, `hasTeleportHub`, `transitHubs`. */
export function citySiteContextTransitHubs(
  args: BuildCitySiteContextArgs, isInRiverPart: CitySiteContextIsInRiver, scanShoreRingsPart: CitySiteContextScanShoreRings,
  pushGateEntryPart: CitySiteContextPushGateEntry, deflectLocalRailPolylinePart: CitySiteContextDeflectLocalRailPolyline,
) {
  const { settlement } = args;
  const { baseRadiusM } = isInRiverPart;
  const { teleportBearings } = scanShoreRingsPart;
  const {
    avgAngle, harborDeflectRadiusM, harborHubMeters, primaryAxisRad, railDeflectRadiusM, railHubMeters, railIsThrough,
    roadHandOffRadiusM, stationLayout, usedHubPositions,
  } = pushGateEntryPart;
  const { pickDistinctDryHub, skyportDeflectRadiusM, skyportHubMeters } = deflectLocalRailPolylinePart;
  let teleportHubMeters: Pt | null = null;
  let teleportDeflectRadiusM = 0;
  const hasTeleportHub =
    teleportBearings.length > 0 ||
    settlement.institutions.some((inst) => inst.kind === 'teleportation-circle');
  if (hasTeleportHub) {
    const pref = avgAngle(teleportBearings, primaryAxisRad.now + Math.PI * 0.72);
    teleportHubMeters = pickDistinctDryHub(
      pref,
      [0.33, 0.50, 0.65, 0.28],
      840,
      Math.max(150, Math.min(480, baseRadiusM.now * 0.24)),
      34,
    );
    teleportDeflectRadiusM = Math.min(
      9_200,
      Math.max(baseRadiusM.now * 1.25, Math.hypot(teleportHubMeters[0], teleportHubMeters[1]) * 2.45),
    );
    usedHubPositions.push(teleportHubMeters);
  }
  const transitHubs: CityTransitHubs = {
    roadHandOffRadiusM,
    railHubMeters: railHubMeters.now,
    railIsThrough,
    railDeflectRadiusM: railDeflectRadiusM.now,
    // tiles/src/city-tile.ts: +axis points to the a end (the layout's own u points a→b).
    railAxisRad: stationLayout.now ? Math.atan2(-stationLayout.now.u[1], -stationLayout.now.u[0]) : 0,
    railThroatEndsM: stationLayout.now ? { ...stationLayout.now.throatEndsM } : { a: 0, b: 0 },
    railStationOutlineM: stationLayout.now ? stationOutline(stationLayout.now) : null,
    railServices: stationLayout.now
      ? {
          throatEndsM: { ...stationLayout.now.throatEndsM },
          routeEnds: { ...stationLayout.now.routeEnds },
          paths: stationLayout.now.servicePaths.map((p) => ({
            serviceId: p.serviceId,
            from: p.from,
            to: p.to,
            pts: p.pts,
            endWeights: p.endWeights,
            trackBand: p.trackBand,
            endBands: p.endBands,
            ...(stationLayout.now!.freightTracks.includes(p.track) ? { freight: true } : {}),
          })),
        }
      : null,
    harborHubMeters: harborHubMeters.now,
    harborDeflectRadiusM: harborDeflectRadiusM.now,
    skyportHubMeters: skyportHubMeters.now,
    skyportDeflectRadiusM: skyportDeflectRadiusM.now,
    teleportHubMeters,
    teleportDeflectRadiusM,
  };
  return { transitHubs };
}

export type CitySiteContextTransitHubs = ReturnType<typeof citySiteContextTransitHubs>;
