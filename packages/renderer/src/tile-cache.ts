import type { TileCoord } from '@fantasy-maps/core';

export function tileKey(coord: TileCoord): string {
  return `${coord.z}/${coord.x}/${coord.y}`;
}

export class TileGpuCache<T> {
  private readonly map = new Map<string, { coord: TileCoord; entry: T }>();

  constructor(
    private readonly maxEntries: number = 256,
    private readonly onDispose?: (key: string, entry: T) => void,
  ) {}

  get(coord: TileCoord): T | undefined {
    const key = tileKey(coord);
    const hit = this.map.get(key);
    if (!hit) return undefined;
    // Refresh MRU position
    this.map.delete(key);
    this.map.set(key, hit);
    return hit.entry;
  }

  has(coord: TileCoord): boolean {
    return this.map.has(tileKey(coord));
  }

  set(coord: TileCoord, entry: T): void {
    const key = tileKey(coord);
    const prev = this.map.get(key);
    if (prev !== undefined) {
      this.map.delete(key);
      this.onDispose?.(key, prev.entry);
    }
    this.map.set(key, { coord, entry });
    while (this.map.size > this.maxEntries) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.map.get(oldestKey)!;
      this.map.delete(oldestKey);
      this.onDispose?.(oldestKey, oldest.entry);
    }
  }

  getOrAncestorFallback(coord: TileCoord): { coord: TileCoord; entry: T } | null {
    const exact = this.get(coord);
    if (exact !== undefined) return { coord, entry: exact };

    let z = coord.z;
    let x = coord.x;
    let y = coord.y;
    while (z > 0) {
      z -= 1;
      x = Math.floor(x / 2);
      y = Math.floor(y / 2);
      const anc = this.get({ z, x, y });
      if (anc !== undefined) return { coord: { z, x, y }, entry: anc };
    }
    return null;
  }

  clear(): void {
    for (const [key, val] of this.map.entries()) {
      this.onDispose?.(key, val.entry);
    }
    this.map.clear();
  }
}
