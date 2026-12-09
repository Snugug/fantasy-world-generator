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

/**
 * Clips ocean (`category === 1`) and lake (`category === 2`) coastline LineString features
 * analytically across every wide river/estuary/delta `mouthOpeningSpan` so coastline strokes
 * stop razor-flush at estuary banks and never slice across open river mouths.
 */
export function clipCoastlineMouths(
  coastlineFeatures: GeoJSON.Feature[],
  rivers: readonly River[],
  planetRadiusM: number,
): GeoJSON.Feature[] {
  const mPerDegLat = (planetRadiusM * Math.PI) / 180;
  const openings: MouthOpening[] = [];

  const addOpening = (span: [[number, number], [number, number]] | undefined, mouthWid: number) => {
    if (!span || mouthWid < 0) return;
    const [[lx, ly], [rx, ry]] = span;
    const midLon = (lx + rx) * 0.5;
    const midLat = (ly + ry) * 0.5;
    const mPerDegLon = mPerDegLat * Math.max(0.15, Math.cos((midLat * Math.PI) / 180));
    const dx = (rx - lx) * mPerDegLon;
    const dy = (ry - ly) * mPerDegLat;
    const halfSpan = Math.hypot(dx, dy) * 0.5;
    if (halfSpan < 24) return;
    openings.push({
      midLon,
      midLat,
      radiusM: Math.max(halfSpan * 1.18, 45),
      mPerDegLon,
      coastCategory: mouthWid === 0 ? 1 : 2,
    });
  };

  for (const r of rivers) {
    addOpening(r.mouthOpeningSpan, r.mouthWaterbodyId);
    for (const ch of r.channels ?? []) {
      addOpening(ch.mouthOpeningSpan, ch.mouthWaterbodyId);
    }
  }

  if (openings.length === 0) return coastlineFeatures;

  const out: GeoJSON.Feature[] = [];
  let nextId = 1;

  for (const feat of coastlineFeatures) {
    if (feat.geometry.type !== 'LineString') {
      out.push(feat);
      continue;
    }
    const cat = Number((feat.properties as Record<string, unknown> | null)?.category ?? 1);
    const coords = feat.geometry.coordinates as Point2D[];
    if (coords.length < 2) continue;

    // Collect openings whose bounding box overlaps this coastline feature's bbox.
    let minLon = Infinity;
    let minLat = Infinity;
    let maxLon = -Infinity;
    let maxLat = -Infinity;
    for (let i = 0; i < coords.length; i++) {
      const p = coords[i]!;
      if (p[0] < minLon) minLon = p[0];
      if (p[1] < minLat) minLat = p[1];
      if (p[0] > maxLon) maxLon = p[0];
      if (p[1] > maxLat) maxLat = p[1];
    }
    const localOpenings: MouthOpening[] = [];
    for (let i = 0; i < openings.length; i++) {
      const o = openings[i]!;
      if (o.coastCategory !== cat) continue;
      const rLat = o.radiusM / mPerDegLat;
      const rLon = o.radiusM / o.mPerDegLon;
      if (
        o.midLon + rLon < minLon ||
        o.midLon - rLon > maxLon ||
        o.midLat + rLat < minLat ||
        o.midLat - rLat > maxLat
      ) {
        continue;
      }
      localOpenings.push(o);
    }
    if (localOpenings.length === 0) {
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

      for (let oi = 0; oi < localOpenings.length; oi++) {
        const o = localOpenings[oi]!;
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

      if (excluded.length === 0) {
        if (run.length === 0) run.push(a);
        run.push(b);
        continue;
      }

      excluded.sort((u, v) => u[0] - v[0]);
      let cursor = 0;
      for (let ei = 0; ei < excluded.length; ei++) {
        const [e0, e1] = excluded[ei]!;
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
