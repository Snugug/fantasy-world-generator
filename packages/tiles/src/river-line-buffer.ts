import {
  computeRiverWidthMeters,
  lonLatToMercatorNormalized,
  type RiverWaterPolygon,
  type TileCoord,
  type WorldState,
} from '@fantasy-maps/core';
import type { LineGpuBuffers } from './line-buffer.js';
import {
  clipRiverSegInterval,
  RIVER_CLIP_MAX,
  RIVER_CLIP_MIN,
  RIVER_TILE_EXTENT,
  RiverLineMeshBuilder,
  type RiverPt,
} from './river-line-mesh.js';

interface PolyBox {
  ring: Float32Array;
  minLon: number;
  minLat: number;
  maxLon: number;
  maxLat: number;
}

interface PreprojectedRiverLine {
  id: number;
  mouthKind: 0 | 1 | 2;
  minNx: number;
  minNy: number;
  maxNx: number;
  maxNy: number;
  nx: Float64Array;
  ny: Float64Array;
  widths: Float32Array;
  blends: Float32Array;
  /** Cumulative normalized-Mercator arc length from source (continuous across tile seams). */
  cumMerc: Float64Array;
  /** Per-segment (length n - 1): 1 if covered by any RiverWaterPolygon of this river. */
  segPolyBacked: Uint8Array;
}

const riverLineCache = new WeakMap<WorldState, PreprojectedRiverLine[]>();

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

function buildPolyBoxes(polys: readonly RiverWaterPolygon[] | undefined): PolyBox[] {
  const boxes: PolyBox[] = [];
  for (const poly of polys ?? []) {
    if (poly.outerRing.length < 6) continue;
    let minLon = Infinity;
    let minLat = Infinity;
    let maxLon = -Infinity;
    let maxLat = -Infinity;
    for (let k = 0; k + 1 < poly.outerRing.length; k += 2) {
      const lon = poly.outerRing[k]!;
      const lat = poly.outerRing[k + 1]!;
      if (lon < minLon) minLon = lon;
      if (lat < minLat) minLat = lat;
      if (lon > maxLon) maxLon = lon;
      if (lat > maxLat) maxLat = lat;
    }
    boxes.push({ ring: poly.outerRing, minLon, minLat, maxLon, maxLat });
  }
  return boxes;
}

function isPointCoveredByPolys(lon: number, lat: number, boxes: readonly PolyBox[]): boolean {
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i]!;
    if (lon < b.minLon || lon > b.maxLon || lat < b.minLat || lat > b.maxLat) continue;
    if (pointInFlatRing(lon, lat, b.ring)) return true;
  }
  return false;
}

function preprojectPolyline(
  id: number,
  coords: Float32Array,
  discharges: Float32Array,
  rawWidths: Float32Array | undefined,
  rawBlends: Float32Array | undefined,
  mouthKind: 0 | 1 | 2,
  polyBoxes: readonly PolyBox[],
  mapWidthKm: number,
): PreprojectedRiverLine | null {
  const n = coords.length >> 1;
  if (n < 2) return null;
  const nx = new Float64Array(n);
  const ny = new Float64Array(n);
  const widths = new Float32Array(n);
  const blends = new Float32Array(n);
  const cumMerc = new Float64Array(n);
  const segPolyBacked = new Uint8Array(n - 1);

  let minNx = Infinity;
  let minNy = Infinity;
  let maxNx = -Infinity;
  let maxNy = -Infinity;

  for (let i = 0; i < n; i++) {
    const lon = coords[i * 2]!;
    const lat = coords[i * 2 + 1]!;
    const [mx, my] = lonLatToMercatorNormalized(lon, lat);
    nx[i] = mx;
    ny[i] = my;
    if (mx < minNx) minNx = mx;
    if (my < minNy) minNy = my;
    if (mx > maxNx) maxNx = mx;
    if (my > maxNy) maxNy = my;
    if (i > 0) {
      cumMerc[i] = cumMerc[i - 1]! + Math.hypot(mx - nx[i - 1]!, my - ny[i - 1]!);
    }
    const w = rawWidths?.[i];
    widths[i] =
      w !== undefined && Number.isFinite(w) && w > 0
        ? w
        : computeRiverWidthMeters(discharges[i] ?? 0.6, { mapWidthKm });
    const b = rawBlends?.[i];
    blends[i] = b !== undefined && Number.isFinite(b) ? Math.max(0, Math.min(1, b)) : 0;
  }

  if (polyBoxes.length > 0) {
    for (let i = 0; i < n - 1; i++) {
      const midLon = (coords[i * 2]! + coords[(i + 1) * 2]!) * 0.5;
      const midLat = (coords[i * 2 + 1]! + coords[(i + 1) * 2 + 1]!) * 0.5;
      if (isPointCoveredByPolys(midLon, midLat, polyBoxes)) {
        segPolyBacked[i] = 1;
      }
    }
  }

  return { id, mouthKind, minNx, minNy, maxNx, maxNy, nx, ny, widths, blends, cumMerc, segPolyBacked };
}

