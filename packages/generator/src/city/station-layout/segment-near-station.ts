// `footprintOutlineSamples`, `onStationFootprint`, `onStationStreetBlock`, `onStationPlatform`, `segmentNearStation`.
import type { StationLayout } from './station-layout.js';

/**
 * Points round the outline of a footprint's segments, about every `stepM` metres along each side and
 * across each end: [x, y, …] pairs, for testing ground the footprint would stand on.
 */
export function footprintOutlineSamples(segs: ReadonlyArray<readonly [number, number, number, number, number]>, stepM = 8): Float64Array {
  const out: number[] = [];
  for (const [ax, ay, bx, by, r] of segs) {
    const len = Math.hypot(bx - ax, by - ay);
    const ux = len > 1e-9 ? (bx - ax) / len : 1;
    const uy = len > 1e-9 ? (by - ay) / len : 0;
    const nx = -uy;
    const ny = ux;
    const k = Math.max(1, Math.ceil(len / stepM));
    for (let i = 0; i <= k; i++) {
      const x = ax + ((bx - ax) * i) / k;
      const y = ay + ((by - ay) * i) / k;
      out.push(x + nx * r, y + ny * r, x - nx * r, y - ny * r);
      if (i === 0) out.push(x - ux * r, y - uy * r);
      if (i === k) out.push(x + ux * r, y + uy * r);
    }
  }
  return Float64Array.from(out);
}

/**
 * Whether a point (with a radius) touches the station's tracks, platforms, goods shed, building or
 * forecourt. `forStreets`: leave out the freight branch line, which streets cross at level crossings.
 */
export function onStationFootprint(layout: StationLayout | null, x: number, y: number, r: number, forStreets = false): boolean {
  if (!layout) return false;
  const b = layout.bbox;
  if (x < b[0] - r || x > b[2] + r || y < b[1] - r || y > b[3] + r) return false;
  const e = layout.localBox;
  const dx = x - layout.hub[0];
  const dy = y - layout.hub[1];
  const s = dx * layout.u[0] + dy * layout.u[1];
  if (s < e[0] - r || s > e[1] + r) return false;
  const c = dx * layout.l[0] + dy * layout.l[1];
  if (c < e[2] - r || c > e[3] + r) return false;
  return (forStreets ? layout.streetCut : layout.footprint).overlaps(x, y, r, 0);
}

/** Whether a point (with a radius) touches what a street may not cross at the station (`streetBlock`: the building and forecourt). */
export function onStationStreetBlock(layout: StationLayout, x: number, y: number, r: number): boolean {
  const b = layout.bbox;
  if (x < b[0] - r || x > b[2] + r || y < b[1] - r || y > b[3] + r) return false;
  return layout.streetBlock.overlaps(x, y, r, 0);
}

/** Whether a point (with a radius) touches a platform or the goods shed (`platformBlock`): a street crosses them only on a bridge. */
export function onStationPlatform(layout: StationLayout, x: number, y: number, r: number): boolean {
  const b = layout.bbox;
  if (x < b[0] - r || x > b[2] + r || y < b[1] - r || y > b[3] + r) return false;
  return layout.platformBlock.overlaps(x, y, r, 0);
}

/** Whether a segment may come within r of the station (its box along the axis); false means it cannot. */
export function segmentNearStation(layout: StationLayout, ax: number, ay: number, bx: number, by: number, r: number): boolean {
  const e = layout.localBox;
  const h = layout.hub;
  const s0 = (ax - h[0]) * layout.u[0] + (ay - h[1]) * layout.u[1];
  const s1 = (bx - h[0]) * layout.u[0] + (by - h[1]) * layout.u[1];
  const c0 = (ax - h[0]) * layout.l[0] + (ay - h[1]) * layout.l[1];
  const c1 = (bx - h[0]) * layout.l[0] + (by - h[1]) * layout.l[1];
  // Exact Liang-Barsky slab intersection against [e[0]-r, e[1]+r] x [e[2]-r, e[3]+r] in station coords.
  let tMin = 0;
  let tMax = 1;
  const ds = s1 - s0;
  if (Math.abs(ds) < 1e-12) {
    if (s0 < e[0] - r || s0 > e[1] + r) return false;
  } else {
    let a = (e[0] - r - s0) / ds;
    let b = (e[1] + r - s0) / ds;
    if (a > b) [a, b] = [b, a];
    if (a > tMin) tMin = a;
    if (b < tMax) tMax = b;
    if (tMin > tMax) return false;
  }
  const dc = c1 - c0;
  if (Math.abs(dc) < 1e-12) {
    if (c0 < e[2] - r || c0 > e[3] + r) return false;
  } else {
    let a = (e[2] - r - c0) / dc;
    let b = (e[3] + r - c0) / dc;
    if (a > b) [a, b] = [b, a];
    if (a > tMin) tMin = a;
    if (b < tMax) tMax = b;
    if (tMin > tMax) return false;
  }
  return true;
}
