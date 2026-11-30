import type { PlanarRailGraphState } from './graph.js';
import type { RailPlanArgs } from './plan-args.js';
import type { PlanCalls } from './plan-calls.js';
import type { PlanLegs } from './plan-legs.js';
import type { PlanPaths } from './plan-paths.js';
import type { PlanRouteLine } from './plan-route-line.js';
import type { SquareLine } from './plan-square-ends.js';
import type { PlanStraighten } from './plan-straighten.js';
import type { PlanThroughRunning } from './plan-through-running.js';
import type { PlanReport, PlanWorld } from './plan-world.js';

/** The arguments of `squareSegment`, as its parts take them. */
export interface SquareSegmentArgs {
  args: RailPlanArgs;
  reportPart: PlanReport;
  worldPart: PlanWorld;
  pathsPart: PlanPaths;
  callsPart: PlanCalls;
  legsPart: PlanLegs;
  routeLinePart: PlanRouteLine;
  throughRunningPart: PlanThroughRunning;
  straightenPart: PlanStraighten;
  path: ReadonlyArray<number>;
  g: PlanarRailGraphState;
  runOn: boolean;
  line: SquareLine;
  out: number[];
  si: number;
}
