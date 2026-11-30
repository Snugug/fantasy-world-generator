/// <reference path="./vendor-types.d.ts" />
import RBush from 'rbush';
import type { VtLikeFeature } from './polygon-buffer.js';
import {
  NATURAL_MARKER_CHARS,
  RANK_MARKER_CHARS,
  RURAL_SITE_MARKER_CHARS,
  VOLCANO_ACTIVE_CHAR,
  VOLCANO_DORMANT_CHAR,
  type SdfGlyphAtlas,
} from './sdf-atlas.js';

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

export type SymbolBBoxItem = BBoxItem;

export function createSymbolCollisionTree(): RBush<BBoxItem> {
  return new RBush<BBoxItem>();
}

export function layoutTileSymbols(
  features: ReadonlyArray<VtLikeFeature>,
  atlas: SdfGlyphAtlas,
  tileZoom: number = 6,
  sharedCollisionTree?: RBush<BBoxItem>,
): SymbolGpuBuffers {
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
  let vBase = 0;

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
      indices.push(vBase, vBase + 1, vBase + 2, vBase, vBase + 2, vBase + 3);
      vBase += 4;
      cursorX += g.glyphAdvance * scale + tracking;
    }
  };

  for (const f of sorted) {
    const name = String(f.tags?.name ?? '');
    if (!name) continue;
    const pt = f.geometry[0] as [number, number] | undefined;
    if (!pt) continue;
    const inTileBounds = pt[0] >= 0 && pt[0] < 4096 && pt[1] >= 0 && pt[1] < 4096;

    const category = Number(f.tags?.category ?? 1);
    const priority = Number(f.tags?.priority ?? category);
    const isRealmTitle = category >= 4.5 && category < 5.5;
    const isProvinceLabel = category >= 5.5 && category < 6.5;
    const isMunicipalityLabel = category >= 6.5 && category < 7.5;
    const isVolcano = category >= 29.5 && category < 34.5;
    const isRuralSite = category >= 39.5 && category < 45.5;
    const isNaturalFeature = category >= 59.5 && category < 63.5;
    const isMicroLabel = category >= 19.5 && category < 29.5;
    const minZoom =
      f.tags?.minZoom !== undefined
        ? Number(f.tags.minZoom)
        : isMicroLabel
          ? 14
          : isMunicipalityLabel
            ? 6
            : isProvinceLabel || isRuralSite
              ? 4
              : isNaturalFeature
                ? 3
                : isVolcano || isRealmTitle || category >= 4
                  ? 0
                  : 4;
    if (tileZoom < minZoom) continue;
    if (f.tags?.maxZoom !== undefined && tileZoom > Number(f.tags.maxZoom)) continue;

    if (isRuralSite || isNaturalFeature) {
      const iconSize = isNaturalFeature ? 12.8 : 13.0;
      const halfIcon = iconSize * 0.5;
      const haloWidth = isNaturalFeature ? 1.9 : 1.85;
      const markerKey = isNaturalFeature
        ? (Math.max(60, Math.min(62, Math.round(category))) as 60 | 61 | 62)
        : (Math.max(40, Math.min(44, Math.round(category))) as 40 | 41 | 42 | 43 | 44);
      const iconCategory = markerKey + 10; // 50..54 rural, 70..72 natural
      const textCategory = markerKey; // 40..44 rural, 60..62 natural
      const markerChar = isNaturalFeature
        ? NATURAL_MARKER_CHARS[markerKey as 60 | 61 | 62]
        : RURAL_SITE_MARKER_CHARS[markerKey as 40 | 41 | 42 | 43 | 44];

      const iconPad = (halfIcon + 1.5) * pxToTile;
      const iconBox: BBoxItem = {
        minX: pt[0] - iconPad,
        minY: pt[1] - iconPad,
        maxX: pt[0] + iconPad,
        maxY: pt[1] + iconPad,
      };
      if (collisionTree.collides(iconBox)) continue;
      collisionTree.insert(iconBox);

      const markerGlyph = atlas.glyphs[markerChar];
      if (markerGlyph && inTileBounds) {
        verts.push(
          pt[0], pt[1], -halfIcon, -halfIcon, markerGlyph.u0, markerGlyph.v0, iconSize, haloWidth, priority, iconCategory,
          pt[0], pt[1], halfIcon, -halfIcon, markerGlyph.u1, markerGlyph.v0, iconSize, haloWidth, priority, iconCategory,
          pt[0], pt[1], halfIcon, halfIcon, markerGlyph.u1, markerGlyph.v1, iconSize, haloWidth, priority, iconCategory,
          pt[0], pt[1], -halfIcon, halfIcon, markerGlyph.u0, markerGlyph.v1, iconSize, haloWidth, priority, iconCategory,
        );
        indices.push(vBase, vBase + 1, vBase + 2, vBase, vBase + 2, vBase + 3);
        vBase += 4;
      }

      const showTopLabel = isNaturalFeature ? tileZoom >= Math.max(4, minZoom) : tileZoom >= 6;
      if (showTopLabel && inTileBounds) {
        const fontSize = isNaturalFeature ? 12.5 : 12.2;
        const scale = fontSize / atlasBase;
        const fallbackAdvance = atlasBase * 0.5;
        const nameChars = Array.from(name);
        let totalAdvance = 0;
        for (const ch of nameChars) {
          totalAdvance += (atlas.glyphs[ch]?.glyphAdvance ?? fallbackAdvance) * scale;
        }
        const baselineY = -(halfIcon + 3.8);
        const zoomGrow = 1 + Math.max(0, Math.min(6, tileZoom - 4)) * 0.08;
        const halfW = (totalAdvance * 0.5 + 4) * zoomGrow * pxToTile;
        const labelBox: BBoxItem = {
          minX: pt[0] - halfW,
          minY: pt[1] - (halfIcon + 3.8 + fontSize + 2.0) * zoomGrow * pxToTile,
          maxX: pt[0] + halfW,
          maxY: pt[1] - (halfIcon + 2.2) * pxToTile,
        };
        if (!collisionTree.collides(labelBox)) {
          collisionTree.insert(labelBox);
          let cursorX = -totalAdvance * 0.5;
          for (const ch of nameChars) {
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
              pt[0], pt[1], x0, y0, g.u0, g.v0, fontSize, haloWidth, priority, textCategory,
              pt[0], pt[1], x1, y0, g.u1, g.v0, fontSize, haloWidth, priority, textCategory,
              pt[0], pt[1], x1, y1, g.u1, g.v1, fontSize, haloWidth, priority, textCategory,
              pt[0], pt[1], x0, y1, g.u0, g.v1, fontSize, haloWidth, priority, textCategory,
            );
            indices.push(vBase, vBase + 1, vBase + 2, vBase, vBase + 2, vBase + 3);
            vBase += 4;
            cursorX += g.glyphAdvance * scale;
          }
        }
      }
      continue;
    }

    if (isVolcano) {
      const isActive = category >= 30.5;
      const iconSize = 12.8;
      const halfIcon = iconSize * 0.5;
      const haloWidth = 1.85;
      const iconCategory = isActive ? 33 : 32;
      const textCategory = isActive ? 31 : 30;

      const iconPad = (halfIcon + 1.5) * pxToTile;
      const iconBox: BBoxItem = {
        minX: pt[0] - iconPad,
        minY: pt[1] - iconPad,
        maxX: pt[0] + iconPad,
        maxY: pt[1] + iconPad,
      };
      if (collisionTree.collides(iconBox)) continue;
      collisionTree.insert(iconBox);

      const markerGlyph = atlas.glyphs[isActive ? VOLCANO_ACTIVE_CHAR : VOLCANO_DORMANT_CHAR];
      if (markerGlyph && inTileBounds) {
        verts.push(
          pt[0], pt[1], -halfIcon, -halfIcon, markerGlyph.u0, markerGlyph.v0, iconSize, haloWidth, priority, iconCategory,
          pt[0], pt[1], halfIcon, -halfIcon, markerGlyph.u1, markerGlyph.v0, iconSize, haloWidth, priority, iconCategory,
          pt[0], pt[1], halfIcon, halfIcon, markerGlyph.u1, markerGlyph.v1, iconSize, haloWidth, priority, iconCategory,
          pt[0], pt[1], -halfIcon, halfIcon, markerGlyph.u0, markerGlyph.v1, iconSize, haloWidth, priority, iconCategory,
        );
        indices.push(vBase, vBase + 1, vBase + 2, vBase, vBase + 2, vBase + 3);
        vBase += 4;
      }

      if (tileZoom >= 5 && inTileBounds) {
        const fontSize = isActive ? 13.0 : 12.4;
        const scale = fontSize / atlasBase;
        const fallbackAdvance = atlasBase * 0.5;
        let totalAdvance = 0;
        for (const ch of name) {
          totalAdvance += (atlas.glyphs[ch]?.glyphAdvance ?? fallbackAdvance) * scale;
        }
        const baselineY = -(halfIcon + 3.8);
        const zoomGrow = 1 + Math.max(0, Math.min(6, tileZoom - 4)) * 0.08;
        const halfW = (totalAdvance * 0.5 + 4) * zoomGrow * pxToTile;
        const labelBox: BBoxItem = {
          minX: pt[0] - halfW,
          minY: pt[1] - (halfIcon + 3.8 + fontSize + 2.0) * zoomGrow * pxToTile,
          maxX: pt[0] + halfW,
          maxY: pt[1] - (halfIcon + 2.0) * pxToTile,
        };
        if (!collisionTree.collides(labelBox)) {
          collisionTree.insert(labelBox);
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
              pt[0], pt[1], x0, y0, g.u0, g.v0, fontSize, haloWidth, priority, textCategory,
              pt[0], pt[1], x1, y0, g.u1, g.v0, fontSize, haloWidth, priority, textCategory,
              pt[0], pt[1], x1, y1, g.u1, g.v1, fontSize, haloWidth, priority, textCategory,
              pt[0], pt[1], x0, y1, g.u0, g.v1, fontSize, haloWidth, priority, textCategory,
            );
            indices.push(vBase, vBase + 1, vBase + 2, vBase, vBase + 2, vBase + 3);
            vBase += 4;
            cursorX += g.glyphAdvance * scale;
          }
        }
      }
      continue;
    }

    if (isRealmTitle) {
      emitCenteredText(pt, inTileBounds, name, 21.0, 3.2, 2.4 * (21.0 / 24), priority, category, 1.0);
      continue;
    }

    if (isProvinceLabel) {
      emitCenteredText(pt, inTileBounds, name.toUpperCase(), 15.5, 2.7, 1.6, priority, category, 0.95);
      continue;
    }

    if (isMunicipalityLabel) {
      emitCenteredText(pt, inTileBounds, name, 12.8, 2.4, 0.35, priority, category, 0.92);
      continue;
    }

    if (isMicroLabel) {
      const isWard = category < 20.5;
      const text = isWard ? name.toUpperCase() : name;
      const fontSize = isWard ? 15.5 : 16.5;
      const haloWidth = isWard ? 2.8 : 2.9;
      const tracking = isWard ? 1.8 : 0.35;
      emitCenteredText(pt, inTileBounds, text, fontSize, haloWidth, tracking, priority, category, 0.95);
      continue;
    }

    // Macro settlement burg markers (emitted with category = 10 + category) & city text (1..4)
    const iconSize = category >= 4 ? 14.0 : category === 3 ? 13.2 : category === 2 ? 12.5 : 12.0;
    const halfIcon = iconSize * 0.5;
    const haloWidth = category >= 4 ? 3.2 : category === 3 ? 3.0 : category === 2 ? 2.7 : 2.6;
    const iconCategory = 10 + category;

    const iconPad = (halfIcon + 1.5) * pxToTile;
    const iconBox: BBoxItem = {
      minX: pt[0] - iconPad,
      minY: pt[1] - iconPad,
      maxX: pt[0] + iconPad,
      maxY: pt[1] + iconPad,
    };
    if (collisionTree.collides(iconBox)) continue;
    collisionTree.insert(iconBox);

    const rankKey = (Number.isFinite(category) ? Math.max(1, Math.min(4, Math.round(category))) : 1) as
      | 1
      | 2
      | 3
      | 4;
    const markerGlyph = atlas.glyphs[RANK_MARKER_CHARS[rankKey]];
    if (markerGlyph && inTileBounds) {
      verts.push(
        pt[0], pt[1], -halfIcon, -halfIcon, markerGlyph.u0, markerGlyph.v0, iconSize, haloWidth, priority, iconCategory,
        pt[0], pt[1], halfIcon, -halfIcon, markerGlyph.u1, markerGlyph.v0, iconSize, haloWidth, priority, iconCategory,
        pt[0], pt[1], halfIcon, halfIcon, markerGlyph.u1, markerGlyph.v1, iconSize, haloWidth, priority, iconCategory,
        pt[0], pt[1], -halfIcon, halfIcon, markerGlyph.u0, markerGlyph.v1, iconSize, haloWidth, priority, iconCategory,
      );
      indices.push(vBase, vBase + 1, vBase + 2, vBase, vBase + 2, vBase + 3);
      vBase += 4;
    }

    const fontSize = category >= 4 ? 19.0 : category === 3 ? 16.8 : category === 2 ? 15.2 : 14.0;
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
