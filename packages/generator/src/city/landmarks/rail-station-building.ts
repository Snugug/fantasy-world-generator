// `railStationBuilding`, `stationBuildingParts`.
import { type Pt, rectPoly, rotateTranslate } from '../geom-helpers.js';
import type { CitySiteContext } from '../site-context.js';
import type { CityLandmarkPart, InstitutionScale } from '@fantasy-maps/core';

/**
 * The station building: its scale (as the landmark list gives it), size and site on the town side
 * behind the platforms, and the forecourt point in front of it where the station approach starts.
 */
export function railStationBuilding(ctx: CitySiteContext): {
  center: Pt;
  angleRad: number;
  scale: InstitutionScale;
  mode: 'terminus' | 'through' | 'central';
  forecourt: Pt;
} | null {
  const station = ctx.station;
  if (!station) return null;
  const mode: 'terminus' | 'through' | 'central' =
    ctx.railStationMode === 'central' ? 'central' : ctx.transitHubs.railIsThrough ? 'through' : 'terminus';
  const b = station.building;
  if (!b) return null;
  // The building's size and site come from the station plan (station-layout.ts, core rule 12); the
  // town's size is only a style cue (stationBuildingParts).
  const scale: InstitutionScale =
    ctx.scaleBand === 'village' ? 'minor' : ctx.scaleBand === 'town' ? 'standard' : ctx.scaleBand === 'city' ? 'major' : 'monumental';
  return { center: b.center, angleRad: b.angleRad, scale, mode, forecourt: b.approach };
}

/**
 * The station building's parts inside the building and forecourt rectangles the plan gives (core
 * rule 12): a forecourt (precinct) in front, the station house, and by the town's size only a style
 * cue within the same footprint: a village or town house plain, a city's with end pavilions, a
 * metropolis's with a clock tower too.
 */
export function stationBuildingParts(ctx: CitySiteContext, push: (pts: Pt[], role: CityLandmarkPart['role'], h: 1 | 2 | 3 | 4, tone: number) => void): void {
  const b = ctx.station?.building;
  if (!b) return;
  const { center, angleRad, lengthM, depthM, forecourtDepthM } = b;
  const at = (x: number, y: number): Pt => rotateTranslate([[x, y]], angleRad, center[0], center[1])[0]!;
  push(rectPoly(lengthM, forecourtDepthM, angleRad, ...at(0, depthM / 2 + forecourtDepthM / 2)), 'precinct', 1, 0);
  const grand = ctx.scaleBand === 'city' || ctx.scaleBand === 'metropolis';
  if (!grand) {
    push(rectPoly(lengthM, depthM, angleRad, center[0], center[1]), 'main', ctx.scaleBand === 'village' ? 2 : 3, 1);
    return;
  }
  const pav = Math.min(lengthM * 0.22, 10);
  push(rectPoly(lengthM - 2 * pav, depthM * 0.85, angleRad, center[0], center[1]), 'main', 3, 1);
  push(rectPoly(pav, depthM, angleRad, ...at(-(lengthM - pav) / 2, 0)), 'wing', 3, 2);
  push(rectPoly(pav, depthM, angleRad, ...at((lengthM - pav) / 2, 0)), 'wing', 3, 2);
  if (ctx.scaleBand === 'metropolis') {
    const t = Math.min(depthM * 0.45, 6);
    push(rectPoly(t, t, angleRad, ...at(0, depthM * 0.5 - t / 2)), 'tower', 4, 3);
  }
}
