import { tileXYToBounds, type GeoBounds, type TileCoord } from '@fantasy-maps/core';

export function tileKey(coord: TileCoord): string {
  return `${coord.z}/${coord.x}/${coord.y}`;
}

export interface TileCacheCoverageSlot<T> {
  slotCoord: TileCoord;
  dataCoord: TileCoord;
  entry: T;
  isExact: boolean;
}

interface CacheRecord<T> {
  coord: TileCoord;
  entry: T;
  pinned: boolean;
  stale: boolean;
}

export class TileGpuCache<T> {
  private readonly map = new Map<string, CacheRecord<T>>();
  private readonly countByZoom = new Map<number, number>();

  constructor(
    private readonly maxEntries: number = 384,
    private readonly onDispose?: (key: string, entry: T) => void,
  ) {}

  get size(): number {
    return this.map.size;
  }

  private bumpZoomCount(z: number, delta: number): void {
    const next = (this.countByZoom.get(z) ?? 0) + delta;
    if (next <= 0) this.countByZoom.delete(z);
    else this.countByZoom.set(z, next);
  }

  private hasAnyAtZoom(z: number): boolean {
    return (this.countByZoom.get(z) ?? 0) > 0;
  }

  get(coord: TileCoord): T | undefined {
    const key = tileKey(coord);
    const hit = this.map.get(key);
    if (!hit) return undefined;
    // Refresh MRU position
    this.map.delete(key);
    this.map.set(key, hit);
    return hit.entry;
  }

  /** Non-MRU lookup used for in-place lazy layer patching without scrambling eviction order. */
  peek(coord: TileCoord): T | undefined {
    return this.map.get(tileKey(coord))?.entry;
  }

  /** Coordinates of all currently cached tiles. */
  coords(): TileCoord[] {
    const out: TileCoord[] = [];
    for (const rec of this.map.values()) {
      out.push(rec.coord);
    }
    return out;
  }

  has(coord: TileCoord): boolean {
    return this.map.has(tileKey(coord));
  }

  /** True only if the tile is present and has not been marked stale for revalidation. */
  hasFresh(coord: TileCoord): boolean {
    const hit = this.map.get(tileKey(coord));
    return hit !== undefined && !hit.stale;
  }

  isPinned(coord: TileCoord): boolean {
    return this.map.get(tileKey(coord))?.pinned === true;
  }

  pin(coord: TileCoord): void {
    const hit = this.map.get(tileKey(coord));
    if (hit) hit.pinned = true;
  }

  unpin(coord: TileCoord): void {
    const hit = this.map.get(tileKey(coord));
    if (hit) hit.pinned = false;
  }

  set(coord: TileCoord, entry: T, options?: { pinned?: boolean }): void {
    const key = tileKey(coord);
    const prev = this.map.get(key);
    const keepPinned = options?.pinned ?? prev?.pinned ?? false;
    if (prev !== undefined) {
      this.map.delete(key);
      this.bumpZoomCount(prev.coord.z, -1);
      this.onDispose?.(key, prev.entry);
    }
    this.map.set(key, { coord, entry, pinned: keepPinned, stale: false });
    this.bumpZoomCount(coord.z, 1);

    if (this.map.size > this.maxEntries) {
      // Evict oldest non-pinned entries first (preferring stale entries if present)
      for (const [candidateKey, candidate] of this.map) {
        if (this.map.size <= this.maxEntries) break;
        if (candidate.pinned) continue;
        this.map.delete(candidateKey);
        this.bumpZoomCount(candidate.coord.z, -1);
        this.onDispose?.(candidateKey, candidate.entry);
      }
    }
  }

  /**
   * Marks all cached tiles stale so they continue rendering as seamless placeholders
   * while fresh tiles for the updated world are fetched and swapped in atomically.
   */
  markAllStale(): void {
    for (const rec of this.map.values()) {
      rec.stale = true;
    }
  }

  /**
   * Marks only tiles whose geographic bounds intersect `bounds` as stale (for future
   * regional user edits: heightmap brushes, border painting, route/city edits).
   */
  markRegionStale(bounds: GeoBounds): TileCoord[] {
    const affected: TileCoord[] = [];
    for (const rec of this.map.values()) {
      const tb = tileXYToBounds(rec.coord);
      if (
        tb.maxLon >= bounds.minLon &&
        tb.minLon <= bounds.maxLon &&
        tb.maxLat >= bounds.minLat &&
        tb.minLat <= bounds.maxLat
      ) {
        rec.stale = true;
        affected.push(rec.coord);
      }
    }
    return affected;
  }

