/**
 * Axis-aligned bounding-box spatial indexes for tile compilation, hit-testing,
 * and symbol collision layout:
 * - `StaticBBoxIndex<T>`: flat typed-array Sort-Tile-Recursive (STR) R-tree for
 *   bulk-loaded, read-only `search(bbox)` queries.
 * - `BoxCollisionIndex`: spatial hash grid for incremental `insert` + `collides`
 *   box placement in tile-local or world-space screen pixels.
 */

export interface BBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

const NODE_SIZE = 16;

interface StrNodeRange {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  start: number;
  end: number;
}

/** Sorts items into STR slices (X slices sorted by Y) so nearby boxes share leaves. */
function sortItemsStr<T extends BBox>(items: readonly T[]): T[] {
  const sorted = items.slice();
  if (sorted.length <= NODE_SIZE) return sorted;
  sorted.sort((a, b) => a.minX + a.maxX - (b.minX + b.maxX));
  const leafCount = Math.ceil(sorted.length / NODE_SIZE);
  const sliceCount = Math.ceil(Math.sqrt(leafCount));
  const sliceSize = sliceCount * NODE_SIZE;
  for (let start = 0; start < sorted.length; start += sliceSize) {
    const end = Math.min(sorted.length, start + sliceSize);
    const slice = sorted.slice(start, end);
    slice.sort((a, b) => a.minY + a.maxY - (b.minY + b.maxY));
    for (let i = 0; i < slice.length; i++) sorted[start + i] = slice[i]!;
  }
  return sorted;
}

function packLeafRanges<T extends BBox>(items: readonly T[]): StrNodeRange[] {
  const leaves: StrNodeRange[] = [];
  for (let start = 0; start < items.length; start += NODE_SIZE) {
    const end = Math.min(items.length, start + NODE_SIZE);
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = start; i < end; i++) {
      const b = items[i]!;
      if (b.minX < minX) minX = b.minX;
      if (b.minY < minY) minY = b.minY;
      if (b.maxX > maxX) maxX = b.maxX;
      if (b.maxY > maxY) maxY = b.maxY;
    }
    leaves.push({ minX, minY, maxX, maxY, start, end });
  }
  return leaves;
}

function packParentLevel(prev: readonly StrNodeRange[], prevOffset: number): StrNodeRange[] {
  const parents: StrNodeRange[] = [];
  for (let start = 0; start < prev.length; start += NODE_SIZE) {
    const end = Math.min(prev.length, start + NODE_SIZE);
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = start; i < end; i++) {
      const c = prev[i]!;
      if (c.minX < minX) minX = c.minX;
      if (c.minY < minY) minY = c.minY;
      if (c.maxX > maxX) maxX = c.maxX;
      if (c.maxY > maxY) maxY = c.maxY;
    }
    parents.push({ minX, minY, maxX, maxY, start: prevOffset + start, end: prevOffset + end });
  }
  return parents;
}

/** Packed static STR R-tree supporting bulk `load` and iterative `search`. */
export class StaticBBoxIndex<T extends BBox = BBox> {
  private items: T[] = [];
  private boxes = new Float64Array(0);
  private childStart = new Uint32Array(0);
  private childEnd = new Uint32Array(0);
  private leafCount = 0;
  private rootIdx = -1;

  constructor(items?: readonly T[]) {
    if (items && items.length > 0) this.load(items);
  }

  load(items: readonly T[]): this {
    if (items.length === 0) {
      this.items = [];
      this.boxes = new Float64Array(0);
      this.childStart = new Uint32Array(0);
      this.childEnd = new Uint32Array(0);
      this.leafCount = 0;
      this.rootIdx = -1;
      return this;
    }
    const sorted = sortItemsStr(items);
    const leaves = packLeafRanges(sorted);
    const allNodes: StrNodeRange[] = leaves.slice();
    let level = leaves;
    let levelOffset = 0;
    while (level.length > 1) {
      const next = packParentLevel(level, levelOffset);
      levelOffset = allNodes.length;
      for (let i = 0; i < next.length; i++) allNodes.push(next[i]!);
      level = next;
    }
    const n = allNodes.length;
    const boxes = new Float64Array(n * 4);
    const childStart = new Uint32Array(n);
    const childEnd = new Uint32Array(n);
    for (let i = 0; i < n; i++) {
      const node = allNodes[i]!;
      boxes[i * 4] = node.minX;
      boxes[i * 4 + 1] = node.minY;
      boxes[i * 4 + 2] = node.maxX;
      boxes[i * 4 + 3] = node.maxY;
      childStart[i] = node.start;
      childEnd[i] = node.end;
    }
    this.items = sorted;
    this.boxes = boxes;
    this.childStart = childStart;
    this.childEnd = childEnd;
    this.leafCount = leaves.length;
    this.rootIdx = n - 1;
    return this;
  }

  search(bbox: BBox): T[] {
    return this.searchBounds(bbox.minX, bbox.minY, bbox.maxX, bbox.maxY);
  }

