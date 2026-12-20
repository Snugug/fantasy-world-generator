/**
 * Per-layer Mercator feature index and tile slicer.
 *
 * Projects a GeoJSON `FeatureCollection` once into normalized Mercator `[0, 1]`
 * space, packs feature bounding boxes in `StaticBBoxIndex`, and slices tile
 * `(z, x, y)` into `[0, 4096]` tile-unit features with a configurable clip
 * buffer and optional arc-length `clipStart` / `clipEnd` line metrics.
 */
import { lonLatToMercatorNormalized } from '@fantasy-maps/core';
import type { VtLikeFeature } from '../polygon-buffer.js';
import { type BBox, StaticBBoxIndex } from '../spatial-index/bbox-index.js';
import { clipLineToTile, clipRingToTile, type ProjectedLine, projectMercatorPath, type TilePt } from './tile-clip-geom.js';

const TILE_EXTENT = 4096;

export interface TileIndexOptions {
  /** Tile-unit clip margin around `[0, 4096]` (default `128`). */
  buffer?: number;
  /** Screen-space simplification tolerance in tile units (default `0.25`). */
  tolerance?: number;
  /** Attach per-run normalized `[clipStart, clipEnd]` fractions to clipped line features. */
  lineMetrics?: boolean;
}

export interface SlicedTile {
  features: VtLikeFeature[];
}

interface IndexedFeatureBase extends BBox {
  order: number;
  id?: number | string;
  tags: Record<string, unknown> | null;
}

interface IndexedPointFeature extends IndexedFeatureBase {
  kind: 1;
  points: Float64Array;
}

interface IndexedLineFeature extends IndexedFeatureBase {
  kind: 2;
  lines: ProjectedLine[];
}

interface IndexedPolygonPart {
  outer: ProjectedLine;
  holes: ProjectedLine[];
}

interface IndexedPolygonFeature extends IndexedFeatureBase {
  kind: 3;
  parts: IndexedPolygonPart[];
}

type IndexedTileFeature = IndexedPointFeature | IndexedLineFeature | IndexedPolygonFeature;

function buildPointItem(
  order: number,
  id: number | string | undefined,
  tags: Record<string, unknown> | null,
  positions: ReadonlyArray<GeoJSON.Position>,
): IndexedPointFeature | null {
  if (positions.length === 0) return null;
  const points = new Float64Array(positions.length * 2);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < positions.length; i++) {
    const [nx, ny] = lonLatToMercatorNormalized(positions[i]![0]!, positions[i]![1]!);
    points[i * 2] = nx;
    points[i * 2 + 1] = ny;
    if (nx < minX) minX = nx;
    if (ny < minY) minY = ny;
    if (nx > maxX) maxX = nx;
    if (ny > maxY) maxY = ny;
  }
  return { kind: 1, order, id, tags, points, minX, minY, maxX, maxY };
}

function buildLineItem(
  order: number,
  id: number | string | undefined,
  tags: Record<string, unknown> | null,
  rawLines: ReadonlyArray<ReadonlyArray<GeoJSON.Position>>,
  withMetrics: boolean,
): IndexedLineFeature | null {
  const lines: ProjectedLine[] = [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < rawLines.length; i++) {
    const projected = projectMercatorPath(rawLines[i]!, false, withMetrics);
    if (!projected) continue;
    lines.push(projected);
    if (projected.minX < minX) minX = projected.minX;
    if (projected.minY < minY) minY = projected.minY;
    if (projected.maxX > maxX) maxX = projected.maxX;
    if (projected.maxY > maxY) maxY = projected.maxY;
  }
  if (lines.length === 0) return null;
  return { kind: 2, order, id, tags, lines, minX, minY, maxX, maxY };
}

function buildPolygonItem(
  order: number,
  id: number | string | undefined,
  tags: Record<string, unknown> | null,
  rawPolys: ReadonlyArray<ReadonlyArray<ReadonlyArray<GeoJSON.Position>>>,
): IndexedPolygonFeature | null {
  const parts: IndexedPolygonPart[] = [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let p = 0; p < rawPolys.length; p++) {
    const rings = rawPolys[p]!;
    if (rings.length === 0) continue;
    const outer = projectMercatorPath(rings[0]!, true, false);
    if (!outer) continue;
    const holes: ProjectedLine[] = [];
    for (let h = 1; h < rings.length; h++) {
      const hole = projectMercatorPath(rings[h]!, true, false);
      if (hole) holes.push(hole);
    }
    parts.push({ outer, holes });
    if (outer.minX < minX) minX = outer.minX;
    if (outer.minY < minY) minY = outer.minY;
    if (outer.maxX > maxX) maxX = outer.maxX;
    if (outer.maxY > maxY) maxY = outer.maxY;
  }
  if (parts.length === 0) return null;
  return { kind: 3, order, id, tags, parts, minX, minY, maxX, maxY };
}

function indexGeoJsonFeature(f: GeoJSON.Feature, order: number, withMetrics: boolean): IndexedTileFeature | null {
  const geom = f.geometry;
  if (!geom) return null;
  const tags = (f.properties as Record<string, unknown> | null) ?? null;
  const id = f.id;
  if (geom.type === 'Point') return buildPointItem(order, id, tags, [geom.coordinates]);
  if (geom.type === 'MultiPoint') return buildPointItem(order, id, tags, geom.coordinates);
  if (geom.type === 'LineString') return buildLineItem(order, id, tags, [geom.coordinates], withMetrics);
  if (geom.type === 'MultiLineString') return buildLineItem(order, id, tags, geom.coordinates, withMetrics);
  if (geom.type === 'Polygon') return buildPolygonItem(order, id, tags, [geom.coordinates]);
  if (geom.type === 'MultiPolygon') return buildPolygonItem(order, id, tags, geom.coordinates);
  return null;
}

