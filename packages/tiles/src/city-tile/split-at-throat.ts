// `StationThroat`, `stationTracksApartZoom`, `throatSideOf`, `mapOntoStationAxis`, `insideThroat`, `subdivideAboutStation` and what goes with them.
import type { Pt2 } from './clip-polygon-to-rect.js';
import type { MacroTransitSource } from './clip-polyline-outside-convex.js';
import { type CityRailServicePath, degToRad, type RealizedSettlementGeometry } from '@fantasy-maps/core';

/**
 * How the line drawn for a station runs into it (owner, 2026-11-25: realistic stations and their
 * lines). The station's tracks lie along its axis and gather into the running line(s) at its throat
 * ends, `a` metres out along the axis and `b` metres back (a terminus has one of them 0). Bent to the
 * station's hub, the line keeps its own heading there; this then swings it onto the axis, so it
 * reaches each throat end heading along the axis and runs on from there as the station's running
 * line. Junctions sit just outside the throat (reports/Railway station layout and freight.md): lines
 * from one end of the station join on the axis a short straight (`lead`) beyond it and part along a
 * gentle curve (`bend`).
 *
 * The swing is a function of position alone (as the bend to the hub is), so track drawn in pieces
 * (shared track is drawn once, world-geojson.ts) stays joined: about the hub, a point `r` out at
 * angle `phi` from the axis towards the throat end on its side is turned to `phi * (1 - g(r))`, with
 * `g` 1 out to the throat end plus the lead and falling to 0 over the bend on a cosine (C1). A
 * through station sends the half of the plane ahead along the axis to `a` and the half behind to
 * `b`; a terminus sends everything to its one throat end.
 */
export interface StationThroat {
  /**
   * The bend that brings the line to the hub: a cosine bell about the station's rail node (cx, cy)
   * moving it by (sx, sy) onto the hub, within bellR (all tile units). About the node rather than the
   * town centre, so the line reaches the hub wherever in the town it runs.
   */
  cx: number;
  cy: number;
  sx: number;
  sy: number;
  bellR: number;
  /** Hub in tile units. */
  hx: number;
  hy: number;
  /** Axis (towards the `a` end) in tile space, y down. */
  ux: number;
  uy: number;
  /** Throat ends, lead and bend in tile units. */
  la: number;
  lb: number;
  lead: number;
  bend: number;
  /** Beyond this distance from the hub nothing moves. */
  reach: number;
  /**
   * Between the throat ends: 'cut' leaves the line out (the station's own tracks are told apart at
   * every zoom this tile is drawn at), 'fade' draws it as a separate piece the renderer fades out as
   * the station's tracks fade in (STATION_THROUGH_SCALAR_B), 'keep' draws it whole.
   */
  between: 'cut' | 'fade' | 'keep';
}

/**
 * Station tracks lie this far apart, centre to centre (core VICTORIAN_RAIL_PARAMS.trackSpacingM).
 * Mirrored in renderer city-shaders.ts and default-shaders.ts.
 */
export const STATION_TRACK_SPACING_M = 3.4;

/** Narrowest a station track is drawn on screen, px (renderer city-shaders.ts lineKind 7). */
export const STATION_TRACK_MIN_PX = 1;

/**
 * The station's own tracks replace the running line through it as soon as the town approaches
 * street view (3.4 m reaches 0.125 px, z ~11 at 40°N on an Earth-sized world), with no zoom
 * fade-in: the station's tracks and platforms are already solid as you zoom in like a real map.
 */
export const STATION_TRACKS_APART_PX = 0.125;

/** No fade band: crisp handoff at STATION_TRACKS_APART_PX. */
export const STATION_TRACKS_FADE_FROM = 1;

/** scalarB of a running-line piece between a station's throat ends, faded out by the renderer. */
export const STATION_THROUGH_SCALAR_B = -1;

/** City line kind of a platform's edge (renderer city-shaders.ts; not one of core's CITY_LINE_KIND). */
export const PLATFORM_EDGE_LINE_KIND = 24;

