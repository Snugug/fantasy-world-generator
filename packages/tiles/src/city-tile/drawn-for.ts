import type { VtLikeFeature } from '../polygon-buffer.js';
import type { CityAdjustedMacroLinesActiveCityHub } from './active-city-hub.js';
import { CLIP_MAX, CLIP_MIN, type Pt2 } from './clip-polygon-to-rect.js';
import {
  clipPolylineOutsideCircle,
  clipPolylineOutsideConvex,
  deflectPolylineToHub,
  minDistSqPolylineToPoint,
} from './clip-polyline-outside-convex.js';
import { clipPolylineOutsidePolygon } from './clip-polyline-outside-polygon.js';
import { clipPolylineToRect } from './clip-polyline-to-rect.js';
import type { CompileCityAdjustedMacroLinesArgs } from './compile-city-adjusted-macro-lines-args.js';
import type { CityAdjustedMacroLinesOverlappingFeatures } from './overlapping-features.js';
import { pushStationServicePieces, railStationsOf } from './push-station-service-pieces.js';
import {
  getCityLocalRiverGuard,
  guardSameBankRailPoint,
  mapAndGuardThroatPoint,
  type RailDeflectionBell,
} from './rail-river-guard.js';
import {
  splitAtThroat,
  STATION_THROUGH_SCALAR_B,
  subdivideAboutStation,
} from './split-at-throat.js';
import { RAIL_BRIDGE_SCALAR_B, tagWarpedRailBridges } from './tag-warped-rail-bridges.js';

