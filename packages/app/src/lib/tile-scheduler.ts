import {
  lonLatToMercatorNormalized,
  type GeoBounds,
  type TileCoord,
} from '@fantasy-maps/core';

export function tileCoordKey(c: TileCoord): string {
  return `${c.z}/${c.x}/${c.y}`;
}

/**
 * Computes the coarse overview tiles (`1..4` tiles covering the world's `bounds`) that should be
 * pinned permanently in the GPU cache so zooming out or panning anywhere never exposes black pops.
 */
export function computeOverviewTiles(bounds: GeoBounds, maxTiles: number = 4): {
  overviewZoom: number;
  tiles: TileCoord[];
} {
  const [nx0, ny0] = lonLatToMercatorNormalized(bounds.minLon, bounds.maxLat);
  const [nx1, ny1] = lonLatToMercatorNormalized(bounds.maxLon, bounds.minLat);

  const tilesAtZoom = (z: number): TileCoord[] => {
    const scale = 2 ** z;
    const minX = Math.max(0, Math.min(scale - 1, Math.floor(Math.min(nx0, nx1) * scale)));
    const maxX = Math.max(0, Math.min(scale - 1, Math.floor(Math.max(nx0, nx1) * scale)));
    const minY = Math.max(0, Math.min(scale - 1, Math.floor(Math.min(ny0, ny1) * scale)));
    const maxY = Math.max(0, Math.min(scale - 1, Math.floor(Math.max(ny0, ny1) * scale)));
    const out: TileCoord[] = [];
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        out.push({ z, x, y });
      }
    }
    return out;
  };

  let bestZ = 0;
  let bestTiles: TileCoord[] = [{ z: 0, x: 0, y: 0 }];
  for (let z = 0; z <= 4; z++) {
    const t = tilesAtZoom(z);
    if (t.length <= maxTiles) {
      bestZ = z;
      bestTiles = t;
    } else {
      break;
    }
  }
  return { overviewZoom: bestZ, tiles: bestTiles };
}

/**
 * Picks the highest-priority tile index from `queue`:
 * 1. Closest zoom level to `targetZ` (exact match wins).
 * 2. Closest tile center to the viewport center `(centerLon, centerLat)` so the middle of the
 *    screen renders first.
 */
export function pickBestTileIndex(
  queue: ReadonlyArray<TileCoord>,
  targetZ: number,
  centerLon: number,
  centerLat: number,
): number {
  if (queue.length === 0) return -1;
  const [cx, cy] = lonLatToMercatorNormalized(centerLon, centerLat);
  let bestIdx = 0;
  let bestDz = Infinity;
  let bestDistSq = Infinity;

  for (let i = 0; i < queue.length; i++) {
    const c = queue[i]!;
    const dz = Math.abs(c.z - targetZ);
    if (dz > bestDz) continue;
    const scale = 2 ** c.z;
    const tx = (c.x + 0.5) / scale;
    const ty = (c.y + 0.5) / scale;
    const dx = tx - cx;
    const dy = ty - cy;
    const d2 = dx * dx + dy * dy;
    if (dz < bestDz || d2 < bestDistSq) {
      bestDz = dz;
      bestDistSq = d2;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/**
 * Computes low-priority background prefetch tiles once visible tiles settle:
 * 1. Pinned world overview tiles (anti-black-pop anchor across the entire map).
 * 2. Immediate parent tiles (`z - 1`) of the current viewport so zooming out is instantaneous.
 * 3. Immediate 1-tile border ring around the viewport (capped) so panning is instantaneous.
 */
export function computePrefetchCandidates(
  visibleTiles: ReadonlyArray<TileCoord>,
  bounds: GeoBounds,
  centerLon: number,
  centerLat: number,
  maxRingTiles: number = 8,
): TileCoord[] {
  const out: TileCoord[] = [];
  const seen = new Set<string>();
  const visibleKeys = new Set<string>(visibleTiles.map(tileCoordKey));

  const pushUnique = (c: TileCoord) => {
    const k = tileCoordKey(c);
    if (seen.has(k) || visibleKeys.has(k)) return;
    seen.add(k);
    out.push(c);
  };

  // 1. World overview tiles (pinned)
  const { tiles: overviewTiles } = computeOverviewTiles(bounds, 4);
  for (const t of overviewTiles) pushUnique(t);

  if (visibleTiles.length === 0) return out;

  // 2. Immediate parent tiles (z - 1) so zooming out has exact parent tiles already cached
  const z = visibleTiles[0]!.z;
  if (z > 0) {
    for (const t of visibleTiles) {
      pushUnique({ z: t.z - 1, x: Math.floor(t.x / 2), y: Math.floor(t.y / 2) });
    }
  }

  // 3. 1-tile border ring around visible viewport at current zoom, sorted center-out
  const scale = 2 ** z;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const t of visibleTiles) {
    if (t.x < minX) minX = t.x;
    if (t.x > maxX) maxX = t.x;
    if (t.y < minY) minY = t.y;
    if (t.y > maxY) maxY = t.y;
  }

  const ring: TileCoord[] = [];
  for (let y = Math.max(0, minY - 1); y <= Math.min(scale - 1, maxY + 1); y++) {
    for (let x = Math.max(0, minX - 1); x <= Math.min(scale - 1, maxX + 1); x++) {
      if (x >= minX && x <= maxX && y >= minY && y <= maxY) continue;
      ring.push({ z, x, y });
    }
  }
  const [cx, cy] = lonLatToMercatorNormalized(centerLon, centerLat);
  ring.sort((a, b) => {
    const da = ((a.x + 0.5) / scale - cx) ** 2 + ((a.y + 0.5) / scale - cy) ** 2;
    const db = ((b.x + 0.5) / scale - cx) ** 2 + ((b.y + 0.5) / scale - cy) ** 2;
    return da - db;
  });
  for (let i = 0; i < Math.min(maxRingTiles, ring.length); i++) {
    pushUnique(ring[i]!);
  }

  return out;
}