function slicePointFeature(
  item: IndexedPointFeature,
  scale: number,
  ox: number,
  oy: number,
  minC: number,
  maxC: number,
  out: VtLikeFeature[],
): void {
  const geom: TilePt[] = [];
  const pts = item.points;
  for (let i = 0; i < pts.length; i += 2) {
    const tx = pts[i]! * scale - ox;
    const ty = pts[i + 1]! * scale - oy;
    if (tx >= minC && tx <= maxC && ty >= minC && ty <= maxC) geom.push([tx, ty]);
  }
  if (geom.length > 0) out.push({ id: item.id, type: 1, tags: item.tags, geometry: geom });
}

function sliceLineFeature(
  item: IndexedLineFeature,
  sqTol: number,
  scale: number,
  ox: number,
  oy: number,
  minC: number,
  maxC: number,
  lineMetrics: boolean,
  out: VtLikeFeature[],
): void {
  const unmetricRuns: TilePt[][] = [];
  for (let li = 0; li < item.lines.length; li++) {
    const runs = clipLineToTile(item.lines[li]!, sqTol, scale, ox, oy, minC, maxC);
    if (lineMetrics) {
      for (let ri = 0; ri < runs.length; ri++) {
        const run = runs[ri]!;
        const tags = item.tags
          ? { ...item.tags, clipStart: run.clipStart, clipEnd: run.clipEnd }
          : { clipStart: run.clipStart, clipEnd: run.clipEnd };
        out.push({ id: item.id, type: 2, tags, geometry: [run.pts] });
      }
    } else {
      for (let ri = 0; ri < runs.length; ri++) unmetricRuns.push(runs[ri]!.pts);
    }
  }
  if (!lineMetrics && unmetricRuns.length > 0) {
    out.push({ id: item.id, type: 2, tags: item.tags, geometry: unmetricRuns });
  }
}

function slicePolygonFeature(
  item: IndexedPolygonFeature,
  sqTol: number,
  scale: number,
  ox: number,
  oy: number,
  minC: number,
  maxC: number,
  out: VtLikeFeature[],
): void {
  const rings: TilePt[][] = [];
  for (let p = 0; p < item.parts.length; p++) {
    const part = item.parts[p]!;
    const clippedOuter = clipRingToTile(part.outer, sqTol, scale, ox, oy, minC, maxC, true);
    if (!clippedOuter) continue;
    rings.push(clippedOuter);
    for (let h = 0; h < part.holes.length; h++) {
      const clippedHole = clipRingToTile(part.holes[h]!, sqTol, scale, ox, oy, minC, maxC, false);
      if (clippedHole) rings.push(clippedHole);
    }
  }
  if (rings.length > 0) out.push({ id: item.id, type: 3, tags: item.tags, geometry: rings });
}

/** Spatial index over one GeoJSON layer that slices `(z, x, y)` tiles on demand. */
export class TileFeatureIndex {
  private readonly tree: StaticBBoxIndex<IndexedTileFeature>;
  private readonly buffer: number;
  private readonly tolerance: number;
  private readonly lineMetrics: boolean;

  constructor(collection: GeoJSON.FeatureCollection, options?: TileIndexOptions) {
    this.buffer = options?.buffer ?? 128;
    this.tolerance = options?.tolerance ?? 0.25;
    this.lineMetrics = options?.lineMetrics ?? false;
    const items: IndexedTileFeature[] = [];
    for (let i = 0; i < collection.features.length; i++) {
      const indexed = indexGeoJsonFeature(collection.features[i]!, i, this.lineMetrics);
      if (indexed) items.push(indexed);
    }
    this.tree = new StaticBBoxIndex(items);
  }

  getTile(z: number, x: number, y: number): SlicedTile | null {
    const tilesPerAxis = 2 ** z;
    const invTiles = 1 / tilesPerAxis;
    const pad = (this.buffer / TILE_EXTENT) * invTiles;
    const qMinX = x * invTiles - pad;
    const qMaxX = (x + 1) * invTiles + pad;
    const qMinY = y * invTiles - pad;
    const qMaxY = (y + 1) * invTiles + pad;
    const hits = this.tree.searchBounds(qMinX, qMinY, qMaxX, qMaxY);
    if (hits.length === 0) return null;
    hits.sort((a, b) => a.order - b.order);

    const scale = TILE_EXTENT * tilesPerAxis;
    const ox = x * TILE_EXTENT;
    const oy = y * TILE_EXTENT;
    const minC = -this.buffer;
    const maxC = TILE_EXTENT + this.buffer;
    const tol = this.tolerance / scale;
    const sqTol = tol * tol;

    const features: VtLikeFeature[] = [];
    for (let i = 0; i < hits.length; i++) {
      const item = hits[i]!;
      if (item.kind === 1) slicePointFeature(item, scale, ox, oy, minC, maxC, features);
      else if (item.kind === 2) sliceLineFeature(item, sqTol, scale, ox, oy, minC, maxC, this.lineMetrics, features);
      else slicePolygonFeature(item, sqTol, scale, ox, oy, minC, maxC, features);
    }
    return features.length > 0 ? { features } : null;
  }
}

export function createTileFeatureIndex(
  collection: GeoJSON.FeatureCollection,
  options?: TileIndexOptions,
): TileFeatureIndex {
  return new TileFeatureIndex(collection, options);
}
