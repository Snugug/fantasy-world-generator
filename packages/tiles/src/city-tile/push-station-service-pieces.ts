// `keepSegmentsInRect`, `RailStations`, `railStationsByState`, `railStationsOf`, `openEndBandsCache`, `openLineEndBands` and what goes with them.
import type { VtLikeFeature } from '../polygon-buffer.js';
import { serviceStationCode } from '../service-stripes.js';
import { CLIP_MAX, CLIP_MIN, type Pt2 } from './clip-polygon-to-rect.js';
import type { IndexedMacroLineFeature } from './clip-polyline-outside-convex.js';
import {
  type CityRailServicePath,
  isTripServiceId,
  type RealizedSettlementGeometry,
  type Settlement,
  type WorldState,
} from '@fantasy-maps/core';

/**
 * A polyline with values per point (after x, y) kept where it touches a rectangle: the runs of whole
 * segments that cross it, never cut. A station path's band changes along it (its offset is not
 * linear in the values), so a cut would put a point in one tile that its neighbour does not have and
 * the two would draw it apart at their edge; whole segments are drawn alike by both tiles (the
 * renderer crops each tile to its own square).
 */
function keepSegmentsInRect(
  pts: ReadonlyArray<readonly number[]>,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): Array<{ pts: number[][]; startDist: number }> {
  const out: Array<{ pts: number[][]; startDist: number }> = [];
  let cur: number[][] = [];
  let curStartDist = 0;
  let cumDist = 0;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    const dx = b[0]! - a[0]!;
    const dy = b[1]! - a[1]!;
    const segLen = Math.hypot(dx, dy);
    let t0 = 0;
    let t1 = 1;
    let ok = true;
    for (const [pp, qq] of [
      [-dx, a[0]! - x0],
      [dx, x1 - a[0]!],
      [-dy, a[1]! - y0],
      [dy, y1 - a[1]!],
    ] as const) {
      if (Math.abs(pp) < 1e-12) {
        if (qq < 0) ok = false;
        continue;
      }
      const r = qq / pp;
      if (pp < 0) t0 = Math.max(t0, r);
      else t1 = Math.min(t1, r);
    }
    if (!ok || t0 > t1) {
      if (cur.length >= 2) out.push({ pts: cur, startDist: curStartDist });
      cur = [];
      cumDist += segLen;
      continue;
    }
    if (cur.length === 0) {
      curStartDist = cumDist;
      cur.push([...a]);
    }
    cur.push([...b]);
    cumDist += segLen;
  }
  if (cur.length >= 2) out.push({ pts: cur, startDist: curStartDist });
  return out;
}

/**
 * The stations each piece of rail is drawn for: a track piece's stretch (its feature id is the
 * route id) runs between its two stations, a service line (its id is the service id) calls at its
 * stations. A piece is bent to a station's rail hub when it is drawn for that station.
 *
 * Track shared by two stretches is drawn once (world-geojson.ts), so a stretch's drawn piece can
 * stop short of its station where its last segments are another stretch's; found by nearness alone
 * (within 260 m of the town) that piece was left unbent while the track it meets was bent to the
 * hub, and the track stopped in the open at street zoom (owner, 2026-11-25: the Ryasladogdal line
 * into Yanovgorskol).
 */
export interface RailStations {
  rails: Map<number, number[]>;
  services: Map<number, number[]>;
  /**
   * Each station's rail node (lon, lat): where its stretches of track end. A line runs through a
   * town where it runs straightest, so the node can lie a way off the town's centre.
   */
  nodes: Map<number, readonly [number, number]>;
}

const railStationsByState = new WeakMap<WorldState, RailStations>();

export function railStationsOf(state: WorldState): RailStations {
  let entry = railStationsByState.get(state);
  if (!entry) {
    const rails = new Map<number, number[]>();
    const nodes = new Map<number, readonly [number, number]>();
    for (const r of state.routes) {
      if (r.medium !== 'rail') continue;
      rails.set(r.id, [r.fromSettlementId, r.toSettlementId]);
      const c = r.coordinates;
      if (c.length < 4) continue;
      if (!nodes.has(r.fromSettlementId)) nodes.set(r.fromSettlementId, [c[0]!, c[1]!]);
      if (!nodes.has(r.toSettlementId)) nodes.set(r.toSettlementId, [c[c.length - 2]!, c[c.length - 1]!]);
    }
    const services = new Map<number, number[]>();
    // Every station a service's drawn line runs through: its calls, the stations an express passes,
    // and those of the short workings drawn as part of it.
    for (const sv of state.railServices ?? []) {
      const at = new Set(sv.stationIds);
      for (const p of [sv, ...(sv.shortWorkings ?? [])]) {
        for (const id of p.stationIds) at.add(id);
        for (const id of p.routeIds) for (const v of rails.get(id) ?? []) at.add(v);
      }
      services.set(sv.id, [...at]);
    }
    entry = { rails, services, nodes };
    railStationsByState.set(state, entry);
  }
  return entry;
}

