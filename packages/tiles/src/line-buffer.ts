import { dedupeLinePoints, resolveClippedLineStartDist } from './line-buffer-dist.js';
import { createLineStripCursor, emitStripPoint, LineMeshWriter, type LineStripCursor, moveCursorToPoint } from './line-strip.js';
import type { VtLikeFeature } from './polygon-buffer.js';
import { serviceLaneCode } from './service-stripes.js';

export interface LineGpuBuffers {
  // 10 floats/vertex: [posX, posY, extrudeX, extrudeY, distAlong, sideSign, featureId, category, scalarA, scalarB]
  vertices: Float32Array;
  indices: Uint32Array;
}

const EMPTY_LINE_F32 = new Float32Array(0);
const EMPTY_LINE_U32 = new Uint32Array(0);

/** How a line feature's tags say it is to be extruded. */
interface LineFeatureStyle {
  scalarA: number;
  scalarB: number;
  isTaperedRiver: boolean;
  widthStart: number;
  widthEnd: number;
  blendStart: number;
  blendEnd: number;
  /** The part of the whole line this tile's piece covers (`clipStart`/`clipEnd` line metrics). */
  clipStart: number;
  clipEnd: number;
  runStartDists: readonly number[] | undefined;
  isTunnel: boolean;
  isPassingLoop: boolean;
  tunnelCode: number;
  stationService: boolean;
  /** Whether the total length of each line is needed (for a taper, tunnel, passing loop or pattern phase). */
  needTotalLen: boolean;
  /** The scalarB code of each drawn copy of an open-line service piece; null for a line drawn once. */
  copy0: number | null;
  copy1: number | null;
}

/** Reads the extrusion style of line feature `f` from its tags. */
function lineFeatureStyle(f: VtLikeFeature): LineFeatureStyle {
  const scalarA = Number(f.tags?.scalarA ?? 1);
  const scalarB = Number(f.tags?.scalarB ?? 0);
  const isTaperedRiver = Number(f.tags?.isTaperedRiver ?? 0) === 1;
  const rawClipStart = Number(f.tags?.clipStart ?? f.tags?.mapbox_clip_start ?? 0);
  const rawClipEnd = Number(f.tags?.clipEnd ?? f.tags?.mapbox_clip_end ?? 1);
  const clipStart = Number.isFinite(rawClipStart) ? rawClipStart : 0;
  const clipEnd = Number.isFinite(rawClipEnd) ? rawClipEnd : 1;
  const runStartDists = Array.isArray(f.tags?.runStartDists)
    ? (f.tags.runStartDists as readonly number[])
    : undefined;
  // Rail tunnels: scalarB = 1 + (start is a portal) + 2 * (end is a portal), where an end the
  // tile clipped away is not a portal; scalarA per vertex becomes the distance left to the end
  // of the piece, so the shader can draw the far portal tick.
  const isTunnel = Number(f.tags?.tunnel ?? 0) === 1;
  const isPassingLoop = Number(f.tags?.passingLoop ?? 0) === 1;
  const tunnelCode = isTunnel
    ? 1 +
      (Number(f.tags?.portalStart ?? 0) === 1 && clipStart <= 1e-9 ? 1 : 0) +
      (Number(f.tags?.portalEnd ?? 0) === 1 && clipEnd >= 1 - 1e-9 ? 2 : 0)
    : 0;

  // Train services (service-stripes.ts): an open-line piece (`lanes` tagged) is drawn twice, its
  // trains each way on their own running track at street zoom, its scalarB the copy's code; a piece
  // along a station track (`stationService`) carries its code per point (the point's third value).
  const lanes = Number(f.tags?.lanes ?? 0);
  const band = Number(f.tags?.band ?? 0);
  const through = Number(f.tags?.stationThrough ?? 0) === 1;
  return {
    scalarA,
    scalarB,
    isTaperedRiver,
    widthStart: Number(f.tags?.widthStart ?? scalarB),
    widthEnd: Number(f.tags?.widthEnd ?? scalarA),
    blendStart: Number(f.tags?.blendStart ?? 0),
    blendEnd: Number(f.tags?.blendEnd ?? 0),
    clipStart,
    clipEnd,
    runStartDists,
    isTunnel,
    isPassingLoop,
    tunnelCode,
    stationService: Number(f.tags?.stationService ?? 0) === 1,
    needTotalLen:
      isTaperedRiver ||
      isTunnel ||
      isPassingLoop ||
      (runStartDists === undefined && clipStart > 1e-9 && clipEnd - clipStart > 1e-6),
    copy0: lanes > 0 ? serviceLaneCode(1, scalarB, lanes, band, through) : null,
    copy1: lanes > 0 ? serviceLaneCode(2, scalarB, lanes, band, through) : null,
  };
}

