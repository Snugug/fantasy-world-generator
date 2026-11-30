// The axis of a station: the one line every track there leaves along.
import { mercSegmentStaysDryLand } from './dry-land.js';
import type { PlanarRailGraphState } from './graph.js';
import type { WorldState } from '@fantasy-maps/core';

/** Fixes the axis of a station of `g` once it has two tracks: the line through its two most opposite tracks. */
export function settleStationAxis(g: PlanarRailGraphState, state: WorldState, station: number): void {
  if (g.stationAxis.has(station)) return;
  const existing = g.nodeNeighbors.get(station);
  if (!existing || existing.size < 2) return;
  const pinned = g.pinnedTangent.get(station);
  if (pinned) {
    g.stationAxis.set(station, pinned);
    return;
  }
  const dirs = [...existing].sort((a, b) => a - b).map((nb) => g.dirFrom(station, nb));
  let bi = 0;
  let bj = 1;
  let minDot = Infinity;
  for (let i = 0; i < dirs.length; i++) {
    for (let j = i + 1; j < dirs.length; j++) {
      const dot = dirs[i]![0] * dirs[j]![0] + dirs[i]![1] * dirs[j]![1];
      if (dot < minDot) {
        minDot = dot;
        bi = i;
        bj = j;
      }
    }
  }
  const A = dirs[bi]!;
  const B = dirs[bj]!;
  // The axis halves the turn between the two tracks. Where the track could not leave along that
  // (a town at the water's edge), lean the axis towards one track or the other until it can.
  const sx = g.nodeNx[station]!;
  const sy = g.nodeNy[station]!;
  let reach = Infinity;
  for (const nb of existing) reach = Math.min(reach, Math.hypot(g.nodeNx[nb]! - sx, g.nodeNy[nb]! - sy));
  reach *= 0.07;
  let chosen: [number, number] | null = null;
  for (const lean of [0.5, 0.35, 0.65, 0.2, 0.8, 0, 1]) {
    const ax = lean * B[0] - (1 - lean) * A[0];
    const ay = lean * B[1] - (1 - lean) * A[1];
    const len = Math.hypot(ax, ay);
    if (len < 1e-6) continue;
    const axis: [number, number] = [ax / len, ay / len];
    chosen ??= axis;
    if (
      mercSegmentStaysDryLand(state, sx, sy, sx + axis[0] * reach, sy + axis[1] * reach, station, 6) &&
      mercSegmentStaysDryLand(state, sx, sy, sx - axis[0] * reach, sy - axis[1] * reach, station, 6)
    ) {
      chosen = axis;
      break;
    }
  }
  g.stationAxis.set(station, chosen ?? [-A[1], A[0]]);
}
