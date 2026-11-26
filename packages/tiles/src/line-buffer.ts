import type { VtLikeFeature } from './polygon-buffer.js';
import { serviceLaneCode } from './service-stripes.js';

export interface LineGpuBuffers {
  // 10 floats/vertex: [posX, posY, extrudeX, extrudeY, distAlong, sideSign, featureId, category, scalarA, scalarB]
  vertices: Float32Array;
  indices: Uint32Array;
}

const MAX_MITER_LENGTH = 2.5;

export function extrudeVtLines(features: ReadonlyArray<VtLikeFeature>): LineGpuBuffers {
  const verts: number[] = [];
  const indices: number[] = [];
  let vCount = 0;

  for (const f of features) {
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

    // Train services (service-stripes.ts): an open-line piece (`lanes` tagged) is drawn twice, a
    // stripe each way at street zoom, its scalarB the copy's code; a piece along a station track
    // (`stationService`) carries its code per point (the point's third value).
    const lanes = Number(f.tags?.lanes ?? 0);
    const stationService = Number(f.tags?.stationService ?? 0) === 1;
    const copies: Array<number | null> =
      lanes > 0 ? [1, 2].map((copy) => serviceLaneCode(copy as 1 | 2, scalarB, lanes, Number(f.tags?.stationThrough ?? 0) === 1)) : [null];
    const drawn = copies.flatMap((copyCode) => lines.map((rawPts) => ({ copyCode, rawPts })));
    for (const { copyCode, rawPts } of drawn) {
      // Deduplicate zero-length consecutive points
      const pts: Array<[number, number]> = [];
      for (const p of rawPts) {
        const last = pts[pts.length - 1];
        if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) > 1e-3) {
          pts.push(p);
        }
      }
      if (pts.length < 2) continue;

      let totalLen = 0;
      if (isTaperedRiver || isTunnel) {
        for (let i = 1; i < pts.length; i++) {
          totalLen += Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]);
        }
      }

      let distAlong = 0;
      const startV = vCount;

      for (let i = 0; i < pts.length; i++) {
        const curr = pts[i]!;
        if (i > 0) {
          const prev = pts[i - 1]!;
          distAlong += Math.hypot(curr[0] - prev[0], curr[1] - prev[1]);
        }

        let dirPrev: [number, number] | null = null;
        let dirNext: [number, number] | null = null;

        if (i > 0) {
          const dx = curr[0] - pts[i - 1]![0];
          const dy = curr[1] - pts[i - 1]![1];
          const l = Math.hypot(dx, dy) || 1;
          dirPrev = [dx / l, dy / l];
        }
        if (i < pts.length - 1) {
          const dx = pts[i + 1]![0] - curr[0];
          const dy = pts[i + 1]![1] - curr[1];
          const l = Math.hypot(dx, dy) || 1;
          dirNext = [dx / l, dy / l];
        }

        let ex = 0;
        let ey = 0;
        if (!dirPrev && dirNext) {
          ex = -dirNext[1];
          ey = dirNext[0];
        } else if (dirPrev && !dirNext) {
          ex = -dirPrev[1];
          ey = dirPrev[0];
        } else if (dirPrev && dirNext) {
          const n1x = -dirPrev[1],
            n1y = dirPrev[0];
          const n2x = -dirNext[1],
            n2y = dirNext[0];
          let mx = n1x + n2x;
          let my = n1y + n2y;
          const mLen = Math.hypot(mx, my);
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
        verts.push(curr[0], curr[1], -ex, -ey, distAlong, -1, fid, cat, vertexScalarA, vertexScalarB);
        verts.push(curr[0], curr[1], ex, ey, distAlong, 1, fid, cat, vertexScalarA, vertexScalarB);
        vCount += 2;
      }

      const segCount = pts.length - 1;
      for (let s = 0; s < segCount; s++) {
        const b = startV + s * 2;
        indices.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
      }
    }
  }

  return {
    vertices: Float32Array.from(verts),
    indices: Uint32Array.from(indices),
  };
}