/**
 * City line kind of a freight branch or goods depot track (renderer city-shaders.ts): drawn as a
 * station track at every city zoom, never faded (no overworld line runs there in its place).
 */
export const FREIGHT_TRACK_LINE_KIND = 25;

/**
 * City line kind of a railway bridge's deck (core CityStreetSegment.railBridge: a freight branch's
 * river crossing), drawn beneath the track it carries (renderer city-shaders.ts): a stone deck with
 * dark parapets, at every city zoom like the branch.
 */
export const RAIL_BRIDGE_DECK_LINE_KIND = 35;

/**
 * City line kinds of a street's crossing of a railway (core CityStreetSegment.railCrossing), drawn in
 * city-details above the rail layers (renderer city-shaders.ts): a road bridge's deck with parapets
 * and the shadow it casts on the tracks beneath, one kind per street tier carried (arterial or
 * causeway, secondary, alley, canopy walk); a level crossing's road surface, the same; and the
 * rails laid through a level crossing.
 */
export const RAIL_BRIDGE_LINE_KIND = { arterial: 26, secondary: 27, alley: 28, 'canopy-walk': 29 } as const;

export const LEVEL_CROSSING_LINE_KIND = { arterial: 30, secondary: 31, alley: 32, 'canopy-walk': 33 } as const;

export const CROSSING_RAILS_LINE_KIND = 34;

/** City line kind of a dead-end railway buffer stop crossbar (renderer city-line-fragment-glsl.ts). */
export const BUFFER_STOP_LINE_KIND = 40;
/** Diverging/crossing track segment overlapping a base track: ballast + steel rails only (no conflicting sleepers). */
export const SWITCH_RAILS_LINE_KIND = 41;
/** Unified perpendicular switch timber (bearer) spanning across overlapping tracks in Pass 5. */
export const SWITCH_TIMBER_LINE_KIND = 42;
/** Check rail (guard rail) opposite a rail-crossing frog in Pass 6. */
export const CHECK_RAIL_LINE_KIND = 43;

/** A bridge's line is this much wider than its deck: the shadow it casts beside it. */
export const RAIL_BRIDGE_SHADOW_SCALE = 1.25;

/** Width of a platform's edge (its coping stones), metres. */
export const PLATFORM_EDGE_WIDTH_M = 0.6;

/**
 * The (fractional, 512 px tile) zoom at which a station's tracks are told apart at latitude `latDeg`:
 * where STATION_TRACK_SPACING_M on screen reaches STATION_TRACKS_APART_PX (z ~16 at 40°N on an
 * Earth-sized world), the same pixel geometry the renderer fades on.
 */
export function stationTracksApartZoom(latDeg: number, planetRadiusM: number): number {
  const cosLat = Math.max(0.15, Math.cos(degToRad(latDeg)));
  const pxPerMetreNeeded = STATION_TRACKS_APART_PX / STATION_TRACK_SPACING_M;
  return Math.log2((pxPerMetreNeeded * 2 * Math.PI * planetRadiusM * cosLat) / 512);
}

/** Straight running line beyond a throat end before lines part (metres). */
export const THROAT_LEAD_M = 60;

/** Physical switch heel beyond each throat end where the track leaves strictly tangent to the station axis (metres). */
export const THROAT_SWITCH_HEEL_M = 10;

/** Shortest curve over which a line swings from the station axis to its own heading (metres). */
export const THROAT_BEND_MIN_M = 320;

/** Which throat end a point is drawn to: +1 the `a` end, -1 the `b` end. */
function throatSideOf(st: StationThroat, dx: number, dy: number, forcedSide: 1 | -1 | 0 = 0): 1 | -1 {
  if (forcedSide === 1 && st.la > 0) return 1;
  if (forcedSide === -1 && st.lb > 0) return -1;
  if (st.la > 0 && st.lb > 0) return dx * st.ux + dy * st.uy >= 0 ? 1 : -1;
  return st.la > 0 ? 1 : -1;
}

