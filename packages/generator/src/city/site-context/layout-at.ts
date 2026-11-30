import { railMainLineServiceIds, railStretchCapacities } from '../../rail-capacity.js';
import { distPointToSegmentSq, type Pt } from '../geom-helpers.js';
import { layoutStation, STATION_BANK_CLEARANCE_M, type StationApproach, type StationLayout } from '../station-layout.js';
import type { CitySiteContextRoadConflictAtArgs } from './city-site-context-road-conflict-at-args.js';

/**
 * Part of `citySiteContextRoadConflictAt`: `settlement`, `state`, `baseRadiusM`, `boxNearRiver`, `fullBoxDryLand`, `isDry` and what goes with them.
 */
export function citySiteContextRoadConflictAtLayoutAt(given: CitySiteContextRoadConflictAtArgs) {
  const { args, isInRiverPart, pushGateEntryPart, scanShoreRingsPart, waterBearingRadPart } = given;
  const { settlement, state } = args;
  const { baseRadiusM, boxNearRiver, fullBoxDryLand, isDry, isInOceanOrLake, isInRiver, isInWater, localRiverRuns } = isInRiverPart;
  const { harborWaterfront, incomingRoads, railBearings, railCorridors } = scanShoreRingsPart;
  const { center, distinctRailBranches } = waterBearingRadPart;
  const {
    isCentralStation, isInsideDry, primaryAxisRad, railDeflectRadiusM, railHubAngleRad, railHubMeters, railIsThrough, railNode,
    railSideNormal, roadGateEntries, stationLayout, usedHubPositions,
  } = pushGateEntryPart;
  const corridor = railCorridors[0];
  if (railIsThrough && (corridor || distinctRailBranches.length >= 2)) {
    // Align through/central station axis with the straightest pair of opposing branches
    let tang = corridor?.tangentAngleRad ?? railHubAngleRad.now;
    if (distinctRailBranches.length >= 2) {
      let maxPairDiff = -1;
      let bestA = distinctRailBranches[0]!;
      let bestB = distinctRailBranches[1]!;
      for (let i = 0; i < distinctRailBranches.length; i++) {
        for (let j = i + 1; j < distinctRailBranches.length; j++) {
          const diff = Math.abs(
            Math.atan2(
              Math.sin(distinctRailBranches[i]! - distinctRailBranches[j]!),
              Math.cos(distinctRailBranches[i]! - distinctRailBranches[j]!),
            ),
          );
          if (diff > maxPairDiff) {
            maxPairDiff = diff;
            bestA = distinctRailBranches[i]!;
            bestB = distinctRailBranches[j]!;
          }
        }
      }
      const cxDiff = Math.cos(bestA) - Math.cos(bestB);
      const cyDiff = Math.sin(bestA) - Math.sin(bestB);
      if (Math.hypot(cxDiff, cyDiff) > 1e-4) {
        tang = Math.atan2(cyDiff, cxDiff);
      }
    }
    const ux = Math.cos(tang);
    const uy = Math.sin(tang);
    const nx = -uy;
    const ny = ux;
    const bypassD = isCentralStation
      ? Math.max(Math.min(135, baseRadiusM.now * 0.42), Math.min(baseRadiusM.now * 0.34, 680))
      : Math.max(Math.min(120, baseRadiusM.now * 0.40), Math.min(baseRadiusM.now * 0.36, 720));
    const dryClearPrimary = isCentralStation ? 36 : 24;
    let bestCand: Pt | null = null;
    let bestScore = -Infinity;
    if (railNode.now) {
      // Nearest dry spot to the rail node, across or along the axis, off the town's centre.
      const minFromCenter = Math.min(baseRadiusM.now * 0.3, 220);
      let bestD = Infinity;
      for (const across of [0, 30, -30, 60, -60, 100, -100, 150, -150, 220, -220, 300, -300, 420, -420]) {
        for (const along of [0, 60, -60, 120, -120]) {
          const px = railNode.now[0] + nx * across + ux * along;
          const py = railNode.now[1] + ny * across + uy * along;
          const dd = Math.hypot(across, along);
          if (dd >= bestD) continue;
          if (Math.hypot(px - center.now[0], py - center.now[1]) < minFromCenter) continue;
          if (!isDry(px, py, dryClearPrimary) || !isInsideDry(px, py)) continue;
          bestD = dd;
          bestCand = [px, py];
        }
      }
    }
    for (const dryClear of bestCand ? [] : isCentralStation ? [dryClearPrimary, 24] : [dryClearPrimary]) {
      for (const mult of [1.0, 0.78, 1.22, 0.56]) {
        for (const side of [1, -1]) {
          for (const along of [0, 75, -75]) {
            const px = center.now[0] + nx * bypassD * mult * side + ux * along;
            const py = center.now[1] + ny * bypassD * mult * side + uy * along;
            if (!isDry(px, py, dryClear) || !isInsideDry(px, py)) continue;
            // Prefer dry open quarter well-separated from harbor & center
            const dHarbor = harborWaterfront.now
              ? Math.hypot(px - harborWaterfront.now.anchorPoint[0], py - harborWaterfront.now.anchorPoint[1])
              : 500;
            const score = Math.min(dHarbor, 900) - Math.abs(mult - 1.0) * 400 - Math.abs(along) * 0.4;
            if (score > bestScore) {
              bestScore = score;
              bestCand = [px, py];
            }
          }
        }
        if (bestCand) break;
      }
      if (bestCand) break;
    }
    if (!bestCand) {
      for (const side of [1, -1]) {
        const px = center.now[0] + nx * bypassD * 0.5 * side;
        const py = center.now[1] + ny * bypassD * 0.5 * side;
        if (isDry(px, py, 10)) {
          bestCand = [px, py];
          break;
        }
      }
    }
    railHubMeters.now = bestCand ?? [center.now[0] + nx * Math.min(140, baseRadiusM.now * 0.28), center.now[1] + ny * Math.min(140, baseRadiusM.now * 0.28)];
    railHubAngleRad.now = tang;
  } else {
    // Terminus station: sit cleanly along the arriving rail quarter (~0.46 R), never piercing to (0, 0)
    const termD = Math.max(130, Math.min(baseRadiusM.now * 0.46, 920));
    let bestPt: Pt | null = null;
    let bestScore = Infinity;
    let bestAng = railBearings[0] ?? primaryAxisRad.now + Math.PI * 0.25;
    // The track's own direction where the station sits (the terminus axis runs along the line).
    let bestTangent: number | null = null;
    if (corridor && corridor.pts.length >= 2) {
      const pts = corridor.pts;
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i]!;
        const b = pts[i + 1]!;
        const segLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const steps = Math.max(1, Math.ceil(segLen / 24));
        for (let s = 0; s <= steps; s++) {
          const t = s / steps;
          const px = a[0] + (b[0] - a[0]) * t;
          const py = a[1] + (b[1] - a[1]) * t;
          if (!isDry(px, py, 18) || !isInsideDry(px, py)) continue;
          const dC = Math.hypot(px - center.now[0], py - center.now[1]);
          if (dC < Math.min(85, baseRadiusM.now * 0.20) || dC > baseRadiusM.now * 0.78) continue;
          // Buffers near the rail node where the line ends, else at the usual distance out.
          const sc = railNode.now ? Math.abs(Math.hypot(px - railNode.now[0], py - railNode.now[1]) - 45) : Math.abs(dC - termD);
          if (sc < bestScore) {
            bestScore = sc;
            bestPt = [px, py];
            bestAng = Math.atan2(py - center.now[1], px - center.now[0]);
            bestTangent = Math.atan2(b[1] - a[1], b[0] - a[0]);
          }
        }
      }
    }
    if (!bestPt) {
      const baseA = railBearings[0] ?? primaryAxisRad.now + Math.PI * 0.25;
      for (const dAng of [0, 0.35, -0.35, 0.7, -0.7, 1.2, -1.2]) {
        const a = baseA + dAng;
        const px = center.now[0] + Math.cos(a) * termD;
        const py = center.now[1] + Math.sin(a) * termD;
        if (isDry(px, py, 16) && isInsideDry(px, py)) {
          bestPt = [px, py];
          bestAng = a;
          break;
        }
      }
    }
    railHubMeters.now = bestPt ?? [
      center.now[0] + Math.cos(bestAng) * Math.min(termD, baseRadiusM.now * 0.42),
      center.now[1] + Math.sin(bestAng) * Math.min(termD, baseRadiusM.now * 0.42),
    ];
    // Axis along the line, pointing from where the line comes in (the a end, the throat) towards
    // the buffer stops.
    const inBearing = railBearings[0] ?? bestAng;
    let axis = bestTangent ?? inBearing + Math.PI;
    if (Math.cos(axis - inBearing) > 0) axis += Math.PI;
    railHubAngleRad.now = Math.atan2(Math.sin(axis), Math.cos(axis));
  }
  // Orient station headhouse side normal toward the city center (flip if water blocks that side)
  const rux = Math.cos(railHubAngleRad.now);
  const ruy = Math.sin(railHubAngleRad.now);
  let snx = -ruy;
  let sny = rux;
  const toCenterDot = (center.now[0] - railHubMeters.now[0]) * snx + (center.now[1] - railHubMeters.now[1]) * sny;
  if (toCenterDot < 0) {
    snx = -snx;
    sny = -sny;
  }
  const sideProbeDist = isCentralStation ? 44 : 26;
  if (isInWater(railHubMeters.now[0] + snx * sideProbeDist, railHubMeters.now[1] + sny * sideProbeDist)) {
    snx = -snx;
    sny = -sny;
  }
  railSideNormal.now = [snx, sny];
  const approaches: StationApproach[] = [];
  for (const corr of railCorridors) {
    for (const a of corr.entryAngles) approaches.push({ routeId: corr.routeId, bearingRad: a });
  }
  const railRouteEnds = new Map<number, readonly [number, number]>();
  for (const r of state.routes) if (r.medium === 'rail') railRouteEnds.set(r.id, [r.fromSettlementId, r.toSettlementId]);
  // Water within a margin: rivers by distance (plus the bank clearance), sea and lakes at the point
  // (callers sample densely; the station's whole outline is checked once laid out, below) ...
  const isSea = isInOceanOrLake;
  const isWaterNear = (x: number, y: number, m: number): boolean =>
    isInRiver(x, y, m + STATION_BANK_CLEARANCE_M) || isSea(x, y);
  // ... or at four points round it too, for single points standing for an area.
  const isWaterAround = (x: number, y: number, m: number): boolean =>
    isWaterNear(x, y, m) || isSea(x + m, y) || isSea(x - m, y) || isSea(x, y + m) || isSea(x, y - m);
  // Keep the station (throats, yard, building, branch) off the town's central plaza.
  const plazaKeepR = Math.max(16, Math.min(84, baseRadiusM.now * 0.16)) * 1.3 + 20;
  // Where a dock branch's depot may stand (plan rule 9d): at the quays, on their side of any water
  // (owner 2026-11-26: a dock branch goes to the quays; a depot across a river from them would have
  // its goods carted over a bridge). Back from the quays, beside the harbour building first, then
  // along the rest of the quays; each kept only where it is dry and the straight line from it to the
  // quays' edge crosses no water (river, sea or lake). Found only when a plan asks for a dock branch.
  let quayTargets: Pt[] | null = null;
  const depotTargetsAtQuays = (): Pt[] => {
    if (quayTargets) return quayTargets;
    const depotTargets: Pt[] = (quayTargets = []);
    if (!harborWaterfront.now) return depotTargets;
    const [ax, ay] = harborWaterfront.now.anchorPoint;
    const [wnx, wny] = harborWaterfront.now.waterNormal;
    // The quays' edge: just inland of the harbour anchor.
    const qx = ax - wnx * 12;
    const qy = ay - wny * 12;
    const onQuaySide = (px: number, py: number): boolean => {
      const n = Math.max(1, Math.ceil(Math.hypot(px - qx, py - qy) / 10));
      for (let k = 0; k < n; k++) {
        const x = px + ((qx - px) * k) / n;
        const y = py + ((qy - py) * k) / n;
        if (isInRiver(x, y, 0) || isSea(x, y)) return false;
      }
      return true;
    };
    const keep = (px: number, py: number): void => {
      if (!isWaterAround(px, py, 12) && onQuaySide(px, py)) depotTargets.push([px, py]);
    };
    for (const back of [50, 95, 150]) {
      for (const off of [130, -130, 230, -230, 330, -330, 0]) keep(ax - wnx * back - wny * off, ay - wny * back + wnx * off);
    }
    // Then along the rest of the quays (the shore the harbour faces): six points spread along it.
    const arc = harborWaterfront.now.shoreArc;
    for (let i = 0, step = Math.max(1, Math.floor(arc.length / 6)); i < arc.length; i += step) {
      keep(arc[i]![0] - wnx * 60, arc[i]![1] - wny * 60);
    }
    return depotTargets;
  };
  const capacities = railStretchCapacities(state);
  const mainLineServiceIds = railMainLineServiceIds(state);
  const layoutAt = (hub: Pt, plain = false): StationLayout => layoutStation({
    plain,
    settlement,
    railServices: state.railServices ?? [],
    routeEnds: (id) => railRouteEnds.get(id),
    approaches,
    hub,
    axisRad: railHubAngleRad.now,
    townNormal: railSideNormal.now,
    terminus: !railIsThrough,
    goodsTarget: harborWaterfront.now ? harborWaterfront.now.anchorPoint : null,
    depotTargets: depotTargetsAtQuays,
    // The commercial side: towards the town centre from the station.
    commercialTarget: [hub[0] + (center.now[0] - hub[0]) * 0.6, hub[1] + (center.now[1] - hub[1]) * 0.6],
    isWet: (x, y, m) => {
      if (isInWater(x, y, m)) return true;
      // Keep the yard off the regional roads coming into town.
      for (const road of incomingRoads) {
        const reach = road.widthM * 0.5 + m + 4;
        for (let i = 0; i < road.pts.length - 1; i++) {
          const a = road.pts[i]!;
          const b = road.pts[i + 1]!;
          if (distPointToSegmentSq(x, y, a[0], a[1], b[0], b[1]) < reach * reach) return true;
        }
      }
      return false;
    },
    isWater: isWaterNear,
    isOpenWater: isSea,
    keepClear: (x, y, m) => Math.hypot(x - center.now[0], y - center.now[1]) < plazaKeepR + m,
    stretchCapacity: (id) => capacities.get(id),
    mainLineServiceIds,
  });
  // Site the station on dry land (owner 2026-11-25: no station track, platform, yard, branch,
  // building or forecourt in a river, lake or the sea; the line may bridge water on the open line
  // beyond the throats, never inside them) and off the plaza. Moving the hub moves the layout
  // rigidly, so positions are tested by moving the first layout's outline: along the line first
  // (the overworld line is bent onto the axis there), then across it, nearest first. The station is
  // laid out again at the first clear position and checked whole (a new hub can move the yard or
  // the branch); a few such tries, then the original position is kept and the station reported.
  const hub0: Pt = [railHubMeters.now[0], railHubMeters.now[1]];
  const first = layoutAt(hub0);
  return {
    baseRadiusM, boxNearRiver, center, first, fullBoxDryLand, harborWaterfront, hub0, incomingRoads, isSea, layoutAt, localRiverRuns,
    plazaKeepR, railDeflectRadiusM, railHubAngleRad, railHubMeters, roadGateEntries, stationLayout, usedHubPositions,
  };
}

export type CitySiteContextRoadConflictAtLayoutAt = ReturnType<typeof citySiteContextRoadConflictAtLayoutAt>;
