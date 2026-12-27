/** Claims about biome paint in a save file (#23): it is stored packed, so a painted world stays a small file. */
import { describe, expect, it } from 'vitest';
import type { WorldEdit } from '@fantasy-maps/core';
import { worldSettingsSlice, type WorldRecipe } from '../src/lib/persistence/slices/index';
import { buildSave, parseSave, serializeSave } from '../src/lib/saves/format';

const FP = 'fp-1';
const LAND = '0123456789abcdef';
const rename: WorldEdit = { kind: 'rename', entity: 'polity', id: 3, was: 'Aldor', name: 'Aldmoor' };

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

/** Paint over a `share` of a world of `cellCount` cells, each cell its own seeded biome. */
function scatteredPaint(cellCount: number, share: number): WorldEdit {
  const next = seeded(23);
  const cells: number[] = [];
  const biomes: number[] = [];
  for (let cell = 0; cell < cellCount; cell++) {
    if (next() >= share) continue;
    cells.push(cell);
    biomes.push(Math.floor(next() * 15));
  }
  return { kind: 'paintBiome', land: LAND, cells, biomes };
}

const recipe = (edits: WorldEdit[]): WorldRecipe => ({ base: { ...worldSettingsSlice.value, seed: 4401 }, edits });
const saved = (edits: WorldEdit[]): string => serializeSave(buildSave({ name: 'W', recipe: recipe(edits), fingerprint: FP }));
const altered = (text: string, fn: (o: any) => void): string => {
  const o = JSON.parse(text);
  fn(o);
  return JSON.stringify(o);
};

describe('a save file with biome paint', () => {
  it('holding many packed paints that each unpack to millions of cells is damaged, not unpacked', () => {
    // Fifteen bytes that say "4,194,304 neighbouring cells of one biome".
    const huge = btoa(String.fromCharCode(0x80, 0x80, 0x80, 0x02, 0, 0, 0x80, 0x80, 0x80, 0x02, 0, 0, 0x80, 0x80, 0x80, 0x02));
    const record = { kind: 'paintBiome', land: LAND, packed: huge };
    const text = altered(saved([scatteredPaint(100, 0.5)]), (o) => (o.recipe.edits = Array.from({ length: 2000 }, () => record)));
    expect(parseSave(text, FP).ok).toBe(false);
  });

  it('written as version 2 by hand still carries its paint packed as version 3', () => {
    const save = buildSave({ name: 'W', recipe: recipe([scatteredPaint(100, 0.5)]), fingerprint: FP });
    const text = serializeSave({ ...save, formatVersion: 2 });
    expect(JSON.parse(text).formatVersion).toBe(3);
    expect(parseSave(text, FP).ok).toBe(true);
  });

  it('of the largest world, painted cell by cell in whole or in part, is under 300 KB and opens as the same recipe', () => {
    for (const share of [1, 0.75, 0.5]) {
      const edits = [scatteredPaint(200_000, share), rename];
      const text = saved(edits);
      expect(new TextEncoder().encode(text).length, `share ${share}`).toBeLessThan(300_000);
      const r = parseSave(text, FP);
      expect(r.ok && r.save.recipe, `share ${share}`).toEqual(recipe(edits));
    }
  });

  it('is a version 3 file, and a save without paint stays version 2', () => {
    expect(JSON.parse(saved([scatteredPaint(100, 0.5)])).formatVersion).toBe(3);
    expect(JSON.parse(saved([rename])).formatVersion).toBe(2);
    expect(JSON.parse(saved([])).formatVersion).toBe(2);
  });

  it('written out cell by cell, as version 2 files have it, still opens', () => {
    const paint = scatteredPaint(100, 0.5);
    const text = altered(saved([rename]), (o) => o.recipe.edits.unshift(paint));
    const r = parseSave(text, FP);
    expect(r.ok && r.save.recipe.edits).toEqual([paint, rename]);
  });

  it('is damaged when its packed paint is', () => {
    const text = saved([scatteredPaint(4000, 0.5)]);
    const packed: string = JSON.parse(text).recipe.edits[0].packed;
    const damage: [string, (o: any) => void][] = [
      ['text that is not base64', (o) => (o.recipe.edits[0].packed = 'not base64!')],
      ['base64 cut short', (o) => (o.recipe.edits[0].packed = packed.slice(0, -8))],
      ['no packed text', (o) => (o.recipe.edits[0].packed = '')],
      ['packed text that is not text', (o) => (o.recipe.edits[0].packed = 7)],
      ['both packed and unpacked cells', (o) => (o.recipe.edits[0].cells = [1])],
      ['a field of another kind', (o) => (o.recipe.edits[0].name = 'x')],
      ['a land that is not a fingerprint', (o) => (o.recipe.edits[0].land = 'nowhere')],
      ['a second packed paint', (o) => o.recipe.edits.push(o.recipe.edits[0])],
    ];
    for (const [name, fn] of damage) {
      const r = parseSave(altered(text, fn), FP);
      expect(r.ok, name).toBe(false);
    }
  });
});
