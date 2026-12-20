import type { ActiveCityHub } from './active-city-hub.js';
import { applyRailApproachToRun } from './apply-rail-approach.js';
import type { Pt2 } from './clip-polygon-to-rect.js';
import {
  deflectPolylineToHub,
  type IndexedMacroLineFeature,
  minDistSqPolylineToPoint,
} from './clip-polyline-outside-convex.js';
import type { MacroLineAdjustment } from './macro-line-adjustment.js';
import {
  type CityLocalRiverGuard,
  getCityLocalRiverGuard,
  guardSameBankRailPoint,
  mapAndGuardThroatPoint,
  type RailDeflectionBell,
} from './rail-river-guard.js';
import { splitAtThroat, type StationThroat, subdivideAboutStation } from './split-at-throat.js';

/** One feature's bending to one city's hub. */
interface CityDeflection {
  adj: MacroLineAdjustment;
  f: IndexedMacroLineFeature;
  city: ActiveCityHub;
  isTunnel: boolean;
  /** Running track between the station's throat ends, drawn to be faded out (throatBetween). */
  throughRuns: Pt2[][];
  /** A run is bent only if it comes this near (squared tile units) the place it is bent about. */
  visitThreshSq: number;
  /** Longest step (tile units) between points of a bent run. */
  maxStep: number;
  /** Rail drawn for this station is bent to its hub however far short of the town it stops. */
  forThisStation: boolean;
  /** The city's rivers, for keeping bent rail on its own bank; null when there are none to mind. */
  activeGuard: CityLocalRiverGuard | null;
  bell: RailDeflectionBell;
}

/** Sets up the bending of feature `f` to `city`'s hub. */
function cityDeflection(adj: MacroLineAdjustment, f: IndexedMacroLineFeature, city: ActiveCityHub, isTunnel: boolean, throughRuns: Pt2[][]): CityDeflection {
  const { source, state } = adj;
  // Only deflect routes that actually visit/enter this city's origin (within 260m in world meters)
  const visitThresh = Math.min(260 * city.scale, city.deflectR * 0.28);
  const throat = city.throat;
  const guardRailWater = source === 'rails' || source === 'rail-services';
  const maxInfluenceM = city.maxInfluence / Math.max(1e-9, city.scale);
  const riverGuard = guardRailWater
    ? getCityLocalRiverGuard(state, city.settlementId, city.lon, city.lat, maxInfluenceM, city.geom)
    : null;
  const bell: RailDeflectionBell = throat
    ? { cx: throat.cx, cy: throat.cy, sx: throat.sx, sy: throat.sy, bellR: throat.bellR, hx: throat.hx, hy: throat.hy }
    : {
        cx: city.originX,
        cy: city.originY,
        sx: city.hubShiftX,
        sy: city.hubShiftY,
        bellR: city.deflectR,
        hx: city.originX + city.hubShiftX,
        hy: city.originY + city.hubShiftY,
      };
  return {
    adj,
    f,
    city,
    isTunnel,
    throughRuns,
    visitThreshSq: visitThresh * visitThresh,
    maxStep: Math.max(18, Math.min(45 * city.scale, city.deflectR / 24)),
    forThisStation: adj.drawnFor?.get(f.id)?.includes(city.settlementId) ?? false,
    activeGuard: riverGuard && !riverGuard.isEmpty ? riverGuard : null,
    bell,
  };
}

/** A bent piece with each point kept on its own bank of the city's rivers. */
function guardBent(d: CityDeflection, piece: Pt2[]): Pt2[] {
  const { activeGuard, bell, city } = d;
  return activeGuard
    ? piece.map((p) => guardSameBankRailPoint(p, p, bell, city.originX, city.originY, city.scale, activeGuard))
    : piece;
}

/** A piece swung onto the station's axis, guarded against the city's rivers when `applyGuard`. */
function swingOntoStationAxis(d: CityDeflection, throat: StationThroat, piece: Pt2[], forcedSide: 1 | -1 | 0, applyGuard: boolean): Pt2[] {
  const { bell, city } = d;
  return piece.map((p) =>
    mapAndGuardThroatPoint(p, throat, forcedSide, bell, city.originX, city.originY, city.scale, applyGuard ? d.activeGuard : null),
  );
}

/**
 * Brings one run into a station that has a throat: by its solved approach curve where there is one,
 * else bent to the hub and swung onto the station's axis, the stretch between the throat ends kept,
 * faded or cut (`between`). What is drawn goes onto `nextRuns` (and the faded stretch onto the
 * feature's through runs).
 */
