import type { River, Waterfall } from '@fantasy-maps/core';
import type { Point2D } from './group-rings-into-polygons.js';

interface WaterfallSliceResult {
  coords: Point2D[];
  widthStart: number;
  widthEnd: number;
  blendStart: number;
  blendEnd: number;
}

const CREST_UFLOW = 0.24;

function riverPointAt(coords: Float32Array, k: number): Point2D {
  return [coords[k * 2]!, coords[k * 2 + 1]!];
}

function riverWidthAt(river: River, wf: Waterfall, k: number, n: number): number {
  const w = river.widthMetersAtVertex?.[Math.max(0, Math.min(n - 1, k))];
  return w !== undefined && Number.isFinite(w) && w > 0 ? w : Math.max(4, wf.widthMeters);
}

function segmentDistanceMeters(a: Point2D, b: Point2D, mPerDegLat: number): number {
  const mLon = mPerDegLat * Math.max(0.15, Math.cos(((a[1] + b[1]) * 0.5 * Math.PI) / 180));
  return Math.hypot((b[0] - a[0]) * mLon, (b[1] - a[1]) * mPerDegLat);
}

function projectCrestOntoRiver(
  river: River,
  wf: Waterfall,
  n: number,
  mPerDegLat: number,
): { bestSeg: number; bestT: number; crestPt: Point2D; crestW: number } {
  const coords = river.coordinates;
  const searchLo = Math.max(0, Math.min(n - 2, wf.vertexIndex - 6));
  const searchHi = Math.max(searchLo, Math.min(n - 2, wf.vertexIndex + 6));
  const cosRef = Math.max(0.15, Math.cos((wf.lat * Math.PI) / 180));
  const mPerDegLonRef = mPerDegLat * cosRef;
  let bestSeg = Math.max(0, Math.min(n - 2, wf.vertexIndex - 1));
  let bestT = 0.5;
  let bestD2 = Infinity;
  for (let s = searchLo; s <= searchHi; s++) {
    const a = riverPointAt(coords, s);
    const b = riverPointAt(coords, s + 1);
    const ax = (a[0] - wf.lon) * mPerDegLonRef;
    const ay = (a[1] - wf.lat) * mPerDegLat;
    const vx = (b[0] - a[0]) * mPerDegLonRef;
    const vy = (b[1] - a[1]) * mPerDegLat;
    const lenSq = vx * vx + vy * vy;
    const t = lenSq > 1e-6 ? Math.max(0, Math.min(1, -(ax * vx + ay * vy) / lenSq)) : 0;
    const d2 = (ax + vx * t) ** 2 + (ay + vy * t) ** 2;
    if (d2 < bestD2) {
      bestD2 = d2;
      bestSeg = s;
      bestT = t;
    }
  }
  const sA = riverPointAt(coords, bestSeg);
  const sB = riverPointAt(coords, bestSeg + 1);
  const crestPt: Point2D = [sA[0] + (sB[0] - sA[0]) * bestT, sA[1] + (sB[1] - sA[1]) * bestT];
  const wA = riverWidthAt(river, wf, bestSeg, n);
  const crestW = wA + (riverWidthAt(river, wf, bestSeg + 1, n) - wA) * bestT;
  return { bestSeg, bestT, crestPt, crestW };
}

function walkRiverAlongDirection(
  river: River,
  wf: Waterfall,
  n: number,
  crestPt: Point2D,
  crestW: number,
  startIdx: number,
  step: -1 | 1,
  maxLenM: number,
  mPerDegLat: number,
): { pts: Point2D[]; actualLenM: number; endWidth: number } {
  const coords = river.coordinates;
  const pts: Point2D[] = [];
  let actualLenM = 0;
  let endWidth = crestW;
  let curPt = crestPt;
  let curW = crestW;
  let targetIdx = startIdx;
  while (targetIdx >= 0 && targetIdx < n && actualLenM < maxLenM) {
    const nxtPt = riverPointAt(coords, targetIdx);
    const nxtW = riverWidthAt(river, wf, targetIdx, n);
    const d = segmentDistanceMeters(curPt, nxtPt, mPerDegLat);
    if (d < 1e-3) {
      curPt = nxtPt;
      curW = nxtW;
      targetIdx += step;
      continue;
    }
    if (actualLenM + d >= maxLenM) {
      const t = (maxLenM - actualLenM) / d;
      pts.push([curPt[0] + (nxtPt[0] - curPt[0]) * t, curPt[1] + (nxtPt[1] - curPt[1]) * t]);
      endWidth = curW + (nxtW - curW) * t;
      actualLenM = maxLenM;
      break;
    }
    pts.push(nxtPt);
    endWidth = nxtW;
    actualLenM += d;
    curPt = nxtPt;
    curW = nxtW;
    targetIdx += step;
  }
  return { pts, actualLenM, endWidth };
}

/**
 * Extracts a curved sub-polyline strictly along a river's actual centerline anchored directly at
 * `[wf.lon, wf.lat]` (`p_crest`), spanning `[upLenM upstream .. downLenM downstream]` so that
 * `uFlow === 0.24` (`crest1`) lands at exact 0 m offset on `[wf.lon, wf.lat]` and widths match
 * `river.widthMetersAtVertex` with zero dry-bank inflation.
 */