function getPreprojectedRiverLines(state: WorldState): readonly PreprojectedRiverLine[] {
  let cached = riverLineCache.get(state);
  if (cached) return cached;
  cached = [];
  const mapWidthKm = state.meta.params.mapWidthKm ?? 3200;
  const saltLakeIds = new Set<number>();
  for (const w of state.waterbodies) {
    if (w.kind === 'saltwater-lake') saltLakeIds.add(w.id);
  }
  const mouthKindFor = (wid: number): 0 | 1 | 2 =>
    wid < 1 ? 0 : saltLakeIds.has(wid) ? 2 : 1;

  for (const r of state.rivers) {
    const polyBoxes = buildPolyBoxes(r.waterPolygons);
    const main = preprojectPolyline(
      r.id,
      r.coordinates,
      r.dischargeAtVertex,
      r.widthMetersAtVertex,
      r.mouthBlendAtVertex,
      mouthKindFor(r.mouthWaterbodyId),
      polyBoxes,
      mapWidthKm,
    );
    if (main) cached.push(main);
    const channels = r.channels ?? [];
    for (let ci = 0; ci < channels.length; ci++) {
      const ch = channels[ci]!;
      // Braid threads belonging to a river with unified braidplain waterPolygons are purely
      // covered by the polygon layer — never emit standalone un-backed hairline strokes outside it.
      if (ch.kind === 'braid' && polyBoxes.length > 0) continue;
      const sub = preprojectPolyline(
        r.id * 1000 + ci + 1,
        ch.coordinates,
        ch.dischargeAtVertex,
        ch.widthMetersAtVertex,
        ch.mouthBlendAtVertex,
        mouthKindFor(ch.mouthWaterbodyId),
        polyBoxes,
        mapWidthKm,
      );
      if (sub) cached.push(sub);
    }
  }
  riverLineCache.set(state, cached);
  return cached;
}

/**
 * Compiles the `rivers` line layer directly from continuous world-space river centerlines
 * (bypassing `geojson-vt` 4-vertex butt-chopping and integer rounding cracks) with exact per-vertex
 * physical widths, `mouthBlend`, and continuous world-space arc length across tile seams.
 */
export function compileRiverLinesTile(state: WorldState, coord: TileCoord): LineGpuBuffers {
  const builder = new RiverLineMeshBuilder();
  const scale = 2 ** coord.z;
  const tileMinNx = (coord.x + RIVER_CLIP_MIN / RIVER_TILE_EXTENT) / scale;
  const tileMaxNx = (coord.x + RIVER_CLIP_MAX / RIVER_TILE_EXTENT) / scale;
  const tileMinNy = (coord.y + RIVER_CLIP_MIN / RIVER_TILE_EXTENT) / scale;
  const tileMaxNy = (coord.y + RIVER_CLIP_MAX / RIVER_TILE_EXTENT) / scale;
  const distScale = scale * RIVER_TILE_EXTENT;

  const lines = getPreprojectedRiverLines(state);
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li]!;
    if (
      line.maxNx < tileMinNx ||
      line.minNx > tileMaxNx ||
      line.maxNy < tileMinNy ||
      line.minNy > tileMaxNy
    ) {
      continue;
    }

    const n = line.nx.length;
    let run: RiverPt[] = [];
    let runPolyBacked = -1;

    const flush = () => {
      if (run.length >= 2) {
        const cat =
          line.mouthKind === 2
            ? runPolyBacked
              ? 6
              : 5
            : line.mouthKind === 1
              ? runPolyBacked
                ? 4
                : 3
              : runPolyBacked
                ? 2
                : 1;
        builder.pushRun(run, line.id, cat);
      }
      run = [];
      runPolyBacked = -1;
    };

    for (let i = 0; i < n - 1; i++) {
      const ax = (line.nx[i]! * scale - coord.x) * RIVER_TILE_EXTENT;
      const ay = (line.ny[i]! * scale - coord.y) * RIVER_TILE_EXTENT;
      const bx = (line.nx[i + 1]! * scale - coord.x) * RIVER_TILE_EXTENT;
      const by = (line.ny[i + 1]! * scale - coord.y) * RIVER_TILE_EXTENT;
      const interval = clipRiverSegInterval(ax, ay, bx, by);
      if (!interval) {
        flush();
        continue;
      }

      const pb = line.segPolyBacked[i]!;
      if (run.length > 0 && pb !== runPolyBacked) {
        flush();
      }
      runPolyBacked = pb;

      const [t0, t1] = interval;
      const w0 = line.widths[i]!;
      const w1 = line.widths[i + 1]!;
      const b0 = line.blends[i]!;
      const b1 = line.blends[i + 1]!;
      const d0 = line.cumMerc[i]! * distScale;
      const d1 = line.cumMerc[i + 1]! * distScale;

      if (t0 > 1e-6 && run.length > 0) {
        flush();
        runPolyBacked = pb;
      }
      if (run.length === 0) {
        run.push({
          x: ax + (bx - ax) * t0,
          y: ay + (by - ay) * t0,
          w: w0 + (w1 - w0) * t0,
          b: b0 + (b1 - b0) * t0,
          d: d0 + (d1 - d0) * t0,
        });
      }
      const endPt: RiverPt = {
        x: ax + (bx - ax) * t1,
        y: ay + (by - ay) * t1,
        w: w0 + (w1 - w0) * t1,
        b: b0 + (b1 - b0) * t1,
        d: d0 + (d1 - d0) * t1,
      };
      const prevPt = run[run.length - 1]!;
      if ((endPt.x - prevPt.x) ** 2 + (endPt.y - prevPt.y) ** 2 > 1e-6) {
        run.push(endPt);
      }
      if (t1 < 1 - 1e-6) {
        flush();
      }
    }
    flush();
  }

  return builder.finish();
}