/** Whether a lon/lat line comes within the distance whose square is `maxReachSq` (metres) of `node`. */
function lineComesWithin(
  coords: ReadonlyArray<readonly [number, number]>, node: readonly [number, number], mPerDegLon: number, mPerDegLat: number,
  maxReachSq: number,
): boolean {
  for (let i = 0; i < coords.length; i++) {
    const a = coords[i]!;
    const ax = (a[0] - node[0]) * mPerDegLon;
    const ay = (a[1] - node[1]) * mPerDegLat;
    if (ax * ax + ay * ay <= maxReachSq) return true;
    if (i + 1 < coords.length) {
      const b = coords[i + 1]!;
      const bx = (b[0] - node[0]) * mPerDegLon;
      const by = (b[1] - node[1]) * mPerDegLat;
      const dx = bx - ax;
      const dy = by - ay;
      const l2 = dx * dx + dy * dy;
      const t = l2 > 1e-6 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l2)) : 0;
      const cx = ax + dx * t;
      const cy = ay + dy * t;
      if (cx * cx + cy * cy <= maxReachSq) return true;
    }
  }
  return false;
}

/**
 * Each service's band on the open line at a station's throat ends: by `${serviceId}|${end}`, the
 * [band, lanes] of every open-line piece of it drawn along a stretch of track that comes in to the
 * station by that end (world-geojson.ts tags each piece with its stretch, `route`; the station layout
 * knows the end each stretch comes in by, CityTransitHubs.railServices.routeEnds), so a station path
 * meets the open line's band there. From the tags alone, never from the pieces a tile holds, so every
 * tile draws a path alike; worked out once per station.
 */
const openEndBandsCache = new WeakMap<ReadonlyArray<IndexedMacroLineFeature>, Map<number, Map<string, Array<[number, number]>>>>();

export function openLineEndBands(
  indexed: ReadonlyArray<IndexedMacroLineFeature>,
  state: WorldState,
  s: Settlement,
  hubs: NonNullable<RealizedSettlementGeometry['transitHubs']>,
): Map<string, Array<[number, number]>> {
  let bySettlement = openEndBandsCache.get(indexed);
  if (!bySettlement) openEndBandsCache.set(indexed, (bySettlement = new Map()));
  let out = bySettlement.get(s.id);
  if (out) return out;
  out = new Map();
  bySettlement.set(s.id, out);
  const routeEnds = hubs.railServices?.routeEnds;
  if (!routeEnds) return out;
  const services = new Set((hubs.railServices?.paths ?? []).map((p) => p.serviceId));
  const node = railStationsOf(state).nodes.get(s.id) ?? [s.lon, s.lat];
  const mPerDegLat = (state.meta.planetRadiusMeters * Math.PI) / 180;
  const mPerDegLon = mPerDegLat * Math.max(0.15, Math.cos((node[1] * Math.PI) / 180));
  const maxReachM = Math.max(hubs.railThroatEndsM?.a ?? 0, hubs.railThroatEndsM?.b ?? 0) + 1200;
  const maxReachLon = maxReachM / mPerDegLon;
  const maxReachLat = maxReachM / mPerDegLat;
  const maxReachSq = maxReachM * maxReachM;

  for (const f of indexed) {
    if (!services.has(f.id) || !(Number(f.tags.lanes ?? 0) > 0)) continue;
    const end = routeEnds[Number(f.tags.route ?? -1)];
    if (!end) continue;
    // Ignore divergent shared-route sub-pieces that start kilometers away and never touch this station's throat!
    if (
      f.maxLon < node[0] - maxReachLon ||
      f.minLon > node[0] + maxReachLon ||
      f.maxLat < node[1] - maxReachLat ||
      f.minLat > node[1] + maxReachLat
    ) {
      continue;
    }
    const touchesStation = lineComesWithin(f.coords, node, mPerDegLon, mPerDegLat, maxReachSq);
    if (!touchesStation) continue;
    const band: [number, number] = [Number(f.tags.band ?? 0), Number(f.tags.lanes ?? 1)];
    const key = `${f.id}|${end}`;
    const list = out.get(key);
    if (!list) out.set(key, [band]);
    else if (!list.some((x) => x[0] === band[0] && x[1] === band[1])) list.push(band);
  }
  return out;
}

