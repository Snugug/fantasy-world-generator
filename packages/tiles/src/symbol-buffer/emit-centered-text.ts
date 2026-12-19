import type { VtLikeFeature } from '../polygon-buffer.js';
import type { SdfGlyphAtlas } from '../sdf-atlas.js';
import type { LayoutTileSymbolsArgs } from './layout-tile-symbols-args.js';
import type { BBoxItem } from './symbol-gpu-buffers.js';
import { BoxCollisionIndex } from '../spatial-index/bbox-index.js';

/** Where centered text is written: its vertex and index arrays and the next vertex number. */
interface CenteredTextTarget {
  verts: number[];
  indices: number[];
  vBase: { now: number };
}

/** One centered text run: its anchor (tile units), glyph styling and vertical offset (px). */
interface CenteredTextRun {
  pt: [number, number];
  chars: string[];
  fontSize: number;
  haloWidth: number;
  tracking: number;
  priority: number;
  category: number;
  totalAdvance: number;
  baselineY: number;
}

/** Shifts (in title half-heights) tried, in order, to move a realm title off a marker it covers. */
const REALM_TITLE_SHIFTS = [-2, 2, -3, 3];

function emitCenteredGlyphs(target: CenteredTextTarget, atlas: SdfGlyphAtlas, atlasPad: number, run: CenteredTextRun): void {
  const { verts, indices, vBase } = target;
  const { pt, fontSize, haloWidth, tracking, priority, category, baselineY } = run;
  const atlasBase = atlas.baseFontSize ?? 24;
  const scale = fontSize / atlasBase;
  let cursorX = -run.totalAdvance * 0.5;
  for (const ch of run.chars) {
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
}

/** Part of `layoutTileSymbols`: `sorted`, `collisionTree`, `verts`, `indices`, `vBase`, `pxToTile` and what goes with them. */
export function layoutTileSymbolsEmitCenteredText(args: LayoutTileSymbolsArgs) {
  const { atlas, features, sharedCollisionTree, avoid } = args;
  const rank = (f: VtLikeFeature) => Number(f.tags?.priority ?? f.tags?.category ?? 0);
  const sorted = [...features].filter((f) => f.type === 1 && typeof f.tags?.name === 'string').sort((a, b) => rank(b) - rank(a));
  const collisionTree = sharedCollisionTree ?? new BoxCollisionIndex();
  const target: CenteredTextTarget = { verts: [], indices: [], vBase: { now: 0 } };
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

    const unit = collisionScale * pxToTile;
    const halfW = (totalAdvance * 0.5 + 8) * unit;
    const halfHPx = fontSize * 0.65 + 5;
    const boxAt = (dyPx: number): BBoxItem => ({
      minX: pt[0] - halfW,
      minY: pt[1] + (dyPx - halfHPx) * unit,
      maxX: pt[0] + halfW,
      maxY: pt[1] + (dyPx + halfHPx) * unit,
    });
    // A realm title never prints over a capital's star: it moves just above or below it.
    let dyPx = 0;
    if (category >= 4.5 && category < 5.5 && avoid?.collides(boxAt(0))) {
      const shift = REALM_TITLE_SHIFTS.find((k) => !avoid.collides(boxAt(k * halfHPx)));
      dyPx = shift === undefined ? 0 : shift * halfHPx;
    }
    const box = boxAt(dyPx);
    if (collisionTree.collides(box)) return;
    collisionTree.insert(box);
    if (!inTileBounds) return;
    const baselineY = fontSize * 0.34 + dyPx;
    emitCenteredGlyphs(target, atlas, atlasPad, {
      pt, chars, fontSize, haloWidth, tracking, priority, category, totalAdvance, baselineY,
    });
  };
  const { verts, indices, vBase } = target;
  return { atlasBase, atlasPad, collisionTree, emitCenteredText, indices, pxToTile, sorted, vBase, verts };
}

export type LayoutTileSymbolsEmitCenteredText = ReturnType<typeof layoutTileSymbolsEmitCenteredText>;
