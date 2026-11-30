import type { LayoutTileSymbolsArgs } from './layout-tile-symbols-args.js';
import type { BBoxItem } from './symbol-gpu-buffers.js';
import RBush from 'rbush';

/** Part of `layoutTileSymbols`: `sorted`, `collisionTree`, `verts`, `indices`, `vBase`, `pxToTile` and what goes with them. */
export function layoutTileSymbolsEmitCenteredText(args: LayoutTileSymbolsArgs) {
  const { atlas, features, sharedCollisionTree } = args;
  const sorted = [...features]
    .filter((f) => f.type === 1 && typeof f.tags?.name === 'string')
    .sort(
      (a, b) =>
        Number(b.tags?.priority ?? b.tags?.category ?? 0) -
        Number(a.tags?.priority ?? a.tags?.category ?? 0),
    );
  const collisionTree = sharedCollisionTree ?? new RBush<BBoxItem>();
  const verts: number[] = [];
  const indices: number[] = [];
  const vBase = { now: 0 };
  // Approximate collision box in 0..4096 tile space (assuming ~512 CSS px/tile -> 8 tile units/px)
  const pxToTile = 8;
  const atlasBase = atlas.baseFontSize ?? 24;
  const atlasPad = atlas.buffer ?? (atlasBase >= 48 ? 12 : atlasBase >= 36 ? 4 : 3);
  const emitCenteredText = (
    pt: [number, number],
    inTileBounds: boolean,
    text: string,
    fontSize: number,
    haloWidth: number,
    tracking: number,
    priority: number,
    category: number,
    collisionScale: number,
  ): void => {
    const scale = fontSize / atlasBase;
    const fallbackAdvance = atlasBase * 0.5;
    const chars = Array.from(text);
    let totalAdvance = 0;
    chars.forEach((ch, idx) => {
      totalAdvance += (atlas.glyphs[ch]?.glyphAdvance ?? fallbackAdvance) * scale;
      if (idx < chars.length - 1) totalAdvance += tracking;
    });

    const halfW = (totalAdvance * 0.5 + 8) * collisionScale * pxToTile;
    const halfH = (fontSize * 0.65 + 5) * collisionScale * pxToTile;
    const box: BBoxItem = {
      minX: pt[0] - halfW,
      minY: pt[1] - halfH,
      maxX: pt[0] + halfW,
      maxY: pt[1] + halfH,
    };
    if (collisionTree.collides(box)) return;
    collisionTree.insert(box);
    if (!inTileBounds) return;

    let cursorX = -totalAdvance * 0.5;
    const baselineY = fontSize * 0.34;

    for (const ch of chars) {
      const g = atlas.glyphs[ch];
      if (!g) {
        cursorX += (atlasBase / 3) * scale + tracking;
        continue;
      }
      const x0 = cursorX + (g.glyphLeft - atlasPad) * scale;
      const y0 = baselineY - (g.glyphTop + atlasPad) * scale;
      const x1 = x0 + g.width * scale;
      const y1 = y0 + g.height * scale;

      verts.push(
        pt[0], pt[1], x0, y0, g.u0, g.v0, fontSize, haloWidth, priority, category,
        pt[0], pt[1], x1, y0, g.u1, g.v0, fontSize, haloWidth, priority, category,
        pt[0], pt[1], x1, y1, g.u1, g.v1, fontSize, haloWidth, priority, category,
        pt[0], pt[1], x0, y1, g.u0, g.v1, fontSize, haloWidth, priority, category,
      );
      indices.push(vBase.now, vBase.now + 1, vBase.now + 2, vBase.now, vBase.now + 2, vBase.now + 3);
      vBase.now += 4;
      cursorX += g.glyphAdvance * scale + tracking;
    }
  };
  return { atlasBase, atlasPad, collisionTree, emitCenteredText, indices, pxToTile, sorted, vBase, verts };
}

export type LayoutTileSymbolsEmitCenteredText = ReturnType<typeof layoutTileSymbolsEmitCenteredText>;
