// The direction a stretch leaves a station in, and its length.
import { haversineMeters } from '../det-geo.js';
import { detCos } from '../det-math.js';

/** Unit direction (east, north) in which the drawn track leaves the station at (lon, lat), `km` out. */
export function leavingDirection(coords: Float32Array, lon: number, lat: number, km: number): [number, number] {
  const n = coords.length / 2;
  const d0 = (coords[0]! - lon) ** 2 + (coords[1]! - lat) ** 2;
  const d1 = (coords[2 * n - 2]! - lon) ** 2 + (coords[2 * n - 1]! - lat) ** 2;
  const fwd = d0 <= d1;
  const at = (k: number): [number, number] => {
    const i = fwd ? k : n - 1 - k;
    return [coords[2 * i]!, coords[2 * i + 1]!];
  };
  const [lon0, lat0] = at(0);
  const cos = detCos((lat0 * Math.PI) / 180);
  let dx = 0;
  let dy = 0;
  for (let k = 1; k < n; k++) {
    const [x, y] = at(k);
    dx = (x - lon0) * cos;
    dy = y - lat0;
    if (Math.hypot(dx, dy) * 111 >= km) break;
  }
  const len = Math.hypot(dx, dy) || 1;
  return [dx / len, dy / len];
}

export function lineMeters(coords: Float32Array, R: number): number {
  let m = 0;
  for (let k = 0; k + 3 < coords.length; k += 2) m += haversineMeters(coords[k]!, coords[k + 1]!, coords[k + 2]!, coords[k + 3]!, R);
  return m;
}
