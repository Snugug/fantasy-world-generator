import type { VtLikeFeature } from './polygon-buffer.js';
import { serviceLaneCode } from './service-stripes.js';

export interface LineGpuBuffers {
  // 10 floats/vertex: [posX, posY, extrudeX, extrudeY, distAlong, sideSign, featureId, category, scalarA, scalarB]
  vertices: Float32Array;
  indices: Uint32Array;
}

const MAX_MITER_LENGTH = 2.5;

export function extrudeVtLines(features: ReadonlyArray<VtLikeFeature>): LineGpuBuffers {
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
    const rawClipStart = Number(f.tags?.mapbox_clip_start ?? 0);
    const rawClipEnd = Number(f.tags?.mapbox_clip_end ?? 1);
    const clipStart = Number.isFinite(rawClipStart) ? rawClipStart : 0;
    const clipEnd = Number.isFinite(rawClipEnd) ? rawClipEnd : 1;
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
    const copies: Array<number | null> =
      lanes > 0
        ? [1, 2].map((copy) => serviceLaneCode(copy as 1 | 2, scalarB, lanes, band, Number(f.tags?.stationThrough ?? 0) === 1))
        : [null];
    const drawn = copies.flatMap((copyCode) => lines.map((rawPts) => ({ copyCode, rawPts })));
    for (const { copyCode, rawPts } of drawn) {
      // Deduplicate zero-length consecutive points
      const pts: Array<[number, number]> = [];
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
      if (isTaperedRiver || isTunnel) {
        for (let i = 1; i < pLen; i++) {
          const dx = pts[i]![0] - pts[i - 1]![0];
          const dy = pts[i]![1] - pts[i - 1]![1];
          totalLen += Math.sqrt(dx * dx + dy * dy);
        }
      }

      let distAlong = 0;
      const startV = vCount;
      ensureVerts(pLen * 20);

      for (let i = 0; i < pLen; i++) {
        const curr = pts[i]!;
        const cx = curr[0];
        const cy = curr[1];
        let hasPrev = false;
        let dpX = 0;
        let dpY = 0;
        let hasNext = false;
        let dnX = 0;
        let dnY = 0;

        if (i > 0) {
          const prev = pts[i - 1]!;
          const dx = cx - prev[0];
          const dy = cy - prev[1];
          const l = Math.sqrt(dx * dx + dy * dy);
          distAlong += l;
          const invL = l > 0 ? 1 / l : 1;
          dpX = dx * invL;
          dpY = dy * invL;
          hasPrev = true;
        }
        if (i < pLen - 1) {
          const next = pts[i + 1]!;
          const dx = next[0] - cx;
          const dy = next[1] - cy;
          const l = Math.sqrt(dx * dx + dy * dy);
          const invL = l > 0 ? 1 / l : 1;
          dnX = dx * invL;
          dnY = dy * invL;
          hasNext = true;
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

        let vertexScalarA = scalarA;
        if (isTaperedRiver) {
          const tLocal = totalLen > 0 ? distAlong / totalLen : 0;
          const tGlobal = clipStart + tLocal * (clipEnd - clipStart);
          vertexScalarA = scalarB + (scalarA - scalarB) * Math.max(0, Math.min(1, tGlobal));
        }
        let vertexScalarB = copyCode ?? scalarB;
        if (stationService) vertexScalarB = (curr as unknown as number[])[2] ?? scalarB;
        if (isTunnel) {
          vertexScalarA = Math.max(0, totalLen - distAlong);
          vertexScalarB = tunnelCode;
        }

        // Emit left (-1) and right (+1) extruded vertices
        verts[vertLen++] = cx;
        verts[vertLen++] = cy;
        verts[vertLen++] = -ex;
        verts[vertLen++] = -ey;
        verts[vertLen++] = distAlong;
        verts[vertLen++] = -1;
        verts[vertLen++] = fid;
        verts[vertLen++] = cat;
        verts[vertLen++] = vertexScalarA;
        verts[vertLen++] = vertexScalarB;

        verts[vertLen++] = cx;
        verts[vertLen++] = cy;
        verts[vertLen++] = ex;
        verts[vertLen++] = ey;
        verts[vertLen++] = distAlong;
        verts[vertLen++] = 1;
        verts[vertLen++] = fid;
        verts[vertLen++] = cat;
        verts[vertLen++] = vertexScalarA;
        verts[vertLen++] = vertexScalarB;
        vCount += 2;
      }

      const segCount = pLen - 1;
      ensureIndices(segCount * 6);
      for (let s = 0; s < segCount; s++) {
        const b = startV + s * 2;
        indices[idxLen++] = b;
        indices[idxLen++] = b + 1;
        indices[idxLen++] = b + 2;
        indices[idxLen++] = b + 1;
        indices[idxLen++] = b + 3;
        indices[idxLen++] = b + 2;
      }
    }
  }

  return {
    vertices: vertLen === 0 ? new Float32Array(0) : verts.slice(0, vertLen),
    indices: idxLen === 0 ? new Uint32Array(0) : indices.slice(0, idxLen),
  };
}