/** Throat radius (`la` or `lb`) for the side `(dx, dy)` belongs to. */
export function throatEndRadius(st: StationThroat, dx: number, dy: number, forcedSide: 1 | -1 | 0 = 0): number {
  return throatSideOf(st, dx, dy, forcedSide) > 0 ? st.la : st.lb;
}

export function mapOntoStationAxis(st: StationThroat, x: number, y: number, forcedSide: 1 | -1 | 0 = 0): Pt2 {
  const dx = x - st.hx;
  const dy = y - st.hy;
  const r = Math.hypot(dx, dy);
  if (r >= st.reach || r === 0) return [x, y];
  const side = throatSideOf(st, dx, dy, forcedSide);
  const ex = st.ux * side;
  const ey = st.uy * side;
  const inner = (side > 0 ? st.la : st.lb) + st.lead;
  if (r <= inner) return [st.hx + ex * r, st.hy + ey * r];
  if (r >= inner + st.bend) return [x, y];
  const g = 0.5 * (1 + Math.cos((Math.PI * (r - inner)) / st.bend));
  const phi = Math.atan2(ex * dy - ey * dx, ex * dx + ey * dy) * (1 - g);
  const c = Math.cos(phi);
  const s = Math.sin(phi);
  return [st.hx + r * (c * ex - s * ey), st.hy + r * (c * ey + s * ex)];
}

/** Between the throat ends: where the station's own tracks are drawn. */
function insideThroat(st: StationThroat, p: Pt2, forcedSide: 1 | -1 | 0 = 0): boolean {
  const dx = p[0] - st.hx;
  const dy = p[1] - st.hy;
  const len = throatEndRadius(st, dx, dy, forcedSide);
  return dx * dx + dy * dy < len * len;
}

/**
 * Subdivides a run finely about the station (so its swing stays smooth) with a point exactly where
 * it crosses each throat end's and lead's circle (so it meets the throat ends and reaches them along
 * the axis).
 */
export function subdivideAboutStation(pts: ReadonlyArray<Pt2>, st: StationThroat, step: number): Pt2[] {
  const heel = Math.min(st.lead * 0.25, (st.lead / THROAT_LEAD_M) * THROAT_SWITCH_HEEL_M);
  const radii = [
    st.la,
    st.la > 0 ? st.la + heel : 0,
    st.la + st.lead,
    st.lb,
    st.lb > 0 ? st.lb + heel : 0,
    st.lb + st.lead,
  ].filter((r, i, all) => r > 0 && all.indexOf(r) === i);
  const out: Pt2[] = [[pts[0]![0], pts[0]![1]]];
  const ts: number[] = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const l2 = dx * dx + dy * dy;
    const ax = a[0] - st.hx;
    const ay = a[1] - st.hy;
    const u = l2 > 1e-12 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l2)) : 0;
    if (l2 <= 1e-12 || Math.hypot(ax + u * dx, ay + u * dy) >= st.reach) {
      out.push([b[0], b[1]]);
      continue;
    }
    ts.length = 0;
    const n = Math.max(1, Math.min(400, Math.ceil(Math.sqrt(l2) / step)));
    for (let k = 1; k < n; k++) ts.push(k / n);
    const B = 2 * (ax * dx + ay * dy);
    const C0 = ax * ax + ay * ay;
    for (const r of radii) {
      const disc = B * B - 4 * l2 * (C0 - r * r);
      if (disc <= 0) continue;
      const sq = Math.sqrt(disc);
      for (const t of [(-B - sq) / (2 * l2), (-B + sq) / (2 * l2)]) if (t > 1e-9 && t < 1 - 1e-9) ts.push(t);
    }
    ts.sort((x, y) => x - y);
    for (const t of ts) out.push([a[0] + dx * t, a[1] + dy * t]);
    out.push([b[0], b[1]]);
  }
  return out;
}

/**
 * A run split at the station's throat edge: the parts outside it and (when `inside` is given) the
 * parts between the throat ends, each ending exactly at the edge, so the two join end to end.
 */
