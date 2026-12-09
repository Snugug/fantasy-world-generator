import {
  computeRiverWidthMeters,
  type River,
  type Waterfall,
  type WorldState,
} from '@fantasy-maps/core';
import { flatCoordsToLine, type Point2D } from './group-rings-into-polygons.js';

/**
 * Emits tapered river centerline reaches (main stems + secondary channels) carrying physical
 * `widthStart`/`widthEnd` (meters), `blendStart`/`blendEnd` (`mouthBlend`), and packed `category`:
 * - 1: stroke-only ocean-draining (or confluence)
 * - 2: polygon-backed ocean-draining (fades out once `river-water` polygons take over)
 * - 3: stroke-only lake-draining
 * - 4: polygon-backed lake-draining
 */
export function buildRiverLineFeatures(state: WorldState): GeoJSON.Feature[] {
  const riverFeatures: GeoJSON.Feature[] = [];
  const planetRadiusM = state.meta.planetRadiusMeters;
  const mapWidthKm = state.meta.params.mapWidthKm ?? 3200;
  const mouthExtendLatDeg = (360 / planetRadiusM) * (180 / Math.PI);

  const emitPolyline = (
    featureId: number,
    riverId: number,
    name: string,
    coordsFlat: Float32Array,
    discharges: Float32Array,
    widths: Float32Array | undefined,
    blends: Float32Array | undefined,
    mouthWid: number,
    islandPolyBoxes: readonly [number, number, number, number][],
    reachStep: number,
    isSecondaryChannel: boolean,
  ) => {
    const rawPts = flatCoordsToLine(coordsFlat);
    if (rawPts.length < 2) return;
    const pts: Array<Point2D> = rawPts.map((p): Point2D => [p[0], p[1]]);
    const vCount = pts.length;

    const widthAt = (idx: number): number => {
      const k = Math.max(0, Math.min(vCount - 1, idx));
      const w = widths?.[k];
      if (w !== undefined && Number.isFinite(w) && w > 0) return w;
      return computeRiverWidthMeters(discharges[k] ?? 0.6, { mapWidthKm });
    };
    const blendAt = (idx: number): number => {
      const k = Math.max(0, Math.min(vCount - 1, idx));
      const b = blends?.[k];
      return b !== undefined && Number.isFinite(b) ? Math.max(0, Math.min(1, b)) : 0;
    };

    // Extrapolate ocean/lake mouths ~360 m downstream ONLY when `mouthWid >= 0` (never tributaries -1!).
    if (mouthWid >= 0) {
      const pPrev = pts[vCount - 2]!;
      const pLast = pts[vCount - 1]!;
      const cosLat = Math.max(0.15, Math.cos((pLast[1] * Math.PI) / 180));
      const dLonM = (pLast[0] - pPrev[0]) * cosLat;
      const dLatM = pLast[1] - pPrev[1];
      const segNorm = Math.hypot(dLonM, dLatM);
      if (segNorm > 1e-9) {
        pts[vCount - 1] = [
          pLast[0] + (dLonM / segNorm) * (mouthExtendLatDeg / cosLat),
          pLast[1] + (dLatM / segNorm) * mouthExtendLatDeg,
        ];
      }
    }

    const isLakeMouth = mouthWid >= 1;
    const packCategory = (polyBacked: boolean): number => {
      if (isLakeMouth) return polyBacked ? 4 : 3;
      return polyBacked ? 2 : 1;
    };

    const overlapsIslandPoly = (segPts: readonly Point2D[]): boolean => {
      if (islandPolyBoxes.length === 0) return false;
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const p of segPts) {
        if (p[0] < minX) minX = p[0];
        if (p[1] < minY) minY = p[1];
        if (p[0] > maxX) maxX = p[0];
        if (p[1] > maxY) maxY = p[1];
      }
      for (const [bx0, by0, bx1, by1] of islandPolyBoxes) {
        if (maxX >= bx0 && minX <= bx1 && maxY >= by0 && minY <= by1) return true;
      }
      return false;
    };

    if (vCount <= reachStep + 2) {
      const w0 = widthAt(0);
      const w1 = widthAt(vCount - 1);
      const b0 = blendAt(0);
      const b1 = blendAt(vCount - 1);
      const polyBacked = overlapsIslandPoly(pts);
      riverFeatures.push({
        type: 'Feature',
        id: featureId,
        properties: {
          riverId,
          category: packCategory(polyBacked),
          scalarA: w1,
          scalarB: w0,
          widthStart: w0,
          widthEnd: w1,
          blendStart: b0,
          blendEnd: b1,
          isTaperedRiver: 1,
          ...(isSecondaryChannel ? { isSecondaryChannel: 1 } : {}),
          name,
        },
        geometry: { type: 'LineString', coordinates: pts },
      });
      return;
    }

    // Split multi-reach rivers at straight segment midpoints so every bend stays seamlessly mitered.
    for (let startIdx = 0; startIdx < vCount - 1; startIdx += reachStep) {
      const endIdx = Math.min(vCount - 1, startIdx + reachStep);
      const isFirst = startIdx === 0;
      const isLast = endIdx === vCount - 1;
      const coords: Array<Point2D> = [];
      let w0: number;
      let w1: number;
      let b0: number;
      let b1: number;

      if (isFirst) {
        coords.push(pts[0]!);
        w0 = widthAt(0);
        b0 = blendAt(0);
      } else {
        const pPrev = pts[startIdx - 1]!;
        const pCur = pts[startIdx]!;
        coords.push([(pPrev[0] + pCur[0]) * 0.5, (pPrev[1] + pCur[1]) * 0.5]);
        w0 = (widthAt(startIdx - 1) + widthAt(startIdx)) * 0.5;
        b0 = (blendAt(startIdx - 1) + blendAt(startIdx)) * 0.5;
      }

      const midStart = isFirst ? 1 : startIdx;
      const midEnd = isLast ? endIdx : endIdx - 1;
      for (let k = midStart; k <= midEnd; k++) coords.push(pts[k]!);

      if (isLast) {
        w1 = widthAt(endIdx);
        b1 = blendAt(endIdx);
      } else {
        const pPrev = pts[endIdx - 1]!;
        const pCur = pts[endIdx]!;
        coords.push([(pPrev[0] + pCur[0]) * 0.5, (pPrev[1] + pCur[1]) * 0.5]);
        w1 = (widthAt(endIdx - 1) + widthAt(endIdx)) * 0.5;
        b1 = (blendAt(endIdx - 1) + blendAt(endIdx)) * 0.5;
      }

      if (coords.length < 2) continue;
      const polyBacked = overlapsIslandPoly(coords);
      riverFeatures.push({
        type: 'Feature',
        id: featureId,
        properties: {
          riverId,
          category: packCategory(polyBacked),
          scalarA: w1,
          scalarB: w0,
          widthStart: w0,
          widthEnd: w1,
          blendStart: b0,
          blendEnd: b1,
          isTaperedRiver: 1,
          ...(isSecondaryChannel ? { isSecondaryChannel: 1 } : {}),
          name,
        },
        geometry: { type: 'LineString', coordinates: coords },
      });
    }
  };

  for (const r of state.rivers) {
    const islandPolyBoxes: Array<[number, number, number, number]> = [];
    for (const poly of r.waterPolygons ?? []) {
      if (poly.islands.length === 0 || poly.outerRing.length < 6) continue;
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (let k = 0; k + 1 < poly.outerRing.length; k += 2) {
        const x = poly.outerRing[k]!;
        const y = poly.outerRing[k + 1]!;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
      islandPolyBoxes.push([minX, minY, maxX, maxY]);
    }
    emitPolyline(
      r.id,
      r.id,
      r.name,
      r.coordinates,
      r.dischargeAtVertex,
      r.widthMetersAtVertex,
      r.mouthBlendAtVertex,
      r.mouthWaterbodyId,
      islandPolyBoxes,
      4,
      false,
    );
    const channels = r.channels ?? [];
    for (let ci = 0; ci < channels.length; ci++) {
      const ch = channels[ci]!;
      emitPolyline(
        r.id * 1000 + ci + 1,
        r.id,
        r.name,
        ch.coordinates,
        ch.dischargeAtVertex,
        ch.widthMetersAtVertex,
        ch.mouthBlendAtVertex,
        ch.mouthWaterbodyId,
        islandPolyBoxes,
        2,
        true,
      );
    }
  }

  return riverFeatures;
}

