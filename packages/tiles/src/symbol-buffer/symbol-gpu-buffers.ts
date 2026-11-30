// `SymbolGpuBuffers`, `BBoxItem`, `SymbolBBoxItem`, `createSymbolCollisionTree`.
import RBush from 'rbush';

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

export type SymbolBBoxItem = BBoxItem;

export function createSymbolCollisionTree(): RBush<BBoxItem> {
  return new RBush<BBoxItem>();
}
