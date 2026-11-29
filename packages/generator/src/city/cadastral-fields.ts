import { Delaunay } from 'd3-delaunay';
import type {
  AgrarianRegime,
  ArchitecturalStyle,
  Biome,
  CityGroundKind,
  Prng,
  TradeGood,
} from '@fantasy-maps/core';
import { distPointToSegmentSq, ensureWinding, type Pt } from './geom-helpers.js';

export interface PolyStats {
  area: number;
  cx: number;
  cy: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** Computes unsigned area, centroid, and bounding box of a simple polygon. */
export function polygonStats(poly: readonly Pt[]): PolyStats {
  const n = poly.length;
  if (n < 3) {
    return { area: 0, cx: 0, cy: 0, minX: 0, minY: 0, maxX: 0, maxY: 0 };
  }
  let doubleArea = 0;
  let cx = 0;
  let cy = 0;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < n; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % n]!;
    const cross = a[0] * b[1] - b[0] * a[1];
    doubleArea += cross;
    cx += (a[0] + b[0]) * cross;
    cy += (a[1] + b[1]) * cross;
    if (a[0] < minX) minX = a[0];
    if (a[1] < minY) minY = a[1];
    if (a[0] > maxX) maxX = a[0];
    if (a[1] > maxY) maxY = a[1];
  }
  const area = Math.abs(doubleArea) * 0.5;
  if (Math.abs(doubleArea) < 1e-6) {
    let sx = 0;
    let sy = 0;
    for (const p of poly) {
      sx += p[0];
      sy += p[1];
    }
    return { area: 0, cx: sx / n, cy: sy / n, minX, minY, maxX, maxY };
  }
  return {
    area,
    cx: cx / (3 * doubleArea),
    cy: cy / (3 * doubleArea),
    minX,
    minY,
    maxX,
    maxY,
  };
}

/** Exact Sutherland–Hodgman half-plane clip: keeps `(x - px) * nx + (y - py) * ny >= 0`. */
export function clipPolygonHalfPlane(
  poly: readonly Pt[],
  px: number,
  py: number,
  nx: number,
  ny: number,
): Pt[] {
  const n = poly.length;
  if (n < 3) return [];
  const out: Pt[] = [];
  let prev = poly[n - 1]!;
  let prevDist = (prev[0] - px) * nx + (prev[1] - py) * ny;
  for (let i = 0; i < n; i++) {
    const cur = poly[i]!;
    const curDist = (cur[0] - px) * nx + (cur[1] - py) * ny;
    const prevIn = prevDist >= 0;
    const curIn = curDist >= 0;
    if (prevIn !== curIn) {
      const denom = prevDist - curDist;
      const t = Math.abs(denom) > 1e-12 ? prevDist / denom : 0.5;
      out.push([prev[0] + (cur[0] - prev[0]) * t, prev[1] + (cur[1] - prev[1]) * t]);
    }
    if (curIn) out.push(cur);
    prev = cur;
    prevDist = curDist;
  }
  return out.length >= 3 ? out : [];
}

/** Insets a CCW convex polygon by `dist` meters cleanly without self-intersections. */
export function insetConvexPoly(poly: readonly Pt[], dist: number): Pt[] {
  if (poly.length < 3 || dist <= 0) return [...poly];
  let cur: Pt[] = ensureWinding([...poly], true);
  const n = cur.length;
  const edges: Array<[Pt, Pt]> = [];
  for (let i = 0; i < n; i++) {
    edges.push([cur[i]!, cur[(i + 1) % n]!]);
  }
  for (const [a, b] of edges) {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) continue;
    // Inward normal for CCW polygon is (-dy / len, dx / len)
    const nx = -dy / len;
    const ny = dx / len;
    cur = clipPolygonHalfPlane(cur, a[0] + nx * dist, a[1] + ny * dist, nx, ny);
    if (cur.length < 3) return [];
  }
  return cur;
}

/** Ray-cast point-in-polygon test. */
export function pointInPoly(x: number, y: number, poly: readonly Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i]![0];
    const yi = poly[i]![1];
    const xj = poly[j]![0];
    const yj = poly[j]![1];
    const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Clips a convex parcel polygon cleanly along a linear corridor (road, river, or rail segment)
 * whenever the polygon touches or crosses the corridor's clearance envelope, keeping the side
 * on which `(seedX, seedY)` resides.
 */