export function splitAtThroat(
  pts: ReadonlyArray<Pt2>,
  st: StationThroat,
  outside: Pt2[][],
  inside: Pt2[][] | null,
  forcedSide: 1 | -1 | 0 = 0,
): void {
  let cur: Pt2[] = [];
  const push = (p: Pt2): void => {
    const prev = cur[cur.length - 1];
    if (!prev || Math.abs(p[0] - prev[0]) + Math.abs(p[1] - prev[1]) > 1e-6) cur.push(p);
  };
  let prevIn = insideThroat(st, pts[0]!, forcedSide);
  const flush = (): void => {
    const into = prevIn ? inside : outside;
    if (into && cur.length >= 2) into.push(cur);
    cur = [];
  };
  if (!prevIn || inside) push(pts[0]!);
  for (let i = 1; i < pts.length; i++) {
    const q = pts[i]!;
    const qIn = insideThroat(st, q, forcedSide);
    if (qIn !== prevIn) {
      // The edge, bisected; the end of the bracket outside the throat.
      let lo: Pt2 = pts[i - 1]!;
      let hi: Pt2 = q;
      for (let k = 0; k < 40; k++) {
        const mid: Pt2 = [(lo[0] + hi[0]) * 0.5, (lo[1] + hi[1]) * 0.5];
        if (insideThroat(st, mid, forcedSide) === prevIn) lo = mid;
        else hi = mid;
      }
      const edge = prevIn ? hi : lo;
      push(edge);
      flush();
      prevIn = qIn;
      if (!qIn || inside) {
        push(edge);
        push(q);
      }
    } else if (!qIn || inside) {
      push(q);
    }
    prevIn = qIn;
  }
  flush();
}

/** The zoom from which a town's station tracks are drawn (its rail-spur streets), or Infinity. */
const stationTracksZoomByGeom = new WeakMap<RealizedSettlementGeometry, number>();

function stationTracksMinZoom(geom: RealizedSettlementGeometry): number {
  let z = stationTracksZoomByGeom.get(geom);
  if (z === undefined) {
    z = Infinity;
    for (const st of geom.streets) if (st.tier === 'rail-spur' && !st.freight && st.minZoom < z) z = st.minZoom;
    stationTracksZoomByGeom.set(geom, z);
  }
  return z;
}

/**
 * What becomes of a line between a station's throat ends in a tile at zoom `z` (tiles are drawn from
 * their own zoom to the next). Train services are always drawn through: they are the trains calling
 * there. Only the bare running track gives way to the station's own tracks: left out where those are
 * told apart at every zoom the tile is drawn at, a piece of its own (faded out by the renderer as
 * they fade in) where they may be, and whole below that, so the line never has a gap.
 */
export function throatBetween(
  source: MacroTransitSource,
  z: number,
  geom: RealizedSettlementGeometry,
  latDeg: number,
  radiusM: number,
): StationThroat['between'] {
  // Train services give way to their stripes along the station's own tracks where it has them.
  const drawnOnTracks = source === 'rails' || (source === 'rail-services' && stationServicePaths(geom) !== null);
  if (!drawnOnTracks || z + 1 <= stationTracksMinZoom(geom)) return 'keep';
  const apart = stationTracksApartZoom(latDeg, radiusM);
  if (z >= apart && z >= stationTracksMinZoom(geom)) return 'cut';
  return 'keep';
}

/**
 * A station's train services along its own tracks (core CityTransitHubs.railServices), where they
 * were laid to the throat ends the line is drawn to; null otherwise (then its services are drawn
 * through on the axis, never cut).
 */
export function stationServicePaths(geom: RealizedSettlementGeometry): CityRailServicePath[] | null {
  const hubs = geom.transitHubs;
  const rs = hubs?.railServices;
  if (!rs || rs.paths.length === 0) return null;
  const ends = hubs.railThroatEndsM ?? { a: 0, b: 0 };
  if (Math.abs(rs.throatEndsM.a - ends.a) > 1e-6 || Math.abs(rs.throatEndsM.b - ends.b) > 1e-6) return null;
  return rs.paths;
}