/**
 * Builds cartographic waterfall cascade bars (2-3 parallel white-foam bars perpendicular to flow)
 * and point label features (`category = 63`) for SDF rendering.
 */
export function buildWaterfallFeatures(
  waterfalls: readonly Waterfall[] | undefined,
  planetRadiusM: number,
): { bars: GeoJSON.Feature[]; labels: GeoJSON.Feature[] } {
  const bars: GeoJSON.Feature[] = [];
  const labels: GeoJSON.Feature[] = [];
  if (!waterfalls || waterfalls.length === 0) return { bars, labels };

  const mPerDegLat = (planetRadiusM * Math.PI) / 180;
  let barId = 1;

  for (const wf of waterfalls) {
    const cosLat = Math.max(0.15, Math.cos((wf.lat * Math.PI) / 180));
    const mPerDegLon = mPerDegLat * cosLat;
    const fx = Math.cos(wf.bearingRad);
    const fy = Math.sin(wf.bearingRad);
    const nx = -fy;
    const ny = fx;

    const kindCode =
      wf.kind === 'cataract' ? 1 : wf.kind === 'plunge' ? 2 : wf.kind === 'cascade' ? 3 : 4;
    const barCount = kindCode <= 2 ? 3 : 2;
    // Half-length spans across the river width (clamped for clear regional readability).
    const halfSpanM = Math.max(180, Math.min(900, wf.widthMeters * 0.95));
    const spacingM = Math.max(95, Math.min(280, halfSpanM * 0.42));

    for (let bi = 0; bi < barCount; bi++) {
      const along = (bi - (barCount - 1) * 0.5) * spacingM;
      const cx = wf.lon + (fx * along) / mPerDegLon;
      const cy = wf.lat + (fy * along) / mPerDegLat;
      const dx = (nx * halfSpanM) / mPerDegLon;
      const dy = (ny * halfSpanM) / mPerDegLat;
      bars.push({
        type: 'Feature',
        id: barId++,
        properties: {
          category: kindCode,
          scalarA: wf.dropMeters,
          scalarB: wf.blocksNavigation ? 1 : 0,
          isWaterfall: 1,
          name: wf.name,
        },
        geometry: {
          type: 'LineString',
          coordinates: [
            [cx - dx, cy - dy],
            [cx + dx, cy + dy],
          ],
        },
      });
    }

    labels.push({
      type: 'Feature',
      id: wf.id,
      properties: {
        category: 63,
        name: wf.name,
        scalarA: wf.dropMeters,
        scalarB: wf.blocksNavigation ? 1 : 0,
        minZoom: wf.blocksNavigation ? 5.6 : 7.4,
      },
      geometry: {
        type: 'Point',
        coordinates: [wf.lon, wf.lat],
      },
    });
  }

  return { bars, labels };
}
