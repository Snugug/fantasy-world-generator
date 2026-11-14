/// <reference path="./vendor-types.d.ts" />
import RBush from 'rbush';
import type { VtLikeFeature } from './polygon-buffer.js';
import type { SdfGlyphAtlas } from './sdf-atlas.js';

export interface SymbolGpuBuffers {
  // 10 floats/vertex: [anchorX, anchorY, offsetX, offsetY, u, v, fontSize, haloWidth, priority, category]
  vertices: Float32Array;
  indices: Uint32Array;
}

interface BBoxItem {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function layoutTileSymbols(
  features: ReadonlyArray<VtLikeFeature>,
  atlas: SdfGlyphAtlas,
): SymbolGpuBuffers {
  const sorted = [...features]
    .filter((f) => f.type === 1 && typeof f.tags?.name === 'string')
    .sort(
      (a, b) =>
        Number(b.tags?.priority ?? b.tags?.category ?? 0) -
        Number(a.tags?.priority ?? a.tags?.category ?? 0),
    );

  const collisionTree = new RBush<BBoxItem>();
  const verts: number[] = [];
  const indices: number[] = [];
  let vBase = 0;

  for (const f of sorted) {
    const name = String(f.tags?.name ?? '');
    if (!name) continue;
    const pt = f.geometry[0] as [number, number] | undefined;
    if (!pt) continue;

    const category = Number(f.tags?.category ?? 1);
    const priority = Number(f.tags?.priority ?? category);
    const fontSize = category >= 4 ? 17 : category === 3 ? 14 : category === 2 ? 12 : 10.5;
    const scale = fontSize / 24;
    const haloWidth = category >= 3 ? 1.8 : 1.3;

    let totalAdvance = 0;
    for (const ch of name) {
      totalAdvance += (atlas.glyphs[ch]?.glyphAdvance ?? 12) * scale;
    }

    // Approximate collision box in 0..4096 tile space (assuming ~512 CSS px/tile -> 8 tile units/px)
    const pxToTile = 8;
    const halfW = (totalAdvance * 0.5 + 6) * pxToTile;
    const halfH = (fontSize * 0.65 + 4) * pxToTile;
    const box: BBoxItem = {
      minX: pt[0] - halfW,
      minY: pt[1] - halfH,
      maxX: pt[0] + halfW,
      maxY: pt[1] + halfH,
    };

    if (collisionTree.collides(box)) continue;
    collisionTree.insert(box);

    let cursorX = -totalAdvance * 0.5;
    const baselineY = -10; // Offset slightly above settlement dot

    for (const ch of name) {
      const g = atlas.glyphs[ch];
      if (!g) {
        cursorX += 8 * scale;
        continue;
      }

      const x0 = cursorX + (g.glyphLeft - 3) * scale;
      const y0 = baselineY - (g.glyphTop + 3) * scale;
      const x1 = x0 + g.width * scale;
      const y1 = y0 + g.height * scale;

      verts.push(
        pt[0], pt[1], x0, y0, g.u0, g.v0, fontSize, haloWidth, priority, category,
        pt[0], pt[1], x1, y0, g.u1, g.v0, fontSize, haloWidth, priority, category,
        pt[0], pt[1], x1, y1, g.u1, g.v1, fontSize, haloWidth, priority, category,
        pt[0], pt[1], x0, y1, g.u0, g.v1, fontSize, haloWidth, priority, category,
      );
      indices.push(vBase, vBase + 1, vBase + 2, vBase, vBase + 2, vBase + 3);
      vBase += 4;
      cursorX += g.glyphAdvance * scale;
    }
  }

  return {
    vertices: Float32Array.from(verts),
    indices: Uint32Array.from(indices),
  };
}
