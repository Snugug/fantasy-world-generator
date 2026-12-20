/**
 * Skyline rectangle packer for glyph atlas sprites.
 *
 * Places axis-aligned glyph boxes without overlap inside a compact atlas
 * texture by sorting tallest boxes first and dropping each into the lowest
 * horizontal skyline span where it fits.
 */

export interface PackableBox {
  w: number;
  h: number;
  x?: number;
  y?: number;
}

interface SkylineSpan {
  x: number;
  y: number;
  w: number;
}

/** Finds the lowest y at which a box of width `boxW` fits starting at skyline index `start`. */
function spanCeiling(skyline: readonly SkylineSpan[], start: number, boxW: number, targetW: number): number {
  const originX = skyline[start]!.x;
  if (originX + boxW > targetW) return -1;
  let remaining = boxW;
  let maxY = 0;
  for (let i = start; i < skyline.length && remaining > 0; i++) {
    const seg = skyline[i]!;
    if (seg.y > maxY) maxY = seg.y;
    remaining -= seg.w;
  }
  return remaining > 0 ? -1 : maxY;
}

/** Replaces the skyline interval `[placeX, placeX + boxW)` with a flat roof at `topY` and merges neighbors. */
function raiseSkyline(skyline: SkylineSpan[], start: number, boxW: number, topY: number): void {
  const placeX = skyline[start]!.x;
  const endX = placeX + boxW;
  let end = start;
  while (end < skyline.length && skyline[end]!.x + skyline[end]!.w <= endX) end++;
  const inserted: SkylineSpan[] = [{ x: placeX, y: topY, w: boxW }];
  if (end < skyline.length && skyline[end]!.x < endX) {
    const tail = skyline[end]!;
    inserted.push({ x: endX, y: tail.y, w: tail.x + tail.w - endX });
    end++;
  }
  skyline.splice(start, end - start, ...inserted);
  for (let i = Math.max(0, start - 1); i + 1 < skyline.length; ) {
    if (skyline[i]!.y === skyline[i + 1]!.y) {
      skyline[i]!.w += skyline[i + 1]!.w;
      skyline.splice(i + 1, 1);
    } else {
      i++;
    }
  }
}

/** Picks the skyline span that minimizes `y + box.h`, breaking ties by leftmost `x`. */
function chooseSkylineSlot(
  skyline: readonly SkylineSpan[],
  boxW: number,
  boxH: number,
  targetW: number,
): { index: number; y: number } {
  let bestIdx = 0;
  let bestY = Infinity;
  let bestTop = Infinity;
  for (let i = 0; i < skyline.length; i++) {
    const y = spanCeiling(skyline, i, boxW, targetW);
    if (y < 0) continue;
    const top = y + boxH;
    if (top < bestTop || (top === bestTop && y < bestY)) {
      bestTop = top;
      bestY = y;
      bestIdx = i;
    }
  }
  return { index: bestIdx, y: bestY };
}

/** Packs `boxes` in place (setting `x` and `y`) and returns the enclosing atlas dimensions. */
export function packGlyphBoxes<T extends PackableBox>(boxes: T[]): { width: number; height: number } {
  if (boxes.length === 0) return { width: 0, height: 0 };
  let totalArea = 0;
  let maxW = 0;
  for (const b of boxes) {
    totalArea += b.w * b.h;
    if (b.w > maxW) maxW = b.w;
  }
  const targetW = Math.max(Math.ceil(Math.sqrt(totalArea / 0.92)), maxW);
  const ordered = boxes.slice().sort((a, b) => b.h - a.h || b.w - a.w);
  const skyline: SkylineSpan[] = [{ x: 0, y: 0, w: targetW }];
  let width = 0;
  let height = 0;
  for (const box of ordered) {
    const slot = chooseSkylineSlot(skyline, box.w, box.h, targetW);
    const x = skyline[slot.index]!.x;
    box.x = x;
    box.y = slot.y;
    raiseSkyline(skyline, slot.index, box.w, slot.y + box.h);
    if (x + box.w > width) width = x + box.w;
    if (slot.y + box.h > height) height = slot.y + box.h;
  }
  return { width, height };
}
