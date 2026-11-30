import type { PairProfiles, RailPlanMemo } from './plan-memo.js';
import type { SpurStep } from './rules.js';
import type { Route, Settlement, TransportTechParams, WorldState } from '@fantasy-maps/core';

/** The arguments of `planEngineeredRailRoutes`, as its parts take them. */
export interface RailPlanArgs {
  state: WorldState;
  orderedSettlements: ReadonlyArray<Settlement>;
  riverThreshold: number;
  startRouteId: number;
  existingPinnedRailRoutes: ReadonlyArray<Route>;
  waterPortIds: ReadonlySet<number>;
  baseRoutes: ReadonlyArray<Route>;
  tech: TransportTechParams;
  barred: ReadonlySet<number>;
  spurSteps: SpurStep[];
  spurExempt: ReadonlySet<number>;
  pairProfiles: PairProfiles;
  /** Seats whose home (or late) line made a journey far round on the drawn track: no such line is laid for them. */
  noHomeSeats: ReadonlySet<number>;
  /** Provincial seats a smaller place of theirs was put before in an earlier plan: joined in the second pass. */
  seatsFirst: ReadonlySet<number>;
  /** `seat>station`: a second-pass line from the seat to that station made a journey far round when drawn. */
  lateBanned: ReadonlySet<string>;
  /** `end>station`: line ends that stopped short of a station in an earlier plan, run on to it in a second try. */
  runOnFirst: ReadonlySet<string>;
  /** `a:b` (station ids, a < b): lines between these ends crowded a station on the drawn track in an earlier plan, not laid. */
  crowdingLines: ReadonlySet<string>;
  memo: RailPlanMemo;
}
