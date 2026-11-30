import { footprintOutlineSamples } from '../station-layout.js';
import type { CitySiteContextRoadConflictAtLayoutAt } from './layout-at.js';
import type { CitySiteContextRoadConflictAtRoadConflictAt } from './road-conflict-at-2.js';

/** Part of `citySiteContextRoadConflictAt`: Set-up. */
export function citySiteContextRoadConflictAtCitySiteContextRoadConflictAtPart3(
  layoutAtPart: CitySiteContextRoadConflictAtLayoutAt, roadConflictAtPart: CitySiteContextRoadConflictAtRoadConflictAt,
) {
  const { baseRadiusM, first, hub0, layoutAt, railDeflectRadiusM, railHubMeters, stationLayout, usedHubPositions } = layoutAtPart;
  const { notBridged, offsets, plazaHit, rux2, ruy2, wetAt } = roadConflictAtPart;
  if (stationLayout.now) {
    stationLayout.now.onDryLand = true;
  } else {
    // Nothing clear within reach: keep the first layout, moved off the plaza if it can be.
    stationLayout.now = first;
    for (const [along, acrossM] of offsets) {
      const ox = rux2 * along - ruy2 * acrossM;
      const oy = ruy2 * along + rux2 * acrossM;
      if (plazaHit(first, ox, oy)) continue;
      if (along !== 0 || acrossM !== 0) stationLayout.now = layoutAt([hub0[0] + ox, hub0[1] + oy]);
      break;
    }
    stationLayout.now.onDryLand = !wetAt(0, 0, footprintOutlineSamples(notBridged(stationLayout.now), 8));
  }
  stationLayout.now.movedM = Math.hypot(stationLayout.now.hub[0] - hub0[0], stationLayout.now.hub[1] - hub0[1]);
  railHubMeters.now = stationLayout.now.hub;
  railDeflectRadiusM.now = Math.min(
    9_200,
    Math.max(baseRadiusM.now * 1.25, Math.hypot(railHubMeters.now[0], railHubMeters.now[1]) * 2.45),
  );
  usedHubPositions.push(railHubMeters.now);
}

export type CitySiteContextRoadConflictAtCitySiteContextRoadConflictAtPart3 = ReturnType<typeof citySiteContextRoadConflictAtCitySiteContextRoadConflictAtPart3>;