export function clipPolyAgainstCorridorSegment(
  poly: readonly Pt[],
  seedX: number,
  seedY: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  clearHalfW: number,
): Pt[] {
  if (poly.length < 3) return [];
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-4) return [...poly];
  const len = Math.sqrt(lenSq);

  // Fast AABB reject against segment + clearance
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of poly) {
    if (p[0] < minX) minX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] > maxY) maxY = p[1];
  }
  if (
    maxX < Math.min(ax, bx) - clearHalfW ||
    minX > Math.max(ax, bx) + clearHalfW ||
    maxY < Math.min(ay, by) - clearHalfW ||
    minY > Math.max(ay, by) + clearHalfW
  ) {
    return [...poly];
  }

  // Check if any vertex or the centroid is within clearHalfW of the finite segment, or if polygon straddles it
  const nx0 = -dy / len;
  const ny0 = dx / len;
  const seedSide = (seedX - ax) * nx0 + (seedY - ay) * ny0;
  // Require the polygon's projection along the segment to overlap [0, len]
  let tMin = Infinity;
  let tMax = -Infinity;
  let minSigned = Infinity;
  let maxSigned = -Infinity;
  let nearSeg = false;
  const clearSq = clearHalfW * clearHalfW;
  for (const p of poly) {
    const t = ((p[0] - ax) * dx + (p[1] - ay) * dy) / lenSq;
    if (t < tMin) tMin = t;
    if (t > tMax) tMax = t;
    const sd = (p[0] - ax) * nx0 + (p[1] - ay) * ny0;
    if (sd < minSigned) minSigned = sd;
    if (sd > maxSigned) maxSigned = sd;
    if (distPointToSegmentSq(p[0], p[1], ax, ay, bx, by) < clearSq) {
      nearSeg = true;
    }
  }
  if (tMax < -0.05 || tMin > 1.05) return [...poly];
  const straddles = minSigned < clearHalfW && maxSigned > -clearHalfW;
  if (!nearSeg && !straddles) return [...poly];

  const sign = seedSide >= 0 ? 1 : -1;
  const nx = nx0 * sign;
  const ny = ny0 * sign;
  return clipPolygonHalfPlane(poly, ax + nx * clearHalfW, ay + ny * clearHalfW, nx, ny);
}

/**
 * Slices an organic convex polygon into `count` parallel abutting strips/terraces oriented along
 * `angleRad`, separated by a narrow `gapM` balk/ditch/wall gap.
 */
export function sliceConvexPolyIntoStrips(
  poly: readonly Pt[],
  angleRad: number,
  count: number,
  gapM: number,
): Pt[][] {
  if (poly.length < 3 || count <= 1) return poly.length >= 3 ? [[...poly]] : [];
  const nx = -Math.sin(angleRad);
  const ny = Math.cos(angleRad);
  let uMin = Infinity;
  let uMax = -Infinity;
  for (const p of poly) {
    const u = p[0] * nx + p[1] * ny;
    if (u < uMin) uMin = u;
    if (u > uMax) uMax = u;
  }
  const span = uMax - uMin;
  if (span < count * (gapM + 10)) {
    const reduced = Math.max(1, Math.floor(span / (gapM + 12)));
    if (reduced <= 1) return [[...poly]];
    count = reduced;
  }

  const out: Pt[][] = [];
  const bandW = span / count;
  const halfGap = gapM * 0.5;
  for (let i = 0; i < count; i++) {
    const lo = uMin + i * bandW + (i > 0 ? halfGap : 0);
    const hi = uMin + (i + 1) * bandW - (i < count - 1 ? halfGap : 0);
    if (hi - lo < 6) continue;
    let strip = clipPolygonHalfPlane(poly, nx * lo, ny * lo, nx, ny);
    strip = clipPolygonHalfPlane(strip, nx * hi, ny * hi, -nx, -ny);
    if (strip.length >= 3 && polygonStats(strip).area >= 220) {
      out.push(strip);
    }
  }
  return out;
}

/**
 * Recursively bisects an organic convex polygon across its longest axis into interlocking
 * irregular sub-parcels (ideal for bunded rice paddies, market gardens, and subdivided closes).
 */
