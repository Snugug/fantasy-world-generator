import { distPointToSegmentSq, type Pt } from '../geom-helpers.js';
import type { RawLine } from './add-crossing.js';
import type { StreetNetworkCutLineRouteMainBypass } from './route-main-bypass.js';
import type { StreetNetworkCutLineTailToJunction } from './tail-to-junction.js';

/** Part of `streetNetworkCutLine`: `segsNear`, `padB`, `onStreet`, `gone`. */
export function streetNetworkCutLineOnStreet(
  routeMainBypassPart: StreetNetworkCutLineRouteMainBypass, tailToJunctionPart: StreetNetworkCutLineTailToJunction,
) {
  const {
    addCrossing, alongOf, blockM, crossingEnds, crossings, ensureMainRoadConnectivity, flushNewBridges, freightTracks, out, railsBetween,
    rawLines, sb, station, yardRoadLines,
  } = routeMainBypassPart;
  const { dropped, links, mainTracks, targets, yardWay } = tailToJunctionPart;
  for (const yr of yardRoadLines) {
    // From its ends, or from along it (a gate in the yard's side).
    const starts: Pt[] = [yr.pts[0]!, yr.pts[yr.pts.length - 1]!];
    for (let i = 0; i + 1 < yr.pts.length; i++) {
      const a = yr.pts[i]!;
      const b = yr.pts[i + 1]!;
      const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 10));
      for (let k = 1; k < n; k++) starts.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
    }
    const findEntrance = (maxD: number, acrossMain: boolean): { e: Pt; q: Pt; d: number } | null => {
      let best: { e: Pt; q: Pt; d: number } | null = null;
      for (const e of starts) {
        for (const l of [...targets, ...links]) {
          if (dropped.has(l) || yardRoadLines.has(l) || l.tier === 'bridge') continue;
          for (let i = 0; i + 1 < l.pts.length; i++) {
            const a = l.pts[i]!;
            const b = l.pts[i + 1]!;
            const dx = b[0] - a[0];
            const dy = b[1] - a[1];
            const l2 = dx * dx + dy * dy;
            const t = l2 > 1e-9 ? Math.max(0, Math.min(1, ((e[0] - a[0]) * dx + (e[1] - a[1]) * dy) / l2)) : 0;
            const q: Pt = [a[0] + dx * t, a[1] + dy * t];
            const d = Math.hypot(q[0] - e[0], q[1] - e[1]);
            // A street already meets the cart road.
            if (d < 3) return { e, q, d: 0 };
            if (d <= maxD && (!best || d < best.d) && yardWay(e, q, yr.widthM / 2, acrossMain)) best = { e, q, d };
          }
        }
      }
      return best;
    };
    const best = findEntrance(2 * blockM, false) ?? findEntrance(Infinity, true);
    if (!best || best.d === 0) continue;
    const over: Pt = [best.q[0] + ((best.q[0] - best.e[0]) / best.d) * 1, best.q[1] + ((best.q[1] - best.e[1]) / best.d) * 1];
    const link: RawLine = { tier: yr.tier, pts: [best.e, best.d < 4 ? over : best.q], widthM: yr.widthM };
    links.push(link);
    // Over the tracks it crosses: a bridge where it crosses a running line at a double-track end,
    // else on the level.
    const ux = (best.q[0] - best.e[0]) / best.d;
    const uy = (best.q[1] - best.e[1]) / best.d;
    const rails = railsBetween(best.e, best.q);
    const onMain = (r: { at: Pt }): boolean =>
      mainTracks.some((t) => {
        for (let i = 0; i + 1 < t.length; i++) if (distPointToSegmentSq(r.at[0], r.at[1], t[i]![0], t[i]![1], t[i + 1]![0], t[i + 1]![1]) < 0.01) return true;
        return false;
      });
    const bridge = rails.some((r) => onMain(r) && station!.doubleTrackAt[station!.terminus || alongOf(r.at) < 0 ? 'a' : 'b']);
    // From where the road first comes onto a track's ground to where it leaves the last.
    const reachSq = (2 + yr.widthM / 2 + 0.5) ** 2;
    let t0 = Infinity;
    let t1 = -Infinity;
    for (let t = 0; t <= best.d; t += 0.5) {
      const x = best.e[0] + ux * t;
      const y = best.e[1] + uy * t;
      const onTrack = station!.tracks.some((tr, ti) => {
        if (freightTracks.has(ti)) return false;
        for (let i = 0; i + 1 < tr.pts.length; i++) if (distPointToSegmentSq(x, y, tr.pts[i]![0], tr.pts[i]![1], tr.pts[i + 1]![0], tr.pts[i + 1]![1]) < reachSq) return true;
        return false;
      });
      if (onTrack) {
        t0 = Math.min(t0, t);
        t1 = Math.max(t1, t);
      }
    }
    if (t1 < t0) continue;
    t0 = Math.max(0, t0 - 0.5);
    t1 = Math.min(best.d, t1 + 0.5);
    // A bridge too where the road passes over a running line at a double-track end without
    // cutting a rail of it (over the line's end, beside the last rail it crosses).
    let overDouble = bridge;
    for (let t = t0; t <= t1 && !overDouble; t += 0.5) {
      const x = best.e[0] + ux * t;
      const y = best.e[1] + uy * t;
      if (!station!.doubleTrackAt[station!.terminus || alongOf([x, y]) < 0 ? 'a' : 'b']) continue;
      overDouble = mainTracks.some((tr) => {
        for (let i = 0; i + 1 < tr.length; i++) if (distPointToSegmentSq(x, y, tr[i]![0], tr[i]![1], tr[i + 1]![0], tr[i + 1]![1]) < 4) return true;
        return false;
      });
    }
    addCrossing([best.e[0] + ux * t0, best.e[1] + uy * t0], [best.e[0] + ux * t1, best.e[1] + uy * t1], link, overDouble, rails);
  }
  rawLines.length = 0;
  for (const l of out) if (!dropped.has(l)) rawLines.push(l);
  for (const l of links) if (!dropped.has(l)) rawLines.push(l);
  // A crossing whose street no longer runs beneath it (dropped, or trimmed back) goes with it.
  const segsNear: Array<[number, number, number, number]> = [];
  const padB = 40;
  for (const l of rawLines) {
    if (l.tier === 'rail-spur') continue;
    for (let i = 0; i + 1 < l.pts.length; i++) {
      const a = l.pts[i]!;
      const b = l.pts[i + 1]!;
      if (Math.max(a[0], b[0]) < sb[0] - padB || Math.min(a[0], b[0]) > sb[2] + padB) continue;
      if (Math.max(a[1], b[1]) < sb[1] - padB || Math.min(a[1], b[1]) > sb[3] + padB) continue;
      segsNear.push([a[0], a[1], b[0], b[1]]);
    }
  }
  const onStreet = (p: Pt): boolean => segsNear.some((g) => distPointToSegmentSq(p[0], p[1], g[0], g[1], g[2], g[3]) < 1);
  const gone = new Set<RawLine>();
  for (const c of crossingEnds) if (!onStreet([(c.from[0] + c.to[0]) / 2, (c.from[1] + c.to[1]) / 2])) for (const l of c.lines) gone.add(l);
  if (gone.size > 0) {
    const keep = crossings.filter((l) => !gone.has(l));
    crossings.length = 0;
    crossings.push(...keep);
  }
  // Reconnect any external-gate or main arterial severed from the primary network by station
  // cutting, before landmarks are placed so landmarks naturally clear the reconnected avenue.
  ensureMainRoadConnectivity();
  flushNewBridges();
}

export type StreetNetworkCutLineOnStreet = ReturnType<typeof streetNetworkCutLineOnStreet>;
