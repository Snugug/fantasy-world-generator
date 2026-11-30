import { type Pt, segmentIntersection } from '../geom-helpers.js';
import { railStationBuilding } from '../landmarks.js';
import { onStationStreetBlock, STATION_TRACK_DRAW_WIDTH_M } from '../station-layout.js';
import type { StreetNetworkAddLine } from './add-line.js';
import type { StreetNetworkAddSpoke } from './add-spoke.js';
import type { StreetNetworkComputeMainRoadComponents } from './compute-main-road-components.js';
import type { StreetNetworkConnectPointToMainRoadNetwork } from './connect-point-to-main-road-network.js';
import type { StreetNetworkEnsureMainRoadConnectivity } from './ensure-main-road-connectivity.js';
import type { GenerateStreetNetworkArgs } from './generate-street-network-args.js';
import type { StreetNetworkIsInRailEminentDomain } from './is-in-rail-eminent-domain.js';
import type { RailStationAnchor } from './raw-street-line.js';
import type { CityStreetTier } from '@fantasy-maps/core';

export type RawLine = (StreetNetworkIsInRailEminentDomain['rawLines'])[number];
/**
 * Part of `generateStreetNetwork`: `railAnchor`, `yardRoadLines`, `uniqueGates`, `minCrossingAngleRad`, `RawLine`, `crossings` and what goes with them.
 */