export function bisectConvexPoly(
  poly: readonly Pt[],
  depth: number,
  gapM: number,
  rng: Prng,
): Pt[][] {
  if (depth <= 0 || poly.length < 3) return poly.length >= 3 ? [[...poly]] : [];
  const stats = polygonStats(poly);
  if (stats.area < 1600) return [[...poly]];

  // Find axis with maximum span across 4 candidate angles
  let bestAngle = 0;
  let bestSpan = 0;
  let bestLo = 0;
  let bestHi = 0;
  for (let k = 0; k < 4; k++) {
    const ang = (k * Math.PI) / 4;
    const ux = Math.cos(ang);
    const uy = Math.sin(ang);
    let lo = Infinity;
    let hi = -Infinity;
    for (const p of poly) {
      const u = p[0] * ux + p[1] * uy;
      if (u < lo) lo = u;
      if (u > hi) hi = u;
    }
    if (hi - lo > bestSpan) {
      bestSpan = hi - lo;
      bestAngle = ang;
      bestLo = lo;
      bestHi = hi;
    }
  }
  if (bestSpan < gapM + 26) return [[...poly]];

  const ux = Math.cos(bestAngle);
  const uy = Math.sin(bestAngle);
  const splitFrac = rng.range(0.42, 0.58);
  const mid = bestLo + bestSpan * splitFrac;
  const halfGap = gapM * 0.5;

  const left = clipPolygonHalfPlane(poly, ux * (mid - halfGap), uy * (mid - halfGap), -ux, -uy);
  const right = clipPolygonHalfPlane(poly, ux * (mid + halfGap), uy * (mid + halfGap), ux, uy);
  const out: Pt[][] = [];
  if (left.length >= 3 && polygonStats(left).area >= 300) {
    out.push(...bisectConvexPoly(left, depth - 1, gapM, rng));
  }
  if (right.length >= 3 && polygonStats(right).area >= 300) {
    out.push(...bisectConvexPoly(right, depth - 1, gapM, rng));
  }
  return out.length > 0 ? out : [[...poly]];
}

export interface VoronoiParcelSeed {
  x: number;
  y: number;
  ringFrac: number; // 0 = inner edge, 1 = outer edge
  isGuard: boolean;
}

export interface OrganicVoronoiCell {
  seed: VoronoiParcelSeed;
  poly: Pt[];
}

/**
 * Generates an organic, contiguous Voronoi tessellation from parcel + guard seeds using
 * `d3-delaunay`. Only non-guard cells are returned, guaranteed convex and CCW.
 */
export function buildOrganicVoronoiCells(
  seeds: readonly VoronoiParcelSeed[],
  bounds: readonly [number, number, number, number],
): OrganicVoronoiCell[] {
  if (seeds.length < 4) return [];
  const coords = new Float64Array(seeds.length * 2);
  for (let i = 0; i < seeds.length; i++) {
    coords[i * 2] = seeds[i]!.x;
    coords[i * 2 + 1] = seeds[i]!.y;
  }
  const delaunay = new Delaunay(coords);
  const voronoi = delaunay.voronoi([bounds[0], bounds[1], bounds[2], bounds[3]]);
  const out: OrganicVoronoiCell[] = [];
  for (let i = 0; i < seeds.length; i++) {
    const seed = seeds[i]!;
    if (seed.isGuard) continue;
    const raw = voronoi.cellPolygon(i);
    if (!raw || raw.length < 4) continue;
    // cellPolygon closes the ring (last === first); strip duplicate closing point
    const pts: Pt[] = [];
    for (let k = 0; k < raw.length - 1; k++) {
      const p = raw[k]!;
      if (pts.length === 0 || Math.hypot(p[0] - pts[pts.length - 1]![0], p[1] - pts[pts.length - 1]![1]) > 0.5) {
        pts.push([p[0], p[1]]);
      }
    }
    if (pts.length >= 3) {
      out.push({ seed, poly: ensureWinding(pts, true) });
    }
  }
  return out;
}

export interface ParcelProduceInfo {
  label: string;
  good: TradeGood;
}

/**
 * Resolves a historically, climatically, and culturally grounded crop, orchard, livestock,
 * or garden produce label and primary `TradeGood` for an individual parcel.
 */