function sliceRiverAlongWaterfall(
  river: River,
  wf: Waterfall,
  upLenM: number,
  downLenM: number,
  mPerDegLat: number,
): WaterfallSliceResult | null {
  const n = river.coordinates.length >> 1;
  if (n < 2) return null;

  const { bestSeg, crestPt, crestW } = projectCrestOntoRiver(river, wf, n, mPerDegLat);
  const up = walkRiverAlongDirection(river, wf, n, crestPt, crestW, bestSeg, -1, upLenM, mPerDegLat);
  up.pts.reverse();
  const down = walkRiverAlongDirection(river, wf, n, crestPt, crestW, bestSeg + 1, 1, downLenM, mPerDegLat);
  const out: Point2D[] = [...up.pts, crestPt, ...down.pts];

  if (out.length < 2 || up.actualLenM + down.actualLenM < 1) return null;

  // Parameterize blendStart..blendEnd so uFlow === CREST_UFLOW (0.24) lands EXACTLY at crestPt
  // even when truncated near a river source or mouth!
  const blendStart = Math.max(0, CREST_UFLOW * (1 - up.actualLenM / Math.max(upLenM, 1)));
  const blendEnd = Math.min(1, CREST_UFLOW + (1 - CREST_UFLOW) * (down.actualLenM / Math.max(downLenM, 1)));

  return {
    coords: out,
    widthStart: Math.max(4, up.endWidth),
    widthEnd: Math.max(4, down.endWidth),
    blendStart,
    blendEnd,
  };
}

function buildWaterfallBarGeometry(
  wf: Waterfall,
  rv: River | undefined,
  upLenM: number,
  downLenM: number,
  mPerDegLat: number,
): WaterfallSliceResult {
  const sliced = rv ? sliceRiverAlongWaterfall(rv, wf, upLenM, downLenM, mPerDegLat) : null;
  if (sliced) return sliced;
  const cosLat = Math.max(0.15, Math.cos((wf.lat * Math.PI) / 180));
  const mPerDegLon = mPerDegLat * cosLat;
  const fx = Math.cos(wf.bearingRad);
  const fy = Math.sin(wf.bearingRad);
  const width = Math.max(4, wf.widthMeters);
  return {
    coords: [
      [wf.lon - (fx * upLenM) / mPerDegLon, wf.lat - (fy * upLenM) / mPerDegLat],
      [wf.lon, wf.lat],
      [wf.lon + (fx * downLenM) / mPerDegLon, wf.lat + (fy * downLenM) / mPerDegLat],
    ],
    widthStart: width,
    widthEnd: width,
    blendStart: 0,
    blendEnd: 1,
  };
}

function waterfallTotalLengthMeters(wf: Waterfall, kindCode: number): number {
  if (kindCode === 1) return Math.max(240, Math.min(620, wf.dropMeters * 6.5 + wf.widthMeters * 2.4));
  if (kindCode === 2) return Math.max(180, Math.min(480, wf.dropMeters * 5.0 + wf.widthMeters * 1.8));
  if (kindCode === 3) return Math.max(220, Math.min(560, wf.dropMeters * 7.5 + wf.widthMeters * 2.0));
  return Math.max(260, Math.min(660, wf.dropMeters * 8.5 + wf.widthMeters * 2.6));
}

/**
 * Builds in-water waterfall whitewater cascade segments following each river's actual curved
 * centerline (using exact per-vertex `widthMetersAtVertex` and anchored on `[wf.lon, wf.lat]`)
 * plus point label features (`category = 63`).
 */
export function buildWaterfallFeatures(
  waterfalls: readonly Waterfall[] | undefined,
  rivers: readonly River[] | undefined,
  planetRadiusM: number,
): { bars: GeoJSON.Feature[]; labels: GeoJSON.Feature[] } {
  const bars: GeoJSON.Feature[] = [];
  const labels: GeoJSON.Feature[] = [];
  if (!waterfalls || waterfalls.length === 0) return { bars, labels };

  const mPerDegLat = (planetRadiusM * Math.PI) / 180;
  const riverById = new Map<number, River>();
  for (const r of rivers ?? []) riverById.set(r.id, r);
  let barId = 1;

  for (const wf of waterfalls) {
    const kindCode =
      wf.kind === 'cataract' ? 1 : wf.kind === 'plunge' ? 2 : wf.kind === 'cascade' ? 3 : 4;
    const totalLen = waterfallTotalLengthMeters(wf, kindCode);
    const geom = buildWaterfallBarGeometry(
      wf, riverById.get(wf.riverId), CREST_UFLOW * totalLen, (1 - CREST_UFLOW) * totalLen, mPerDegLat,
    );

    bars.push({
      type: 'Feature',
      id: barId++,
      properties: {
        category: kindCode,
        scalarA: geom.widthEnd,
        scalarB: geom.widthStart,
        widthStart: geom.widthStart,
        widthEnd: geom.widthEnd,
        blendStart: geom.blendStart,
        blendEnd: geom.blendEnd,
        isWaterfall: 1,
        isTaperedRiver: 1,
        name: wf.name,
      },
      geometry: { type: 'LineString', coordinates: geom.coords },
    });

    labels.push({
      type: 'Feature',
      id: wf.id,
      properties: {
        category: 63,
        name: wf.name,
        scalarA: wf.dropMeters,
        scalarB: wf.blocksNavigation ? 1 : 0,
        minZoom: wf.blocksNavigation ? 5.6 : 7.2,
      },
      geometry: { type: 'Point', coordinates: [wf.lon, wf.lat] },
    });
  }

  return { bars, labels };
}
