import { lonLatToMercatorNormalized, mercatorNormalizedToLonLat, type TileCoord, type WorldState } from '@fantasy-maps/core';
import { compileTileBundleWasm, type WasmTileBundleBuffers } from '@fantasy-maps/worldgen';

/**
 * Terrain field tile layout of the shipped Rust compiler (`terrain_tile::cache` in
 * packages/worldgen/crate/worldgen/src/terrain_tile/cache.rs): 256 texels across the tile plus a
 * 2-texel skirt on every side, `[elevation, precipitation, temperature, isLand]` per texel.
 */
export const TERRAIN_TILE_INNER = 256;
export const TERRAIN_TILE_SKIRT = 2;
export const TERRAIN_TILE_SIZE = TERRAIN_TILE_INNER + TERRAIN_TILE_SKIRT * 2;

/** The Rust/WASM tile bundle of `coord` (terrain field, static vector layers, rivers). */
export function tileBundle(state: WorldState, coord: TileCoord): WasmTileBundleBuffers {
  const bundle = compileTileBundleWasm(state, coord);
  if (!bundle) throw new Error('WASM is not initialised');
  if (bundle.terrainField.length !== TERRAIN_TILE_SIZE * TERRAIN_TILE_SIZE * 4) {
    throw new Error(`terrain field of ${bundle.terrainField.length} floats is not ${TERRAIN_TILE_SIZE}² texels`);
  }
  return bundle;
}

/** The terrain field texels of tile `coord`, as the app's tile workers compile them. */
export function terrainFieldTile(state: WorldState, coord: TileCoord): Float32Array {
  return tileBundle(state, coord).terrainField;
}

const fieldCache = new WeakMap<WorldState, Map<string, Float32Array>>();

function cachedField(state: WorldState, coord: TileCoord): Float32Array {
  let byTile = fieldCache.get(state);
  if (!byTile) fieldCache.set(state, (byTile = new Map()));
  const key = `${coord.z}/${coord.x}/${coord.y}`;
  let field = byTile.get(key);
  if (!field) byTile.set(key, (field = terrainFieldTile(state, coord)));
  return field;
}

/**
 * `[elevation, precipitation, temperature, isLand]` of the terrain texel nearest `(lon, lat)` at
 * zoom `z`. At z19 a texel is under a metre across, and the texel nearest a cell centre is close
 * enough that the compiler writes that cell's own values.
 */
export function sampleTerrainAt(state: WorldState, lon: number, lat: number, z = 19): [number, number, number, number] {
  const scale = 2 ** z;
  const [nx, ny] = lonLatToMercatorNormalized(lon, lat);
  const tx = Math.min(scale - 1, Math.max(0, Math.floor(nx * scale)));
  const ty = Math.min(scale - 1, Math.max(0, Math.floor(ny * scale)));
  const center = TERRAIN_TILE_SKIRT - 0.5;
  const col = Math.round((nx * scale - tx) * TERRAIN_TILE_INNER + center);
  const row = Math.round((ny * scale - ty) * TERRAIN_TILE_INNER + center);
  const field = cachedField(state, { z, x: tx, y: ty });
  const i = (row * TERRAIN_TILE_SIZE + col) * 4;
  return [field[i]!, field[i + 1]!, field[i + 2]!, field[i + 3]!];
}

type GpuBuffers = { vertices: Float32Array; indices: Uint32Array };

/** Tile-local units across a vector tile (`VT_EXTENT` / `RIVER_TILE_EXTENT` in the Rust compiler). */
export const VECTOR_TILE_EXTENT = 4096;
/** Floats per vertex of an extruded line: x, y, extrusion x, y, distance, side, id, category, scalarA, scalarB. */
export const LINE_VERTEX_FLOATS = 10;
/** Floats per vertex of a polygon fill: x, y, id, category, scalarA, scalarB. */
export const POLYGON_VERTEX_FLOATS = 6;

/** Longitude/latitude of tile-local point `(x, y)` of tile `coord`. */
export function tileLocalToLonLat(coord: TileCoord, x: number, y: number): [number, number] {
  const scale = 2 ** coord.z;
  return mercatorNormalizedToLonLat((coord.x + x / VECTOR_TILE_EXTENT) / scale, (coord.y + y / VECTOR_TILE_EXTENT) / scale);
}

/** One drawn piece of a line: between two consecutive centreline points; `vertex` carries its attributes. */
export interface DrawnSegment {
  a: [number, number];
  b: [number, number];
  vertex: number;
}

/**
 * The centreline segments of an extruded line buffer, in longitude/latitude. Each triangle of the
 * strip joins the two vertex pairs of consecutive centreline points (join triangles sit on one point).
 */
export function drawnLineSegments(buf: GpuBuffers, coord: TileCoord): DrawnSegment[] {
  const out: DrawnSegment[] = [];
  const v = buf.vertices;
  const at = (i: number): [number, number] => [v[i * LINE_VERTEX_FLOATS]!, v[i * LINE_VERTEX_FLOATS + 1]!];
  for (let t = 0; t + 2 < buf.indices.length; t += 3) {
    const corners = [buf.indices[t]!, buf.indices[t + 1]!, buf.indices[t + 2]!];
    const first = at(corners[0]!);
    const other = corners.find((i) => at(i)[0] !== first[0] || at(i)[1] !== first[1]);
    if (other === undefined) continue;
    const second = at(other);
    out.push({ a: tileLocalToLonLat(coord, first[0], first[1]), b: tileLocalToLonLat(coord, second[0], second[1]), vertex: corners[0]! });
  }
  return out;
}

