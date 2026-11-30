/**
 * A railway station laid out from the trains that use it (owner, 2026-11-25: "a rail station and its
 * surrounding lines [should] look and feel realistic"). Victorian British practice is the default.
 *
 * Research: reports/Railway station layout and freight.md (L) and reports/Train frequency and platform
 * need.md (T). What is built comes from `planStation` (core rail-stations.ts) and the era's geometry
 * in `RailEraParams`; nothing here is a fixed track count.
 *
 * Station coordinates: `s` along the axis (metres from the hub, the a end at negative s, the b end at
 * positive s) and `y` across it (positive to the left of the a→b direction). World point =
 * hub + s·u + y·l with u = (cos axis, sin axis) and l = (−sin axis, cos axis).
 *
 * Layout rules and their sources:
 * - Running lines: each end of the station takes the track of the stretch it meets (rule 13 of core
 *   rail-stations.ts, from rail-capacity.ts): double (one line a direction, left-hand running, so the
 *   a→b line is on +y) where a main-line service runs or a branch would need too many passing loops,
 *   single on a branch (Victorian main lines double, branches single; L "branch termini were single
 *   track"). A through station on a single line is its crossing place: its platform tracks (one a
 *   direction) are the passing loop, gathered into the one running line at each throat. Without
 *   stretch data an end is double. The running line(s) are centred on the axis at each throat end.
 * - Side platforms beside one platform track a direction at plain track spacing; island platforms
 *   between pairs of platform tracks at `islandPlatformTrackSpacingM` (L; plan rule 7). Platform edge
 *   offset from its track's centre = (track centres across the platform − platform width) / 2.
 * - Through tracks lie between the two directions' platform tracks (British fast lines in the middle,
 *   platform loops outside; L).
 * - Bays are dead-end platform tracks cut into the town-side platform at the end trains turn back at
 *   (L, "a service that terminates at a through station gets a bay"), reached from that throat only.
 * - Run-round loop beside the bay (released into it by a crossover near the buffers), beside the
 *   arrival face at a terminus, or a loop behind the far platform where only goods trains turn (T).
 * - Throats: plain track `platformToPointsM` beyond the platform ends, then a ladder of 1 in
 *   `stationTurnoutN` turnouts off the running line (outer tracks branch first; turnouts spaced N × track
 *   spacing so diverging tracks run one track spacing apart), then a crossover between the running
 *   lines on double track (L, throat; E: one crossover a throat). A diverging track's angle never
 *   exceeds 1 in N; the switch radius is 2·N² m (E: about 130 m for 1 in 8, 290 m for 1 in 12).
 * - Junctions just outside the throat, so one pair of running lines enters it (L): the overworld line
 *   (tiles/src/city-tile.ts) brings every line meeting one end onto the axis at the throat end, so
 *   nothing is drawn here beyond the throat ends.
 * - Directions: here u points from the a end to the b end; `transitHubs.railAxisRad` (site-context.ts)
 *   is the opposite, pointing to the a end, as tiles reads it. A terminus's throat is its a end, on the
 *   side the line comes in from; its b throat end is 0.
 * - Goods yard on the side away from the town beside the platforms, entered by reversing: a trailing
 *   lead off the outermost station track to a neck with a headshunt beyond, sidings fanning back
 *   alongside, in pairs with a cart road between, a goods shed straddling a siding, a loading bank and
 *   a cattle dock (L, "freight shares the running lines but leaves them backwards"; village yard: goods
 *   shed, loading bank, cattle dock). The yard side is the first (far side, then town side; b end, then
 *   a) whose whole yard is dry and off the regional roads.
 * - A separate goods station (plan rule 9: more sidings than a yard holds, or a port's quays away from
 *   the station) is a depot at the end of a freight branch (`planDepot`): a trailing lead off the
 *   outermost station track, then either one curve and a straight to the depot, or a reversal (the
 *   lead runs on to a reversing neck holding a goods train beyond the branch's points, and the branch
 *   trails back from it, L: "a reversal from an inner-city branch"); the depot's sidings fan back from
 *   its neck beside a headshunt holding the longest siding's rake and the engine, so wagons are set
 *   back into them (plan rule 9c). The depot is worked like a terminus (owner 2026-11-26): a run-round
 *   loop beside the branch's straight approach, each road holding the era's longest goods train, so
 *   trains arrive and leave engine first; and because the branch's turnout faces one way, the station
 *   has its own goods run-round loop (plan rule 6) beside the track the branch leaves, between the
 *   platform end and the turnout (the plain track at that end runs on past it). A dock branch's depot
 *   stands at the quays, on their side of any water (site-context.ts, plan rule 9d). The branch, loops
 *   and depot keep to dry land, off the plaza and the station, save that the branch's straight may
 *   cross one river on a bridge (`StationTrack.bridges`, at most `branchBridgeMaxSpanM`; never the sea
 *   or a lake); streets cross the branch at level crossings (or run along it, L: Weymouth harbour
 *   tramway) but are cut by the depot. Where no such branch exists the goods go to a yard
 *   (`goodsFallback` says why).
 * - Refuge loops (plan rule 11) beyond the throat at the end a direction leaves by, on that line's
 *   outer side, each as long as the era's longest goods train (`goodsTrainLengthFor`), joined at both
 *   ends by turnouts; the throat end moves out past them.
 * - The station building (plan rule 12) and its forecourt stand behind the platforms, on the town side
 *   where that is dry and clear (else the far side), along the platforms, clear of every track,
 *   platform, yard, branch and of water.
 * - Siting (site-context.ts) moves the hub along and across the line until the whole footprint is on
 *   dry land, with `STATION_BANK_CLEARANCE_M` kept from river banks.
 * - Services' tracks (`assignStationServices`, its rules 1–5): which platform, through or bay track
 *   each service uses each way, recorded on the tracks (`StationTrack.services`), and its way
 *   through the station on it (`servicePaths`), drawn beside its track at street zoom.
 */
export {
  type StationTrackRole, type StationTrack, type StationTrackService, type StationServicePath, type StationPlatformArea,
  type StationRect, type StationBuilding, type StationLayout, TRACK_HALF_WIDTH_M, STATION_BANK_CLEARANCE_M, STATION_TRACK_DRAW_WIDTH_M,
  divergeLength, divergeOffset,
} from './station-layout/station-layout.js';
export {
  type StationApproach, type StationLayoutInput, stationGoodsTonnesPerDay, stationCalls, layoutStation,
} from './station-layout/station-calls.js';
export { assignStationServices } from './station-layout/assign-station-services.js';
export {
  footprintOutlineSamples, onStationFootprint, onStationStreetBlock, onStationPlatform, segmentNearStation,
} from './station-layout/segment-near-station.js';
