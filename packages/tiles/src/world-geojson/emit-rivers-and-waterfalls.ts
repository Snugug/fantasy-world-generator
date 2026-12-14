import {
  computeRiverWidthMeters,
  type WorldState,
} from '@fantasy-maps/core';
import { flatCoordsToLine, type Point2D } from './group-rings-into-polygons.js';

export { buildWaterfallFeatures } from './emit-waterfalls.js';

interface WaterPolyBox {
  ring: Float32Array;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function pointInFlatRing(x: number, y: number, ring: Float32Array): boolean {
  const n = ring.length >> 1;
  if (n < 3) return false;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = ring[i * 2]!;
    const yi = ring[i * 2 + 1]!;
    const xj = ring[j * 2]!;
    const yj = ring[j * 2 + 1]!;
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-18) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/**
 * Emits tapered river centerline reaches (main stems + secondary channels) carrying physical
 * `widthStart`/`widthEnd` (meters), `blendStart`/`blendEnd` (`mouthBlend`), and packed `category`:
 * - 1: stroke-only ocean-draining (or confluence)
 * - 2: polygon-backed ocean-draining (fades out once `river-water` polygons take over)
 * - 3: stroke-only freshwater-lake-draining
 * - 4: polygon-backed freshwater-lake-draining
 * - 5: stroke-only saltwater-lake-draining
 * - 6: polygon-backed saltwater-lake-draining
 */
export function buildRiverLineFeatures(state: WorldState): GeoJSON.Feature[] {
  const riverFeatures: GeoJSON.Feature[] = [];
  const mapWidthKm = state.meta.params.mapWidthKm ?? 3200;
  const saltLakeIds = new Set<number>();
  for (const w of state.waterbodies) {
    if (w.kind === 'saltwater-lake') saltLakeIds.add(w.id);
  }

  const emitPolyline = (
    featureId: number,
    riverId: number,
    name: string,
    coordsFlat: Float32Array,
    discharges: Float32Array,
    widths: Float32Array | undefined,
    blends: Float32Array | undefined,
    mouthWid: number,
    waterPolyBoxes: readonly WaterPolyBox[],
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

    const isSaltLakeMouth = mouthWid >= 1 && saltLakeIds.has(mouthWid);
    const isFreshLakeMouth = mouthWid >= 1 && !isSaltLakeMouth;
    const packCategory = (polyBacked: boolean): number => {
      if (isSaltLakeMouth) return polyBacked ? 6 : 5;
      if (isFreshLakeMouth) return polyBacked ? 4 : 3;
      return polyBacked ? 2 : 1;
    };

    const isReachPolyBacked = (segPts: readonly Point2D[]): boolean => {
      if (waterPolyBoxes.length === 0 || segPts.length < 2) return false;
      const midIdx = segPts.length >> 1;
      const a = segPts[midIdx - 1]!;
      const b = segPts[midIdx]!;
      const mx = (a[0] + b[0]) * 0.5;
      const my = (a[1] + b[1]) * 0.5;
      for (const box of waterPolyBoxes) {
        if (mx < box.minX || mx > box.maxX || my < box.minY || my > box.maxY) continue;
        if (pointInFlatRing(mx, my, box.ring)) return true;
      }
      return false;
    };

    if (vCount <= reachStep + 2) {
      const w0 = widthAt(0);
      const w1 = widthAt(vCount - 1);
      const b0 = blendAt(0);
      const b1 = blendAt(vCount - 1);
      const polyBacked = isReachPolyBacked(pts);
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
      const polyBacked = isReachPolyBacked(coords);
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
    // Include ALL RiverWaterPolygons (both island-free trunks/braids AND island-bearing polygons)
    // so `rivers` fades out everywhere `river-water` polygons provide exact bank geometry.
    const waterPolyBoxes: WaterPolyBox[] = [];
    for (const poly of r.waterPolygons ?? []) {
      if (poly.outerRing.length < 6) continue;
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
      waterPolyBoxes.push({ ring: poly.outerRing, minX, minY, maxX, maxY });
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
      waterPolyBoxes,
      4,
      false,
    );
    const channels = r.channels ?? [];
    for (let ci = 0; ci < channels.length; ci++) {
      const ch = channels[ci]!;
      // Braid threads belonging to a river with unified braidplain waterPolygons are purely
      // covered by the polygon layer — never emit standalone un-backed hairline strokes outside it.
      if (ch.kind === 'braid' && waterPolyBoxes.length > 0) continue;
      emitPolyline(
        r.id * 1000 + ci + 1,
        r.id,
        r.name,
        ch.coordinates,
        ch.dischargeAtVertex,
        ch.widthMetersAtVertex,
        ch.mouthBlendAtVertex,
        ch.mouthWaterbodyId,
        waterPolyBoxes,
        2,
        true,
      );
    }
  }

  return riverFeatures;
}
