import { distPointToSegmentSq, type Pt } from '../geom-helpers.js';
import type { BuildCitySiteContextArgs } from './build-city-site-context-args.js';
import { clipCoordsToLocalRuns, extractRouteBearing } from './clip-world-ring-to-local-box.js';
import type { RailStationMode } from './get-world-water-index.js';
import type { CitySiteContextIsInRiver } from './is-in-river.js';
import type { CitySiteContextScanShoreRings } from './scan-shore-rings.js';

/**
 * Part of `buildCitySiteContext`: `distinctRailBranches`, `railBranchCount`, `railServiceCount`, `hasThroughAnglePair`, `railStationMode`, `shorelinePoints` and what goes with them.
 */
export function citySiteContextWaterBearingRad(
  args: BuildCitySiteContextArgs, isInRiverPart: CitySiteContextIsInRiver, scanShoreRingsPart: CitySiteContextScanShoreRings,
) {
  const { settlement, state } = args;
  const { baseRadiusM, clipBoundM, envelope, fullBoxDryLand, isInOceanOrLake, mPerDegLat, mPerDegLon, radiusM } = isInRiverPart;
  const {
    airshipBearings, allRoutesForCity, harborWaterfront, hasRailEndpoint, incomingRoads, landBearings, probeDist, railBearings,
    railCorridors, teleportBearings, waterBearings,
  } = scanShoreRingsPart;
  for (const route of allRoutesForCity) {
    const isFrom = route.fromSettlementId === settlement.id;
    const isTo = route.toSettlementId === settlement.id;
    const passesThrough =
      !isFrom &&
      !isTo &&
      route.cellPath != null &&
      route.cellPath.length > 0 &&
      route.cellPath.includes(settlement.cellId);
    if (!isFrom && !isTo && !passesThrough) continue;
    if (route.medium === 'rail' && (isFrom || isTo)) hasRailEndpoint.now = true;

    if (route.medium === 'sea' || route.medium === 'river') {
      if (isFrom || isTo) {
        const b = extractRouteBearing(
          route.coordinates,
          isFrom,
          settlement.lon,
          settlement.lat,
          radiusM,
          probeDist,
        );
        if (b !== null) waterBearings.push(b);
      }
      continue;
    }

    if (route.medium === 'airship') {
      if (isFrom || isTo) {
        const b = extractRouteBearing(
          route.coordinates,
          isFrom,
          settlement.lon,
          settlement.lat,
          radiusM,
          probeDist,
        );
        if (b !== null) airshipBearings.push(b);
      }
      continue;
    }

    if (route.medium === 'teleportation') {
      if (isFrom || isTo) {
        const b = extractRouteBearing(
          route.coordinates,
          isFrom,
          settlement.lon,
          settlement.lat,
          radiusM,
          probeDist,
        );
        if (b !== null) teleportBearings.push(b);
      }
      continue;
    }

    if (route.medium !== 'land' && route.medium !== 'rail') continue;

    const runs = clipCoordsToLocalRuns(
      route.coordinates,
      settlement.lon,
      settlement.lat,
      mPerDegLon,
      mPerDegLat,
      clipBoundM,
    );
    if (runs.length === 0) continue;

    // Pick run passing closest to settlement center (0, 0)
    let bestRun = runs[0]!;
    let bestRunDist = Infinity;
    for (const run of runs) {
      for (let i = 0; i < run.length - 1; i++) {
        const dSq = distPointToSegmentSq(0, 0, run[i]![0], run[i]![1], run[i + 1]![0], run[i + 1]![1]);
        if (dSq < bestRunDist) {
          bestRunDist = dSq;
          bestRun = run;
        }
      }
    }

    if (route.medium === 'land') {
      let entryAng: number | null =
        isFrom || isTo
          ? extractRouteBearing(
              route.coordinates,
              isFrom,
              settlement.lon,
              settlement.lat,
              radiusM,
              probeDist,
            )
          : null;
      if (entryAng === null && bestRun.length >= 2) {
        const endPt =
          Math.hypot(bestRun[0]![0], bestRun[0]![1]) >=
          Math.hypot(bestRun[bestRun.length - 1]![0], bestRun[bestRun.length - 1]![1])
            ? bestRun[0]!
            : bestRun[bestRun.length - 1]!;
        entryAng = Math.atan2(endPt[1], endPt[0]);
      }
      if (entryAng !== null) {
        landBearings.push(entryAng);
        const surf: 'paved-road' | 'unpaved-road' | 'trail' =
          route.surface === 'paved-road' || route.surface === 'unpaved-road' || route.surface === 'trail'
            ? route.surface
            : 'paved-road';
        const widthM = surf === 'paved-road' ? 12 : surf === 'unpaved-road' ? 7.5 : 4.5;
        incomingRoads.push({
          routeId: route.id,
          pts: bestRun,
          surface: surf,
          widthM,
          entryAngleRad: entryAng,
        });
      }
    } else {
      // Rail corridor: compute tangent at closest segment + exit angles
      const exitAngles: number[] = [];
      if (isFrom || isTo) {
        const b = extractRouteBearing(
          route.coordinates,
          isFrom,
          settlement.lon,
          settlement.lat,
          radiusM,
          probeDist,
        );
        if (b !== null) {
          exitAngles.push(b);
          railBearings.push(b);
        }
      } else {
        const pFirst = bestRun[0]!;
        const pLast = bestRun[bestRun.length - 1]!;
        if (Math.hypot(pFirst[0], pFirst[1]) > 40) {
          const a0 = Math.atan2(pFirst[1], pFirst[0]);
          exitAngles.push(a0);
          railBearings.push(a0);
        }
        if (Math.hypot(pLast[0], pLast[1]) > 40) {
          const a1 = Math.atan2(pLast[1], pLast[0]);
          exitAngles.push(a1);
          railBearings.push(a1);
        }
      }

      let tangentAngleRad = exitAngles[0] ?? 0;
      let segMinSq = Infinity;
      for (let i = 0; i < bestRun.length - 1; i++) {
        const a = bestRun[i]!;
        const b = bestRun[i + 1]!;
        const dSq = distPointToSegmentSq(0, 0, a[0], a[1], b[0], b[1]);
        if (dSq < segMinSq) {
          segMinSq = dSq;
          tangentAngleRad = Math.atan2(b[1] - a[1], b[0] - a[0]);
        }
      }
      railCorridors.push({
        routeId: route.id,
        pts: bestRun,
        tangentAngleRad,
        entryAngles: exitAngles,
      });
    }
  }
  // Classify rail station topology:
  // - 'central': multi-line junction (>= 3 angularly distinct rail branches OR >= 2 calling railServices)
  // - 'through': single line passing through (2 angularly distinct exits >= 50 deg apart)
  // - 'terminus': single-branch stub terminus
  const distinctRailBranches: number[] = [];
  for (const b of railBearings) {
    const matched = distinctRailBranches.some(
      (u) => Math.abs(Math.atan2(Math.sin(b - u), Math.cos(b - u))) < 0.45,
    );
    if (!matched) distinctRailBranches.push(b);
  }
  const railBranchCount = distinctRailBranches.length;
  // Passenger lines calling here (goods services run over the same track).
  const railServiceCount = (state.railServices ?? []).filter((sv) =>
    sv.kind !== 'goods' && sv.stationIds.includes(settlement.id),
  ).length;
  let hasThroughAnglePair = false;
  for (let i = 0; i < railBearings.length && !hasThroughAnglePair; i++) {
    for (let j = i + 1; j < railBearings.length; j++) {
      const diff = Math.abs(
        Math.atan2(
          Math.sin(railBearings[i]! - railBearings[j]!),
          Math.cos(railBearings[i]! - railBearings[j]!),
        ),
      );
      if (diff >= 0.85) {
        hasThroughAnglePair = true;
        break;
      }
    }
  }
  const railStationMode: { now: RailStationMode } = { now: 'none' };
  if (
    hasRailEndpoint.now ||
    settlement.institutions.some((inst) => inst.kind === 'rail-station')
  ) {
    if (railBranchCount >= 3 || railServiceCount >= 2) {
      railStationMode.now = 'central';
    } else if (hasThroughAnglePair) {
      railStationMode.now = 'through';
    } else {
      railStationMode.now = 'terminus';
    }
  }
  // Shoreline points & aggregate water bearing (check ocean/lakes & river banks cleanly)
  const shorelinePoints: Pt[] = [];
  let wxSum = 0;
  let wySum = 0;
  let wCount = 0;
  if (harborWaterfront.now) {
    for (const pt of harborWaterfront.now.shoreArc) shorelinePoints.push(pt);
    wxSum += harborWaterfront.now.waterNormal[0] * 3;
    wySum += harborWaterfront.now.waterNormal[1] * 3;
    wCount += 3;
  }
  if (!fullBoxDryLand) {
    for (let k = 0; k < 24; k++) {
      const a = (k / 24) * Math.PI * 2;
      const ux = Math.cos(a);
      const uy = Math.sin(a);
      for (let frac = 0.2; frac <= 1.2; frac += 0.2) {
        const px = ux * baseRadiusM.now * frac;
        const py = uy * baseRadiusM.now * frac;
        if (isInOceanOrLake(px, py)) {
          const sx = ux * baseRadiusM.now * Math.max(0.05, frac - 0.1);
          const sy = uy * baseRadiusM.now * Math.max(0.05, frac - 0.1);
          shorelinePoints.push([sx, sy]);
          wxSum += ux;
          wySum += uy;
          wCount++;
          break;
        }
      }
    }
  }
  const waterBearingRad =
    wCount > 0 && Math.hypot(wxSum, wySum) > 0.1
      ? Math.atan2(wySum, wxSum)
      : harborWaterfront.now
        ? Math.atan2(harborWaterfront.now.waterNormal[1], harborWaterfront.now.waterNormal[0])
        : null;
  // Build dryEnvelope by pulling ocean/lake water vertices radially inward (never collapsing across internal rivers)
  const dryEnvelope: { now: Pt[] } = { now: undefined! };
  if (fullBoxDryLand) {
    dryEnvelope.now = envelope.now.map((p) => [p[0], p[1]]);
  } else {
    dryEnvelope.now = envelope.now.map(([vx, vy]) => {
      if (!isInOceanOrLake(vx, vy)) return [vx, vy];
      let lo = 0.05;
      let hi = 1.0;
      for (let step = 0; step < 10; step++) {
        const mid = (lo + hi) * 0.5;
        if (isInOceanOrLake(vx * mid, vy * mid)) hi = mid;
        else lo = mid;
      }
      return [vx * lo, vy * lo];
    });
  }
  // Ensure central plaza sits on dry land (shift onto riverbank when settlement center sits directly on a river vertex)
  const center: { now: Pt } = { now: [0, 0] };
  return {
    center, distinctRailBranches, dryEnvelope, railBranchCount, railServiceCount, railStationMode, shorelinePoints, waterBearingRad,
  };
}

export type CitySiteContextWaterBearingRad = ReturnType<typeof citySiteContextWaterBearingRad>;
