import type { River, Waterfall } from '@fantasy-maps/core';
import type { Point2D } from './group-rings-into-polygons.js';

/**
 * Extracts a curved sub-polyline strictly along a river's actual centerline vertices spanning
 * `[upLenM upstream .. downLenM downstream]` around `centerIdx` so waterfall whitewater follows
 * river bends seamlessly instead of sticking out as a straight tangent bar.
 */
function sliceRiverAlongWaterfall(
  river: River,
  centerIdx: number,
  upLenM: number,
  downLenM: number,
  mPerDegLat: number,
): Point2D[] {
  const coords = river.coordinates;
  const n = coords.length >> 1;
  if (n < 2) return [];
  const ci = Math.max(0, Math.min(n - 1, centerIdx));
  const ptAt = (k: number): Point2D => [coords[k * 2]!, coords[k * 2 + 1]!];
  const segDist = (a: Point2D, b: Point2D): number => {
    const mLon = mPerDegLat * Math.max(0.15, Math.cos(((a[1] + b[1]) * 0.5 * Math.PI) / 180));
    return Math.hypot((b[0] - a[0]) * mLon, (b[1] - a[1]) * mPerDegLat);
  };

  const upPts: Point2D[] = [];
  let acc = 0;
  let k = ci;
  while (k > 0 && acc < upLenM) {
    const a = ptAt(k);
    const b = ptAt(k - 1);
    const d = segDist(a, b);
    if (d < 1e-3) {
      k--;
      continue;
    }
    if (acc + d >= upLenM) {
      const t = (upLenM - acc) / d;
      upPts.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      break;
    }
    upPts.push(b);
    acc += d;
    k--;
  }
  upPts.reverse();

  const out: Point2D[] = [...upPts, ptAt(ci)];
  acc = 0;
  k = ci;
  while (k + 1 < n && acc < downLenM) {
    const a = ptAt(k);
    const b = ptAt(k + 1);
    const d = segDist(a, b);
    if (d < 1e-3) {
      k++;
      continue;
    }
    if (acc + d >= downLenM) {
      const t = (downLenM - acc) / d;
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      break;
    }
    out.push(b);
    acc += d;
    k++;
  }
  return out;
}

/**
 * Builds in-water waterfall whitewater cascade segments following each river's actual curved
 * centerline (strictly inside the river's physical width) plus point label features (`category = 63`).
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
    const upLenM = Math.max(70, Math.min(200, wf.widthMeters * 0.95));
    const downLenM = Math.max(150, Math.min(440, wf.dropMeters * 7.5 + wf.widthMeters * 1.6));
    // Full bank-to-bank width (1.04x) so whitewater spans edge-to-edge without leaving two
    // parallel dark-blue margins framing a recessed sticker!
    const inWaterW = Math.max(12, wf.widthMeters * 1.04);

    const rv = riverById.get(wf.riverId);
    let lineCoords = rv ? sliceRiverAlongWaterfall(rv, wf.vertexIndex, upLenM, downLenM, mPerDegLat) : [];
    if (lineCoords.length < 2) {
      const cosLat = Math.max(0.15, Math.cos((wf.lat * Math.PI) / 180));
      const mPerDegLon = mPerDegLat * cosLat;
      const fx = Math.cos(wf.bearingRad);
      const fy = Math.sin(wf.bearingRad);
      lineCoords = [
        [wf.lon - (fx * upLenM) / mPerDegLon, wf.lat - (fy * upLenM) / mPerDegLat],
        [wf.lon, wf.lat],
        [wf.lon + (fx * downLenM) / mPerDegLon, wf.lat + (fy * downLenM) / mPerDegLat],
      ];
    }

    bars.push({
      type: 'Feature',
      id: barId++,
      properties: {
        category: kindCode,
        scalarA: inWaterW,
        scalarB: inWaterW,
        widthStart: inWaterW,
        widthEnd: inWaterW * 0.96,
        blendStart: 0,
        blendEnd: 1,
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
