// `stationOutline`.
import type { StationLayout } from '../station-layout.js';

/** The station proper (tracks, platforms, building, forecourt; not a freight branch) as a rectangle along its axis, local metres. */
export function stationOutline(lay: StationLayout): Array<[number, number]> {
  let s0 = Infinity;
  let s1 = -Infinity;
  let c0 = Infinity;
  let c1 = -Infinity;
  for (const [ax, ay, bx, by, r] of lay.coreSegs) {
    for (const [x, y] of [[ax, ay], [bx, by]] as const) {
      const sv = (x - lay.hub[0]) * lay.u[0] + (y - lay.hub[1]) * lay.u[1];
      const cv = (x - lay.hub[0]) * lay.l[0] + (y - lay.hub[1]) * lay.l[1];
      s0 = Math.min(s0, sv - r);
      s1 = Math.max(s1, sv + r);
      c0 = Math.min(c0, cv - r);
      c1 = Math.max(c1, cv + r);
    }
  }
  const at = (sv: number, cv: number): [number, number] => [lay.hub[0] + lay.u[0] * sv + lay.l[0] * cv, lay.hub[1] + lay.u[1] * sv + lay.l[1] * cv];
  return [at(s0, c0), at(s1, c0), at(s1, c1), at(s0, c1)];
}
