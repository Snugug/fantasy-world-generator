import type { River } from '@fantasy-maps/core';
import type { Point2D } from './group-rings-into-polygons.js';

interface MouthOpening {
  midLon: number;
  midLat: number;
  radiusM: number;
  mPerDegLon: number;
  /** 1 = ocean coastline, 2 = lake coastline */
  coastCategory: 1 | 2;
}

interface MouthPolyMask {
  ring: Float32Array;
  minLon: number;
  minLat: number;
  maxLon: number;
  maxLat: number;
  coastCategory: 1 | 2;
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

/** Collects exact `[t0, t1]` intervals along segment `a -> b` that fall inside `ring`. */
function clipSegmentAgainstPoly(a: Point2D, b: Point2D, ring: Float32Array, out: Array<[number, number]>): void {
  const n = ring.length >> 1;
  if (n < 3) return;
  const rx = b[0] - a[0];
  const ry = b[1] - a[1];
  const hits: number[] = [0, 1];
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const cx = ring[j * 2]!;
    const cy = ring[j * 2 + 1]!;
    const sx = ring[i * 2]! - cx;
    const sy = ring[i * 2 + 1]! - cy;
    const denom = rx * sy - ry * sx;
    if (Math.abs(denom) < 1e-15) continue;
    const qpx = cx - a[0];
    const qpy = cy - a[1];
    const t = (qpx * sy - qpy * sx) / denom;
    const u = (qpx * ry - qpy * rx) / denom;
    if (t > 1e-6 && t < 1 - 1e-6 && u >= -1e-6 && u <= 1 + 1e-6) {
      hits.push(t);
    }
  }
  hits.sort((p, q) => p - q);
  for (let k = 0; k < hits.length - 1; k++) {
    const t0 = hits[k]!;
    const t1 = hits[k + 1]!;
    if (t1 - t0 < 1e-6) continue;
    const tm = (t0 + t1) * 0.5;
    if (pointInFlatRing(a[0] + rx * tm, a[1] + ry * tm, ring)) {
      out.push([t0, t1]);
    }
  }
}

/**
 * Clips ocean (`category === 1`) and lake (`category === 2`) coastline LineString features
 * analytically across every river/estuary/delta `mouthOpeningSpan` AND every ocean/lake-draining
 * `RiverWaterPolygon` so coastline strokes never slice through oblique estuaries or delta mouths.
 */
