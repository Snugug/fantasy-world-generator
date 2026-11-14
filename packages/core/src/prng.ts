export interface Prng {
  next(): number;
  range(min: number, max: number): number;
  int(minIncl: number, maxIncl: number): number;
  pick<T>(items: readonly T[]): T;
}

function murmurMix32(h: number): number {
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

export function deriveSeed(parentSeed: number, scopeKey: string): number {
  let h = (parentSeed >>> 0) ^ 0x9e3779b9;
  for (let i = 0; i < scopeKey.length; i++) {
    h = Math.imul(h ^ scopeKey.charCodeAt(i), 0x01000193);
  }
  return murmurMix32(h);
}

export function createPrng(seed: number): Prng {
  let a = murmurMix32(seed ^ 0x1f123bb5);
  let b = murmurMix32(seed ^ 0x5f356495);
  let c = murmurMix32(seed ^ 0x7f4a7c15);
  let d = murmurMix32(seed ^ 0x9e3779b9);

  const next = (): number => {
    a >>>= 0;
    b >>>= 0;
    c >>>= 0;
    d >>>= 0;
    const t = (a + b) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    d = (d + 1) | 0;
    const res = (t + d) | 0;
    c = (c + res) | 0;
    return (res >>> 0) / 4294967296;
  };

  return {
    next,
    range(min: number, max: number): number {
      return min + (max - min) * next();
    },
    int(minIncl: number, maxIncl: number): number {
      return minIncl + Math.floor(next() * (maxIncl - minIncl + 1));
    },
    pick<T>(items: readonly T[]): T {
      if (items.length === 0) {
        throw new Error('Cannot pick from an empty array');
      }
      return items[Math.floor(next() * items.length)]!;
    },
  };
}
