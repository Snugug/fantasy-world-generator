import { Delaunay } from 'd3-delaunay';
import {
  createPrng,
  decomposeAspectId,
  deriveSeed,
  getFormatLandscapeRatio,
  lonLatToMercatorNormalized,
  mercatorNormalizedToLonLat,
  type GeoBounds,
  type LandmassTemplate,
  type MeshGraph,
  type WorldMeta,
} from '@fantasy-maps/core';

export function rotateSheetUvCw(
  u: number,
  v: number,
  rot: 0 | 1 | 2 | 3,
): [number, number] {
  switch (rot) {
    case 0:
      return [u, v];
    case 1:
      return [v, 1 - u];
    case 2:
      return [1 - u, 1 - v];
    case 3:
      return [1 - v, u];
  }
}

export function invertSheetUvRotation(
  su: number,
  sv: number,
  rot: 0 | 1 | 2 | 3,
): [number, number] {
  switch (rot) {
    case 0:
      return [su, sv];
    case 1:
      return [1 - sv, su];
    case 2:
      return [1 - su, 1 - sv];
    case 3:
      return [sv, 1 - su];
  }
}

export function projectSheetUvToBounds(
  su: number,
  sv: number,
  bounds: GeoBounds,
  nxMin: number,
  nySouth: number,
  spanNx: number,
  spanNy: number,
): [number, number] {
  const nx = nxMin + su * spanNx;
  const ny = nySouth + sv * spanNy;
  let [lon, lat] = mercatorNormalizedToLonLat(nx, ny);
  if (su <= 1e-6) lon = bounds.minLon;
  else if (su >= 1 - 1e-6) lon = bounds.maxLon;
  if (sv <= 1e-6) lat = bounds.minLat;
  else if (sv >= 1 - 1e-6) lat = bounds.maxLat;
  return [lon, lat];
}

export function evaluateTemplateMask(
  nx: number,
  ny: number,
  template: LandmassTemplate,
  fbmVal: number,
): number {
  const dx = (nx - 0.5) * 2;
  const dy = (ny - 0.5) * 2;
  const dist = Math.hypot(dx, dy);

  switch (template) {
    case 'continents':
    case 'continent':
      return 0.52 - 0.82 * dist * dist + 0.65 * fbmVal;
    case 'old-world':
      return 0.48 + 0.28 * dx - 0.32 * dy * dy + 0.6 * fbmVal;
    case 'pangea':
      return 0.68 - 0.72 * dist * dist + 0.55 * fbmVal;
    case 'archipelago':
      return 0.12 - 0.55 * dist * dist + 0.95 * fbmVal;
    case 'shattered':
      return 0.34 - 0.62 * dist * dist + 0.85 * fbmVal - 0.35 * Math.abs(Math.sin(dx * 3.1 + dy * 2.4));
    case 'fractious':
      return 0.44 - 0.35 * dist * dist + 0.8 * fbmVal - 0.28 * Math.cos(dx * 4.0 - dy * 3.2);
    case 'mediterranean':
    case 'inland-sea':
      return (
        0.42 -
        0.95 * Math.exp(-dist * dist * 4.5) -
        0.35 * Math.pow(Math.max(Math.abs(dx), Math.abs(dy)), 4) +
        0.55 * fbmVal
      );
    case 'peninsula':
      return 0.45 - 0.7 * Math.abs(dy + 0.25 * dx) - 0.35 * Math.max(0, dx - 0.3) + 0.55 * fbmVal;
    case 'isthmus': {
      const band = Math.abs(dy - 0.35 * Math.sin(dx * 2.2));
      return 0.38 - 1.15 * band + 0.5 * fbmVal;
    }
    case 'high-island':
      return 0.42 - 1.05 * dist * dist + 0.6 * fbmVal;
    case 'low-island':
      return 0.38 - 0.98 * dist * dist + 0.55 * fbmVal;
    case 'volcano':
      return 0.32 - 1.25 * dist * dist + 0.5 * fbmVal;
    case 'atoll': {
      const ring = Math.exp(-Math.pow(dist - 0.52, 2) * 18);
      return -0.22 + 0.68 * ring + 0.45 * fbmVal;
    }
    case 'taklamakan':
      return 0.62 - 0.38 * Math.exp(-dist * dist * 5.0) + 0.45 * fbmVal;
  }
}

