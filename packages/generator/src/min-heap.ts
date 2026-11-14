export class MinHeap {
  private readonly ids: number[] = [];
  private readonly keys: number[] = [];

  get size(): number {
    return this.ids.length;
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

  pop(): { id: number; key: number } | undefined {
    const n = this.ids.length;
    if (n === 0) return undefined;
    const topId = this.ids[0]!;
    const topKey = this.keys[0]!;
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
    return { id: topId, key: topKey };
  }
}
