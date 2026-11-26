import { afterEach, describe, expect, it } from 'vitest';
import { markLoad, measureLoad } from '../src/lib/perf-marks';

afterEach(() => {
  performance.clearMarks();
  performance.clearMeasures();
});

describe('load timing marks', () => {
  // The marks are only instrumentation, so a missing one must never break the app.
  it('measuring between marks that were never set does nothing, and does not throw', () => {
    markLoad('boot');
    expect(() => measureLoad('x', 'missing-start', 'missing-end')).not.toThrow();
    expect(performance.getEntriesByName('fm:x', 'measure')).toHaveLength(0);
  });
});