function bringRunIntoStationThroat(d: CityDeflection, throat: StationThroat, run: Pt2[], nextRuns: Pt2[][]): void {
  const { adj, city, f, isTunnel, maxStep, throughRuns } = d;
  const { source } = adj;
  const stretchRouteId = source === 'rails' ? f.id : source === 'rail-services' ? Number(f.tags.route ?? -1) : -1;
  const solvedApproach = stretchRouteId >= 0 ? city.railApproaches?.get(stretchRouteId) : undefined;
  const between = source === 'rail-services' && !city.servicesOnTracks.has(f.id) ? 'keep' : throat.between;
  if (solvedApproach) {
    const effBetween = between === 'fade' && isTunnel ? 'keep' : between;
    const replaced = applyRailApproachToRun(run, solvedApproach, city, effBetween, source === 'rail-services', throughRuns);
    if (replaced === null) nextRuns.push(run);
    else if (replaced.length >= 2) nextRuns.push(replaced);
    return;
  }
  if (!d.forThisStation && minDistSqPolylineToPoint(run, throat.cx, throat.cy) > d.visitThreshSq) {
    nextRuns.push(run);
    return;
  }
  const bent = deflectPolylineToHub(run, throat.cx, throat.cy, throat.sx, throat.sy, throat.bellR, maxStep);
  if (minDistSqPolylineToPoint(bent, throat.hx, throat.hy) >= throat.reach * throat.reach) {
    nextRuns.push(guardBent(d, bent));
    return;
  }
  const endsHere = stretchRouteId >= 0 && (adj.railStations?.rails.get(stretchRouteId)?.includes(city.settlementId) ?? false);
  const assignedEnd = endsHere ? city.routeEnds?.[stretchRouteId] : undefined;
  const forcedSide: 1 | -1 | 0 = assignedEnd === 'a' ? 1 : assignedEnd === 'b' ? -1 : 0;
  const fine = subdivideAboutStation(bent, throat, Math.max(6, Math.min(maxStep, 12 * city.scale)));
  if (between === 'keep' || (between === 'fade' && isTunnel)) {
    nextRuns.push(swingOntoStationAxis(d, throat, fine, forcedSide, true));
  } else {
    const outside: Pt2[][] = [];
    const inside: Pt2[][] | null = between === 'fade' ? [] : null;
    splitAtThroat(fine, throat, outside, inside, forcedSide);
    for (const piece of outside) nextRuns.push(swingOntoStationAxis(d, throat, piece, forcedSide, true));
    for (const piece of inside ?? []) throughRuns.push(swingOntoStationAxis(d, throat, piece, forcedSide, false));
  }
}

/** The runs as one city leaves them: those that visit it bent to its hub, the rest as they were. */
function deflectRunsAtCity(d: CityDeflection, runs: Pt2[][]): Pt2[][] {
  const { city } = d;
  const throat = city.throat;
  const nextRuns: Pt2[][] = [];
  for (let ri = 0; ri < runs.length; ri++) {
    const run = runs[ri]!;
    if (throat) {
      bringRunIntoStationThroat(d, throat, run, nextRuns);
    } else if (d.forThisStation || minDistSqPolylineToPoint(run, city.originX, city.originY) <= d.visitThreshSq) {
      nextRuns.push(
        guardBent(
          d,
          deflectPolylineToHub(run, city.originX, city.originY, city.hubShiftX, city.hubShiftY, city.deflectR, d.maxStep),
        ),
      );
    } else {
      nextRuns.push(run);
    }
  }
  return nextRuns;
}

/**
 * Sea lanes, rails, rail services, airships, and teleportation ley-lines deflect smoothly to each
 * city's hub. Returns the runs to draw; the stretches of running track between a station's throat
 * ends that are to fade go onto `throughRuns`.
 */
export function deflectRunsToCityHubs(
  adj: MacroLineAdjustment, f: IndexedMacroLineFeature, runs: Pt2[][], throughRuns: Pt2[][], isTunnel: boolean,
): Pt2[][] {
  const { activeCities } = adj;
  for (let ci = 0; ci < activeCities.length; ci++) {
    const city = activeCities[ci]!;
    if (!city.hasHub) continue;
    runs = deflectRunsAtCity(cityDeflection(adj, f, city, isTunnel, throughRuns), runs);
    if (runs.length === 0) break;
  }
  return runs;
}
