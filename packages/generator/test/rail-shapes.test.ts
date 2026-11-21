import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { loadRailShape, railShapeDefects } from './helpers/rail-shapes.js';

/**
 * The oracle for the spaghetti measure (rail round 5 fix 2): rail cut from earlier rounds that the
 * owner rejected must fail it, and clean junctions, a crossing and a clean network must pass it.
 * These fixtures are labelled by eye; they are not edited to fit the measure.
 */

const DIR = fileURLToPath(new URL('./fixtures/rail-shapes/', import.meta.url));
const files = readdirSync(DIR).filter((f) => f.endsWith('.json')).sort();

describe('rail shapes: the spaghetti measure against labelled examples', () => {
  it('has bad and good examples', () => {
    expect(files.filter((f) => f.startsWith('bad-')).length).toBeGreaterThanOrEqual(4);
    expect(files.filter((f) => f.startsWith('good-junction-')).length).toBeGreaterThanOrEqual(3);
    expect(files.filter((f) => f.startsWith('good-crossing-')).length).toBeGreaterThanOrEqual(1);
  });

  it.each(files.filter((f) => f.startsWith('bad-')))('%s is spaghetti', (file) => {
    const fx = loadRailShape(DIR + file);
    expect(fx.verdict).toBe('bad');
    expect(railShapeDefects(fx.world, fx.focus), fx.label).not.toEqual([]);
  });

  it.each(files.filter((f) => f.startsWith('good-')))('%s is not spaghetti', (file) => {
    const fx = loadRailShape(DIR + file);
    expect(fx.verdict).toBe('good');
    expect(railShapeDefects(fx.world, fx.focus), fx.label).toEqual([]);
  });
});
