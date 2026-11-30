import { distPointToSegmentSq, polylineLength, type Pt, segmentIntersection } from '../geom-helpers.js';
import { onStationFootprint, onStationPlatform, onStationStreetBlock } from '../station-layout.js';
import type { RawLine } from './add-crossing.js';
import type { Join } from './cut-line.js';
import type { StreetNetworkCutLineRouteMainBypass } from './route-main-bypass.js';

/** Part of `streetNetworkCutLine`: `approach`, `clearWay`, `dropped`, `links`, `targets`, `nearestOn` and what goes with them. */
export function streetNetworkCutLineTailToJunction(routeMainBypassPart: StreetNetworkCutLineRouteMainBypass) {
  const {
    addCrossing, baseRadiusM, blockM, ctx, freightTracks, isMainLine, isMainRoadTier, minCrossingAngleRad, out, pieces, routeMainBypass,
    station, yardRoadLines,
  } = routeMainBypassPart;
  // Cut ends: to the station approach, or to the nearest street, within a block; else drop short pieces.
  const approach = station!.building?.approach ?? null;
  const clearWay = (a: Pt, b: Pt, pad: number): boolean => {
    if (onStationFootprint(station, b[0], b[1], 0.5, true)) return false;
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 3));
    for (let k = 1; k < n; k++) {
      const x = a[0] + ((b[0] - a[0]) * k) / n;
      const y = a[1] + ((b[1] - a[1]) * k) / n;
      if (onStationFootprint(station, x, y, pad, true)) return false;
      if (!ctx.isDry(x, y, 0.5)) return false;
    }
    return true;
  };
  const dropped = new Set<RawLine>();
  const links: RawLine[] = [];
  // Streets under 4 m are dropped below: nothing joins to them.
  const targets = out.filter((l) => l.tier !== 'rail-spur' && !yardRoadLines.has(l) && polylineLength(l.pts) >= 4);
  /** Distance from e to the nearest street other than `self`, and the point there. */
  const nearestOn = (e: Pt, self: RawLine, maxD = blockM, mainOnly = false): Array<[number, Pt]> => {
    const candidates: Array<[number, Pt]> = [];
    const pool = mainOnly ? [...targets, ...links] : [...targets, ...links, ...yardRoadLines];
    for (const l of pool) {
      if (l === self || dropped.has(l)) continue;
      if (mainOnly && !isMainRoadTier(l.tier)) continue;
      for (let i = 0; i + 1 < l.pts.length; i++) {
        const a = l.pts[i]!;
        const b = l.pts[i + 1]!;
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const l2 = dx * dx + dy * dy;
        const t = l2 > 1e-9 ? Math.max(0, Math.min(1, ((e[0] - a[0]) * dx + (e[1] - a[1]) * dy) / l2)) : 0;
        const q: Pt = [a[0] + dx * t, a[1] + dy * t];
        const d = Math.hypot(q[0] - e[0], q[1] - e[1]);
        if (d <= maxD) candidates.push([d, q]);
      }
    }
    return candidates.sort((p, q) => p[0] - q[0]);
  };
  // Every street ending at the station counts, whether this pass cut it or an earlier one stopped it
  // short (the eminent-domain clip, a spoke laid up to the station).
  const listed = new Map(pieces.map((pc) => [pc.line, pc]));
  for (const l of targets) {
    if (l.tier === 'bridge' || l.pts.length < 2) continue;
    const pad = l.widthM * 0.5 + 1.5;
    const e0 = l.pts[0]!;
    const e1 = l.pts[l.pts.length - 1]!;
    if (Math.hypot(e0[0] - e1[0], e0[1] - e1[1]) < 4) continue; // closed loop
    const c0 = onStationFootprint(station, e0[0], e0[1], pad + 10, true);
    const c1 = onStationFootprint(station, e1[0], e1[1], pad + 10, true);
    const pc = listed.get(l);
    if (pc) {
      pc.cutStart ||= c0;
      pc.cutEnd ||= c1;
    } else if (c0 || c1) pieces.push({ line: l, cutStart: c0, cutEnd: c1 });
  }
  /** A street ending on the forecourt's front (the station approach) ends at the station, joined to it. */
  const fc = station!.building?.forecourt ?? null;
  const atForecourt = (e: Pt, pad: number): boolean => {
    if (!fc) return false;
    for (let i = 0; i < fc.length; i++) {
      const a = fc[i]!;
      const b = fc[(i + 1) % fc.length]!;
      if (distPointToSegmentSq(e[0], e[1], a[0], a[1], b[0], b[1]) <= (pad + 3) ** 2) return true;
    }
    return false;
  };
  const approachJoined = approach !== null && (nearestOn(approach, { tier: 'arterial', pts: [], widthM: 0 })[0]?.[0] ?? Infinity) < 3;
  /** Where a cut end joins the network: already on a street, the station approach, or the nearest street a clear way off. */
  /**
   * The piece from its `atStart` end back to the first place another street meets it (crosses it,
   * or ends on it), more than 3 m in: the tail beyond that junction and the piece without it.
   */
  const tailToJunction = (line: RawLine, atStart: boolean, maxLen = blockM): { len: number; rest: Pt[] } | null => {
    const mainOnly = isMainLine(line);
    const linePad = line.widthM * 0.5;
    const pts = atStart ? line.pts : [...line.pts].reverse();
    let walked = 0;
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i]!;
      const b = pts[i + 1]!;
      const segLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
      let best = Infinity;
      let bestPt: Pt | null = null;
      for (const l of [...targets, ...links]) {
        if (l === line || dropped.has(l)) continue;
        if (mainOnly ? !isMainRoadTier(l.tier) : l.tier === 'bridge') continue;
        for (let k = 0; k + 1 < l.pts.length; k++) {
          const c = l.pts[k]!;
          const d = l.pts[k + 1]!;
          const hit = segmentIntersection(a[0], a[1], b[0], b[1], c[0], c[1], d[0], d[1]);
          const hits: Pt[] = hit ? [[hit.x, hit.y]] : [];
          for (const e of [c, d]) if (distPointToSegmentSq(e[0], e[1], a[0], a[1], b[0], b[1]) < 9) hits.push(e);
          for (const h of hits) {
            if (onStationFootprint(station, h[0], h[1], linePad, true)) continue;
            const t = Math.hypot(h[0] - a[0], h[1] - a[1]);
            if (walked + t > 3 && t < best) {
              best = t;
              bestPt = h;
            }
          }
        }
      }
      if (bestPt && best <= segLen + 3) {
        const rest: Pt[] = [bestPt, ...pts.slice(i + 1)];
        if (rest.length > 2 && Math.hypot(rest[1]![0] - bestPt[0], rest[1]![1] - bestPt[1]) < 1e-6) rest.splice(1, 1);
        return { len: walked + best, rest: atStart ? rest : rest.reverse() };
      }
      walked += segLen;
      if (walked > maxLen) return null;
    }
    return null;
  };
  /**
   * How a cut end joins the network: it is on a street or the forecourt's front already; a link to
   * the station approach within a block; trimmed back to the last junction (the street turns off
   * there) when the tail beyond it is shorter than a block; a link to the nearest street within a
   * block a clear way off; or not at all.
   */
  const joinOf = (pc: (typeof pieces)[number], atStart: boolean): Join => {
    const mainOnly = isMainLine(pc.line);
    const e = atStart ? pc.line.pts[0]! : pc.line.pts[pc.line.pts.length - 1]!;
    const pad = pc.line.widthM * 0.5 + 1.5;
    if (atForecourt(e, pad)) return 'joined';
    const cands = nearestOn(e, pc.line, blockM, mainOnly);
    if (cands.length > 0 && cands[0]![0] < 3) return 'joined';
    if (approachJoined && Math.hypot(approach![0] - e[0], approach![1] - e[1]) <= blockM && clearWay(e, approach!, pad)) return { link: approach! };
    const q = cands.find(([, p]) => clearWay(e, p, pad))?.[1];
    if (mainOnly) {
      if (q) return { link: q };
      // Try routing the arterial smoothly around or squarely over the station to a nearby arterial
      const wideCands = nearestOn(e, pc.line, baseRadiusM * 0.85, true);
      for (const [, p] of wideCands.slice(0, 12)) {
        const bp = routeMainBypass(e, p, pad);
        if (bp) return { bypass: bp };
      }
      const tail = tailToJunction(pc.line, atStart);
      if (tail && tail.len < blockM && tail.rest.length >= 2) return { trim: tail.rest };
      return null;
    }
    const tail = tailToJunction(pc.line, atStart);
    if (tail && tail.len < blockM && tail.rest.length >= 2) return { trim: tail.rest };
    return q ? { link: q } : null;
  };
  const cutEnds = (pc: (typeof pieces)[number]): boolean[] => [...(pc.cutStart ? [true] : []), ...(pc.cutEnd ? [false] : [])];
  // First the short pieces no end of which can be joined go, then the rest are joined to what is left
  // (again until none goes: a piece may have been joined only to one that went).
  for (let changed = true, round = 0; changed && round < 4; round++) {
    changed = false;
    for (const pc of pieces) {
      if (dropped.has(pc.line) || isMainLine(pc.line) || polylineLength(pc.line.pts) >= blockM) continue;
      if (cutEnds(pc).some((atStart) => joinOf(pc, atStart) === null)) {
        dropped.add(pc.line);
        changed = true;
      }
    }
  }
  for (let pass = 0; pass < 3; pass++) {
    let passChanged = false;
    for (const pc of pieces) {
      if (dropped.has(pc.line)) continue;
      for (const atStart of cutEnds(pc)) {
        const j = joinOf(pc, atStart);
        if (j === 'joined') continue;
        passChanged = true;
        if (j === null) {
          // No way on within a block: the street ends at its last junction short of the station (its
          // tail would dangle at the fence); a piece meeting no other street at all goes.
          const tail = tailToJunction(pc.line, atStart, Infinity);
          if (tail && tail.rest.length >= 2 && polylineLength(tail.rest) >= 4) pc.line.pts = tail.rest;
          else dropped.add(pc.line);
          if (dropped.has(pc.line)) break;
          continue;
        }
        if ('trim' in j) {
          // A tail trimmed to nothing (the junction at its far end) goes whole.
          if (polylineLength(j.trim) < 4) dropped.add(pc.line);
          else pc.line.pts = j.trim;
          if (dropped.has(pc.line)) break;
          continue;
        }
        if ('bypass' in j) {
          const linkLine: RawLine = { tier: pc.line.tier, pts: j.bypass.pts, widthM: pc.line.widthM };
          links.push(linkLine);
          for (const cr of j.bypass.crossings) addCrossing(cr.from, cr.to, linkLine, cr.bridge, cr.rails);
          continue;
        }
        const e = atStart ? pc.line.pts[0]! : pc.line.pts[pc.line.pts.length - 1]!;
        const q = j.link;
        // Run a metre into the street joined, so a short link is kept (streets under 4 m are dropped below).
        const d = Math.hypot(q[0] - e[0], q[1] - e[1]);
        const over: Pt = d > 1e-6 ? [q[0] + ((q[0] - e[0]) / d) * 1, q[1] + ((q[1] - e[1]) / d) * 1] : q;
        links.push({ tier: pc.line.tier, pts: [e, d < 4 ? over : q], widthM: pc.line.widthM });
      }
    }
    if (!passChanged) break;
  }
  // Trimming one street back to a junction can leave another short street ending where it was:
  // drop any piece shorter than a block left with an end on nothing (until none goes), BEFORE
  // checking whether goods-yard cart roads already meet a surviving street.
  for (const l of links) pieces.push({ line: l, cutStart: true, cutEnd: true });
  for (let changed = true, round = 0; changed && round < 4; round++) {
    changed = false;
    for (const pc of pieces) {
      if (dropped.has(pc.line) || polylineLength(pc.line.pts) >= blockM) continue;
      const loose = cutEnds(pc).some((atStart) => {
        const e = atStart ? pc.line.pts[0]! : pc.line.pts[pc.line.pts.length - 1]!;
        if (atForecourt(e, pc.line.widthM * 0.5 + 1.5)) return false;
        const c = nearestOn(e, pc.line);
        return !(c.length > 0 && c[0]![0] < 3);
      });
      if (loose) {
        dropped.add(pc.line);
        changed = true;
      }
    }
  }
  // The goods yard's cart roads are entered from the street (a Victorian goods yard had its cart
  // gate on the nearest street): each is joined, from an end or from along its side, to the
  // nearest street within two blocks by a way that stays dry, keeps off the building, forecourt
  // and platforms and clear of the running and platform tracks (crossing the yard's own sidings on
  // the level, as yard roads did); where there is none, to the nearest street wherever it is, across
  // the running lines if need be, which it crosses like any street (a bridge on double track, on the
  // level on single).
  const mainTracks = station!.tracks
    .filter((t, ti) => !freightTracks.has(ti) && t.role !== 'siding' && t.role !== 'headshunt' && t.role !== 'goods-lead')
    .map((t) => t.pts);
  const yardWay = (a: Pt, b: Pt, half: number, acrossMain: boolean): boolean => {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 1e-9) return false;
    for (const t of mainTracks) {
      for (let i = 0; i + 1 < t.length; i++) {
        const p = t[i]!;
        const q = t[i + 1]!;
        if (!segmentIntersection(a[0], a[1], b[0], b[1], p[0], p[1], q[0], q[1])) continue;
        if (!acrossMain) return false;
        const tl = Math.hypot(q[0] - p[0], q[1] - p[1]);
        const sin = Math.abs((b[0] - a[0]) * (q[1] - p[1]) - (b[1] - a[1]) * (q[0] - p[0])) / (len * Math.max(tl, 1e-9));
        if (sin < Math.sin(minCrossingAngleRad)) return false;
      }
    }
    const n = Math.max(1, Math.ceil(len / 1.5));
    const clear = (2 + half + 0.5) ** 2;
    for (let k = 0; k <= n; k++) {
      const x = a[0] + ((b[0] - a[0]) * k) / n;
      const y = a[1] + ((b[1] - a[1]) * k) / n;
      if (onStationStreetBlock(station!, x, y, half) || onStationPlatform(station!, x, y, half)) return false;
      if (!ctx.isDry(x, y, 0.5)) return false;
      if (acrossMain) continue;
      for (const t of mainTracks) {
        for (let i = 0; i + 1 < t.length; i++) if (distPointToSegmentSq(x, y, t[i]![0], t[i]![1], t[i + 1]![0], t[i + 1]![1]) < clear) return false;
      }
    }
    return true;
  };
  return { dropped, links, mainTracks, targets, yardWay };
}

export type StreetNetworkCutLineTailToJunction = ReturnType<typeof streetNetworkCutLineTailToJunction>;
