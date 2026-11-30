import type { LayoutStationOnceAddSeg } from './add-seg.js';
import { assignStationServices } from './assign-station-services.js';
import type { LayoutStationOnceFanAt } from './fan-at.js';
import type { LayoutStationOnceLayPlatformTracks } from './lay-platform-tracks.js';
import type { LayoutStationOnceLayYard } from './lay-yard.js';
import { TRACK_HALF_WIDTH_M } from './station-layout.js';
import type { LayoutStationOnceYardChoice } from './yard-choice.js';
import { tripServiceIdFor } from '@fantasy-maps/core';

/** Part of `layoutStationOnce`: `servicePaths`, `localBox`. */
export function layoutStationOnceServicePaths(
  layPlatformTracksPart: LayoutStationOnceLayPlatformTracks, fanAtPart: LayoutStationOnceFanAt,
  yardChoicePart: LayoutStationOnceYardChoice, layYardPart: LayoutStationOnceLayYard, addSegPart: LayoutStationOnceAddSeg,
) {
  const {
    N, calls, d, doubleAt, halfL, hub, l, lanes, params, platEndA, platEndB, settlement, terminus, tracksOut, u, zoneA, zoneB,
  } = layPlatformTracksPart;
  const { goodsLayout, toWorld } = fanAtPart;
  const { exchangeChoice, fanA, fanB, laneIndexToTrack, laneLocal, throatA, throatB, yardChoice } = yardChoicePart;
  const { branchTracks, exchangeSidingTracks, footprintSegs, platforms } = layYardPart;
  const { addSeg, buildingSide, tracksBeforeAssign } = addSegPart;
  const servicePaths = assignStationServices({
    calls,
    params,
    terminus,
    lanes: lanes.map((ln, i) => ({
      y: ln.y,
      role: ln.role,
      connA: ln.connA,
      connB: ln.connB,
      track: laneIndexToTrack.get(i) ?? -1,
      pts: laneLocal.get(i) ?? [],
      runY: {
        a: fanA.toe.get(i)?.runY ?? ln.y,
        b: fanB?.toe.get(i)?.runY ?? ln.y,
      },
    })),
    tracks: tracksOut,
    freightTracks: [...branchTracks],
    goodsPlatformTracks: platforms.filter((p) => p.kind === 'loading-bank' || p.kind === 'cattle-dock').flatMap((p) => p.tracks),
    doubleAt,
    trackSpacingM: d,
    turnoutN: N,
    throatEndsM: { a: throatA, b: terminus ? 0 : throatB },
    zoneM: { a: zoneA.now, b: zoneB.now },
    crossoverM: {
      a: zoneA.now + fanA.fan + 6,
      b: fanB ? zoneB.now + fanB.fan + 6 : 0,
    },
    platformEndsM: { a: platEndA.now, b: platEndB.now },
    platformHalfM: halfL,
    goodsSide: goodsLayout.now === 'yard' && yardChoice.now ? yardChoice.now.side : exchangeChoice.now ? exchangeChoice.now.side : null,
    exchangeSidings: exchangeSidingTracks,
    tripServiceId: tripServiceIdFor(settlement.id),
    // The way along the axis the exchange lead trails (from its heel towards its toe): trains running
    // that way pass it and set back into the roads (G rule 12).
    exchangeTrailing: exchangeChoice.now ? ((exchangeChoice.now.outward ? -exchangeChoice.now.sE : exchangeChoice.now.sE) > 0 ? 'aToB' : 'bToA') : undefined,
    buildingSide,
    toWorld,
  });
  // Facing crossovers added by assignStationServices are part of the station's core track footprint.
  for (let ti = tracksBeforeAssign; ti < tracksOut.length; ti++) {
    const tp = tracksOut[ti]!.pts;
    for (let k = 0; k + 1 < tp.length; k++) addSeg(tp[k]!, tp[k + 1]!, TRACK_HALF_WIDTH_M, 'core');
  }
  const localBox: [number, number, number, number] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const sg of footprintSegs) {
    for (const [px, py] of [[sg[0], sg[1]], [sg[2], sg[3]]] as const) {
      const dx = px - hub[0];
      const dy = py - hub[1];
      const ss = dx * u[0] + dy * u[1];
      const cc = dx * l[0] + dy * l[1];
      localBox[0] = Math.min(localBox[0], ss - sg[4]);
      localBox[1] = Math.max(localBox[1], ss + sg[4]);
      localBox[2] = Math.min(localBox[2], cc - sg[4]);
      localBox[3] = Math.max(localBox[3], cc + sg[4]);
    }
  }
  return { localBox, servicePaths };
}

export type LayoutStationOnceServicePaths = ReturnType<typeof layoutStationOnceServicePaths>;
