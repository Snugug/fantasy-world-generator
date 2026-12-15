import type { River } from '@fantasy-maps/core';
import { getYStripFlatRing, type YStripFlatRing } from '../y-strip-ring.js';
import type { Point2D } from './group-rings-into-polygons.js';

interface MouthOpening {
  midLon: number;
  midLat: number;
  radiusM: number;
  mPerDegLon: number;
  minLon: number;
  maxLon: number;
  minLat: number;
  maxLat: number;
  /** 1 = ocean coastline, 2 = lake coastline */
  coastCategory: 1 | 2;
}

interface MouthPolyMask {
  indexed: YStripFlatRing;
  coastCategory: 1 | 2;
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
    const radiusM = Math.max(halfSpan * 1.06, isLake ? 18 : 36);
    const rLat = radiusM / mPerDegLat;
    const rLon = radiusM / mPerDegLon;
    openings.push({
      midLon,
      midLat,
      radiusM,
      mPerDegLon,
      minLon: midLon - rLon,
      maxLon: midLon + rLon,
      minLat: midLat - rLat,
      maxLat: midLat + rLat,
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
      const indexed = getYStripFlatRing(ring);
      if (indexed) polyMasks.push({ indexed, coastCategory: coastCat });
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

    const localOpenings = openings.filter(
      (o) =>
        o.coastCategory === coastGroup &&
        !(o.maxLon < minLon || o.minLon > maxLon || o.maxLat < minLat || o.minLat > maxLat),
    );
    const localPolys = polyMasks.filter(
      (pm) =>
        pm.coastCategory === coastGroup &&
        !(pm.indexed.maxX < minLon || pm.indexed.minX > maxLon || pm.indexed.maxY < minLat || pm.indexed.minY > maxLat),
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

      const sMinX = a[0] < b[0] ? a[0] : b[0];
      const sMaxX = a[0] > b[0] ? a[0] : b[0];
      const sMinY = a[1] < b[1] ? a[1] : b[1];
      const sMaxY = a[1] > b[1] ? a[1] : b[1];

      for (let oi = 0; oi < localOpenings.length; oi++) {
        const o = localOpenings[oi]!;
        if (sMaxX < o.minLon || sMinX > o.maxLon || sMaxY < o.minLat || sMinY > o.maxLat) continue;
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

      for (let pi = 0; pi < localPolys.length; pi++) {
        const idx = localPolys[pi]!.indexed;
        if (sMaxX < idx.minX || sMinX > idx.maxX || sMaxY < idx.minY || sMinY > idx.maxY) continue;
        idx.clipSegment(a[0], a[1], b[0], b[1], excluded);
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
