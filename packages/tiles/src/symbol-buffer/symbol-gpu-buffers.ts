// `SymbolGpuBuffers`, `BBoxItem`.
export interface SymbolGpuBuffers {
  // 10 floats/vertex: [anchorX, anchorY, offsetX, offsetY, u, v, fontSize, haloWidth, priority, category]
  vertices: Float32Array;
  indices: Uint32Array;
}

export interface BBoxItem {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}