export function resolveParcelProduce(
  kind: CityGroundKind,
  regime: AgrarianRegime,
  style: ArchitecturalStyle,
  biome: Biome,
  tempC: number,
  precipMm: number,
  roll: number,
): ParcelProduceInfo {
  if (kind === 'orchard') {
    if (biome === 'desert') {
      return roll < 0.62
        ? { label: 'Date Palm Oasis', good: 'fruit' }
        : { label: 'Pomegranate & Fig Grove', good: 'fruit' };
    }
    if (biome === 'tropical-rainforest' || biome === 'tropical-seasonal-forest') {
      if (style === 'maya' || style === 'central-mexican') {
        return roll < 0.55
          ? { label: 'Cacao & Vanilla Grove', good: 'spices' }
          : { label: 'Avocado & Sapote Orchard', good: 'fruit' };
      }
      return roll < 0.45
        ? { label: 'Citrus & Mango Orchard', good: 'fruit' }
        : roll < 0.78
          ? { label: 'Pepper & Spice Shade-Grove', good: 'spices' }
          : { label: 'Banana & Betel Grove', good: 'fruit' };
    }
    if (style === 'east-asian' || style === 'south-asian' || style === 'xianxia-celestial') {
      if (roll < 0.38) return { label: 'Tea & Mist Terraces', good: 'spices' };
      if (roll < 0.72) return { label: 'Mulberry Silk-Grove', good: 'textiles' };
      return { label: 'Peach & Persimmon Orchard', good: 'fruit' };
    }
    if (biome === 'mediterranean-scrub' || style === 'greco-roman' || style === 'islamic-persianate') {
      if (roll < 0.42) return { label: 'Wine Vineyard', good: 'wine' };
      if (roll < 0.78) return { label: 'Terraced Olive Grove', good: 'fruit' };
      return { label: 'Fig & Almond Orchard', good: 'fruit' };
    }
    if (style === 'eastern-slavic' || style === 'norse-scandinavian') {
      if (roll < 0.45) return { label: 'Apple & Sour-Cherry Orchard', good: 'fruit' };
      if (roll < 0.75) return { label: 'Plum & Berry Grove', good: 'fruit' };
      return { label: 'Hop Yard & Trellis', good: 'spirits' };
    }
    if (tempC >= 11.5 && roll < 0.36) return { label: 'Hillside Wine Vineyard', good: 'wine' };
    if (roll < 0.68) return { label: 'Apple & Pear Cider Orchard', good: 'fruit' };
    if (roll < 0.86) return { label: 'Plum & Walnut Grove', good: 'fruit' };
    return { label: 'Hop Yard & Malt-Garden', good: 'spirits' };
  }

  if (kind === 'pasture') {
    if (biome === 'tundra') {
      return { label: 'Reindeer Lichen Range', good: 'livestock' };
    }
    if (biome === 'alpine' || style === 'andean') {
      return style === 'andean'
        ? { label: 'Alpaca & Llama Highland Pasture', good: 'wool' }
        : roll < 0.55
          ? { label: 'Mountain Sheep & Cheese Pasture', good: 'dairy' }
          : { label: 'Goat & Upland Grazing Meadow', good: 'wool' };
    }
    if (biome === 'savanna' || style === 'east-southern-african' || style === 'west-african') {
      return roll < 0.6
        ? { label: 'Cattle & Hide Grazing Range', good: 'livestock' }
        : { label: 'Dairy & Goat Kraal Meadow', good: 'dairy' };
    }
    if (biome === 'desert') {
      return { label: 'Camel & Goat Scrub-Pasture', good: 'livestock' };
    }
    if (style === 'nomadic' || biome === 'temperate-grassland') {
      if (roll < 0.36) return { label: 'Horse & Herd Steppe Paddock', good: 'livestock' };
      if (roll < 0.70) return { label: 'Sheep & Fleece Pasture', good: 'wool' };
      return { label: 'Beef & Dairy Cattle Meadow', good: 'dairy' };
    }
    if (roll < 0.42) return { label: 'Dairy Cattle & Cheese Meadow', good: 'dairy' };
    if (roll < 0.72) return { label: 'Sheep & Wool Pasture', good: 'wool' };
    if (roll < 0.88) return { label: 'Hay & Clover Water-Meadow', good: 'livestock' };
    return { label: 'Draft-Oxen & Horse Paddock', good: 'livestock' };
  }

  if (kind === 'garden') {
    if (biome === 'tropical-rainforest' || biome === 'tropical-seasonal-forest' || style === 'maya' || style === 'central-mexican') {
      return roll < 0.55
        ? { label: 'Chili, Tomato & Squash Plots', good: 'fruit' }
        : { label: 'Cacao-Nursery & Herb Beds', good: 'spices' };
    }
    if (style === 'east-asian' || style === 'southeast-asian') {
      return roll < 0.55
        ? { label: 'Cabbage, Radish & Ginger Beds', good: 'grain' }
        : { label: 'Lotus, Scallion & Herb Plots', good: 'spices' };
    }
    if (roll < 0.45) return { label: 'Kitchen & Root-Crop Gardens', good: 'grain' };
    if (roll < 0.75) return { label: 'Cabbage, Leek & Bean Plots', good: 'grain' };
    return { label: 'Medicinal & Dye-Herb Beds', good: 'spices' };
  }

  if (kind === 'paddy') {
    if (regime === 'chinampa-beds') {
      return roll < 0.58
        ? { label: 'Maize & Amaranth Chinampas', good: 'grain' }
        : { label: 'Squash, Bean & Flower Chinampas', good: 'fruit' };
    }
    if (roll < 0.62) return { label: 'Flooded Wet-Rice Paddies', good: 'grain' };
    if (roll < 0.85) return { label: 'Glutinous Rice & Duck Paddies', good: 'grain' };
    return { label: 'Taro & Water-Chestnut Basins', good: 'grain' };
  }

  if (kind === 'terrace') {
    if (style === 'andean') {
      return roll < 0.55
        ? { label: 'Potato & Quinoa Stone Terraces', good: 'grain' }
        : { label: 'Maize & Lupin Terraces', good: 'grain' };
    }
    if (style === 'east-asian' || style === 'southeast-asian' || style === 'south-asian') {
      return roll < 0.65
        ? { label: 'Hillside Rice & Millet Terraces', good: 'grain' }
        : { label: 'Tea & Buckwheat Terraces', good: 'spices' };
    }
    if (biome === 'mediterranean-scrub' || style === 'greco-roman') {
      return roll < 0.52
        ? { label: 'Durum Wheat & Barley Terraces', good: 'grain' }
        : { label: 'Terraced Vines & Lentil Plots', good: 'wine' };
    }
    return roll < 0.6
      ? { label: 'Oats & Rye Slope Terraces', good: 'grain' }
      : { label: 'Spelt & Hay Contour Terraces', good: 'grain' };
  }

  if (kind === 'quarry-pit') return { label: 'Stepped Stone Quarry Bench', good: 'stone' };
  if (kind === 'salt-pan') return { label: 'Evaporation Saltern Pans', good: 'salt' };
  if (kind === 'industrial-yard') return { label: 'Craft & Processing Yard', good: 'metalware' };

  // Arable fields ('field')
  if (regime === 'agroforestry-milpa') {
    if (style === 'west-african' || style === 'east-southern-african') {
      return roll < 0.55
        ? { label: 'Millet & Sorghum Clearings', good: 'grain' }
        : { label: 'Yam, Cowpea & Groundnut Plots', good: 'grain' };
    }
    if (style === 'polynesian') {
      return { label: 'Taro & Sweet-Potato Gardens', good: 'grain' };
    }
    return roll < 0.6
      ? { label: 'Maize, Beans & Squash Milpa', good: 'grain' }
      : { label: 'Cassava & Cotton Clearings', good: 'textiles' };
  }
  if (regime === 'irrigated-basin') {
    if (roll < 0.48) return { label: 'Irrigated Emmer Wheat Basins', good: 'grain' };
    if (roll < 0.78) return { label: 'Barley & Sesame Flood-Basins', good: 'grain' };
    return { label: 'Cotton & Flax Canal Fields', good: 'textiles' };
  }
  if (biome === 'mediterranean-scrub' || style === 'greco-roman') {
    if (roll < 0.48) return { label: 'Durum Wheat Fields', good: 'grain' };
    if (roll < 0.76) return { label: 'Barley & Lentil Plots', good: 'grain' };
    return { label: 'Fallow Ploughland & Stubble', good: 'grain' };
  }
  if (style === 'eastern-slavic' || style === 'norse-scandinavian' || tempC < 9.5) {
    if (roll < 0.34) return { label: 'Rye & Oats Furlong', good: 'grain' };
    if (roll < 0.58) return { label: 'Barley & Malt Strips', good: 'grain' };
    if (roll < 0.78) return { label: 'Flax & Hemp Linen Strips', good: 'textiles' };
    if (roll < 0.90) return { label: 'Buckwheat & Turnip Strips', good: 'grain' };
    return { label: 'Fallow Grazing & Stubble Strips', good: 'livestock' };
  }
  if (precipMm >= 1000 && roll > 0.75) {
    return { label: 'Flax & Hemp Closes', good: 'textiles' };
  }
  if (roll < 0.36) return { label: 'Winter Wheat Furlong', good: 'grain' };
  if (roll < 0.62) return { label: 'Spring Barley & Oats Strips', good: 'grain' };
  if (roll < 0.78) return { label: 'Pea, Bean & Vetch Strips', good: 'grain' };
  if (roll < 0.90) return { label: 'Flax & Woad Dye Strips', good: 'textiles' };
  return { label: 'Fallow Plough & Clover Strips', good: 'livestock' };
}