/**
 * A station's train services along its own tracks (service-stripes.ts): each path in tile units, its
 * band [k, n] per point (its band on its track, blended at each throat end into the open line's band
 * there, `openLineEndBands`, or the station's running line's where the open line has none) carried
 * through the clip and coded per point, in the service's colour and look. Where a line runs into an
 * end on more than one open-line piece with different bands, the path is drawn to meet each. Nothing
 * here depends on the other pieces in the tile, so a path is drawn the same in every tile it crosses.
 */
export function pushStationServicePieces(
  city: { originX: number; originY: number; scale: number },
  paths: readonly CityRailServicePath[],
  openEnds: ReadonlyMap<string, Array<[number, number]>>,
  serviceTags: ReadonlyMap<number, Record<string, unknown>>,
  stationShown: boolean,
  out: VtLikeFeature[],
  clipMin: number = CLIP_MIN,
  clipMax: number = CLIP_MAX,
): void {
  // A station's trip train (generator station-layout.ts `tripServiceIdFor`: the train working its
  // goods branch between its exchange sidings and its depot) is no world service: it is drawn as a
  // goods line (a chain of wagons) in the palette colour (of ten, world-geojson.ts) least used by the
  // other trains drawn at the station, the first such where several tie, so it is told from them.
  const tagsOf = new Map<number, Record<string, unknown>>();
  const used = new Array<number>(10).fill(0);
  for (const path of paths) {
    const t = serviceTags.get(path.serviceId);
    if (t && !tagsOf.has(path.serviceId)) {
      tagsOf.set(path.serviceId, t);
      const c = Number(t.scalarA);
      if (Number.isInteger(c) && c >= 0 && c < used.length) used[c]!++;
    }
  }
  for (const path of paths) {
    if (tagsOf.has(path.serviceId) || !isTripServiceId(path.serviceId)) continue;
    let colour = 0;
    for (let c = 1; c < used.length; c++) if (used[c]! < used[colour]!) colour = c;
    used[colour]!++;
    tagsOf.set(path.serviceId, { category: 9, scalarA: colour, scalarB: 0, serviceId: path.serviceId, goods: 1, trip: 1 });
  }
  const byService = new Map<number, { runs: Array<Array<[number, number, number]>>; startDists: number[] }>();
  for (const path of paths) {
    if (!tagsOf.has(path.serviceId)) continue;
    // A path on the goods branch or depot is drawn from the zoom the branch is (with the rest of the
    // town's tracks); one on the station's own tracks once those are told apart (owner 2026-11-26).
    if (!stationShown && !path.freight) continue;
    let bucket = byService.get(path.serviceId);
    if (!bucket) byService.set(path.serviceId, (bucket = { runs: [], startDists: [] }));
    const at = (end: 'a' | 'b' | null, own: [number, number] | null): Array<[number, number]> =>
      end ? (openEnds.get(`${path.serviceId}|${end}`) ?? [own ?? path.trackBand]) : [path.trackBand];
    const [kT, nT] = path.trackBand;
    for (const [kF, nF] of at(path.from, path.endBands.from)) {
      for (const [kE, nE] of at(path.to, path.endBands.to)) {
        const pts = path.pts.map(([x, y], i) => {
          const q = path.endWeights[i] ?? 0;
          const w = Math.abs(q);
          const [k1, n1] = q < 0 ? [kF, nF] : [kE, nE];
          return [city.originX + x * city.scale, city.originY - y * city.scale, kT + (k1 - kT) * w, nT + (n1 - nT) * w];
        });
        for (const run of keepSegmentsInRect(pts, clipMin, clipMin, clipMax, clipMax)) {
          bucket.runs.push(
            run.pts.map((p): [number, number, number] => [p[0]!, p[1]!, serviceStationCode(p[2]!, p[3]!, path.freight === true)]),
          );
          bucket.startDists.push(run.startDist);
        }
      }
    }
  }
  for (const [sv, bucket] of byService) {
    if (bucket.runs.length === 0) continue;
    // Not an open-line piece: no copies (line-buffer.ts), its code per point.
    const { lanes: _lanes, band: _band, ...tags } = tagsOf.get(sv)!;
    void _lanes;
    void _band;
    out.push({
      id: sv,
      type: 2,
      tags: { ...tags, scalarB: 0, stationService: 1, runStartDists: bucket.startDists },
      geometry: bucket.runs as unknown as Pt2[][],
    });
  }
}
