/**
 * Road junction check: every end of a land route that is not at a settlement or rural site must lie
 * on another route (a road joins a road; it does not stop short of it or run across it). Reports each
 * end that misses by more than `--tolerance` metres (default 1).
 *
 *   node junctions.mjs <world.jsb> [...] [--tolerance M]
 *
 * Exits non-zero when any end misses.
 */
import fs from 'node:fs';
import type { Route, WorldState } from '@fantasy-maps/core';
import { decodeJsb } from '../src/jsb.js';

const args = process.argv.slice(2);
const tAt = args.indexOf('--tolerance');
const toleranceM = tAt >= 0 ? Number(args[tAt + 1]) : 1;
const files = args.filter((a, i) => !a.startsWith('--') && (tAt < 0 || i !== tAt + 1));
if (files.length === 0) throw new Error('usage: junctions <world.jsb> [...] [--tolerance M]');

const R = 6_371_000;
/** Local equirectangular metres around each point (exact enough for sub-metre tests over a few km). */
const toXY = (lon: number, lat: number): [number, number] => [
  ((lon * Math.PI) / 180) * R * Math.cos((lat * Math.PI) / 180),
  ((lat * Math.PI) / 180) * R,
];
const segDist = (p: [number, number], a: [number, number], b: [number, number]): number => {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2));
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
};

let failing = 0;
for (const file of files) {
  const w = decodeJsb(fs.readFileSync(file)) as WorldState;
  const routes: Route[] = [...w.routes, ...(w.ruralRoutes ?? [])];
  const polys = routes.map((r) => {
    const c = r.coordinates;
    const p: [number, number][] = [];
    for (let k = 0; k < c.length / 2; k++) p.push(toXY(c[2 * k]!, c[2 * k + 1]!));
    return p;
  });
  const places = [...w.settlements, ...(w.ruralSites ?? [])].map((s) => toXY(s.lon, s.lat));
  const isPlace = (p: [number, number]) => places.some((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) < 1);
  let ends = 0;
  const misses: string[] = [];
  routes.forEach((r, i) => {
    if (r.medium !== 'land') return;
    const p = polys[i]!;
    for (const end of [p[0]!, p[p.length - 1]!]) {
      if (isPlace(end)) continue;
      ends += 1;
      let best = Infinity;
      polys.forEach((q, j) => {
        if (j === i) return;
        for (let k = 0; k + 1 < q.length; k++) best = Math.min(best, segDist(end, q[k]!, q[k + 1]!));
      });
      if (best > toleranceM) misses.push(`route ${r.id} (${r.surface}) misses by ${best.toFixed(1)} m`);
    }
  });
  failing += misses.length;
  console.log(`${file}: ${ends - misses.length} / ${ends} junction ends on a route${misses.length ? '; e.g. ' + misses.slice(0, 3).join('; ') : ''}`);
}
console.log(`junctions: ${failing} missed end(s)`);
process.exit(failing === 0 ? 0 : 1);
