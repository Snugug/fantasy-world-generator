/// <reference path="./vendor-types.d.ts" />
import RBush from 'rbush';
import type { VtLikeFeature } from './polygon-buffer.js';
import { BURG_ICON_CHAR, CAPITAL_ICON_CHAR, type SdfGlyphAtlas } from './sdf-atlas.js';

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
  tileZoom: number = 6,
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

  // Approximate collision box in 0..4096 tile space (assuming ~512 CSS px/tile -> 8 tile units/px)
  const pxToTile = 8;
  const atlasBase = atlas.baseFontSize ?? 24;
  const atlasPad = atlasBase >= 36 ? 4 : 3;

  for (const f of sorted) {
    const name = String(f.tags?.name ?? '');
    if (!name) continue;
    const pt = f.geometry[0] as [number, number] | undefined;
    if (!pt) continue;
    const inTileBounds = pt[0] >= 0 && pt[0] < 4096 && pt[1] >= 0 && pt[1] < 4096;

    if (f.tags?.minZoom !== undefined && tileZoom < Number(f.tags.minZoom)) continue;
    if (f.tags?.maxZoom !== undefined && tileZoom > Number(f.tags.maxZoom)) continue;

    const category = Number(f.tags?.category ?? 1);
    const priority = Number(f.tags?.priority ?? category);
    const isRealmTitle = category >= 5;
    if (isRealmTitle && tileZoom >= 8) continue;

    if (isRealmTitle) {
      const fontSize = 18.5;
      const scale = fontSize / atlasBase;
      const haloWidth = 2.2;
      const tracking = 2.0 * (fontSize / 24);
      const fallbackAdvance = atlasBase * 0.5;

      const chars = Array.from(name);
      let totalAdvance = 0;
      chars.forEach((ch, idx) => {
        totalAdvance += (atlas.glyphs[ch]?.glyphAdvance ?? fallbackAdvance) * scale;
        if (idx < chars.length - 1) totalAdvance += tracking;
      });

      const halfW = (totalAdvance * 0.5 + 8) * pxToTile;
      const halfH = (fontSize * 0.65 + 5) * pxToTile;
      const box: BBoxItem = {
        minX: pt[0] - halfW,
        minY: pt[1] - halfH,
        maxX: pt[0] + halfW,
        maxY: pt[1] + halfH,
      };
      if (collisionTree.collides(box)) continue;
      collisionTree.insert(box);
      if (!inTileBounds) continue;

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
        indices.push(vBase, vBase + 1, vBase + 2, vBase, vBase + 2, vBase + 3);
        vBase += 4;
        cursorX += g.glyphAdvance * scale + tracking;
      }
      continue;
    }

    // Settlement burg markers & progressive zoom text labels (categories 1..4)
    const showIcon = category >= 3 ? true : category === 2 ? tileZoom >= 4 : tileZoom >= 5;
    const showLabel = category >= 3 ? true : category === 2 ? tileZoom >= 5 : tileZoom >= 7;
    if (!showIcon && !showLabel) continue;

    const iconSize = category >= 4 ? 13.0 : category === 3 ? 10.0 : category === 2 ? 8.0 : 6.8;
    const halfIcon = iconSize * 0.5;
    const haloWidth = category >= 3 ? 1.85 : 1.4;

    if (showIcon) {
      const iconPad = (halfIcon + 1.5) * pxToTile;
      const iconBox: BBoxItem = {
        minX: pt[0] - iconPad,
        minY: pt[1] - iconPad,
        maxX: pt[0] + iconPad,
        maxY: pt[1] + iconPad,
      };
      if (collisionTree.collides(iconBox)) continue;
      collisionTree.insert(iconBox);

      const markerGlyph = atlas.glyphs[category >= 4 ? CAPITAL_ICON_CHAR : BURG_ICON_CHAR];
      if (markerGlyph && inTileBounds) {
        verts.push(
          pt[0], pt[1], -halfIcon, -halfIcon, markerGlyph.u0, markerGlyph.v0, iconSize, haloWidth, priority, category,
          pt[0], pt[1], halfIcon, -halfIcon, markerGlyph.u1, markerGlyph.v0, iconSize, haloWidth, priority, category,
          pt[0], pt[1], halfIcon, halfIcon, markerGlyph.u1, markerGlyph.v1, iconSize, haloWidth, priority, category,
          pt[0], pt[1], -halfIcon, halfIcon, markerGlyph.u0, markerGlyph.v1, iconSize, haloWidth, priority, category,
        );
        indices.push(vBase, vBase + 1, vBase + 2, vBase, vBase + 2, vBase + 3);
        vBase += 4;
      }
    }

    if (!showLabel) continue;

    const fontSize = category >= 4 ? 15.5 : category === 3 ? 13.5 : category === 2 ? 12.2 : 11.4;
    const scale = fontSize / atlasBase;
    const fallbackAdvance = atlasBase * 0.5;

    let totalAdvance = 0;
    for (const ch of name) {
      totalAdvance += (atlas.glyphs[ch]?.glyphAdvance ?? fallbackAdvance) * scale;
    }

    const baselineY = -(halfIcon + 3.5);
    const zoomGrow = 1 + Math.max(0, Math.min(6, tileZoom - 4)) * 0.14;
    const halfW = (totalAdvance * 0.5 + 5) * zoomGrow * pxToTile;
    const labelBox: BBoxItem = {
      minX: pt[0] - halfW,
      minY: pt[1] - (halfIcon + 3.5 + fontSize + 2.0) * zoomGrow * pxToTile,
      maxX: pt[0] + halfW,
      maxY: pt[1] - (halfIcon + 2.5) * pxToTile,
    };

    if (collisionTree.collides(labelBox)) continue;
    collisionTree.insert(labelBox);
    if (!inTileBounds) continue;

    let cursorX = -totalAdvance * 0.5;
    for (const ch of name) {
      const g = atlas.glyphs[ch];
      if (!g) {
        cursorX += (atlasBase / 3) * scale;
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