  searchBounds(minX: number, minY: number, maxX: number, maxY: number): T[] {
    const out: T[] = [];
    if (this.rootIdx < 0) return out;
    const boxes = this.boxes;
    const r4 = this.rootIdx * 4;
    if (maxX < boxes[r4]! || minX > boxes[r4 + 2]! || maxY < boxes[r4 + 1]! || minY > boxes[r4 + 3]!) {
      return out;
    }
    const stack: number[] = [this.rootIdx];
    while (stack.length > 0) {
      const idx = stack.pop()!;
      const start = this.childStart[idx]!;
      const end = this.childEnd[idx]!;
      if (idx < this.leafCount) {
        for (let i = start; i < end; i++) {
          const item = this.items[i]!;
          if (maxX >= item.minX && minX <= item.maxX && maxY >= item.minY && minY <= item.maxY) {
            out.push(item);
          }
        }
      } else {
        for (let c = start; c < end; c++) {
          const c4 = c * 4;
          if (maxX >= boxes[c4]! && minX <= boxes[c4 + 2]! && maxY >= boxes[c4 + 1]! && minY <= boxes[c4 + 3]!) {
            stack.push(c);
          }
        }
      }
    }
    return out;
  }
}

const GRID_KEY_BIAS = 0x400000;
const GRID_KEY_STRIDE = 0x800000;
const MAX_CELLS_PER_BOX = 16;

function cellKey(gx: number, gy: number): number {
  return (gx + GRID_KEY_BIAS) * GRID_KEY_STRIDE + (gy + GRID_KEY_BIAS);
}

/** Dynamic spatial hash grid for incremental screen-space box collision queries. */
export class BoxCollisionIndex {
  private readonly invCell: number;
  private coords = new Float64Array(128);
  private count = 0;
  private readonly buckets = new Map<number, number[]>();
  private readonly large: number[] = [];

  constructor(cellSize: number = 32) {
    this.invCell = 1 / Math.max(1, cellSize);
  }

  private overlapsAt(idx: number, minX: number, minY: number, maxX: number, maxY: number): boolean {
    const o = idx * 4;
    return (
      minX <= this.coords[o + 2]! &&
      maxX >= this.coords[o]! &&
      minY <= this.coords[o + 3]! &&
      maxY >= this.coords[o + 1]!
    );
  }

  private growIfNeeded(): void {
    const needed = (this.count + 1) * 4;
    if (needed <= this.coords.length) return;
    const next = new Float64Array(this.coords.length * 2);
    next.set(this.coords);
    this.coords = next;
  }

  insert(box: BBox): this {
    this.growIfNeeded();
    const id = this.count++;
    const o = id * 4;
    this.coords[o] = box.minX;
    this.coords[o + 1] = box.minY;
    this.coords[o + 2] = box.maxX;
    this.coords[o + 3] = box.maxY;
    const gx0 = Math.floor(box.minX * this.invCell);
    const gx1 = Math.floor(box.maxX * this.invCell);
    const gy0 = Math.floor(box.minY * this.invCell);
    const gy1 = Math.floor(box.maxY * this.invCell);
    if ((gx1 - gx0 + 1) * (gy1 - gy0 + 1) > MAX_CELLS_PER_BOX) {
      this.large.push(id);
      return this;
    }
    for (let gy = gy0; gy <= gy1; gy++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const key = cellKey(gx, gy);
        let list = this.buckets.get(key);
        if (!list) {
          list = [];
          this.buckets.set(key, list);
        }
        list.push(id);
      }
    }
    return this;
  }

  load(boxes: readonly BBox[]): this {
    for (let i = 0; i < boxes.length; i++) this.insert(boxes[i]!);
    return this;
  }

  all(): BBox[] {
    const out: BBox[] = new Array(this.count);
    for (let i = 0; i < this.count; i++) {
      const o = i * 4;
      out[i] = {
        minX: this.coords[o]!,
        minY: this.coords[o + 1]!,
        maxX: this.coords[o + 2]!,
        maxY: this.coords[o + 3]!,
      };
    }
    return out;
  }

  collides(box: BBox): boolean {
    const { minX, minY, maxX, maxY } = box;
    for (let i = 0; i < this.large.length; i++) {
      if (this.overlapsAt(this.large[i]!, minX, minY, maxX, maxY)) return true;
    }
    const gx0 = Math.floor(minX * this.invCell);
    const gx1 = Math.floor(maxX * this.invCell);
    const gy0 = Math.floor(minY * this.invCell);
    const gy1 = Math.floor(maxY * this.invCell);
    if ((gx1 - gx0 + 1) * (gy1 - gy0 + 1) > MAX_CELLS_PER_BOX * 4) {
      for (let id = 0; id < this.count; id++) {
        if (this.overlapsAt(id, minX, minY, maxX, maxY)) return true;
      }
      return false;
    }
    for (let gy = gy0; gy <= gy1; gy++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const list = this.buckets.get(cellKey(gx, gy));
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          if (this.overlapsAt(list[i]!, minX, minY, maxX, maxY)) return true;
        }
      }
    }
    return false;
  }
}