export function clipCoastlineMouths(
  coastlineFeatures: GeoJSON.Feature[],
  rivers: readonly River[],
  planetRadiusM: number,
): GeoJSON.Feature[] {
  const mPerDegLat = (planetRadiusM * Math.PI) / 180;
  const openings: MouthOpening[] = [];
  const polyMasks: MouthPolyMask[] = [];

  const addOpening = (span: [[number, number], [number, number]] | undefined, mouthWid: number) => {
    if (!span || mouthWid < 0) return;
    const [[lx, ly], [rx, ry]] = span;
    const midLon = (lx + rx) * 0.5;
    const midLat = (ly + ry) * 0.5;
    const mPerDegLon = mPerDegLat * Math.max(0.15, Math.cos((midLat * Math.PI) / 180));
    const halfSpan = Math.hypot((rx - lx) * mPerDegLon, (ry - ly) * mPerDegLat) * 0.5;
    const isLake = mouthWid >= 1;
    // Allow narrow lake mouths/outflows down to 1 m (never drop lake outlets!), while guarding against degenerate 0-span.
    if (halfSpan < (isLake ? 1 : 8)) return;
    openings.push({
      midLon,
      midLat,
      radiusM: Math.max(halfSpan * 1.06, isLake ? 18 : 36),
      mPerDegLon,
      coastCategory: isLake ? 2 : 1,
    });
  };

  for (const r of rivers) {
    addOpening(r.mouthOpeningSpan, r.mouthWaterbodyId);
    if (r.sourceLakeWaterbodyId !== undefined && r.sourceLakeWaterbodyId >= 1) {
      addOpening(r.sourceOpeningSpan, r.sourceLakeWaterbodyId);
    }
    for (const ch of r.channels ?? []) {
      addOpening(ch.mouthOpeningSpan, ch.mouthWaterbodyId);
    }
    // Include EVERY ocean/lake-blended RiverWaterPolygon (both downstream ocean/lake mouths AND
    // upstream lake-outlet collars!) so shoreline strokes open cleanly at every river entry/exit.
    for (const poly of r.waterPolygons ?? []) {
      const ring = poly.outerRing;
      if (ring.length < 6) continue;
      const coastCat: 1 | 2 = poly.mouthTarget === 0 ? 1 : 2;
      if (coastCat === 1) {
        let maxB = 0;
        for (let i = 0; i < poly.outerMouthBlend.length; i++) {
          if (poly.outerMouthBlend[i]! > maxB) maxB = poly.outerMouthBlend[i]!;
        }
        if (maxB < 0.25) continue;
      }
      let minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity;
      for (let i = 0; i + 1 < ring.length; i += 2) {
        const x = ring[i]!, y = ring[i + 1]!;
        if (x < minLon) minLon = x;
        if (y < minLat) minLat = y;
        if (x > maxLon) maxLon = x;
        if (y > maxLat) maxLat = y;
      }
      polyMasks.push({ ring, minLon, minLat, maxLon, maxLat, coastCategory: coastCat });
    }
  }

  if (openings.length === 0 && polyMasks.length === 0) return coastlineFeatures;

  const out: GeoJSON.Feature[] = [];
  let nextId = 1;

  for (const feat of coastlineFeatures) {
    if (feat.geometry.type !== 'LineString') {
      out.push(feat);
      continue;
    }
    const rawCat = Number((feat.properties as Record<string, unknown> | null)?.category ?? 1);
    // Clip both freshwater (category 2) and saltwater (category 3) lake shorelines against lake openings.
    const coastGroup: 1 | 2 = rawCat === 2 || rawCat === 3 ? 2 : 1;
    const coords = feat.geometry.coordinates as Point2D[];
    if (coords.length < 2) continue;

    let minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity;
    for (const p of coords) {
      if (p[0] < minLon) minLon = p[0];
      if (p[1] < minLat) minLat = p[1];
      if (p[0] > maxLon) maxLon = p[0];
      if (p[1] > maxLat) maxLat = p[1];
    }

    const localOpenings = openings.filter((o) => {
      if (o.coastCategory !== coastGroup) return false;
      const rLat = o.radiusM / mPerDegLat;
      const rLon = o.radiusM / o.mPerDegLon;
      return !(o.midLon + rLon < minLon || o.midLon - rLon > maxLon || o.midLat + rLat < minLat || o.midLat - rLat > maxLat);
    });
    const localPolys = polyMasks.filter(
      (pm) => pm.coastCategory === coastGroup && !(pm.maxLon < minLon || pm.minLon > maxLon || pm.maxLat < minLat || pm.minLat > maxLat),
    );
    if (localOpenings.length === 0 && localPolys.length === 0) {
      out.push({ ...feat, id: nextId++ });
      continue;
    }

    let run: Point2D[] = [];
    const flush = () => {
      if (run.length >= 2) {
        out.push({
          type: 'Feature',
          id: nextId++,
          properties: { ...(feat.properties ?? {}) },
          geometry: { type: 'LineString', coordinates: run },
        });
      }
      run = [];
    };

    const excluded: Array<[number, number]> = [];
    for (let i = 0; i < coords.length - 1; i++) {
      const a = coords[i]!;
      const b = coords[i + 1]!;
      excluded.length = 0;

      for (const o of localOpenings) {
        const ax = (a[0] - o.midLon) * o.mPerDegLon;
        const ay = (a[1] - o.midLat) * mPerDegLat;
        const dx = (b[0] - a[0]) * o.mPerDegLon;
        const dy = (b[1] - a[1]) * mPerDegLat;
        const r2 = o.radiusM * o.radiusM;
        const A = dx * dx + dy * dy;
        if (A < 1e-6) {
          if (ax * ax + ay * ay <= r2) excluded.push([0, 1]);
          continue;
        }
        const B = 2 * (ax * dx + ay * dy);
        const C = ax * ax + ay * ay - r2;
        const disc = B * B - 4 * A * C;
        if (disc <= 0) continue;
        const sq = Math.sqrt(disc);
        const t0 = Math.max(0, Math.min(1, (-B - sq) / (2 * A)));
        const t1 = Math.max(0, Math.min(1, (-B + sq) / (2 * A)));
        if (t1 - t0 > 1e-6) excluded.push([t0, t1]);
      }

      const sMinX = Math.min(a[0], b[0]);
      const sMaxX = Math.max(a[0], b[0]);
      const sMinY = Math.min(a[1], b[1]);
      const sMaxY = Math.max(a[1], b[1]);
      for (const pm of localPolys) {
        if (sMaxX < pm.minLon || sMinX > pm.maxLon || sMaxY < pm.minLat || sMinY > pm.maxLat) continue;
        clipSegmentAgainstPoly(a, b, pm.ring, excluded);
      }

      if (excluded.length === 0) {
        if (run.length === 0) run.push(a);
        run.push(b);
        continue;
      }

      excluded.sort((u, v) => u[0] - v[0]);
      let cursor = 0;
      for (const [e0, e1] of excluded) {
        if (e0 > cursor + 1e-6) {
          const p0: Point2D = [a[0] + (b[0] - a[0]) * cursor, a[1] + (b[1] - a[1]) * cursor];
          const p1: Point2D = [a[0] + (b[0] - a[0]) * e0, a[1] + (b[1] - a[1]) * e0];
          if (run.length === 0) run.push(p0);
          run.push(p1);
        }
        if (e1 > cursor) {
          flush();
          cursor = e1;
        }
      }
      if (cursor < 1 - 1e-6) {
        const p0: Point2D = [a[0] + (b[0] - a[0]) * cursor, a[1] + (b[1] - a[1]) * cursor];
        if (run.length === 0) run.push(p0);
        run.push(b);
      } else {
        flush();
      }
    }
    flush();
  }

  return out;
}
