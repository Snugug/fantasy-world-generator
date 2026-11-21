import type { WorldState } from '@fantasy-maps/core';
import { haversineMeters } from './det-geo.js';
import { groundElevationAt } from './terrain-ground.js';

/** What the ground itself does along a piece of line, measured on the surface the map draws. */
export interface GroundProfile {
  lengthMeters: number;
  /** Sum of |rise| between successive samples. */
  climbMeters: number;
  /** Steepest (|Δh| − 2·earthworksMeters) / run over windows of 2–30 km; 0 when shorter than 2 km. */
  sustainedGrade: number;
  highestMeters: number;
  /** Metres where the ground stands above what approaches from either end can reach at `tunnelGrade`. */
  tunnelMeters: number;
  /** The ground at the samples, evenly spaced from the first end to the second; only when asked for. */
  samples?: number[];
}

const WINDOW_MIN_METERS = 2000;
const WINDOW_MAX_METERS = 30000;

export function groundProfileOfPiece(
  state: WorldState,
  lon0: number,
  lat0: number,
  lon1: number,
  lat1: number,
  opts: { stepMeters?: number; earthworksMeters: number; tunnelGrade: number; samples?: boolean },
): GroundProfile {
  const step = opts.stepMeters ?? 1000;
  const lengthMeters = haversineMeters(lon0, lat0, lon1, lat1, state.meta.planetRadiusMeters);
  const n = Math.max(1, Math.ceil(lengthMeters / step));
  const spacing = lengthMeters / n;
  const h: number[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    h.push(Math.max(0, groundElevationAt(state, lon0 + (lon1 - lon0) * t, lat0 + (lat1 - lat0) * t)));
  }

  let climbMeters = 0;
  let highestMeters = h[0]!;
  for (let i = 1; i <= n; i++) {
    climbMeters += Math.abs(h[i]! - h[i - 1]!);
    if (h[i]! > highestMeters) highestMeters = h[i]!;
  }

  let sustainedGrade = 0;
  const minSteps = Math.ceil(WINDOW_MIN_METERS / spacing);
  const maxSteps = Math.floor(WINDOW_MAX_METERS / spacing);
  for (let i = 0; i + minSteps <= n; i++) {
    for (let j = i + minSteps; j <= Math.min(n, i + maxSteps); j++) {
      const grade = (Math.abs(h[j]! - h[i]!) - 2 * opts.earthworksMeters) / ((j - i) * spacing);
      if (grade > sustainedGrade) sustainedGrade = grade;
    }
  }

  // The track climbs at the tunnel grade from each end; it is as high as the lower of the two reaches.
  let undergroundSamples = 0;
  for (let i = 0; i <= n; i++) {
    const track = Math.min(h[0]! + opts.tunnelGrade * i * spacing, h[n]! + opts.tunnelGrade * (n - i) * spacing);
    if (h[i]! > track) undergroundSamples++;
  }

  return {
    lengthMeters,
    climbMeters,
    sustainedGrade,
    highestMeters,
    tunnelMeters: undergroundSamples * spacing,
    ...(opts.samples ? { samples: h } : {}),
  };
}