export function buildMesh(meta: WorldMeta): MeshGraph {
  const rng = createPrng(deriveSeed(meta.worldSeed, 'stage:mesh'));
  const formatId =
    meta.params.formatId ?? decomposeAspectId(meta.params.aspectPreset ?? '16:9').format;
  const R = getFormatLandscapeRatio(formatId);

  // Uniform jittered grid in canonical landscape sheet space [0, R] x [0, 1]
  const target = Math.max(400, Math.round(meta.params.targetCellCount));
  const nyCount = Math.max(16, Math.round(Math.sqrt(target / R)));
  const nxCount = Math.max(16, Math.round(target / nyCount));
  const stepX = R / nxCount;
  const stepY = 1 / nyCount;

  const cellCount = nxCount * nyCount;
  let pts = new Float64Array(cellCount * 2);
  let nextPts = new Float64Array(cellCount * 2);
  let writeIdx = 0;
  for (let iy = 0; iy < nyCount; iy++) {
    for (let ix = 0; ix < nxCount; ix++) {
      pts[writeIdx++] = (ix + 0.12 + rng.next() * 0.76) * stepX;
      pts[writeIdx++] = (iy + 0.12 + rng.next() * 0.76) * stepY;
    }
  }

  // 1 pass at 18k+ cells preserves organic blue-noise irregularity in half the time; 2 passes below 18k
  const relaxPasses = target >= 18_000 ? 1 : 2;
  const minClampX = R * 1e-4;
  const maxClampX = R * (1 - 1e-4);
  const minClampY = 1e-4;
  const maxClampY = 1 - 1e-4;

  for (let pass = 0; pass < relaxPasses; pass++) {
    const delaunay = new Delaunay(pts);
    const voronoi = delaunay.voronoi([0, 0, R, 1]);
    for (let c = 0; c < cellCount; c++) {
      const poly = voronoi.cellPolygon(c);
      if (!poly || poly.length < 4) {
        nextPts[c * 2] = pts[c * 2]!;
        nextPts[c * 2 + 1] = pts[c * 2 + 1]!;
        continue;
      }
      const n = poly.length - 1;
      let area2 = 0;
      let cx = 0;
      let cy = 0;
      for (let i = 0; i < n; i++) {
        const p0 = poly[i]!;
        const p1 = poly[i + 1]!;
        const x0 = p0[0]!;
        const y0 = p0[1]!;
        const x1 = p1[0]!;
        const y1 = p1[1]!;
        const cross = x0 * y1 - x1 * y0;
        area2 += cross;
        cx += (x0 + x1) * cross;
        cy += (y0 + y1) * cross;
      }
      let outX: number;
      let outY: number;
      if (Math.abs(area2) > 1e-12) {
        const inv = 1 / (3 * area2);
        outX = cx * inv;
        outY = cy * inv;
      } else {
        let sx = 0;
        let sy = 0;
        for (let i = 0; i < n; i++) {
          sx += poly[i]![0]!;
          sy += poly[i]![1]!;
        }
        outX = sx / n;
        outY = sy / n;
      }
      nextPts[c * 2] = outX < minClampX ? minClampX : outX > maxClampX ? maxClampX : outX;
      nextPts[c * 2 + 1] = outY < minClampY ? minClampY : outY > maxClampY ? maxClampY : outY;
    }
    const swap = pts;
    pts = nextPts;
    nextPts = swap;
  }

  const delaunay = new Delaunay(pts);
  const voronoi = delaunay.voronoi([0, 0, R, 1]);

  const rawRot = meta.params.rotationQuarterTurns ?? (meta.params.orientation === 'portrait' ? 1 : 0);
  const rot = (((rawRot % 4) + 4) % 4) as 0 | 1 | 2 | 3;

  const { bounds } = meta;
  const [nxMin, nySouth] = lonLatToMercatorNormalized(bounds.minLon, bounds.minLat);
  const [nxMax, nyNorth] = lonLatToMercatorNormalized(bounds.maxLon, bounds.maxLat);
  const spanNx = nxMax - nxMin;
  const spanNy = nyNorth - nySouth;

  const cellLon = new Float32Array(cellCount);
  const cellLat = new Float32Array(cellCount);
  const canonicalCellU = new Float32Array(cellCount);
  const canonicalCellV = new Float32Array(cellCount);
  const cellBoundaryFlags = new Uint8Array(cellCount);

  // Deduplicate vertices in canonical [0, 1]^2 quantized space so vertexCount and CSR topology
  // are 100% identical across mapWidthKm, climateBand, temperatureOffsetC, and rotationQuarterTurns
  const vertexKeyMap = new Map<number, number>();
  const quantScale = 16_777_216;
  const KEY_STRIDE = 33_554_432;
  const invR = 1 / R;

  const vLons: number[] = [];
  const vLats: number[] = [];
  const cellVertexOffsets = new Uint32Array(cellCount + 1);
  const cellVertexList: number[] = [];

  const cellNeighborOffsets = new Uint32Array(cellCount + 1);
  const cellNeighborList: number[] = [];

  for (let c = 0; c < cellCount; c++) {
    const cu = pts[c * 2]! * invR;
    const cv = pts[c * 2 + 1]!;
    canonicalCellU[c] = cu;
    canonicalCellV[c] = cv;

    const [cSu, cSv] = rotateSheetUvCw(cu, cv, rot);
    const [cLon, cLat] = projectSheetUvToBounds(cSu, cSv, bounds, nxMin, nySouth, spanNx, spanNy);
    cellLon[c] = cLon;
    cellLat[c] = cLat;

    cellVertexOffsets[c] = cellVertexList.length;
    const poly = voronoi.cellPolygon(c);
    if (poly) {
      const ringLen = poly.length - 1;
      for (let i = 0; i < ringLen; i++) {
        const p = poly[i]!;
        const u = Math.max(0, Math.min(1, p[0]! * invR));
        const v = Math.max(0, Math.min(1, p[1]!));
        if (u <= 1e-5 || u >= 1 - 1e-5 || v <= 1e-5 || v >= 1 - 1e-5) {
          cellBoundaryFlags[c] = 1;
        }
        const qx = Math.round(u * quantScale);
        const qy = Math.round(v * quantScale);
        const key = qx * KEY_STRIDE + qy;
        let vid = vertexKeyMap.get(key);
        if (vid === undefined) {
          vid = vLons.length;
          vertexKeyMap.set(key, vid);
          const [vSu, vSv] = rotateSheetUvCw(u, v, rot);
          const [vLon, vLat] = projectSheetUvToBounds(
            vSu,
            vSv,
            bounds,
            nxMin,
            nySouth,
            spanNx,
            spanNy,
          );
          vLons.push(vLon);
          vLats.push(vLat);
        }
        cellVertexList.push(vid);
      }
    }

    cellNeighborOffsets[c] = cellNeighborList.length;
    for (const nb of delaunay.neighbors(c)) {
      cellNeighborList.push(nb);
    }
  }
  cellVertexOffsets[cellCount] = cellVertexList.length;
  cellNeighborOffsets[cellCount] = cellNeighborList.length;

  return {
    cellCount,
    vertexCount: vLons.length,
    cellLon,
    cellLat,
    vertexLon: Float32Array.from(vLons),
    vertexLat: Float32Array.from(vLats),
    cellVertexOffsets,
    cellVertexIds: Uint32Array.from(cellVertexList),
    cellNeighborOffsets,
    cellNeighborIds: Uint32Array.from(cellNeighborList),
    cellBoundaryFlags,
    canonicalCellU,
    canonicalCellV,
  };
}
