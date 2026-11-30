import { distPointToSegmentSq } from '../geom-helpers.js';
import {
  footprintOutlineSamples,
  onStationFootprint,
  onStationStreetBlock,
  segmentNearStation,
  STATION_BANK_CLEARANCE_M,
  type StationLayout,
} from '../station-layout.js';
import type { CitySiteContextRoadConflictAtLayoutAt } from './layout-at.js';
import type { SitingRoadSeg } from './road-conflict-at.js';

/**
 * Part of `citySiteContextRoadConflictAt`: `firstPlain`, `firstExchange`, `firstCore`, `outline`, `lastWet`, `sampleBoxes` and what goes with them.
 */
export function citySiteContextRoadConflictAtRoadConflictAt(layoutAtPart: CitySiteContextRoadConflictAtLayoutAt) {
  const {
    baseRadiusM, boxNearRiver, center, first, fullBoxDryLand, harborWaterfront, hub0, incomingRoads, isSea, layoutAt, localRiverRuns,
    plazaKeepR, railHubAngleRad, roadGateEntries, stationLayout,
  } = layoutAtPart;
  // The station proper as the first site lays it, less its exchange sidings and engine turntable,
  // and without an end moved out for them (each site lays its own where it has room, so they are
  // tested at each site, below).
  const firstPlain = layoutAt(hub0, true);
  const firstExchange = new Set(firstPlain.exchangeSegs);
  const firstCore = firstPlain.coreSegs.filter((sg) => !firstExchange.has(sg));
  const outline = footprintOutlineSamples(firstCore, 8);
  let lastWet = 0;
  // Each sample set's box: where it is dry land all round and clear of every river's box, it is dry.
  const sampleBoxes = new WeakMap<Float64Array, readonly [number, number, number, number]>();
  const boxOf = (pts: Float64Array): readonly [number, number, number, number] => {
    let b = sampleBoxes.get(pts);
    if (!b) {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (let i = 0; i < pts.length; i += 2) {
        const x = pts[i]!;
        const y = pts[i + 1]!;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
      b = [minX, minY, maxX, maxY] as const;
      sampleBoxes.set(pts, b);
    }
    return b;
  };
  const wetAt = (ox: number, oy: number, pts: Float64Array): boolean => {
    const n = pts.length >> 1;
    if (n === 0) return false;
    const [minX, minY, maxX, maxY] = boxOf(pts);
    const riverNear = boxNearRiver(minX + ox, minY + oy, maxX + ox, maxY + oy, STATION_BANK_CLEARANCE_M);
    if (fullBoxDryLand && !riverNear) return false;
    // The river segments that come within reach of the samples' box: only those are tested.
    const segs: number[] = [];
    if (riverNear) {
      for (const run of localRiverRuns) {
        const reach = run.halfWidthM + STATION_BANK_CLEARANCE_M;
        const rp = run.pts;
        for (let j = 0; j + 1 < rp.length; j++) {
          const a = rp[j]!;
          const b = rp[j + 1]!;
          if (Math.min(a[0], b[0]) > maxX + ox + reach || Math.max(a[0], b[0]) < minX + ox - reach) continue;
          if (Math.min(a[1], b[1]) > maxY + oy + reach || Math.max(a[1], b[1]) < minY + oy - reach) continue;
          segs.push(a[0], a[1], b[0], b[1], reach * reach);
        }
      }
    }
    const inNearRiver = (x: number, y: number): boolean => {
      for (let j = 0; j < segs.length; j += 5) if (distPointToSegmentSq(x, y, segs[j]!, segs[j + 1]!, segs[j + 2]!, segs[j + 3]!) <= segs[j + 4]!) return true;
      return false;
    };
    const k0 = lastWet < n ? lastWet : 0;
    for (let k = 0; k < n; k++) {
      const i = (k0 + k) % n;
      const x = pts[i * 2]! + ox;
      const y = pts[i * 2 + 1]! + oy;
      if ((segs.length > 0 && inNearRiver(x, y)) || isSea(x, y)) {
        lastWet = i;
        return true;
      }
    }
    return false;
  };
  const plazaHit = (lay: StationLayout, ox: number, oy: number): boolean =>
    onStationFootprint(lay, center.now[0] - ox, center.now[1] - oy, plazaKeepR);
  // The whole footprint on dry land and off the plaza (the first layout's core was just tested in place).
  // A freight branch's river bridge (plan rule 9d) stands over water.
  const notBridged = (lay: StationLayout): typeof lay.footprintSegs => {
    if (lay.bridgeSegs.length === 0) return lay.footprintSegs;
    const bridged = new Set(lay.bridgeSegs);
    return lay.footprintSegs.filter((sg) => !bridged.has(sg));
  };
  const fullyClear = (lay: StationLayout): boolean => {
    if (lay.building === null || plazaHit(lay, 0, 0)) return false;
    return !wetAt(0, 0, footprintOutlineSamples(notBridged(lay), 8));
  };
  const sitingRoadSegs: SitingRoadSeg[] = [];
  // Add a 10 m frontage/curvature clearance beyond the carriageway half-width so stations never
  // graze slightly curved city radials (e.g. adaptive Greco-Roman or organic avenues).
  const roadClearMarginM = 10;
  for (const g of roadGateEntries) {
    sitingRoadSegs.push({
      a: center.now,
      b: g.pos,
      pad: Math.max(g.widthM, 9) * 0.5 + 1.5 + roadClearMarginM,
      isTrail: g.surface === 'trail',
    });
  }
  if (harborWaterfront.now) {
    sitingRoadSegs.push({
      a: center.now,
      b: harborWaterfront.now.anchorPoint,
      pad: 6.5 + roadClearMarginM,
      isTrail: false,
    });
  }
  const outerRoadMaxR = Math.max(baseRadiusM.now * 1.45, 1600);
  for (const road of incomingRoads) {
    const pad = road.widthM * 0.5 + 1.5 + roadClearMarginM;
    const isTrail = road.surface === 'trail';
    for (let i = 0; i + 1 < road.pts.length; i++) {
      const a = road.pts[i]!;
      const b = road.pts[i + 1]!;
      if (Math.min(Math.hypot(a[0], a[1]), Math.hypot(b[0], b[1])) > outerRoadMaxR) continue;
      sitingRoadSegs.push({ a, b, pad, isTrail });
    }
  }
  const cosMinRoadCrossing = Math.cos(Math.PI / 6);
 // 30°, matching street-networks.ts
  const maxRoadSpanM = 58;
 // margin under street-networks.ts maxStationCrossingM (65 m)
  const roadConflictAt = (lay: StationLayout, ox: number, oy: number, includeTrails: boolean): boolean => {
    const bb = lay.bbox;
    const tt = lay.turntable;
    const ttR = tt ? tt.diameterM * 0.5 : 0;
    for (let si = 0; si < sitingRoadSegs.length; si++) {
      const seg = sitingRoadSegs[si]!;
      if (seg.isTrail && !includeTrails) continue;
      const pad = seg.pad;
      const ax = seg.a[0] - ox;
      const ay = seg.a[1] - oy;
      const bx = seg.b[0] - ox;
      const by = seg.b[1] - oy;
      if (!segmentNearStation(lay, ax, ay, bx, by, pad)) continue;
      const dx = bx - ax;
      const dy = by - ay;
      const len = Math.hypot(dx, dy);
      if (len < 1e-6) {
        if (onStationFootprint(lay, ax, ay, pad, true)) return true;
        continue;
      }
      // Clip [0, 1] to padded station bbox so long corridors only sample near the station
      let t0 = 0;
      let t1 = 1;
      let ok = true;
      const xMin = bb[0] - pad;
      const xMax = bb[2] + pad;
      const yMin = bb[1] - pad;
      const yMax = bb[3] + pad;
      for (const [p, q] of [
        [-dx, ax - xMin],
        [dx, xMax - ax],
        [-dy, ay - yMin],
        [dy, yMax - ay],
      ] as const) {
        if (Math.abs(p) < 1e-12) {
          if (q < 0) {
            ok = false;
            break;
          }
        } else {
          const r = q / p;
          if (p < 0) t0 = Math.max(t0, r);
          else t1 = Math.min(t1, r);
        }
      }
      if (!ok || t0 > t1) continue;
      const cosAng = Math.abs((dx * lay.u[0] + dy * lay.u[1]) / len);
      const isShallow = cosAng > cosMinRoadCrossing;
      const subLen = (t1 - t0) * len;
      const steps = Math.max(1, Math.ceil(subLen / 5));
      const stepM = subLen / steps;
      let inFootprintM = 0;
      for (let k = 0; k <= steps; k++) {
        const t = t0 + ((t1 - t0) * k) / steps;
        const x = ax + dx * t;
        const y = ay + dy * t;
        if (onStationStreetBlock(lay, x, y, pad)) return true;
        if (tt && Math.hypot(x - tt.center[0], y - tt.center[1]) < ttR + pad) return true;
        if (onStationFootprint(lay, x, y, pad, true)) {
          if (isShallow) return true;
          if (t <= 1e-4 || t >= 1 - 1e-4) return true;
          inFootprintM += stepM;
          if (inFootprintM > maxRoadSpanM) return true;
        } else {
          inFootprintM = 0;
        }
      }
    }
    return false;
  };
  const rux2 = Math.cos(railHubAngleRad.now);
  const ruy2 = Math.sin(railHubAngleRad.now);
  const offsets: Array<[number, number, number]> = [];
  for (const along of [0, 30, -30, 60, -60, 100, -100, 150, -150, 220, -220, 300, -300, 400, -400, 520, -520, 680, -680, 850, -850]) {
    for (const acrossM of [0, 20, -20, 45, -45, 80, -80, 130, -130]) {
      // Strongly prefer sliding along the arriving track over bending sideways across it
      offsets.push([along, acrossM, Math.hypot(along, acrossM * 2.2)]);
    }
  }
  offsets.sort((p, q) => p[2] - q[2]);
  stationLayout.now = null;
  // A clear site whose plan's goods depot fell back to a yard (no dry branch reaches the quays from
  // there) is kept only if no other clear site within a few more tries lays the depot: the plan asks
  // for the dock branch, so a site that can carry it is preferred over the nearer one.
  let bestTier0: StationLayout | null = null;
  let bestTier1: StationLayout | null = null;
  let bestTier2: StationLayout | null = null;
  let fallbackSite: StationLayout | null = null;
  let tries = 0;
  let depotTries = 0;
  let roadTries = 0;
  const maxRoadShiftM = Math.max(260, baseRadiusM.now * 0.65);
  const maxRoadTries = 4;
  const siteComplete = (lay: StationLayout): boolean =>
    lay.goodsFallback === null && lay.turntableFallback === null && lay.exchangeFallback === null;
  for (const [along, acrossM, dist] of offsets) {
    const ox = rux2 * along - ruy2 * acrossM;
    const oy = ruy2 * along + rux2 * acrossM;
    if (plazaHit(first, ox, oy) || wetAt(ox, oy, outline)) continue;
    if (bestTier1 || bestTier2) {
      if (dist > maxRoadShiftM || roadTries >= maxRoadTries) break;
      if (bestTier1) {
        if (roadConflictAt(first, ox, oy, true)) continue;
      } else if (roadConflictAt(first, ox, oy, false)) {
        continue;
      }
    }
    const lay = along === 0 && acrossM === 0 ? first : layoutAt([hub0[0] + ox, hub0[1] + oy]);
    if (fullyClear(lay)) {
      if (siteComplete(lay)) {
        const clearPaved = !roadConflictAt(lay, 0, 0, false);
        const clearAll = clearPaved && !roadConflictAt(lay, 0, 0, true);
        if (clearAll) {
          bestTier0 = lay;
          break;
        }
        if (clearPaved && !bestTier1) bestTier1 = lay;
        if (!bestTier2) bestTier2 = lay;
        roadTries++;
        continue;
      }
      if (bestTier1 || bestTier2) {
        if (++roadTries >= maxRoadTries) break;
        continue;
      }
      if (
        !fallbackSite ||
        (lay.turntableFallback === null && fallbackSite.turntableFallback !== null) ||
        (!roadConflictAt(lay, 0, 0, true) && roadConflictAt(fallbackSite, 0, 0, true) && lay.turntableFallback === fallbackSite.turntableFallback)
      ) {
        fallbackSite = lay;
      }
      const maxFallbackTries = fallbackSite?.turntableFallback !== null ? 16 : 6;
      if (++depotTries >= maxFallbackTries) break;
      continue;
    }
    if (bestTier1 || bestTier2) {
      if (++roadTries >= maxRoadTries) break;
    } else if (fallbackSite) {
      const maxFallbackTries = fallbackSite.turntableFallback !== null ? 16 : 6;
      if (++depotTries >= maxFallbackTries) break;
    } else if (++tries >= 6) {
      break;
    }
  }
  stationLayout.now = bestTier0 ?? bestTier1 ?? bestTier2 ?? fallbackSite;
  return { notBridged, offsets, plazaHit, rux2, ruy2, wetAt };
}

export type CitySiteContextRoadConflictAtRoadConflictAt = ReturnType<typeof citySiteContextRoadConflictAtRoadConflictAt>;
