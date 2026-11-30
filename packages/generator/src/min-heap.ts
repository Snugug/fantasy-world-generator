export class MinHeap {
  private readonly ids: number[] = [];
  private readonly keys: number[] = [];

  get size(): number {
    return this.ids.length;
  }

  clear(): void {
    this.ids.length = 0;
    this.keys.length = 0;
  }

  push(id: number, key: number): void {
    let idx = this.ids.length;
    this.ids.push(id);
    this.keys.push(key);
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      const pKey = this.keys[parent]!;
      const pId = this.ids[parent]!;
      if (key > pKey || (key === pKey && id >= pId)) break;
      this.ids[idx] = pId;
      this.keys[idx] = pKey;
      idx = parent;
    }
    this.ids[idx] = id;
    this.keys[idx] = key;
  }

  /** The key of the entry `pop` would return (NaN when empty). */
  peekKey(): number {
    return this.keys.length > 0 ? this.keys[0]! : NaN;
  }

  /** `pop` returning the id alone (-1 when empty): no object is made. Read the key first with `peekKey`. */
  popId(): number {
    const n = this.ids.length;
    if (n === 0) return -1;
    const topId = this.ids[0]!;
    this.removeTop(n);
    return topId;
  }

  pop(): { id: number; key: number } | undefined {
    const n = this.ids.length;
    if (n === 0) return undefined;
    const topId = this.ids[0]!;
    const topKey = this.keys[0]!;
    this.removeTop(n);
    return { id: topId, key: topKey };
  }

  private removeTop(n: number): void {
    const lastId = this.ids.pop()!;
    const lastKey = this.keys.pop()!;
    if (n > 1) {
      const len = n - 1;
      let idx = 0;
      while (true) {
        const left = (idx << 1) + 1;
        if (left >= len) break;
        const right = left + 1;
        let best = left;
        if (right < len) {
          const lKey = this.keys[left]!;
          const rKey = this.keys[right]!;
          if (rKey < lKey || (rKey === lKey && this.ids[right]! < this.ids[left]!)) {
            best = right;
          }
        }
        const bKey = this.keys[best]!;
        const bId = this.ids[best]!;
        if (lastKey < bKey || (lastKey === bKey && lastId <= bId)) break;
        this.ids[idx] = bId;
        this.keys[idx] = bKey;
        idx = best;
      }
      this.ids[idx] = lastId;
      this.keys[idx] = lastKey;
    }
  }
}
