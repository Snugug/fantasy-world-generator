// `fenceMaterialForStyle`, `expandBounds`, `CorridorSeg`, `clearanceBoxesOf`, `pushPolyBox`, `splitPolyAcrossSegments` and what goes with them.
import { splitPolyAgainstCorridorSegment } from '../cadastral-fields.js';
import type { Pt } from '../geom-helpers.js';
import type { CitySiteContext } from '../site-context.js';
import { dequantizeCityMeters, type WallMaterial } from '@fantasy-maps/core';

export function fenceMaterialForStyle(style: CitySiteContext['style']): WallMaterial {
  switch (style) {
    case 'greco-roman':
    case 'andean':
    case 'east-southern-african':
    case 'subterranean-hold':
      return 'dry-stone';
    case 'islamic-persianate':
    case 'egyptian-mesopotamian':
    case 'west-african':
    case 'puebloan':
      return 'mudbrick';
    default:
      return 'living-thorn';
  }
}

export function expandBounds(buf: Int16Array, padM: number, bounds: [number, number, number, number]): void {
  if (buf.length < 2) return;
  // Dequantizing and padding never reorder two values, so the extremes of the stored integers give the extremes in meters.
  let minQx = 32767;
  let minQy = 32767;
  let maxQx = -32768;
  let maxQy = -32768;
  for (let i = 0; i + 1 < buf.length; i += 2) {
    const qx = buf[i]!;
    const qy = buf[i + 1]!;
    if (qx < minQx) minQx = qx;
    if (qx > maxQx) maxQx = qx;
    if (qy < minQy) minQy = qy;
    if (qy > maxQy) maxQy = qy;
  }
  const minX = dequantizeCityMeters(minQx) - padM;
  const minY = dequantizeCityMeters(minQy) - padM;
  const maxX = dequantizeCityMeters(maxQx) + padM;
  const maxY = dequantizeCityMeters(maxQy) + padM;
  if (minX < bounds[0]) bounds[0] = minX;
  if (minY < bounds[1]) bounds[1] = minY;
  if (maxX > bounds[2]) bounds[2] = maxX;
  if (maxY > bounds[3]) bounds[3] = maxY;
}

export type CorridorSeg = [number, number, number, number, number];

/** Slack (m) covering float round-off when a clipped piece's vertices are bounded by its parent's box. */
const HULL_PAD_M = 1e-3;

/** Per segment `[minX - clear, maxX + clear, minY - clear, maxY + clear]`: the exact box the corridor clip/split helpers reject against. */
export function clearanceBoxesOf(segs: ReadonlyArray<CorridorSeg>): Float64Array {
  const out = new Float64Array(segs.length * 4);
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i]!;
    out[i * 4] = Math.min(s[0], s[2]) - s[4];
    out[i * 4 + 1] = Math.max(s[0], s[2]) + s[4];
    out[i * 4 + 2] = Math.min(s[1], s[3]) - s[4];
    out[i * 4 + 3] = Math.max(s[1], s[3]) + s[4];
  }
  return out;
}

export function pushPolyBox(poly: ReadonlyArray<Pt>, out: number[]): void {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i]!;
    if (p[0] < minX) minX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] > maxY) maxY = p[1];
  }
  out.push(minX, minY, maxX, maxY);
}

/**
 * Splits `initial` across every segment in order, exactly as calling `splitPolyAgainstCorridorSegment`
 * on every piece for every segment would, but skips the calls whose box test is known to reject:
 * a rejected piece passes through untouched, so only its copy is saved.
 */
export function splitPolyAcrossSegments(
  initial: Pt[],
  segs: ReadonlyArray<CorridorSeg>,
  boxes: Float64Array,
  minArea: number,
): Pt[][] {
  let pieces: Pt[][] = [initial];
  let pieceBoxes: number[] = [];
  pushPolyBox(initial, pieceBoxes);
  // Every later piece is a convex clip of `initial`, so it stays inside this padded box.
  const hullMinX = pieceBoxes[0]! - HULL_PAD_M;
  const hullMinY = pieceBoxes[1]! - HULL_PAD_M;
  const hullMaxX = pieceBoxes[2]! + HULL_PAD_M;
  const hullMaxY = pieceBoxes[3]! + HULL_PAD_M;
  for (let si = 0; si < segs.length && pieces.length > 0; si++) {
    const loX = boxes[si * 4]!;
    const hiX = boxes[si * 4 + 1]!;
    const loY = boxes[si * 4 + 2]!;
    const hiY = boxes[si * 4 + 3]!;
    if (hullMaxX < loX || hullMinX > hiX || hullMaxY < loY || hullMinY > hiY) continue;
    const seg = segs[si]!;
    let nextPieces: Pt[][] | null = null;
    let nextBoxes: number[] | null = null;
    for (let pi = 0; pi < pieces.length; pi++) {
      const b = pi * 4;
      if (
        pieceBoxes[b + 2]! < loX ||
        pieceBoxes[b]! > hiX ||
        pieceBoxes[b + 3]! < loY ||
        pieceBoxes[b + 1]! > hiY
      ) {
        if (nextPieces) {
          nextPieces.push(pieces[pi]!);
          nextBoxes!.push(pieceBoxes[b]!, pieceBoxes[b + 1]!, pieceBoxes[b + 2]!, pieceBoxes[b + 3]!);
        }
        continue;
      }
      if (!nextPieces) {
        nextPieces = pieces.slice(0, pi);
        nextBoxes = pieceBoxes.slice(0, b);
      }
      const sub = splitPolyAgainstCorridorSegment(pieces[pi]!, seg[0], seg[1], seg[2], seg[3], seg[4], minArea);
      for (let k = 0; k < sub.length; k++) {
        nextPieces.push(sub[k]!);
        pushPolyBox(sub[k]!, nextBoxes!);
      }
    }
    if (nextPieces) {
      pieces = nextPieces;
      pieceBoxes = nextBoxes!;
    }
  }
  return pieces;
}

/** Whether segments AB and CD properly cross (each strictly straddles the other's line). */
export function segsIntersect(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
): boolean {
  const d1 = (cy - ay) * (bx - ax) - (by - ay) * (cx - ax);
  const d2 = (dy - ay) * (bx - ax) - (by - ay) * (dx - ax);
  if (!((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0))) return false;
  const d3 = (ay - cy) * (dx - cx) - (dy - cy) * (ax - cx);
  const d4 = (by - cy) * (dx - cx) - (dy - cy) * (bx - cx);
  return (d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0);
}