  /** Disposes any remaining stale tiles that have not been replaced by fresh ones. */
  purgeStale(): void {
    for (const [key, rec] of [...this.map.entries()]) {
      if (!rec.stale) continue;
      this.map.delete(key);
      this.bumpZoomCount(rec.coord.z, -1);
      this.onDispose?.(key, rec.entry);
    }
  }

  private findNearestAncestor(coord: TileCoord): { coord: TileCoord; entry: T } | null {
    let z = coord.z;
    let x = coord.x;
    let y = coord.y;
    while (z > 0) {
      z -= 1;
      x = Math.floor(x / 2);
      y = Math.floor(y / 2);
      if (!this.hasAnyAtZoom(z)) continue;
      const anc = this.get({ z, x, y });
      if (anc !== undefined) return { coord: { z, x, y }, entry: anc };
    }
    return null;
  }

  getOrAncestorFallback(coord: TileCoord): { coord: TileCoord; entry: T } | null {
    const exact = this.get(coord);
    if (exact !== undefined) return { coord, entry: exact };
    return this.findNearestAncestor(coord);
  }

  /**
   * Resolves non-overlapping render coverage for `coord`:
   * 1. Exact tile if cached (fresh or stale placeholder).
   * 2. Otherwise partitions `coord` across any cached descendants up to `maxDescendantDepth`
   *    (eliminating pops of black when zooming out!) and fills any uncovered sub-quadrants
   *    with the nearest cached ancestor so every pixel is drawn at most once (zero double-blending).
   */
  resolveCoverage(coord: TileCoord, maxDescendantDepth: number = 3): TileCacheCoverageSlot<T>[] {
    const exact = this.get(coord);
    if (exact !== undefined) {
      return [{ slotCoord: coord, dataCoord: coord, entry: exact, isExact: true }];
    }

    const ancestor = this.findNearestAncestor(coord);

    // Quick O(1) check whether any deeper zoom level even exists in cache
    let hasDeeper = false;
    for (let dz = 1; dz <= maxDescendantDepth; dz++) {
      if (this.hasAnyAtZoom(coord.z + dz)) {
        hasDeeper = true;
        break;
      }
    }

    if (hasDeeper) {
      const out: TileCacheCoverageSlot<T>[] = [];
      const collect = (sub: TileCoord, depth: number, target: TileCacheCoverageSlot<T>[]): boolean => {
        const hit = this.get(sub);
        if (hit !== undefined) {
          target.push({ slotCoord: sub, dataCoord: sub, entry: hit, isExact: false });
          return true;
        }
        if (depth >= maxDescendantDepth) return false;

        // Check if any deeper zoom exists at all below sub.z
        let deeperExists = false;
        for (let z = sub.z + 1; z <= coord.z + maxDescendantDepth; z++) {
          if (this.hasAnyAtZoom(z)) {
            deeperExists = true;
            break;
          }
        }
        if (!deeperExists) return false;

        const cz = sub.z + 1;
        const cx = sub.x * 2;
        const cy = sub.y * 2;
        const children: [TileCoord, TileCoord, TileCoord, TileCoord] = [
          { z: cz, x: cx, y: cy },
          { z: cz, x: cx + 1, y: cy },
          { z: cz, x: cx, y: cy + 1 },
          { z: cz, x: cx + 1, y: cy + 1 },
        ];

        const subSlots: TileCacheCoverageSlot<T>[] = [];
        const uncovered: TileCoord[] = [];
        let foundAny = false;
        for (let i = 0; i < 4; i++) {
          const child = children[i]!;
          const before = subSlots.length;
          if (collect(child, depth + 1, subSlots)) {
            foundAny = true;
          } else {
            subSlots.length = before;
            uncovered.push(child);
          }
        }
        if (!foundAny) return false;

        for (let i = 0; i < subSlots.length; i++) {
          target.push(subSlots[i]!);
        }
        if (ancestor) {
          for (let i = 0; i < uncovered.length; i++) {
            target.push({
              slotCoord: uncovered[i]!,
              dataCoord: ancestor.coord,
              entry: ancestor.entry,
              isExact: false,
            });
          }
        }
        return true;
      };

      if (collect(coord, 0, out)) {
        return out;
      }
    }

    if (ancestor) {
      return [{ slotCoord: coord, dataCoord: ancestor.coord, entry: ancestor.entry, isExact: false }];
    }
    return [];
  }

  clear(): void {
    for (const [key, val] of this.map.entries()) {
      this.onDispose?.(key, val.entry);
    }
    this.map.clear();
    this.countByZoom.clear();
  }
}
