/** Claims about packed biome paint (#23): the painted cells and biomes come back the same, in few bytes. */
import { describe, expect, it } from 'vitest';
import { CodecError, packPaint, unpackPaint, type Paint } from '../src/codec/index.js';

/** A seeded generator of numbers in [0, 1), so "random" paint is the same on every run. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Paint over a `share` of a world of `cellCount` cells, each cell its own seeded biome of `biomeCount`. */
function scattered(cellCount: number, share: number, biomeCount: number, seed: number): Paint {
  const next = seeded(seed);
  const cells: number[] = [];
  const biomes: number[] = [];
  for (let cell = 0; cell < cellCount; cell++) {
    if (next() >= share) continue;
    cells.push(cell);
    biomes.push(Math.floor(next() * biomeCount));
  }
  return { cells, biomes };
}

const stroke = (first: number, count: number, biome: number): Paint => ({
  cells: Array.from({ length: count }, (_, i) => first + i),
  biomes: new Array<number>(count).fill(biome),
});

describe('packed paint', () => {
  it.each<[string, Paint]>([
    ['one cell', { cells: [7], biomes: [3] }],
    ['a brush stroke of one biome', stroke(1200, 16000, 4)],
    ['two strokes of different biomes', { cells: [...stroke(10, 50, 2).cells, ...stroke(900, 70, 9).cells], biomes: [...stroke(10, 50, 2).biomes, ...stroke(900, 70, 9).biomes] }],
    ['a few far-apart cells', { cells: [0, 5, 70000, 4294967295], biomes: [0, 14, 7, 1] }],
    ['biome ids past fifteen', { cells: [1, 2, 3, 4], biomes: [255, 16, 0, 200] }],
    ['a quarter of a world, cell by cell', scattered(32000, 0.25, 15, 1)],
    ['most of a world, cell by cell', scattered(32000, 0.9, 15, 2)],
  ])('gives back %s unchanged', (_name, paint) => {
    expect(unpackPaint(packPaint(paint))).toEqual(paint);
  });

  it('packs a brush stroke into a few bytes', () => {
    expect(packPaint(stroke(1200, 16000, 4)).length).toBeLessThan(24);
  });

  it('packs the largest world painted cell by cell, in whole or in part, under 110 KB', () => {
    for (const share of [1, 0.75, 0.5, 0.1]) {
      expect(packPaint(scattered(200_000, share, 15, 23)).length, `share ${share}`).toBeLessThan(110_000);
    }
  });

  it('refuses damaged bytes', () => {
    const good = packPaint(scattered(4000, 0.5, 15, 5));
    const changed = (at: number, byte: number): Uint8Array => {
      const copy = good.slice();
      copy[at] = byte;
      return copy;
    };
    const damaged: [string, Uint8Array][] = [
      ['no bytes', new Uint8Array(0)],
      ['bytes cut short', good.subarray(0, good.length - 3)],
      ['bytes with more after the end', Uint8Array.of(...good, 0)],
      ['a cell count past the most a paint may hold', Uint8Array.of(0xff, 0xff, 0xff, 0xff, 0x7f, 0, 0)],
      ['an unknown layout', changed(2, 9)],
      ['a cell map that marks more cells than the paint holds', Uint8Array.of(2, 1, 0, 8, 0b0000_0111, 2, 1, 1)],
      ['a cell map that marks fewer', Uint8Array.of(2, 1, 0, 8, 0b0000_0001, 2, 1, 1)],
      ['a cell map that marks a cell past its end', Uint8Array.of(2, 1, 0, 3, 0b0001_0001, 2, 1, 1)],
    ];
    for (const [name, bytes] of damaged) expect(() => unpackPaint(bytes), name).toThrow(CodecError);
  });
});