/** Sets the cursor's scalarA and scalarB for point `curr` of a line `totalLen` long drawn with `copyCode`. */
function setPointScalars(c: LineStripCursor, style: LineFeatureStyle, curr: [number, number], totalLen: number, copyCode: number | null): void {
  const { localDist } = c;
  let vertexScalarA = style.scalarA;
  let vertexScalarB = copyCode ?? style.scalarB;
  if (style.isTaperedRiver) {
    const tLocal = totalLen > 0 ? localDist / totalLen : 0;
    const tGlobal = Math.max(0, Math.min(1, style.clipStart + tLocal * (style.clipEnd - style.clipStart)));
    vertexScalarA = style.widthStart + (style.widthEnd - style.widthStart) * tGlobal;
    vertexScalarB = style.blendStart + (style.blendEnd - style.blendStart) * tGlobal;
  }
  if (style.stationService) vertexScalarB = (curr as unknown as number[])[2] ?? style.scalarB;
  if (style.isTunnel) {
    vertexScalarA = Math.max(0, totalLen - localDist);
    vertexScalarB = style.tunnelCode;
  } else if (style.isPassingLoop) {
    vertexScalarA = Math.min(localDist, Math.max(0, totalLen - localDist));
  }
  c.scalarA = vertexScalarA;
  c.scalarB = vertexScalarB;
}

/** Extrudes every line of feature `f` into `w`, once per drawn copy; `pts` is scratch space. */
function extrudeLineFeature(w: LineMeshWriter, c: LineStripCursor, f: VtLikeFeature, pts: Array<[number, number]>): void {
  const lines = f.geometry as Array<Array<[number, number]>>;
  w.fid = typeof f.id === 'number' ? f.id : Number(f.id ?? 0) || 0;
  w.cat = Number(f.tags?.category ?? 0);
  const style = lineFeatureStyle(f);
  const copyCount = style.copy0 !== null ? 2 : 1;
  for (let ci = 0; ci < copyCount; ci++) {
    const copyCode = ci === 0 ? style.copy0 : style.copy1;
    for (let li = 0; li < lines.length; li++) {
      const totalLen = dedupeLinePoints(lines[li]!, pts, style.needTotalLen);
      const pLen = pts.length;
      if (pLen < 2) continue;

      const startDist = resolveClippedLineStartDist(style.runStartDists, li, style.clipStart, style.clipEnd, totalLen);
      c.localDist = 0;
      c.prevLeftV = -1;
      c.prevRightV = -1;
      for (let i = 0; i < pLen; i++) {
        moveCursorToPoint(c, pts, i, pLen, startDist);
        setPointScalars(c, style, pts[i]!, totalLen, copyCode);
        emitStripPoint(w, c);
      }
    }
  }
}

export function extrudeVtLines(features: ReadonlyArray<VtLikeFeature>): LineGpuBuffers {
  if (features.length === 0) {
    return { vertices: EMPTY_LINE_F32, indices: EMPTY_LINE_U32 };
  }
  const w = new LineMeshWriter();
  const c = createLineStripCursor();
  const pts: Array<[number, number]> = [];
  for (let fi = 0; fi < features.length; fi++) {
    const f = features[fi]!;
    if (f.type !== 2) continue;
    extrudeLineFeature(w, c, f, pts);
  }
  return w.finish();
}