/** Attribute `k` (see `LINE_VERTEX_FLOATS`) of line vertex `vertex`. */
export function lineVertexAttr(buf: GpuBuffers, vertex: number, k: number): number {
  return buf.vertices[vertex * LINE_VERTEX_FLOATS + k]!;
}

/**
 * The separate pieces of a polygon layer: triangles of one feature id that share a corner belong to
 * one piece (a triangulated polygon is connected through its shared corners).
 */
export function polygonPieceCount(buf: GpuBuffers): number {
  const v = buf.vertices;
  const parent = new Map<string, string>();
  const find = (k: string): string => {
    let r = k;
    while (parent.get(r) !== r) r = parent.get(r)!;
    parent.set(k, r);
    return r;
  };
  const keyOf = (i: number) =>
    `${v[i * POLYGON_VERTEX_FLOATS + 2]}:${v[i * POLYGON_VERTEX_FLOATS]}:${v[i * POLYGON_VERTEX_FLOATS + 1]}`;
  for (let t = 0; t + 2 < buf.indices.length; t += 3) {
    const keys = [keyOf(buf.indices[t]!), keyOf(buf.indices[t + 1]!), keyOf(buf.indices[t + 2]!)];
    for (const k of keys) if (!parent.has(k)) parent.set(k, k);
    parent.set(find(keys[1]!), find(keys[0]!));
    parent.set(find(keys[2]!), find(keys[0]!));
  }
  return new Set([...parent.keys()].map(find)).size;
}

/** Corners of every triangle of a polygon buffer, in longitude/latitude. */
export function polygonTriangles(buf: GpuBuffers, coord: TileCoord): Array<[[number, number], [number, number], [number, number]]> {
  const v = buf.vertices;
  const corner = (i: number) => tileLocalToLonLat(coord, v[i * POLYGON_VERTEX_FLOATS]!, v[i * POLYGON_VERTEX_FLOATS + 1]!);
  const out: Array<[[number, number], [number, number], [number, number]]> = [];
  for (let t = 0; t + 2 < buf.indices.length; t += 3) {
    out.push([corner(buf.indices[t]!), corner(buf.indices[t + 1]!), corner(buf.indices[t + 2]!)]);
  }
  return out;
}

const COVER_GRID = 64;

/**
 * Whether a point is inside any triangle of a polygon buffer of tile `coord`: the drawn fill
 * covers it. Triangles are bucketed on a grid over the tile so a probe tests only nearby ones.
 */
export function polygonCoverage(buf: GpuBuffers, coord: TileCoord): (lon: number, lat: number) => boolean {
  const v = buf.vertices;
  const cellSize = VECTOR_TILE_EXTENT / COVER_GRID;
  const bucketOf = (x: number) => Math.max(0, Math.min(COVER_GRID - 1, Math.floor(x / cellSize)));
  const buckets = new Map<number, number[]>();
  const xy = (i: number): [number, number] => [v[i * POLYGON_VERTEX_FLOATS]!, v[i * POLYGON_VERTEX_FLOATS + 1]!];
  for (let t = 0; t + 2 < buf.indices.length; t += 3) {
    const pts = [xy(buf.indices[t]!), xy(buf.indices[t + 1]!), xy(buf.indices[t + 2]!)];
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    for (let by = bucketOf(Math.min(...ys)); by <= bucketOf(Math.max(...ys)); by++) {
      for (let bx = bucketOf(Math.min(...xs)); bx <= bucketOf(Math.max(...xs)); bx++) {
        const key = by * COVER_GRID + bx;
        const list = buckets.get(key) ?? [];
        list.push(t);
        buckets.set(key, list);
      }
    }
  }
  const scale = 2 ** coord.z;
  return (lon, lat) => {
    const [nx, ny] = lonLatToMercatorNormalized(lon, lat);
    const px = (nx * scale - coord.x) * VECTOR_TILE_EXTENT;
    const py = (ny * scale - coord.y) * VECTOR_TILE_EXTENT;
    for (const t of buckets.get(bucketOf(py) * COVER_GRID + bucketOf(px)) ?? []) {
      const [a, b, c] = [xy(buf.indices[t]!), xy(buf.indices[t + 1]!), xy(buf.indices[t + 2]!)];
      const d1 = (px - b[0]) * (a[1] - b[1]) - (a[0] - b[0]) * (py - b[1]);
      const d2 = (px - c[0]) * (b[1] - c[1]) - (b[0] - c[0]) * (py - c[1]);
      const d3 = (px - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (py - a[1]);
      if (!((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0))) return true;
    }
    return false;
  };
}

/**
 * Distance in metres from `(lon, lat)` to the nearest drawn segment of a line buffer of tile
 * `coord` whose category (vertex attribute 7) is `category`; `Infinity` when none is drawn.
 */
export function nearestDrawnSegmentMeters(
  buf: GpuBuffers,
  coord: TileCoord,
  lon: number,
  lat: number,
  category: number,
  planetRadiusMeters: number,
): number {
  const mPerDegLat = (planetRadiusMeters * Math.PI) / 180;
  const mPerDegLon = mPerDegLat * Math.cos((lat * Math.PI) / 180);
  let best = Infinity;
  for (const seg of drawnLineSegments(buf, coord)) {
    if (lineVertexAttr(buf, seg.vertex, 7) !== category) continue;
    const ax = (seg.a[0] - lon) * mPerDegLon;
    const ay = (seg.a[1] - lat) * mPerDegLat;
    const dx = (seg.b[0] - lon) * mPerDegLon - ax;
    const dy = (seg.b[1] - lat) * mPerDegLat - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
    best = Math.min(best, Math.hypot(ax + dx * t, ay + dy * t));
  }
  return best;
}
