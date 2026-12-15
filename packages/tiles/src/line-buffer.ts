import { resolveClippedLineStartDist } from './line-buffer-dist.js';
import type { VtLikeFeature } from './polygon-buffer.js';
import { serviceLaneCode } from './service-stripes.js';

export interface LineGpuBuffers {
  // 10 floats/vertex: [posX, posY, extrudeX, extrudeY, distAlong, sideSign, featureId, category, scalarA, scalarB]
  vertices: Float32Array;
  indices: Uint32Array;
}

const MAX_MITER_LENGTH = 2.5;

const EMPTY_LINE_F32 = new Float32Array(0);
const EMPTY_LINE_U32 = new Uint32Array(0);

export function extrudeVtLines(features: ReadonlyArray<VtLikeFeature>): LineGpuBuffers {
  if (features.length === 0) {
    return { vertices: EMPTY_LINE_F32, indices: EMPTY_LINE_U32 };
  }
  let vertCap = 256 * 10;
  let vertLen = 0;
  let verts = new Float32Array(vertCap);
  let idxCap = 512;
  let idxLen = 0;
  let indices = new Uint32Array(idxCap);
  let vCount = 0;

  const ensureVerts = (needed: number): void => {
    if (vertLen + needed <= vertCap) return;
    while (vertCap < vertLen + needed) vertCap *= 2;
    const next = new Float32Array(vertCap);
    next.set(verts.subarray(0, vertLen));
    verts = next;
  };

  const ensureIndices = (needed: number): void => {
    if (idxLen + needed <= idxCap) return;
    while (idxCap < idxLen + needed) idxCap *= 2;
    const next = new Uint32Array(idxCap);
    next.set(indices.subarray(0, idxLen));
    indices = next;
  };

  for (let fi = 0; fi < features.length; fi++) {
    const f = features[fi]!;
    if (f.type !== 2) continue;
    const lines = f.geometry as Array<Array<[number, number]>>;
    const fid = typeof f.id === 'number' ? f.id : Number(f.id ?? 0) || 0;
    const cat = Number(f.tags?.category ?? 0);
    const scalarA = Number(f.tags?.scalarA ?? 1);
    const scalarB = Number(f.tags?.scalarB ?? 0);
    const isTaperedRiver = Number(f.tags?.isTaperedRiver ?? 0) === 1;
    const widthStart = Number(f.tags?.widthStart ?? scalarB);
    const widthEnd = Number(f.tags?.widthEnd ?? scalarA);
    const blendStart = Number(f.tags?.blendStart ?? 0);
    const blendEnd = Number(f.tags?.blendEnd ?? 0);
    const rawClipStart = Number(f.tags?.mapbox_clip_start ?? 0);
    const rawClipEnd = Number(f.tags?.mapbox_clip_end ?? 1);
    const clipStart = Number.isFinite(rawClipStart) ? rawClipStart : 0;
    const clipEnd = Number.isFinite(rawClipEnd) ? rawClipEnd : 1;
    const runStartDists = Array.isArray(f.tags?.runStartDists)
      ? (f.tags.runStartDists as readonly number[])
      : undefined;
    // Rail tunnels: scalarB = 1 + (start is a portal) + 2 * (end is a portal), where an end the
    // tile clipped away is not a portal; scalarA per vertex becomes the distance left to the end
    // of the piece, so the shader can draw the far portal tick.
    const isTunnel = Number(f.tags?.tunnel ?? 0) === 1;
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
    const stationService = Number(f.tags?.stationService ?? 0) === 1;
    const copyCount = lanes > 0 ? 2 : 1;
    const copy0 =
      lanes > 0
        ? serviceLaneCode(1, scalarB, lanes, band, Number(f.tags?.stationThrough ?? 0) === 1)
        : null;
    const copy1 =
      lanes > 0
        ? serviceLaneCode(2, scalarB, lanes, band, Number(f.tags?.stationThrough ?? 0) === 1)
        : null;
    const pts: Array<[number, number]> = [];
    for (let ci = 0; ci < copyCount; ci++) {
      const copyCode = ci === 0 ? copy0 : copy1;
      for (let li = 0; li < lines.length; li++) {
        const rawPts = lines[li]!;
        // Deduplicate zero-length consecutive points (reusing `pts` array across lines/copies).
        pts.length = 0;
      let lastX = 0;
      let lastY = 0;
      for (let pi = 0; pi < rawPts.length; pi++) {
        const p = rawPts[pi]!;
        if (pts.length === 0) {
          pts.push(p);
          lastX = p[0];
          lastY = p[1];
        } else {
          const dx = p[0] - lastX;
          const dy = p[1] - lastY;
          if (dx * dx + dy * dy > 1e-6) {
            pts.push(p);
            lastX = p[0];
            lastY = p[1];
          }
        }
      }
      const pLen = pts.length;
      if (pLen < 2) continue;

      let totalLen = 0;
      const needTotalLen = isTaperedRiver || isTunnel || (runStartDists === undefined && clipStart > 1e-9 && clipEnd - clipStart > 1e-6);
      if (needTotalLen) {
        for (let i = 1; i < pLen; i++) {
          const dx = pts[i]![0] - pts[i - 1]![0];
          const dy = pts[i]![1] - pts[i - 1]![1];
          totalLen += Math.sqrt(dx * dx + dy * dy);
        }
      }

      const startDist = resolveClippedLineStartDist(runStartDists, li, clipStart, clipEnd, totalLen);
      let localDist = 0;
      let prevLeftV = -1;
      let prevRightV = -1;

      const emitVertex = (
        x: number,
        y: number,
        ex: number,
        ey: number,
        dist: number,
        sideSign: number,
        vA: number,
        vB: number,
      ): number => {
        ensureVerts(10);
        const idx = vCount++;
        verts[vertLen++] = x;
        verts[vertLen++] = y;
        verts[vertLen++] = ex;
        verts[vertLen++] = ey;
        verts[vertLen++] = dist;
        verts[vertLen++] = sideSign;
        verts[vertLen++] = fid;
        verts[vertLen++] = cat;
        verts[vertLen++] = vA;
        verts[vertLen++] = vB;
        return idx;
      };

      const pushTri = (a: number, b: number, c: number): void => {
        ensureIndices(3);
        indices[idxLen++] = a;
        indices[idxLen++] = b;
        indices[idxLen++] = c;
      };

      for (let i = 0; i < pLen; i++) {
        const curr = pts[i]!;
        const cx = curr[0];
        const cy = curr[1];
        let hasPrev = false;
        let dpX = 0;
        let dpY = 0;
        let lenPrev = Infinity;
        let hasNext = false;
        let dnX = 0;
        let dnY = 0;
        let lenNext = Infinity;

        if (i > 0) {
          const prev = pts[i - 1]!;
          const dx = cx - prev[0];
          const dy = cy - prev[1];
          const l = Math.sqrt(dx * dx + dy * dy);
          lenPrev = l;
          localDist += l;
          const invL = l > 0 ? 1 / l : 1;
          dpX = dx * invL;
          dpY = dy * invL;
          hasPrev = true;
        }
        const distAlong = startDist + localDist;
        if (i < pLen - 1) {
          const next = pts[i + 1]!;
          const dx = next[0] - cx;
          const dy = next[1] - cy;
          const l = Math.sqrt(dx * dx + dy * dy);
          lenNext = l;
          const invL = l > 0 ? 1 / l : 1;
          dnX = dx * invL;
          dnY = dy * invL;
          hasNext = true;
        }

        let vertexScalarA = scalarA;
        let vertexScalarB = copyCode ?? scalarB;
        if (isTaperedRiver) {
          const tLocal = totalLen > 0 ? localDist / totalLen : 0;
          const tGlobal = Math.max(0, Math.min(1, clipStart + tLocal * (clipEnd - clipStart)));
          vertexScalarA = widthStart + (widthEnd - widthStart) * tGlobal;
          vertexScalarB = blendStart + (blendEnd - blendStart) * tGlobal;
        }
        if (stationService) vertexScalarB = (curr as unknown as number[])[2] ?? scalarB;
        if (isTunnel) {
          vertexScalarA = Math.max(0, totalLen - localDist);
          vertexScalarB = tunnelCode;
        }

        const dirDot = hasPrev && hasNext ? dpX * dnX + dpY * dnY : 1;
        const minSegLen = Math.min(lenPrev, lenNext);
        // Apply fold-free bevel / 2-segment round joins to ALL polyline layers whenever turning > 25 deg
        // (or on dense fractal segments < 12 tu where sharp miters would fold into bowtie quads!).
        if (hasPrev && hasNext && (dirDot < 0.906 || (minSegLen < 12 && dirDot < 0.995))) {
          const n1x = -dpY;
          const n1y = dpX;
          const n2x = -dnY;
          const n2y = dnX;
          let nmx = n1x + n2x;
          let nmy = n1y + n2y;
          const nmLen = Math.sqrt(nmx * nmx + nmy * nmy);
          if (nmLen < 1e-4) {
            nmx = dpX;
            nmy = dpY;
          } else {
            nmx /= nmLen;
            nmy /= nmLen;
          }
          const cross = dpX * dnY - dpY * dnX;
          // On short segments (e.g. dense fractal lake rings at z8..z9) or acute reversals,
          // disconnect incoming/outgoing quads at perpendicular normals with a center-anchored round
          // fan so extruded triangles can NEVER invert into bowties at any line width.
          const useCenterBevel = minSegLen < 16 || dirDot <= -0.25;

          if (useCenterBevel) {
            const vL1 = emitVertex(cx, cy, -n1x, -n1y, distAlong, -1, vertexScalarA, vertexScalarB);
            const vR1 = emitVertex(cx, cy, n1x, n1y, distAlong, 1, vertexScalarA, vertexScalarB);
            if (prevLeftV >= 0) {
              pushTri(prevLeftV, prevRightV, vL1);
              pushTri(prevRightV, vR1, vL1);
            }
            const vC = emitVertex(cx, cy, 0, 0, distAlong, 0, vertexScalarA, vertexScalarB);
            const vL2 = emitVertex(cx, cy, -n2x, -n2y, distAlong, -1, vertexScalarA, vertexScalarB);
            const vR2 = emitVertex(cx, cy, n2x, n2y, distAlong, 1, vertexScalarA, vertexScalarB);
            if (cross > 0) {
              const vOutM = emitVertex(cx, cy, -nmx, -nmy, distAlong, -1, vertexScalarA, vertexScalarB);
              pushTri(vL1, vC, vOutM);
              pushTri(vOutM, vC, vL2);
            } else {
              const vOutM = emitVertex(cx, cy, nmx, nmy, distAlong, 1, vertexScalarA, vertexScalarB);
              pushTri(vC, vR1, vOutM);
              pushTri(vC, vOutM, vR2);
            }
            prevLeftV = vL2;
            prevRightV = vR2;
          } else {
            const miterDot = Math.max(0.55, nmx * n1x + nmy * n1y);
            const innerScale = Math.min(1.4, 1 / miterDot);
            const inX = nmx * innerScale;
            const inY = nmy * innerScale;

            if (cross > 0) {
              // CCW turn: right (+n) is inner corner, left (-n) is outer bend
              const vIn = emitVertex(cx, cy, inX, inY, distAlong, 1, vertexScalarA, vertexScalarB);
              const vOut1 = emitVertex(cx, cy, -n1x, -n1y, distAlong, -1, vertexScalarA, vertexScalarB);
              const vOutM = emitVertex(cx, cy, -nmx, -nmy, distAlong, -1, vertexScalarA, vertexScalarB);
              const vOut2 = emitVertex(cx, cy, -n2x, -n2y, distAlong, -1, vertexScalarA, vertexScalarB);
              if (prevLeftV >= 0) {
                pushTri(prevLeftV, prevRightV, vOut1);
                pushTri(prevRightV, vIn, vOut1);
              }
              pushTri(vOut1, vIn, vOutM);
              pushTri(vOutM, vIn, vOut2);
              prevLeftV = vOut2;
              prevRightV = vIn;
            } else {
              // CW turn: left (-n) is inner corner, right (+n) is outer bend
              const vIn = emitVertex(cx, cy, -inX, -inY, distAlong, -1, vertexScalarA, vertexScalarB);
              const vOut1 = emitVertex(cx, cy, n1x, n1y, distAlong, 1, vertexScalarA, vertexScalarB);
              const vOutM = emitVertex(cx, cy, nmx, nmy, distAlong, 1, vertexScalarA, vertexScalarB);
              const vOut2 = emitVertex(cx, cy, n2x, n2y, distAlong, 1, vertexScalarA, vertexScalarB);
              if (prevLeftV >= 0) {
                pushTri(prevLeftV, prevRightV, vIn);
                pushTri(prevRightV, vOut1, vIn);
              }
              pushTri(vIn, vOut1, vOutM);
              pushTri(vIn, vOutM, vOut2);
              prevLeftV = vIn;
              prevRightV = vOut2;
            }
          }
          continue;
        }

        let ex = 0;
        let ey = 0;
        if (!hasPrev && hasNext) {
          ex = -dnY;
          ey = dnX;
        } else if (hasPrev && !hasNext) {
          ex = -dpY;
          ey = dpX;
        } else if (hasPrev && hasNext) {
          const n1x = -dpY;
          const n1y = dpX;
          const n2x = -dnY;
          const n2y = dnX;
          let mx = n1x + n2x;
          let my = n1y + n2y;
          const mLen = Math.sqrt(mx * mx + my * my);
          if (mLen < 1e-4) {
            ex = n1x;
            ey = n1y;
          } else {
            mx /= mLen;
            my /= mLen;
            const dot = Math.max(1 / MAX_MITER_LENGTH, mx * n1x + my * n1y);
            const scale = Math.min(MAX_MITER_LENGTH, 1 / dot);
            ex = mx * scale;
            ey = my * scale;
          }
        }

        const vL = emitVertex(cx, cy, -ex, -ey, distAlong, -1, vertexScalarA, vertexScalarB);
        const vR = emitVertex(cx, cy, ex, ey, distAlong, 1, vertexScalarA, vertexScalarB);
        if (prevLeftV >= 0) {
          pushTri(prevLeftV, prevRightV, vL);
          pushTri(prevRightV, vR, vL);
        }
        prevLeftV = vL;
        prevRightV = vR;
      }
      }
    }
  }

  return {
    vertices: vertLen === 0 ? new Float32Array(0) : verts.slice(0, vertLen),
    indices: idxLen === 0 ? new Uint32Array(0) : indices.slice(0, idxLen),
  };
}
