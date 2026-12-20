// `Pt2`, `IndexedSettlementBox`, `SettlementBBoxIndex`, `buildSettlementBBoxIndex`, `IndexedRuralSiteBox`, `RuralSiteBBoxIndex` and what goes with them.
import { degToRad, radToDeg, type RuralSite, type Settlement, type WorldState } from '@fantasy-maps/core';
import { StaticBBoxIndex } from '../spatial-index/bbox-index.js';

export const CITY_POLYGON_SOURCES = ['city-ground', 'city-rail-ground', 'city-water', 'city-buildings'] as const;

export const CITY_LINE_SOURCES = ['city-streets', 'city-rail-tracks', 'city-walls', 'city-details', 'city-rail-details'] as const;

export const CITY_SYMBOL_SOURCES = ['city-micro-labels'] as const;

export const CLIP_MIN = -128;

export const CLIP_MAX = 4224;

/**
 * Tile-unit clip margin around `[0, 4096]` so an extruded polyline of physical half-extent
 * `maxHalfExtentMeters` (including lateral offsets or bridge shadows) keeps its square butt-cap
 * completely outside the scissored `[0, 4096]` tile interior at any diagonal angle.
 */
export function lineClipMargin(tileUnitsPerMeter: number, maxHalfExtentMeters: number): number {
  if (!Number.isFinite(tileUnitsPerMeter) || tileUnitsPerMeter <= 0 || maxHalfExtentMeters <= 0) {
    return 128;
  }
  return Math.min(2048, Math.max(128, Math.ceil(maxHalfExtentMeters * tileUnitsPerMeter * 1.35)));
}

export type Pt2 = [number, number];

export interface IndexedSettlementBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  settlement: Settlement;
}

export class SettlementBBoxIndex {
  private readonly tree = new StaticBBoxIndex<IndexedSettlementBox>();

  constructor(state: WorldState) {
    const radiusM = state.meta.planetRadiusMeters;
    const items: IndexedSettlementBox[] = state.settlements.map((s) => {
      let maxLonR = 0;
      let maxLatR = 0;
      for (const [lon, lat] of s.boundaryPolygon) {
        const dl = Math.abs(lon - s.lon);
        const dt = Math.abs(lat - s.lat);
        if (dl > maxLonR) maxLonR = dl;
        if (dt > maxLatR) maxLatR = dt;
      }
      const cosLat = Math.max(0.05, Math.cos(degToRad(s.lat)));
      const minPadLat = radToDeg(10_500 / radiusM);
      const minPadLon = radToDeg(10_500 / (radiusM * cosLat));
      const padLon = Math.max(maxLonR * 5.0, minPadLon);
      const padLat = Math.max(maxLatR * 5.0, minPadLat);
      return {
        minX: s.lon - padLon,
        minY: s.lat - padLat,
        maxX: s.lon + padLon,
        maxY: s.lat + padLat,
        settlement: s,
      };
    });
    this.tree.load(items);
  }

  searchBounds(minLon: number, minLat: number, maxLon: number, maxLat: number): Settlement[] {
    return this.tree
      .search({ minX: minLon, minY: minLat, maxX: maxLon, maxY: maxLat })
      .map((item) => item.settlement);
  }
}

export function buildSettlementBBoxIndex(state: WorldState): SettlementBBoxIndex {
  return new SettlementBBoxIndex(state);
}

export interface IndexedRuralSiteBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  site: RuralSite;
}

export class RuralSiteBBoxIndex {
  private readonly tree = new StaticBBoxIndex<IndexedRuralSiteBox>();

  constructor(state: WorldState) {
    const sites = state.ruralSites ?? [];
    if (sites.length === 0) return;
    const radiusM = state.meta.planetRadiusMeters;
    const items: IndexedRuralSiteBox[] = sites.map((site) => {
      const cosLat = Math.max(0.05, Math.cos(degToRad(site.lat)));
      const padM = Math.max(600, site.radiusMeters * 1.65);
      const padLat = radToDeg(padM / radiusM);
      const padLon = radToDeg(padM / (radiusM * cosLat));
      return {
        minX: site.lon - padLon,
        minY: site.lat - padLat,
        maxX: site.lon + padLon,
        maxY: site.lat + padLat,
        site,
      };
    });
    this.tree.load(items);
  }

  searchBounds(minLon: number, minLat: number, maxLon: number, maxLat: number): RuralSite[] {
    return this.tree
      .search({ minX: minLon, minY: minLat, maxX: maxLon, maxY: maxLat })
      .map((item) => item.site);
  }
}