export function streetNetworkAddCrossing(
  args: GenerateStreetNetworkArgs, isInRailEminentDomainPart: StreetNetworkIsInRailEminentDomain, addLinePart: StreetNetworkAddLine,
  addSpokePart: StreetNetworkAddSpoke, computeMainRoadComponentsPart: StreetNetworkComputeMainRoadComponents,
  connectPointToMainRoadNetworkPart: StreetNetworkConnectPointToMainRoadNetwork,
  ensureMainRoadConnectivityPart: StreetNetworkEnsureMainRoadConnectivity,
) {
  const { ctx, profile } = args;
  const { baseRadiusM, contourAngleRad, cx, cy, gatePoints, rawLines, station } = isInRailEminentDomainPart;
  const { addLine } = addLinePart;
  const { addSpoke, flushNewBridges, radialArterialRays, segmentCrossesOceanOrLake } = addSpokePart;
  const { computeMainRoadComponents } = computeMainRoadComponentsPart;
  const { connectPointToMainRoadNetwork } = connectPointToMainRoadNetworkPart;
  const { ensureMainRoadConnectivity } = ensureMainRoadConnectivityPart;
  // Subsurface extras for styles with subterranean flavor if not already emitted
  if (profile.subsurfaceFlavor === 'kiva' || profile.subsurfaceFlavor === 'burrow') {
    addSpoke(contourAngleRad + Math.PI * 0.25, 0, baseRadiusM * 0.55, 'subterranean', profile.alleyWidthM);
  }
  // 5. Real Regional Highway Gate Avenues: hand off seamlessly from exact roadHandOffRadiusM circle
  // directly into an ACTUALLY-EMITTED main paved arterial road (never stopping short at a clipped ring!)
  for (const gate of ctx.roadGateEntries) {
    const ux = Math.cos(gate.angleRad);
    const uy = Math.sin(gate.angleRad);
    // Overlap 18m outward across the macro roadHandOffRadiusM clip boundary for a 0.0 px seamless handoff
    const outerOverlapPt: Pt = [gate.pos[0] + ux * 18, gate.pos[1] + uy * 18];
    const w = Math.max(profile.arterialWidthM, gate.widthM);

    // Cast inward along the gate ray toward `center` to find the first real emitted arterial/causeway
    // (for ortho grids this lands flush on the dry-fitted perimeter boulevard; for radial/organic it
    // connects cleanly into the outer/inner arterial boulevard without ever terminating in empty space).
    const { primaryComponent } = computeMainRoadComponents();
    const inwardEnd: Pt = [cx, cy];
    let bestRayHit: { pt: Pt; t: number } | null = null;
    for (let ti = 0; ti < primaryComponent.length; ti++) {
      const line = rawLines[primaryComponent[ti]!]!;
      if (line.tier !== 'arterial' && line.tier !== 'causeway') continue;
      for (let pi = 0; pi < line.pts.length - 1; pi++) {
        const a = line.pts[pi]!;
        const b = line.pts[pi + 1]!;
        const hit = segmentIntersection(
          gate.pos[0],
          gate.pos[1],
          inwardEnd[0],
          inwardEnd[1],
          a[0],
          a[1],
          b[0],
          b[1],
        );
        if (!hit) continue;
        if (hit.t >= 0 && hit.t <= 1 && (!bestRayHit || hit.t < bestRayHit.t)) {
          bestRayHit = { pt: [hit.x, hit.y], t: hit.t };
        }
      }
    }

    if (bestRayHit && !segmentCrossesOceanOrLake(gate.pos, bestRayHit.pt)) {
      // Terminate EXACTLY on the receiving ring/arterial centerline (0m overshoot -> zero interior stub!)
      addLine('arterial', [outerOverlapPt, gate.pos, bestRayHit.pt], w, true, false, true);
      radialArterialRays.push({
        angleRad: gate.angleRad,
        maxR: Math.hypot(gate.pos[0] - cx, gate.pos[1] - cy),
      });
    } else {
      // No direct inward ray intersection (e.g. coastal/asymmetric envelope): join nearest main arterial
      connectPointToMainRoadNetwork(gate.pos, 'arterial', w, {
        allowStation: true,
        edgeOffsetM: 0,
        skipDistM: 0,
        prependPts: [outerOverlapPt],
      });
    }
    gatePoints.push({ pos: gate.pos, angleRad: gate.angleRad });
  }
  // 6. Harbor waterfront promenade hugging the real shoreline & linking cleanly to main paved network
  if (ctx.harborWaterfront) {
    const { shoreArc, anchorPoint, waterNormal } = ctx.harborWaterfront;
    const promAnchor: Pt = [anchorPoint[0] - waterNormal[0] * 16, anchorPoint[1] - waterNormal[1] * 16];
    // Connect harbor approach BEFORE adding the promenade so it joins the city's main arterial
    // component (preferring collinear continuation of an existing main avenue!) rather than snapping
    // to the harbor promenade itself!
    connectPointToMainRoadNetwork(promAnchor, 'arterial', profile.arterialWidthM, {
      allowStation: true,
      edgeOffsetM: 0,
      skipDistM: 12,
    });
    const promPts: Pt[] = shoreArc.map(([px, py]) => [
      px - waterNormal[0] * 16,
      py - waterNormal[1] * 16,
    ]);
    addLine('arterial', promPts, profile.arterialWidthM, true, false, true);
  }
  // 7. The station's tracks (laid out from its trains, station-layout.ts), its yard roads, and the
  // station approach from the forecourt in front of the building to the inner ring.
  const railAnchor: { now: RailStationAnchor | null } = { now: null };
  const yardRoadLines = new Set<{ tier: CityStreetTier; pts: Pt[]; widthM: number }>();
  if (ctx.transitHubs.railHubMeters && station) {
    const anchorPos: Pt = [ctx.transitHubs.railHubMeters[0], ctx.transitHubs.railHubMeters[1]];
    const isThrough = ctx.transitHubs.railIsThrough;
    const mode: 'terminus' | 'through' | 'central' =
      ctx.railStationMode === 'central' ? 'central' : isThrough ? 'through' : 'terminus';
    const sideNormal: Pt = [station.l[0] * station.townSide, station.l[1] * station.townSide];
    railAnchor.now = { pos: anchorPos, angleRad: station.axisRad, isThrough, mode, sideNormal };

    const freight = new Set(station.freightTracks);
    station.tracks.forEach((t, i) => {
      rawLines.push({ tier: 'rail-spur', pts: t.pts, widthM: STATION_TRACK_DRAW_WIDTH_M, freight: freight.has(i) || undefined });
    });
    for (const r of station.yardRoads) {
      const line = { tier: 'secondary' as CityStreetTier, pts: r, widthM: 6 };
      rawLines.push(line);
      yardRoadLines.add(line);
    }
    // Forecourt: in front of the station building (landmarks.ts places the building on the same site).
    const forecourt = railStationBuilding(ctx)?.forecourt ?? anchorPos;
    connectPointToMainRoadNetwork(
      forecourt,
      'arterial',
      mode === 'central' ? profile.arterialWidthM * 1.25 : profile.arterialWidthM,
      { allowStation: true, edgeOffsetM: 0, skipDistM: 12 },
    );
  }
  // 8. Dedicated Skyport & Teleportation Precinct entrance avenues: since `city-streets` draws
  // underneath `city-buildings` (landmarks), starting right inside the precinct rim guarantees
  // a 0.0px flush entrance directly out of the masonry circle onto the primary paved road network!
  if (ctx.transitHubs.skyportHubMeters) {
    connectPointToMainRoadNetwork(ctx.transitHubs.skyportHubMeters, 'arterial', profile.arterialWidthM * 0.92, {
      allowStation: true,
      edgeOffsetM: 0,
      skipDistM: 12,
    });
  }
  if (ctx.transitHubs.teleportHubMeters) {
    connectPointToMainRoadNetwork(ctx.transitHubs.teleportHubMeters, 'arterial', profile.arterialWidthM * 0.92, {
      allowStation: true,
      edgeOffsetM: 0,
      skipDistM: 12,
    });
  }
  // 8b. Ensure all arterial / causeway pieces form a single connected main road network wherever dry
  // or river-bridgeable paths exist.
  ensureMainRoadConnectivity();
  // 9. Flush any final bank-snapped bridges collected from dry-river-dry road crossings
  flushNewBridges();
  // Deduplicate nearby gate points
  const uniqueGates: Array<{ pos: Pt; angleRad: number }> = [];
  for (const g of gatePoints) {
    if (!uniqueGates.some((u) => Math.hypot(u.pos[0] - g.pos[0], u.pos[1] - g.pos[1]) < 40)) {
      uniqueGates.push(g);
    }
  }
  // Streets and the railway (owner 2026-11-25). A town street that meets railway track crosses it,
  // anywhere except through the station building and its forecourt: over a road bridge where the
  // line is double track or the street crosses platforms (Victorian towns carried their streets over
  // a station and its throats on bridges, often right over the platform ends; the Railway Clauses
  // Act 1845 s.46 wanted a public road carried over or under the railway, and a level crossing on a
  // busy double line in town blocked both), on the level over a single running line at a
  // single-track end (a branch of a few trains a day; Victorian branches crossed streets on the
  // level). So no street is cut by plain track, throats or platforms, and none is led round the
  // station. A street meeting the line at under `minCrossingAngleRad` (E: a skew bridge of more than
  // 60° was rarely built) does not cross there: it runs along the line, and is cut where it would
  // touch it, as is a street meeting the building or forecourt. Its cut ends are then joined: on
  // another street or the forecourt front already; to the station approach within a block; trimmed
  // back to its last junction when the tail beyond is shorter than a block; or linked to the nearest
  // street within a block a clear way off. A piece shorter than a block that still ends on nothing
  // is dropped. Every crossing is drawn over the track (tiles: a bridge deck with parapets, or the
  // road with the rails through it) by its own overlay line (`railCrossing`).
  const minCrossingAngleRad = (30 * Math.PI) / 180;
  const crossings: RawLine[] = [];
  /** Each crossing's deck (and its rails) with the two points of the street it joins, to drop it with a street that goes. */
  const crossingEnds: Array<{ lines: RawLine[]; from: Pt; to: Pt }> = [];
  /**
   * A crossing of a street over the railway, from `from` to `to` along the street (both clear of the
   * track), drawn over it: a bridge deck a little wider than the street, or the street's own surface
   * with the rails (`rails`, each a point on the track and its direction) laid through it.
   */
  const addCrossing = (from: Pt, to: Pt, carried: RawLine, bridge: boolean, rails: Array<{ at: Pt; dir: Pt }>): void => {
    const span = Math.hypot(to[0] - from[0], to[1] - from[1]);
    if (span < 1e-6) return;
    const ux = (to[0] - from[0]) / span;
    const uy = (to[1] - from[1]) / span;
    // A bridge a metre wider each side than the street (its parapets) and running 3 m onto the
    // ground each end (its abutments), less where that would reach the station building or forecourt
    // (no landmark stands on a street: landmarks.ts).
    let width = bridge ? carried.widthM + 2 : carried.widthM;
    const blocked = (p: Pt, half: number): boolean => station !== null && onStationStreetBlock(station, p[0], p[1], half);
    let abutFrom = bridge ? 3 : 0.5;
    let abutTo = abutFrom;
    while (abutFrom > 0 && blocked([from[0] - ux * abutFrom, from[1] - uy * abutFrom], width / 2 + 0.5)) abutFrom -= 0.5;
    while (abutTo > 0 && blocked([to[0] + ux * abutTo, to[1] + uy * abutTo], width / 2 + 0.5)) abutTo -= 0.5;
    if (bridge && (blocked(from, width / 2 + 0.5) || blocked(to, width / 2 + 0.5))) width = carried.widthM;
    const made = crossings.length;
    crossings.push({
      tier: carried.tier,
      pts: [
        [from[0] - ux * abutFrom, from[1] - uy * abutFrom],
        [to[0] + ux * abutTo, to[1] + uy * abutTo],
      ],
      widthM: width,
      railCrossing: bridge ? 'bridge' : 'level',
      carries: carried.tier,
    });
    crossingEnds.push({ lines: crossings.slice(made), from, to });
    if (bridge) return;
    for (const r of rails) {
      const h = carried.widthM / 2 + 0.6;
      crossings.push({
        tier: carried.tier,
        pts: [
          [r.at[0] - r.dir[0] * h, r.at[1] - r.dir[1] * h],
          [r.at[0] + r.dir[0] * h, r.at[1] + r.dir[1] * h],
        ],
        widthM: STATION_TRACK_DRAW_WIDTH_M,
        railCrossing: 'rails',
        carries: carried.tier,
      });
      crossingEnds[crossingEnds.length - 1]!.lines.push(crossings[crossings.length - 1]!);
    }
  };
  return { addCrossing, crossingEnds, crossings, minCrossingAngleRad, railAnchor, uniqueGates, yardRoadLines };
}

export type StreetNetworkAddCrossing = ReturnType<typeof streetNetworkAddCrossing>;
