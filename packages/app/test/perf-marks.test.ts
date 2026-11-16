import { afterEach, describe, expect, it } from 'vitest';
import { markLoad, measureLoad } from '../src/lib/perf-marks';

afterEach(() => {
  performance.clearMarks();
  performance.clearMeasures();
});

describe('perf marks', () => {
  it('prefixes marks with fm:', () => {
    markLoad('boot');
    expect(performance.getEntriesByName('fm:boot', 'mark')).toHaveLength(1);
  });

  it('measures between two fm: marks', () => {
    markLoad('a');
    markLoad('b');
    measureLoad('a-to-b', 'a', 'b');
    const [m] = performance.getEntriesByName('fm:a-to-b', 'measure');
    expect(m).toBeDefined();
    expect(m!.duration).toBeGreaterThanOrEqual(0);
  });

  it('does not throw when a mark is missing', () => {
    expect(() => measureLoad('x', 'missing-start', 'missing-end')).not.toThrow();
    expect(performance.getEntriesByName('fm:x', 'measure')).toHaveLength(0);
  });
});
