// `assignStationServices`.
import { assignStationServicesAddId } from './add-id.js';
import type { AssignStationServicesArgs } from './assign-station-services-args.js';
import { assignStationServicesAssign } from './assign.js';
import type { AssignInput } from './route-train.js';
import type { StationServicePath } from './station-layout.js';

/**
 * Which track each service uses at the station, per direction of travel along its axis (owner
 * 2026-11-26: "I can't actually see what lines go to which platforms"), and its way through the
 * station on that track, for drawing (tiles city-tile.ts draws each as a stripe beside its track in
 * the service's colour). Computed from the calls (the services' kinds, trains a day, ends and
 * whether they stop) and the laid-out tracks at the point of use, never stored per line, so it
 * follows any edit to the lines. Rules, in order of the calls (trains a day, most first, then service
 * id; reasons from reports/Railway station layout and freight.md, L, and Train frequency and
 * platform need.md, T):
 * 1. A stopping passenger train running through stands at a platform track of its direction (L:
 *    platform tracks are per direction of travel). Where its direction has several, it takes the
 *    least loaded (load = trains a day, a goods train counting `goodsPathWeight`, T rule 1), ties
 *    going to the track nearest the station building (the platform passengers reach first). A
 *    direction laid without a platform (every stopping train turns back) is passed on its running line.
 * 2. A train running through without stopping (an express passing, a goods train where the station
 *    handles no goods) takes the through (platformless) track of its direction where there is one
 *    (T: through roads exist for trains passing standing ones), else a platform track as rule 1.
 * 3. A goods train that calls takes, in each direction, that direction's track nearest the goods
 *    side (the yard's side, or the side the goods branch leaves by; the building's where neither
 *    shows): the track its lead or branch is reached from, since goods trains leave the running
 *    lines backwards into the sidings (L). Yard tracks carry no service. Where the station's goods
 *    go to a depot on a goods branch, the goods trains calling are drawn along the branch too.
 * 4. A train that turns back (it comes in and goes out by one end, a short working's end or a
 *    terminus) uses a bay at that end, both ways, balanced as rule 1 (L: "a service that terminates
 *    at a through station gets a bay"; a terminus is all bays). A goods train turning back takes the
 *    bay or track nearest the goods side (rule 3); a train turning back where its end has no bay
 *    comes in on its arriving direction's track to the far platform end and leaves back along it
 *    (rules 1 and 3), crossing to its own running line at the throat as from a bay, so its line at
 *    the station is one (owner 2026-11-26: broken lines).
 * 5. A service is one line at the station: its calls that use it alike (its own trains and short
 *    workings over the same ends) are taken together, with their trains a day added, and a service
 *    already on a track one way keeps its one place there (its trains are one line on the map).
 * Drawing: each assignment's path runs from the throat end it comes in by along the running line
 * of its direction (left-hand running: a→b on +y at a double end), over a crossover where its track
 * is reached from the other running line, through the turnouts onto its track, and out the same
 * way at the other end (or to the buffers of a bay, or the far platform end). It is drawn on that
 * track (owner 2026-11-26: lines must run on the rail and into the platforms), as one band of the
 * services sharing the track, side by side across it by service id (`bands`), blending at each end
 * into its band on the running line there, which is the open line's order beyond (by id), so the
 * two meet. The open line is drawn double, so at a single-track end a path is moved half a track
 * spacing to the left of travel there, onto the open line's track, back to its own over the turnout.
 */
export function assignStationServices(inp: AssignInput): StationServicePath[] {
  const args: AssignStationServicesArgs = { inp };
  const assignPart = assignStationServicesAssign(args);
  const addIdPart = assignStationServicesAddId(args, assignPart);
  const { paths } = assignPart;
  return paths;
}
