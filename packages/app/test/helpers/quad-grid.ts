import type { MeshGraph } from '@fantasy-maps/core';

/** A grid mesh: square-cornered cells in rows (south to north) of columns (west to east). */
export type GridMesh = Pick<
  MeshGraph,
  | 'cellCount'
  | 'cellLon'
  | 'cellLat'
  | 'vertexLon'
  | 'vertexLat'
  | 'cellVertexOffsets'
  | 'cellVertexIds'
  | 'cellNeighborOffsets'
  | 'cellNeighborIds'
>;

/**
 * A `rows` x `cols` grid whose corner `(r, c)` is at `corner(r, c)` and whose cell `(r, c)` is
 * centred at `centre(r, c)`; each cell's neighbours are the cells below, above, west and east of it.
 */
function gridMesh(
  rows: number,
  cols: number,
  corner: (r: number, c: number) => [number, number],
  centre: (r: number, c: number) => [number, number],
): GridMesh {
  const vertexLon = new Float32Array((rows + 1) * (cols + 1));
  const vertexLat = new Float32Array((rows + 1) * (cols + 1));
  for (let r = 0; r <= rows; r++) {
    for (let c = 0; c <= cols; c++) {
      [vertexLon[r * (cols + 1) + c], vertexLat[r * (cols + 1) + c]] = corner(r, c);
    }
  }
  const cellCount = rows * cols;
  const cellLon = new Float32Array(cellCount);
  const cellLat = new Float32Array(cellCount);
  const cellVertexIds = new Uint32Array(cellCount * 4);
  const cellVertexOffsets = new Uint32Array(cellCount + 1);
  const cellNeighborOffsets = new Uint32Array(cellCount + 1);
  const nbIds: number[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const cid = r * cols + c;
      const v00 = r * (cols + 1) + c;
      cellVertexOffsets[cid] = cid * 4;
      cellVertexIds.set([v00, v00 + 1, v00 + cols + 2, v00 + cols + 1], cid * 4);
      [cellLon[cid], cellLat[cid]] = centre(r, c);
      cellNeighborOffsets[cid] = nbIds.length;
      if (r > 0) nbIds.push((r - 1) * cols + c);
      if (r < rows - 1) nbIds.push((r + 1) * cols + c);
      if (c > 0) nbIds.push(r * cols + (c - 1));
      if (c < cols - 1) nbIds.push(r * cols + (c + 1));
    }
  }
  cellVertexOffsets[cellCount] = cellCount * 4;
  cellNeighborOffsets[cellCount] = nbIds.length;
  const cellNeighborIds = new Uint32Array(nbIds);
  return { cellCount, cellLon, cellLat, vertexLon, vertexLat, cellVertexOffsets, cellVertexIds, cellNeighborOffsets, cellNeighborIds };
}

/** A `rows` x `cols` grid of square cells `step` degrees wide with a corner at (0, 0). */
export function quadGrid(rows: number, cols: number, step = 1): GridMesh {
  return gridMesh(
    rows,
    cols,
    (r, c) => [c * step, r * step],
    (r, c) => [(c + 0.5) * step, (r + 0.5) * step],
  );
}

/** A grid whose columns lie between the meridians `lons` and whose rows between the parallels `lats`. */
export function rectGrid(lons: number[], lats: number[]): GridMesh {
  return gridMesh(
    lats.length - 1,
    lons.length - 1,
    (r, c) => [lons[c]!, lats[r]!],
    (r, c) => [(lons[c]! + lons[c + 1]!) * 0.5, (lats[r]! + lats[r + 1]!) * 0.5],
  );
}
