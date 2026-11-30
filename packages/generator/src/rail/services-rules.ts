// The rules services are read off the track by.
import type { Route } from '@fantasy-maps/core';

/**
 * Train services read off the finished track (reports/Train service planning rules.md; owner
 * rulings 2026-11-19).
 *
 * The network is read as the map reader reads it: as lines, each carrying straight on through its
 * stations, every stretch of track on exactly one line. Growing services out of the busiest track
 * first (rounds before) left the branches as one-stretch fragments, and making each fragment run
 * on to a minimum length stacked service after service on the trunk it joined (four on Jiuquang –
 * Xuzhou) and joined lines that meet at a right angle. So the lines are settled at the junctions
 * first:
 *  1. At every station the tracks are paired: a track carries on into the one nearest straight
 *     ahead, within THROUGH_RUNNING_MAX_TURN_DEG; a track with no such partner ends its line there.
 *     The drawn track must carry on (trains reverse at the end of a line, never in its middle) and,
 *     at a junction, the line's heading some way out too, as the eye reads it: a line meeting
 *     another at about a right angle ends there.
 *  2. A line is a chain of pairings; each is one service.
 *  3. A line shorter than SERVICE_LENGTH_RULES.minStations has the pairing at its end changed, to
 *     the next straightest track within the limit, where that leaves no line shorter overall and
 *     takes that track from no straighter line (owner: no one- or two-stop services).
 *  4. A line longer than the caps (R15) is cut at the hub where it bends most; a line bending more
 *     than the limit at a station with two tracks ends there where both parts keep the minimum.
 *  5. A short line whose end meets the free end of another, the track and the line running on, is
 *     joined to it.
 *  5b. Two short branches are one line through the track between them, where a train runs through
 *     every station on the way without reversing (Kang to Abilley), shortest first.
 *  6. A branch still short runs its trains through onto the line it joins smoothly, the same way,
 *     to the next hub that brings it to the minimum; one meeting at a right or acute angle does not
 *     (owner: services may share track when each is a meaningful line running the same way).
 */

/**
 * R7/R15. The real-world kilometre figures (50–150 km stopping services) assume stations a few km
 * apart; on this map a station is a town, typically ~100 km from the next, so a service is sized in
 * stations and in its share of the network instead: at most 20 calls and 2√n of the n stations on
 * its piece of network, within 40% of that piece's span.
 */
export const SERVICE_LENGTH_RULES = {
  maxStations: 20,
  maxShareOfSpan: 0.4,
  /** Owner, 2026-11-19: no one- or two-stop services. */
  minStations: 4,
} as const;

/** A line carries on from one track into another turning at most this far, degrees. */
export const THROUGH_RUNNING_MAX_TURN_DEG = 60;

/** How far out a line's heading is read to rank the ways on at a station, km. */
export const HEADING_SIGHT_KM = 15;

/**
 * How far out the way a track faces is read for whether trains can run on at a junction, km: past the
 * station throat (spec 2026-11-20, real turning limits: the direction a joining line faces about
 * 1–3 km out decides which way its trains can run on).
 */
export const FACING_SIGHT_KM = 3;

/** More than this far back from the way a track faces needs a reversal or a triangle (spec 2026-11-20, junction rule). */
export const JUNCTION_RUN_ON_MAX_TURN_DEG = 90;

/** A chord's pairing counts this many degrees worse than the direct track's (it is the secondary way). */
export const CHORD_RANK_DEG = 15;

/** A branch joining a line turns at most this far at the junction (a right angle: owner rulings, Kang 89° yes, Wintella 116° no). */
export const BRANCH_JOIN_MAX_TURN_DEG = 90;

export interface Stretch {
  route: Route;
  a: number;
  b: number;
  km: number;
}
