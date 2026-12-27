import { describe, expect, it } from 'vitest';
import {
  cleanName,
  isWorldEdits,
  splitEdits,
  withoutPaint,
  withoutRename,
  withPaint,
  withRename,
  MAX_RENAME_EDITS,
  type WorldEdit,
} from '../src/index.js';
import { EDIT_FIXTURES } from './fixtures/world-edits.js';

const paint: WorldEdit = { kind: 'paintBiome', land: '0'.repeat(16), cells: [2, 5], biomes: [3, 3] };

describe('canonical world edit lists', () => {
  it.each(EDIT_FIXTURES)('$name: valid = $valid', ({ edits, valid }) => {
    expect(isWorldEdits(edits)).toBe(valid);
  });

  it('accepts 4,096 renames and no more', () => {
    const many = Array.from({ length: MAX_RENAME_EDITS + 1 }, (_, id) => ({ kind: 'rename', entity: 'polity', id, was: 'A', name: 'B' }));
    expect(isWorldEdits(many)).toBe(false);
    expect(isWorldEdits(many.slice(0, MAX_RENAME_EDITS))).toBe(true);
  });

  it('gives the same list whatever order the renames were made in', () => {
    const a = { id: 9, was: 'Nine', name: 'Novena' };
    const b = { id: 2, was: 'Two', name: 'Dyad' };
    const ab = withRename(withRename([paint], a), b);
    const ba = withRename(withRename([paint], b), a);
    expect(ab).toEqual(ba);
    expect(isWorldEdits(ab)).toBe(true);
    expect(ab.map((e) => (e.kind === 'rename' ? e.id : e.kind))).toEqual(['paintBiome', 2, 9]);
  });

  it('replaces the rename a country already has', () => {
    const once = withRename([], { id: 2, was: 'Two', name: 'Dyad' });
    expect(withRename(once, { id: 2, was: 'Two', name: 'Pair' })).toEqual([
      { kind: 'rename', entity: 'polity', id: 2, was: 'Two', name: 'Pair' },
    ]);
  });

  it('drops the rename when a country is given its generated name back', () => {
    const once = withRename([paint], { id: 2, was: 'Two', name: 'Dyad' });
    expect(withRename(once, { id: 2, was: 'Two', name: 'Two' })).toEqual([paint]);
    expect(withoutRename(once, 2)).toEqual([paint]);
  });

  it('splits a list into the edits generation needs and the ones applied to the finished world', () => {
    const edits = withRename([paint], { id: 2, was: 'Two', name: 'Dyad' });
    expect(splitEdits(edits)).toEqual({ generation: [paint], finish: [edits[1]] });
  });

  it('trims a name and refuses one that cannot be stored', () => {
    expect(cleanName('  Aldmoor ')).toBe('Aldmoor');
    expect(cleanName('   ')).toBeNull();
    expect(cleanName('x'.repeat(65))).toBeNull();
    expect(cleanName('Ald\u0007moor')).toBeNull();
  });
});

describe('painting biomes into an edit list', () => {
  const land = 'a'.repeat(16);
  const rename: WorldEdit = { kind: 'rename', entity: 'polity', id: 2, was: 'Two', name: 'Dyad' };

  it('starts the one paint record, first in the list, cells ascending', () => {
    expect(withPaint([rename], land, [9, 4], 3)).toEqual([{ kind: 'paintBiome', land, cells: [4, 9], biomes: [3, 3] }, rename]);
  });

  it('paints over earlier paint: the later biome wins, and other cells keep theirs', () => {
    const twice = withPaint(withPaint([rename], land, [4, 9], 3), land, [9, 1], 5);
    expect(twice).toEqual([{ kind: 'paintBiome', land, cells: [1, 4, 9], biomes: [5, 3, 5] }, rename]);
    expect(isWorldEdits(twice)).toBe(true);
  });

  it('paint for other land replaces the paint there was', () => {
    const other = 'b'.repeat(16);
    expect(withPaint(withPaint([], land, [4], 3), other, [7], 5)).toEqual([{ kind: 'paintBiome', land: other, cells: [7], biomes: [5] }]);
  });

  it('unpainting cells drops them, and the record with its last cell', () => {
    const painted = withPaint([rename], land, [1, 4, 9], 3);
    expect(withoutPaint(painted, [4, 12])).toEqual([{ kind: 'paintBiome', land, cells: [1, 9], biomes: [3, 3] }, rename]);
    expect(withoutPaint(painted, [1, 4, 9])).toEqual([rename]);
    expect(withoutPaint([rename], [1])).toEqual([rename]);
  });
});
