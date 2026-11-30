// `layoutStationOnce`.
import { layoutStationOnceAddSeg } from './add-seg.js';
import { layoutStationOnceFanAt } from './fan-at.js';
import { layoutStationOnceLayPlatformTracks } from './lay-platform-tracks.js';
import { layoutStationOnceLayYard } from './lay-yard.js';
import type { LayoutStationOnceArgs } from './layout-station-once-args.js';
import { layoutStationOncePlanDepot } from './plan-depot.js';
import { layoutStationOnceServicePaths } from './service-paths.js';
import { endOf, type StationLayoutInput } from './station-calls.js';
import type { StationLayout } from './station-layout.js';
import { layoutStationOnceYardChoice } from './yard-choice.js';

export function layoutStationOnce(input: StationLayoutInput): StationLayout {
  const args: LayoutStationOnceArgs = { input };
  const layPlatformTracksPart = layoutStationOnceLayPlatformTracks(args);
  const fanAtPart = layoutStationOnceFanAt(layPlatformTracksPart);
  const planDepotPart = layoutStationOncePlanDepot(args, layPlatformTracksPart, fanAtPart);
  const yardChoicePart = layoutStationOnceYardChoice(args, layPlatformTracksPart, fanAtPart, planDepotPart);
  const layYardPart = layoutStationOnceLayYard(layPlatformTracksPart, fanAtPart, planDepotPart, yardChoicePart);
  const addSegPart = layoutStationOnceAddSeg(args, layPlatformTracksPart, fanAtPart, planDepotPart, yardChoicePart, layYardPart);
  const servicePathsPart = layoutStationOnceServicePaths(layPlatformTracksPart, fanAtPart, yardChoicePart, layYardPart, addSegPart);
  const {
    axisRad, calls, doubleAt, doubleTrack, goodsTonnesPerDay, hub, l, params, plan, platEndA, platEndB, terminus, townSide, tracksOut, u,
  } = layPlatformTracksPart;
  const { exchangeFallback, throatA, throatB } = yardChoicePart;
  const {
    branchTracks, bridgeSegs, bx0, bx1, by0, by1, coreSegs, exchangeSidingTracks, exchangeTracks, footprint, footprintSegs, goodsShed,
    platformBlock, platforms, streetBlock, streetCut, yardRoads,
  } = layYardPart;
  const { building, exchangeSegs, turntable, turntableFallback } = addSegPart;
  const { goodsFallback, goodsLayout, rects } = fanAtPart;
  const { localBox, servicePaths } = servicePathsPart;
  return {
    plan,
    calls,
    goodsTonnesPerDay,
    params,
    hub,
    axisRad,
    u,
    l,
    townSide,
    terminus,
    doubleTrack,
    doubleTrackAt: { ...doubleAt },
    throatEndsM: { a: throatA, b: terminus ? 0 : throatB },
    routeEnds: Object.fromEntries(input.approaches.map((ap) => [ap.routeId, terminus ? 'a' : endOf(ap.bearingRad, axisRad)])),
    platformEndsM: { a: platEndA.now, b: platEndB.now },
    tracks: tracksOut,
    platforms,
    goodsShed: goodsShed.now,
    yardRoads,
    building: building.now,
    goodsLayout: goodsLayout.now,
    goodsFallback: goodsFallback.now,
    exchangeTracks,
    exchangeSidingTracks,
    exchangeFallback: exchangeFallback.now,
    turntable: turntable.now,
    turntableFallback: turntableFallback.now,
    freightTracks: [...branchTracks].sort((p, q) => p - q),
    servicePaths,
    rects,
    footprint,
    streetCut,
    streetBlock,
    platformBlock,
    footprintSegs,
    bridgeSegs,
    coreSegs,
    exchangeSegs,
    bbox: [bx0.now, by0.now, bx1.now, by1.now],
    localBox,
  };
}