export function buildRuralSiteBBoxIndex(state: WorldState): RuralSiteBBoxIndex {
  return new RuralSiteBBoxIndex(state);
}

function signedArea2D(pts: ReadonlyArray<Pt2>): number {
  let area = 0;
  for (let i = 0, n = pts.length, j = n - 1; i < n; j = i++) {
    area += (pts[j]![0] - pts[i]![0]) * (pts[i]![1] + pts[j]![1]);
  }
  return area * 0.5;
}

function ensureClosedWinding(ring: Pt2[], wantPositiveArea: boolean): Pt2[] | null {
  if (ring.length < 3) return null;
  const dedup: Pt2[] = [];
  for (const p of ring) {
    const prev = dedup[dedup.length - 1];
    if (!prev || Math.abs(p[0] - prev[0]) > 1e-3 || Math.abs(p[1] - prev[1]) > 1e-3) {
      dedup.push([p[0], p[1]]);
    }
  }
  if (
    dedup.length >= 2 &&
    Math.abs(dedup[0]![0] - dedup[dedup.length - 1]![0]) <= 1e-3 &&
    Math.abs(dedup[0]![1] - dedup[dedup.length - 1]![1]) <= 1e-3
  ) {
    dedup.pop();
  }
  if (dedup.length < 3) return null;
  const area = signedArea2D(dedup);
  if (Math.abs(area) < 0.25) return null;
  if ((area > 0) !== wantPositiveArea) {
    dedup.reverse();
  }
  dedup.push([dedup[0]![0], dedup[0]![1]]);
  return dedup;
}

/** One pass of Sutherland–Hodgman: the ring `poly` cut to the side of an edge that `inside` accepts. */
function clipRingAgainstEdge(
  poly: Pt2[],
  inside: (p: Pt2) => boolean,
  intersect: (a: Pt2, b: Pt2) => Pt2,
): Pt2[] {
  if (poly.length === 0) return [];
  const out: Pt2[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    const aIn = inside(a);
    const bIn = inside(b);
    if (aIn && bIn) {
      out.push(b);
    } else if (aIn && !bIn) {
      out.push(intersect(a, b));
    } else if (!aIn && bIn) {
      out.push(intersect(a, b), b);
    }
  }
  return out;
}

export function clipPolygonToRect(
  ring: ReadonlyArray<Pt2>,
  minX: number = CLIP_MIN,
  minY: number = CLIP_MIN,
  maxX: number = CLIP_MAX,
  maxY: number = CLIP_MAX,
  wantPositiveArea: boolean = true,
): Pt2[] | null {
  if (ring.length < 3) return null;
  let rMinX = Infinity;
  let rMinY = Infinity;
  let rMaxX = -Infinity;
  let rMaxY = -Infinity;
  for (const [x, y] of ring) {
    if (x < rMinX) rMinX = x;
    if (y < rMinY) rMinY = y;
    if (x > rMaxX) rMaxX = x;
    if (y > rMaxY) rMaxY = y;
  }
  if (rMaxX < minX || rMinX > maxX || rMaxY < minY || rMinY > maxY) return null;
  if (rMinX >= minX && rMaxX <= maxX && rMinY >= minY && rMaxY <= maxY) {
    return ensureClosedWinding(ring as Pt2[], wantPositiveArea);
  }

  let pts: Pt2[] = ring.map((p) => [p[0], p[1]]);
  pts = clipRingAgainstEdge(
    pts,
    (p) => p[0] >= minX,
    (a, b) => {
      const t = (minX - a[0]) / (b[0] - a[0] || 1e-9);
      return [minX, a[1] + t * (b[1] - a[1])];
    },
  );
  pts = clipRingAgainstEdge(
    pts,
    (p) => p[0] <= maxX,
    (a, b) => {
      const t = (maxX - a[0]) / (b[0] - a[0] || 1e-9);
      return [maxX, a[1] + t * (b[1] - a[1])];
    },
  );
  pts = clipRingAgainstEdge(
    pts,
    (p) => p[1] >= minY,
    (a, b) => {
      const t = (minY - a[1]) / (b[1] - a[1] || 1e-9);
      return [a[0] + t * (b[0] - a[0]), minY];
    },
  );
  pts = clipRingAgainstEdge(
    pts,
    (p) => p[1] <= maxY,
    (a, b) => {
      const t = (maxY - a[1]) / (b[1] - a[1] || 1e-9);
      return [a[0] + t * (b[0] - a[0]), maxY];
    },
  );

  return ensureClosedWinding(pts, wantPositiveArea);
}
