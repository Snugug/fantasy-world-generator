// Reads the train services off a rail network: which stretches one train runs over, end to end.
import type { RailServicesArgs } from './services-args.js';
import { servicesLines } from './services-lines.js';
import { servicesNetwork, servicesStart } from './services-network.js';
import { servicesOut } from './services-out.js';
import { servicesStubs } from './services-stubs.js';
import type { RailService, Route, WorldState } from '@fantasy-maps/core';

export function deriveRailServices(
  state: WorldState,
  railRoutes: readonly Route[],
  /** Stations that are ports (the planner's water ports: a service may end at a port). */
  ports: ReadonlySet<number>,
): RailService[] {
  const args: RailServicesArgs = { state, railRoutes, ports };
  const startPart = servicesStart(args);
  const { stretches } = startPart;
  if (stretches.length === 0) return [];
  const networkPart = servicesNetwork(args, startPart);
  const linesPart = servicesLines(startPart, networkPart);
  const stubsPart = servicesStubs(startPart, networkPart, linesPart);
  const outPart = servicesOut(startPart, networkPart, linesPart, stubsPart);
  const { services } = outPart;
  // Service kind and trains a day are set by the service-level calculation (placeholder until it lands).
  return services.map((l, id) => ({ id, stationIds: l.stations, routeIds: l.stretches.map((s) => stretches[s]!.route.id), kind: 'passenger' as const, trainsPerDay: 0 }));
}
