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
  const coords = river.coordinates;
  const n = coords.length >> 1;
  if (n < 2) return null;
  const widths = river.widthMetersAtVertex;
  const ptAt = (k: number): Point2D => [coords[k * 2]!, coords[k * 2 + 1]!];
  const widthAt = (k: number): number => {
    const w = widths?.[Math.max(0, Math.min(n - 1, k))];
    return w !== undefined && Number.isFinite(w) && w > 0 ? w : Math.max(4, wf.widthMeters);
  };
  const segDist = (a: Point2D, b: Point2D): number => {
    const mLon = mPerDegLat * Math.max(0.15, Math.cos(((a[1] + b[1]) * 0.5 * Math.PI) / 180));
    return Math.hypot((b[0] - a[0]) * mLon, (b[1] - a[1]) * mPerDegLat);
  };

  // Project `[wf.lon, wf.lat]` onto the closest river segment near `wf.vertexIndex` (exact p_crest anchor).
  const searchLo = Math.max(0, Math.min(n - 2, wf.vertexIndex - 6));
  const searchHi = Math.max(searchLo, Math.min(n - 2, wf.vertexIndex + 6));
  const cosRef = Math.max(0.15, Math.cos((wf.lat * Math.PI) / 180));
  const mPerDegLonRef = mPerDegLat * cosRef;
  let bestSeg = Math.max(0, Math.min(n - 2, wf.vertexIndex - 1));
  let bestT = 0.5;
  let bestD2 = Infinity;
  for (let s = searchLo; s <= searchHi; s++) {
    const a = ptAt(s);
    const b = ptAt(s + 1);
    const ax = (a[0] - wf.lon) * mPerDegLonRef;
    const ay = (a[1] - wf.lat) * mPerDegLat;
    const vx = (b[0] - a[0]) * mPerDegLonRef;
    const vy = (b[1] - a[1]) * mPerDegLat;
    const lenSq = vx * vx + vy * vy;
    const t = lenSq > 1e-6 ? Math.max(0, Math.min(1, -(ax * vx + ay * vy) / lenSq)) : 0;
    const dx = ax + vx * t;
    const dy = ay + vy * t;
    const d2 = dx * dx + dy * dy;
    if (d2 < bestD2) {
      bestD2 = d2;
      bestSeg = s;
      bestT = t;
    }
  }

  const sA = ptAt(bestSeg);
  const sB = ptAt(bestSeg + 1);
  const crestPt: Point2D = [sA[0] + (sB[0] - sA[0]) * bestT, sA[1] + (sB[1] - sA[1]) * bestT];
  const crestW = widthAt(bestSeg) + (widthAt(bestSeg + 1) - widthAt(bestSeg)) * bestT;

  // Walk upstream from crestPt along `(bestSeg + 1) -> bestSeg -> ... -> 0`.
  const upPts: Point2D[] = [];
  let actualUpM = 0;
  let widthStart = crestW;
  {
    let curPt = crestPt;
    let curW = crestW;
    let targetIdx = bestSeg;
    while (targetIdx >= 0 && actualUpM < upLenM) {
      const nxtPt = ptAt(targetIdx);
      const nxtW = widthAt(targetIdx);
      const d = segDist(curPt, nxtPt);
      if (d < 1e-3) {
        curPt = nxtPt;
        curW = nxtW;
        targetIdx--;
        continue;
      }
      if (actualUpM + d >= upLenM) {
        const t = (upLenM - actualUpM) / d;
        upPts.push([curPt[0] + (nxtPt[0] - curPt[0]) * t, curPt[1] + (nxtPt[1] - curPt[1]) * t]);
        widthStart = curW + (nxtW - curW) * t;
        actualUpM = upLenM;
        break;
      }
      upPts.push(nxtPt);
      widthStart = nxtW;
      actualUpM += d;
      curPt = nxtPt;
      curW = nxtW;
      targetIdx--;
    }
  }
  upPts.reverse();

  // Walk downstream from crestPt along `bestSeg -> (bestSeg + 1) -> ... -> (n - 1)`.
  const out: Point2D[] = [...upPts, crestPt];
  let actualDownM = 0;
  let widthEnd = crestW;
  {
    let curPt = crestPt;
    let curW = crestW;
    let targetIdx = bestSeg + 1;
    while (targetIdx < n && actualDownM < downLenM) {
      const nxtPt = ptAt(targetIdx);
      const nxtW = widthAt(targetIdx);
      const d = segDist(curPt, nxtPt);
      if (d < 1e-3) {
        curPt = nxtPt;
        curW = nxtW;
        targetIdx++;
        continue;
      }
      if (actualDownM + d >= downLenM) {
        const t = (downLenM - actualDownM) / d;
        out.push([curPt[0] + (nxtPt[0] - curPt[0]) * t, curPt[1] + (nxtPt[1] - curPt[1]) * t]);
        widthEnd = curW + (nxtW - curW) * t;
        actualDownM = downLenM;
        break;
      }
      out.push(nxtPt);
      widthEnd = nxtW;
      actualDownM += d;
      curPt = nxtPt;
      curW = nxtW;
      targetIdx++;
    }
  }

  if (out.length < 2 || actualUpM + actualDownM < 1) return null;

  // Parameterize blendStart..blendEnd so uFlow === CREST_UFLOW (0.24) lands EXACTLY at crestPt
  // even when truncated near a river source or mouth!
  const blendStart = Math.max(0, CREST_UFLOW * (1 - actualUpM / Math.max(upLenM, 1)));
  const blendEnd = Math.min(1, CREST_UFLOW + (1 - CREST_UFLOW) * (actualDownM / Math.max(downLenM, 1)));

  return {
    coords: out,
    widthStart: Math.max(4, widthStart),
    widthEnd: Math.max(4, widthEnd),
    blendStart,
    blendEnd,
  };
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
    const totalLen =
      kindCode === 1
        ? Math.max(240, Math.min(620, wf.dropMeters * 6.5 + wf.widthMeters * 2.4))
        : kindCode === 2
          ? Math.max(180, Math.min(480, wf.dropMeters * 5.0 + wf.widthMeters * 1.8))
          : kindCode === 3
            ? Math.max(220, Math.min(560, wf.dropMeters * 7.5 + wf.widthMeters * 2.0))
            : Math.max(260, Math.min(660, wf.dropMeters * 8.5 + wf.widthMeters * 2.6));
    const upLenM = CREST_UFLOW * totalLen;
    const downLenM = (1 - CREST_UFLOW) * totalLen;

    const rv = riverById.get(wf.riverId);
    const sliced = rv ? sliceRiverAlongWaterfall(rv, wf, upLenM, downLenM, mPerDegLat) : null;

    let lineCoords: Point2D[];
    let widthStart: number;
    let widthEnd: number;
    let blendStart: number;
    let blendEnd: number;

    if (sliced) {
      lineCoords = sliced.coords;
      widthStart = sliced.widthStart;
      widthEnd = sliced.widthEnd;
      blendStart = sliced.blendStart;
      blendEnd = sliced.blendEnd;
    } else {
      const cosLat = Math.max(0.15, Math.cos((wf.lat * Math.PI) / 180));
      const mPerDegLon = mPerDegLat * cosLat;
      const fx = Math.cos(wf.bearingRad);
      const fy = Math.sin(wf.bearingRad);
      lineCoords = [
        [wf.lon - (fx * upLenM) / mPerDegLon, wf.lat - (fy * upLenM) / mPerDegLat],
        [wf.lon, wf.lat],
        [wf.lon + (fx * downLenM) / mPerDegLon, wf.lat + (fy * downLenM) / mPerDegLat],
      ];
      widthStart = Math.max(4, wf.widthMeters);
      widthEnd = widthStart;
      blendStart = 0;
      blendEnd = 1;
    }

    bars.push({
      type: 'Feature',
      id: barId++,
      properties: {
        category: kindCode,
        scalarA: widthEnd,
        scalarB: widthStart,
        widthStart,
        widthEnd,
        blendStart,
        blendEnd,
        isWaterfall: 1,
        isTaperedRiver: 1,
        name: wf.name,
      },
      geometry: {
        type: 'LineString',
        coordinates: lineCoords,
      },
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
      geometry: {
        type: 'Point',
        coordinates: [wf.lon, wf.lat],
      },
    });
  }

  return { bars, labels };
}
