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
