import { distPointToSegmentSq, polylineLength, type Pt, segmentIntersection } from '../geom-helpers.js';
import { LANDMARK_STREET_MARGIN_M, transitPrecinctRadiusM } from '../landmarks.js';
import { onStationFootprint, STATION_TRACK_DRAW_WIDTH_M } from '../station-layout.js';
import type { RawLine, StreetNetworkAddCrossing } from './add-crossing.js';
import type { GenerateStreetNetworkArgs } from './generate-street-network-args.js';
import type { StreetNetworkIsInRailEminentDomain } from './is-in-rail-eminent-domain.js';
import { RAIL_BRIDGE_PARAPET_M } from './raw-street-line.js';
import { type CityStreetSegment, type CityStreetTier, encodeMeterPolyline } from '@fantasy-maps/core';

/**
 * Part of `generateStreetNetwork`: `branchLines`, `minZoomOf`, `streets`, `idSeq`, `encodedRawCount`, `encodeNewRawLines` and what goes with them.
 */
export function streetNetworkEncodeNewRawLines(
  args: GenerateStreetNetworkArgs, isInRailEminentDomainPart: StreetNetworkIsInRailEminentDomain,
  addCrossingPart: StreetNetworkAddCrossing,
) {
  const { ctx } = args;
  const { rawLines, station } = isInRailEminentDomainPart;
  const { addCrossing, crossings, minCrossingAngleRad, yardRoadLines } = addCrossingPart;
  // The running line through the town beyond the station (as drawn: site-context mirrors tiles' bend
  // onto the station axis): every street crossing it crosses on a bridge where that end of the
  // station is double track (a town with no station plan: double, the main line), on the level where
  // it is single. A station's freight branch (a goods line of a few trains, often a street tramway:
  // Weymouth) is crossed on the level. Streets underground or on the river bridges cross nothing.
  const branchLines = station ? station.tracks.filter((t) => t.role === 'goods-branch').map((t) => t.pts) : [];
  if (ctx.deflectedRailCorridors.length > 0 || branchLines.length > 0) {
    const cell = 64;
    const buckets = new Map<number, number[]>();
    /** x0, y0, x1, y1, and 1 for the freight branch. */
    const segs: Array<[number, number, number, number, number]> = [];
    const key = (gx: number, gy: number): number => (gx + 4096) * 8192 + (gy + 4096);
    for (const [lines, branch] of [[ctx.deflectedRailCorridors, 0], [branchLines, 1]] as const) for (const corr of lines) {
      for (let i = 0; i + 1 < corr.length; i++) {
        const a = corr[i]!;
        const b = corr[i + 1]!;
        const idx = segs.length;
        segs.push([a[0], a[1], b[0], b[1], branch]);
        for (let gx = Math.floor(Math.min(a[0], b[0]) / cell); gx <= Math.floor(Math.max(a[0], b[0]) / cell); gx++) {
          for (let gy = Math.floor(Math.min(a[1], b[1]) / cell); gy <= Math.floor(Math.max(a[1], b[1]) / cell); gy++) {
            const k = key(gx, gy);
            let list = buckets.get(k);
            if (!list) buckets.set(k, (list = []));
            list.push(idx);
          }
        }
      }
    }
    const doubleAt = (p: Pt): boolean => {
      if (!station) return true;
      const along = (p[0] - station.hub[0]) * station.u[0] + (p[1] - station.hub[1]) * station.u[1];
      return station.doubleTrackAt[station.terminus || along < 0 ? 'a' : 'b'];
    };
    for (const item of rawLines) {
      if (item.tier === 'rail-spur' || item.tier === 'bridge' || item.tier === 'canopy-walk' || item.tier === 'subterranean') continue;
      if (yardRoadLines.has(item)) continue;
      for (let i = 0; i + 1 < item.pts.length; i++) {
        const p = item.pts[i]!;
        const q = item.pts[i + 1]!;
        const seen = new Set<number>();
        for (let gx = Math.floor(Math.min(p[0], q[0]) / cell); gx <= Math.floor(Math.max(p[0], q[0]) / cell); gx++) {
          for (let gy = Math.floor(Math.min(p[1], q[1]) / cell); gy <= Math.floor(Math.max(p[1], q[1]) / cell); gy++) {
            for (const si of buckets.get(key(gx, gy)) ?? []) {
              if (seen.has(si)) continue;
              seen.add(si);
              const s = segs[si]!;
              const hit = segmentIntersection(p[0], p[1], q[0], q[1], s[0], s[1], s[2], s[3]);
              if (!hit) continue;
              const at: Pt = [hit.x, hit.y];
              // The station's own crossings were laid above.
              if (station && onStationFootprint(station, at[0], at[1], 1, true)) continue;
              const branch = s[4] === 1;
              const rl = Math.hypot(s[2] - s[0], s[3] - s[1]);
              const sl = Math.hypot(q[0] - p[0], q[1] - p[1]);
              if (rl < 1e-9 || sl < 1e-9) continue;
              const dir: Pt = [(s[2] - s[0]) / rl, (s[3] - s[1]) / rl];
              const ux = (q[0] - p[0]) / sl;
              const uy = (q[1] - p[1]) / sl;
              const sin = Math.max(Math.sin(minCrossingAngleRad), Math.abs(ux * dir[1] - uy * dir[0]));
              const double = !branch && doubleAt(at);
              // The line's ground on the map: two tracks 3.4 m apart or one, and the service stripes
              // beside it (none along a freight branch).
              const half = ((double ? 3.05 : 1.35) + (branch ? 1 : 6)) / sin;
              addCrossing([at[0] - ux * half, at[1] - uy * half], [at[0] + ux * half, at[1] + uy * half], item, double, [{ at, dir }]);
            }
          }
        }
      }
    }
  }
  rawLines.push(...crossings);
  // A skyport's or teleportation circle's precinct is kept clear of streets (a landmark never stands
  // on one): every street is cut where it would come onto the precinct (its edge plus a footway,
  // landmarks.ts LANDMARK_STREET_MARGIN_M); a street ending there is the way in.
  for (const [hub, kind] of [
    [ctx.transitHubs.skyportHubMeters, 'skyport'],
    [ctx.transitHubs.teleportHubMeters, 'teleportation-circle'],
  ] as const) {
    if (!hub) continue;
    const r0 = transitPrecinctRadiusM(ctx, kind);
    if (r0 === null) continue;
    const kept: RawLine[] = [];
    for (const item of rawLines) {
      if (item.tier === 'rail-spur' || item.tier === 'subterranean') {
        kept.push(item);
        continue;
      }
      const r = r0 + item.widthM / 2 + LANDMARK_STREET_MARGIN_M + 0.25;
      const inside = (p: Pt): boolean => Math.hypot(p[0] - hub[0], p[1] - hub[1]) < r;
      let touches = false;
      for (let i = 0; i + 1 < item.pts.length && !touches; i++) {
        touches = distPointToSegmentSq(hub[0], hub[1], item.pts[i]![0], item.pts[i]![1], item.pts[i + 1]![0], item.pts[i + 1]![1]) < r * r;
      }
      if (!touches) {
        kept.push(item);
        continue;
      }
      // Split at the circle: each segment's parts outside it.
      let run: Pt[] = [];
      const flush = (): void => {
        if (run.length >= 2) kept.push({ ...item, pts: run });
        run = [];
      };
      for (let i = 0; i + 1 < item.pts.length; i++) {
        const a = item.pts[i]!;
        const b = item.pts[i + 1]!;
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const A = dx * dx + dy * dy;
        const B = 2 * ((a[0] - hub[0]) * dx + (a[1] - hub[1]) * dy);
        const C = (a[0] - hub[0]) ** 2 + (a[1] - hub[1]) ** 2 - r * r;
        const disc = B * B - 4 * A * C;
        if (A < 1e-12) continue;
        if (disc <= 0) {
          if (!inside(a)) {
            if (run.length === 0) run.push(a);
            run.push(b);
          }
          continue;
        }
        const t0 = (-B - Math.sqrt(disc)) / (2 * A);
        const t1 = (-B + Math.sqrt(disc)) / (2 * A);
        const at = (t: number): Pt => [a[0] + dx * t, a[1] + dy * t];
        if (t0 > 0 && t0 < 1) {
          if (run.length === 0) run.push(a);
          run.push(at(t0));
          flush();
        } else if (t0 >= 1) {
          if (run.length === 0) run.push(a);
          run.push(b);
          continue;
        } else if (t1 <= 0) {
          if (run.length === 0) run.push(a);
          run.push(b);
          continue;
        } else flush();
        if (t1 < 1) run.push(at(Math.max(0, t1)), b);
      }
      flush();
    }
    rawLines.length = 0;
    rawLines.push(...kept);
  }
  // Filter out tiny fragments & encode
  const minZoomOf = (tier: CityStreetTier, _freight: boolean): number =>
    tier === 'arterial' || tier === 'causeway' || tier === 'bridge' || tier === 'rail-spur'
      ? 7
      : 10;
  const streets: CityStreetSegment[] = [];
  let idSeq = 1;
  // A freight branch's river bridge (station-layout.ts, rule 9d of core rail-stations.ts): its deck,
  // the track's width and a parapet each side, first so it is drawn beneath the track it carries.
  for (const t of station?.tracks ?? []) {
    for (const span of t.bridges ?? []) {
      if (span.length < 2 || polylineLength(span) < 1) continue;
      streets.push({
        id: idSeq++,
        tier: 'rail-spur',
        coords: encodeMeterPolyline(span),
        widthMeters: STATION_TRACK_DRAW_WIDTH_M + 2 * RAIL_BRIDGE_PARAPET_M,
        minZoom: minZoomOf('rail-spur', true),
        freight: true,
        railBridge: true,
      });
    }
  }
  // Lines are encoded as they are laid: streets joining key landmarks are added after the first pass.
  let encodedRawCount = 0;
  const encodeNewRawLines = (): void => {
    while (encodedRawCount < rawLines.length) {
      const item = rawLines[encodedRawCount++]!;
      if (item.pts.length < 2) continue;
      // A crossing's rails are as long as the street is wide.
      if (polylineLength(item.pts) < (item.railCrossing === 'rails' ? 1 : 4)) continue;
      streets.push({
        id: idSeq++,
        tier: item.tier,
        coords: encodeMeterPolyline(item.pts),
        widthMeters: item.widthM,
        minZoom: minZoomOf(item.carries ?? item.tier, item.freight === true),
        ...(item.freight ? { freight: true } : {}),
        ...(item.railCrossing ? { railCrossing: item.railCrossing } : {}),
      });
    }
  };
  encodeNewRawLines();
  const TRANSIT_KINDS = new Set([
    'teleportation-circle',
    'skyport',
    'rail-station',
    'harbor',
    'naval-yard',
  ]);
  return { TRANSIT_KINDS, encodeNewRawLines, streets };
}

export type StreetNetworkEncodeNewRawLines = ReturnType<typeof streetNetworkEncodeNewRawLines>;
