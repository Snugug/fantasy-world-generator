/**
 * Resolves the starting arc-length offset (in tile units) for clipped polyline `lineIdx` so
 * repeating line patterns (sleepers, dashes, bridge planks, wall merlons) stay seamless across
 * tile boundaries for both custom clipped features (`runStartDists`) and `geojson-vt` lineMetrics.
 */
export function resolveClippedLineStartDist(
  runStartDists: readonly number[] | undefined,
  lineIdx: number,
  clipStart: number,
  clipEnd: number,
  localTotalLen: number,
): number {
  if (runStartDists !== undefined) {
    const d = runStartDists[lineIdx];
    return typeof d === 'number' && Number.isFinite(d) && d > 0 ? d : 0;
  }
  const clipSpan = clipEnd - clipStart;
  if (clipStart > 1e-9 && clipSpan > 1e-6 && localTotalLen > 0) {
    return localTotalLen * (clipStart / clipSpan);
  }
  return 0;
}

/** Deduplicates zero-length consecutive vertices into `out` and optionally returns total polyline length. */
export function dedupeLinePoints(
  rawPts: ReadonlyArray<[number, number]>,
  out: Array<[number, number]>,
  computeLen: boolean,
): number {
  out.length = 0;
  let lastX = 0;
  let lastY = 0;
  let totalLen = 0;
  for (let pi = 0; pi < rawPts.length; pi++) {
    const p = rawPts[pi]!;
    if (out.length === 0) {
      out.push(p);
      lastX = p[0];
      lastY = p[1];
    } else {
      const dx = p[0] - lastX;
      const dy = p[1] - lastY;
      const d2 = dx * dx + dy * dy;
      if (d2 > 1e-6) {
        out.push(p);
        if (computeLen) totalLen += Math.sqrt(d2);
        lastX = p[0];
        lastY = p[1];
      }
    }
  }
  return totalLen;
}