/** Part of `compileCityAdjustedMacroLines`: `out`, `drawnFor`, `serviceTags`. */
export function cityAdjustedMacroLinesDrawnFor(
  args: CompileCityAdjustedMacroLinesArgs, overlappingFeaturesPart: CityAdjustedMacroLinesOverlappingFeatures,
  activeCityHubPart: CityAdjustedMacroLinesActiveCityHub,
) {
  const { coord, source, state } = args;
  const { overlappingFeatures } = overlappingFeaturesPart;
  const { activeById, activeCities } = activeCityHubPart;
  const out: VtLikeFeature[] = [];
  const railStations = source === 'rails' || source === 'rail-services' ? railStationsOf(state) : null;
  const drawnFor = source === 'rails' ? railStations!.rails : source === 'rail-services' ? railStations!.services : null;
  /** Each service's tags (colour, look), for its pieces along station tracks. */
  const serviceTags = new Map<number, Record<string, unknown>>();
  let keepMinX = CLIP_MIN;
  let keepMinY = CLIP_MIN;
  let keepMaxX = CLIP_MAX;
  let keepMaxY = CLIP_MAX;
  for (let ci = 0; ci < activeCities.length; ci++) {
    const c = activeCities[ci]!;
    if (c.originX - c.maxInfluence < keepMinX) keepMinX = c.originX - c.maxInfluence;
    if (c.originY - c.maxInfluence < keepMinY) keepMinY = c.originY - c.maxInfluence;
    if (c.originX + c.maxInfluence > keepMaxX) keepMaxX = c.originX + c.maxInfluence;
    if (c.originY + c.maxInfluence > keepMaxY) keepMaxY = c.originY + c.maxInfluence;
  }
  const tileScale = 2 ** coord.z;
  const keepMinNx = (coord.x + (keepMinX - 2) / 4096) / tileScale;
  const keepMaxNx = (coord.x + (keepMaxX + 2) / 4096) / tileScale;
  const keepMinNy = (coord.y + (keepMinY - 2) / 4096) / tileScale;
  const keepMaxNy = (coord.y + (keepMaxY + 2) / 4096) / tileScale;

  for (let fi = 0; fi < overlappingFeatures.length; fi++) {
    const f = overlappingFeatures[fi]!;

    const cat = Number(f.tags.category ?? 0);

    // Teleportation hub sigil rings (cat > 7.5, id = 200_000 + settlement.id):
    // At z >= 7, suppress the ~15km macro ring in ALL tiles (even adjacent ocean tiles!) and
    // render a crisp physical 68m arcane ring centered right at teleportHubMeters.
    if (source === 'teleportation' && cat > 7.5) {
      const sid = f.id - 200_000;
      const city = activeById.get(sid);
      if (city && city.hasHub) {
        const cx = city.originX + city.hubShiftX;
        const cy = city.originY + city.hubShiftY;
        const sigilR = 68 * city.scale;
        const ring: Pt2[] = [];
        const segs = 28;
        for (let k = 0; k <= segs; k++) {
          const theta = (k / segs) * Math.PI * 2;
          ring.push([cx + Math.cos(theta) * sigilR, cy + Math.sin(theta) * sigilR]);
        }
        const clipped = clipPolylineToRect(ring, CLIP_MIN, CLIP_MIN, CLIP_MAX, CLIP_MAX);
        if (clipped.length > 0) {
          out.push({ id: f.id, type: 2, tags: f.tags, geometry: clipped });
        }
      }
      continue;
    }

    if (source === 'rail-services' && !serviceTags.has(f.id)) serviceTags.set(f.id, f.tags);

    const chunks = f.chunks;
    let touchesActiveZone = false;
    for (let b = 0; b < chunks.length; b += 4) {
      if (
        chunks[b + 2]! >= keepMinNx &&
        chunks[b]! <= keepMaxNx &&
        chunks[b + 3]! >= keepMinNy &&
        chunks[b + 1]! <= keepMaxNy
      ) {
        touchesActiveZone = true;
        break;
      }
    }
    if (!touchesActiveZone) continue;

    // Project feature vertices directly to tile space from precomputed Mercator coordinates
    const nPts = f.coords.length;
    const merc = f.mercator;
    const projected: Pt2[] = new Array(nPts);
    for (let i = 0; i < nPts; i++) {
      projected[i] = [
        (merc[i * 2]! * tileScale - coord.x) * 4096,
        (merc[i * 2 + 1]! * tileScale - coord.y) * 4096,
      ];
    }

    let runs: Pt2[][] = [projected];
    /** Running track between a station's throat ends, drawn to be faded out (throatBetween). */
    const throughRuns: Pt2[][] = [];
    const isTunnel = Number(f.tags.tunnel ?? 0) === 1;

    const isWaterRoute = source === 'routes' && cat > 3.5;
    const routeScalarB = source === 'routes' ? Number(f.tags.scalarB ?? 0) : 0;
    const isBridgeOrFerrySpan = source === 'routes' && cat <= 3.5 && (routeScalarB === 3 || routeScalarB === 4);

    if (isWaterRoute || isBridgeOrFerrySpan) {
      // Sea/river routes and world bridge/ferry spans (`scalarB === 3 | 4`) are NEVER deflected
      // onto dry land or sliced mid-river by city clip perimeters!
    } else if (source === 'routes' && cat <= 3.5) {
      // Regional land highways hand off cleanly at the realized inhabited dry-bank urban hull
      // (`urban-pad`), NEVER clipping highways across outer rivers, moats, or empty far-bank loops.
      for (let ci = 0; ci < activeCities.length; ci++) {
        const city = activeCities[ci]!;
        let nextRuns: Pt2[][] = [];
        if (city.urbanHull && city.urbanHullBox) {
          for (const run of runs) {
            const clipped = clipPolylineOutsidePolygon(run, city.urbanHull, city.urbanHullBox);
            for (const c of clipped) nextRuns.push(c);
          }
        } else {
          const rCheck = city.roadHandOffR;
          for (const run of runs) {
            if (minDistSqPolylineToPoint(run, city.originX, city.originY) < rCheck * rCheck) {
              const clipped = clipPolylineOutsideCircle(run, city.originX, city.originY, rCheck);
              for (const c of clipped) nextRuns.push(c);
            } else {
              nextRuns.push(run);
            }
          }
          if (city.realizedCoreR > 0 && nextRuns.length > 0) {
            const coreRuns: Pt2[][] = [];
            const rCore = city.realizedCoreR;
            for (const run of nextRuns) {
              if (minDistSqPolylineToPoint(run, city.realizedCenterX, city.realizedCenterY) < rCore * rCore) {
                const clipped = clipPolylineOutsideCircle(run, city.realizedCenterX, city.realizedCenterY, rCore);
                for (const c of clipped) coreRuns.push(c);
              } else {
                coreRuns.push(run);
              }
            }
            nextRuns = coreRuns;
          }
        }
        runs = nextRuns;
        if (runs.length === 0) break;
      }
    } else {
      // Sea lanes, rails, rail services, airships, and teleportation ley-lines deflect smoothly to their hub
      for (let ci = 0; ci < activeCities.length; ci++) {
        const city = activeCities[ci]!;
        if (!city.hasHub) continue;
        // Only deflect routes that actually visit/enter this city's origin (within 260m in world meters)
        const visitThresh = Math.min(260 * city.scale, city.deflectR * 0.28);
        const visitThreshSq = visitThresh * visitThresh;
        const maxStep = Math.max(18, Math.min(45 * city.scale, city.deflectR / 24));
        // Rail drawn for this station is bent to its hub however far short of the town it stops.
        const forThisStation = drawnFor?.get(f.id)?.includes(city.settlementId) ?? false;
        const throat = city.throat;
        const guardRailWater = source === 'rails' || source === 'rail-services';
        const maxInfluenceM = city.maxInfluence / Math.max(1e-9, city.scale);
        const riverGuard = guardRailWater
          ? getCityLocalRiverGuard(state, city.settlementId, city.lon, city.lat, maxInfluenceM, city.geom)
          : null;
        const activeGuard = riverGuard && !riverGuard.isEmpty ? riverGuard : null;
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
        const guardBent = (piece: Pt2[]): Pt2[] =>
          activeGuard
            ? piece.map((p) => guardSameBankRailPoint(p, p, bell, city.originX, city.originY, city.scale, activeGuard))
            : piece;
        const nextRuns: Pt2[][] = [];
        for (let ri = 0; ri < runs.length; ri++) {
          const run = runs[ri]!;
          if (throat) {
            // A station with a throat: rail drawn for it (or through its rail node) is brought to the
            // hub about the node, then onto the axis.
            if (!forThisStation && minDistSqPolylineToPoint(run, throat.cx, throat.cy) > visitThreshSq) {
              nextRuns.push(run);
              continue;
            }
            const bent = deflectPolylineToHub(run, throat.cx, throat.cy, throat.sx, throat.sy, throat.bellR, maxStep);
            if (minDistSqPolylineToPoint(bent, throat.hx, throat.hy) >= throat.reach * throat.reach) {
              nextRuns.push(guardBent(bent));
              continue;
            }
            // Onto the station's axis, out to its throat ends (and, for bare track, left out or faded
            // out between them where the station's own tracks are drawn: throatBetween).
            // Use the authoritative throat end from Rust's station layout (`routeEnds`) for routes
            // that terminate at this station so local approach curvature near 90° never flips a
            // route onto the opposite throat end from the station's service paths.
            const stretchRouteId = source === 'rails' ? f.id : source === 'rail-services' ? Number(f.tags.route ?? -1) : -1;
            const endsHere = stretchRouteId >= 0 && (railStations?.rails.get(stretchRouteId)?.includes(city.settlementId) ?? false);
            const assignedEnd = endsHere ? city.routeEnds?.[stretchRouteId] : undefined;
            const forcedSide: 1 | -1 | 0 = assignedEnd === 'a' ? 1 : assignedEnd === 'b' ? -1 : 0;
            const fine = subdivideAboutStation(bent, throat, Math.max(6, Math.min(maxStep, 12 * city.scale)));
            const onAxis = (piece: Pt2[], applyGuard: boolean): Pt2[] =>
              piece.map((p) =>
                mapAndGuardThroatPoint(
                  p,
                  throat,
                  forcedSide,
                  bell,
                  city.originX,
                  city.originY,
                  city.scale,
                  applyGuard ? activeGuard : null,
                ),
              );
            // A service gives way to its stripes along the station's tracks only where it has them there.
            const between = source === 'rail-services' && !city.servicesOnTracks.has(f.id) ? 'keep' : throat.between;
            if (between === 'keep' || (between === 'fade' && isTunnel)) {
              nextRuns.push(onAxis(fine, true));
            } else {
              const outside: Pt2[][] = [];
              const inside: Pt2[][] | null = between === 'fade' ? [] : null;
              splitAtThroat(fine, throat, outside, inside, forcedSide);
              for (const piece of outside) nextRuns.push(onAxis(piece, true));
              for (const piece of inside ?? []) throughRuns.push(onAxis(piece, false));
            }
          } else if (forThisStation || minDistSqPolylineToPoint(run, city.originX, city.originY) <= visitThreshSq) {
            nextRuns.push(
              guardBent(
                deflectPolylineToHub(run, city.originX, city.originY, city.hubShiftX, city.hubShiftY, city.deflectR, maxStep),
              ),
            );
          } else {
            nextRuns.push(run);
          }
        }
        runs = nextRuns;
        if (runs.length === 0) break;
      }
    }

    // No regional road, river or sea route is drawn across a station: cut where the station is (its
    // streets meet the road beyond it).
    if (source === 'routes') {
      for (const city of activeCities) {
        const quad = city.station;
        if (!quad) continue;
        let x0 = Infinity;
        let y0 = Infinity;
        let x1 = -Infinity;
        let y1 = -Infinity;
        for (const p of quad) {
          x0 = Math.min(x0, p[0]);
          y0 = Math.min(y0, p[1]);
          x1 = Math.max(x1, p[0]);
          y1 = Math.max(y1, p[1]);
        }
        const nextRuns: Pt2[][] = [];
        for (const run of runs) {
          let near = false;
          for (let i = 0; i + 1 < run.length && !near; i++) {
            const a = run[i]!;
            const b = run[i + 1]!;
            near = Math.max(a[0], b[0]) >= x0 && Math.min(a[0], b[0]) <= x1 && Math.max(a[1], b[1]) >= y0 && Math.min(a[1], b[1]) <= y1;
          }
          if (near) for (const piece of clipPolylineOutsideConvex(run, quad)) nextRuns.push(piece);
          else nextRuns.push(run);
        }
        runs = nextRuns;
      }
    }

    // Clip final runs cleanly to the tile buffer [CLIP_MIN, CLIP_MAX].
    // For post-warp open `rails` inside city influence, split river/estuary crossings into scalarB = 5 bridge decks.
    const shouldTagRailBridges =
      source === 'rails' && !isTunnel && Number(f.tags.scalarB ?? 0) === 0 && runs.length > 0;
    const { plainRuns, bridgeRuns } = shouldTagRailBridges
      ? tagWarpedRailBridges(runs, activeCities, state)
      : { plainRuns: runs, bridgeRuns: [] as Pt2[][] };
    const clippedAll: Pt2[][] = [];
    for (const run of plainRuns) {
      for (const p of clipPolylineToRect(run, CLIP_MIN, CLIP_MIN, CLIP_MAX, CLIP_MAX)) clippedAll.push(p);
    }
    if (clippedAll.length > 0) {
      out.push({ id: f.id, type: 2, tags: f.tags, geometry: clippedAll });
    }
    if (bridgeRuns.length > 0) {
      const clippedBridges: Pt2[][] = [];
      for (const run of bridgeRuns) {
        for (const p of clipPolylineToRect(run, CLIP_MIN, CLIP_MIN, CLIP_MAX, CLIP_MAX)) clippedBridges.push(p);
      }
      if (clippedBridges.length > 0) {
        out.push({
          id: f.id,
          type: 2,
          tags: { ...f.tags, scalarB: RAIL_BRIDGE_SCALAR_B, bridge: 1 },
          geometry: clippedBridges,
        });
      }
    }
    if (throughRuns.length > 0) {
      const clippedThrough: Pt2[][] = [];
      for (const run of throughRuns) for (const p of clipPolylineToRect(run, CLIP_MIN, CLIP_MIN, CLIP_MAX, CLIP_MAX)) clippedThrough.push(p);
      if (clippedThrough.length > 0) {
        out.push({
          id: f.id,
          type: 2,
          // A service keeps its slot (line-buffer.ts codes it with the fade); bare track is marked by scalarB.
          tags:
            source === 'rail-services'
              ? { ...f.tags, stationThrough: 1 }
              : { ...f.tags, scalarB: STATION_THROUGH_SCALAR_B, stationThrough: 1 },
          geometry: clippedThrough,
        });
      }
    }
    if (source === 'rail-services' && !serviceTags.has(f.id)) serviceTags.set(f.id, f.tags);
  }
  if (source === 'rail-services') {
    for (const city of activeCities) if (city.servicePaths) pushStationServicePieces(city, city.servicePaths, city.openEnds, serviceTags, city.stationPathsShown, out);
  }
  return { out };
}

export type CityAdjustedMacroLinesDrawnFor = ReturnType<typeof cityAdjustedMacroLinesDrawnFor>;
