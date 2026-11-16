/** User Timing marks for the load path, all prefixed `fm:` so they group in DevTools. */
const PREFIX = 'fm:';

export function markLoad(name: string): void {
  try {
    performance.mark(PREFIX + name);
  } catch {
    // Instrumentation must never break the app.
  }
}

/** Measures between two earlier `markLoad` names; skipped if either mark is missing. */
export function measureLoad(name: string, start: string, end: string): void {
  try {
    performance.measure(PREFIX + name, PREFIX + start, PREFIX + end);
  } catch {
    // Missing mark or no User Timing support.
  }
}
