// `PointSymbolWriteTarget`, `ClassifiedPointSymbol`, `settlementZoomScale`, `computeIconBox`, `classifyPointSymbol`, `emitPointMarkerQuad`, `tryPlacePointLabel`.
import type { SdfGlyphAtlas } from '../sdf-atlas.js';
import { type ClassifiedPointSymbol, classifyPointSymbol } from './classify-point-symbol.js';
import type { BBoxItem } from './symbol-gpu-buffers.js';
import type { BoxCollisionIndex } from '../spatial-index/bbox-index.js';

export { type ClassifiedPointSymbol, classifyPointSymbol };

export const PX_TO_TILE = 8;

export interface PointSymbolWriteTarget {
  verts: number[];
  indices: number[];
  vBase: number;
}

/** Exact match to `SYMBOL_VERTEX_GLSL`'s `mix(1.0, 1.48, smoothstep(4.0, 12.0, u_zoom))`. */
export function settlementZoomScale(tileZoom: number): number {
  const t = Math.max(0, Math.min(1, (tileZoom - 4) / 8));
  return 1 + 0.48 * t * t * (3 - 2 * t);
}

/**
 * Tight visual collision box for an analytical 28x28 SDF point marker.
 * Matches the actual drawn ink + halo footprint (~88% of quad half-size + 0.5 px margin) so
 * distinct nearby icons do not falsely cull one another while overlapping markers still dedupe.
 */
export function computeIconBox(pt: [number, number], halfIcon: number, zoomGrow: number = 1): BBoxItem {
  const pad = (halfIcon * 0.88 + 0.5) * zoomGrow * PX_TO_TILE;
  return {
    minX: pt[0] - pad,
    minY: pt[1] - pad,
    maxX: pt[0] + pad,
    maxY: pt[1] + pad,
  };
}

/** Emits the analytical marker quad for an accepted point symbol when inside tile bounds. */
export function emitPointMarkerQuad(
  target: PointSymbolWriteTarget,
  atlas: SdfGlyphAtlas,
  spec: ClassifiedPointSymbol,
): void {
  if (!spec.inTileBounds) return;
  const markerGlyph = atlas.glyphs[spec.markerChar];
  if (!markerGlyph) return;
  const { pt, halfIcon, iconSize, haloWidth, priority, iconCategory } = spec;
  target.verts.push(
    pt[0], pt[1], -halfIcon, -halfIcon, markerGlyph.u0, markerGlyph.v0, iconSize, haloWidth, priority, iconCategory,
    pt[0], pt[1], halfIcon, -halfIcon, markerGlyph.u1, markerGlyph.v0, iconSize, haloWidth, priority, iconCategory,
    pt[0], pt[1], halfIcon, halfIcon, markerGlyph.u1, markerGlyph.v1, iconSize, haloWidth, priority, iconCategory,
    pt[0], pt[1], -halfIcon, halfIcon, markerGlyph.u0, markerGlyph.v1, iconSize, haloWidth, priority, iconCategory,
  );
  const b = target.vBase;
  target.indices.push(b, b + 1, b + 2, b, b + 2, b + 3);
  target.vBase += 4;
}

interface LabelPlacementCandidate {
  cursorStartX: number;
  baselineY: number;
  box: BBoxItem;
}

function buildLabelPlacementCandidates(
  pt: [number, number],
  halfIcon: number,
  fontSize: number,
  totalAdvance: number,
  zoomGrow: number,
): LabelPlacementCandidate[] {
  const unit = zoomGrow * PX_TO_TILE;
  const halfW = (totalAdvance * 0.5 + 3.5) * unit;
  const sideGap = halfIcon + 4.2;
  const sideMinGap = (halfIcon + 2.0) * unit;
  const sideOuter = (sideGap + totalAdvance + 3.8) * unit;
  const sideTop = (fontSize * 0.48 + 2.0) * unit;
  const sideBot = (fontSize * 0.58 + 2.0) * unit;

  return [
    // 1. Centered above icon (cartographic default)
    {
      cursorStartX: -totalAdvance * 0.5,
      baselineY: -(halfIcon + 3.6),
      box: {
        minX: pt[0] - halfW,
        minY: pt[1] - (halfIcon + 3.6 + fontSize * 0.92 + 1.8) * unit,
        maxX: pt[0] + halfW,
        maxY: pt[1] - (halfIcon + 1.8) * unit,
      },
    },
    // 2. Centered below icon
    {
      cursorStartX: -totalAdvance * 0.5,
      baselineY: halfIcon + 3.4 + fontSize * 0.74,
      box: {
        minX: pt[0] - halfW,
        minY: pt[1] + (halfIcon + 1.8) * unit,
        maxX: pt[0] + halfW,
        maxY: pt[1] + (halfIcon + 3.4 + fontSize * 0.96 + 1.8) * unit,
      },
    },
    // 3. Right of icon
    {
      cursorStartX: sideGap,
      baselineY: fontSize * 0.34,
      box: {
        minX: pt[0] + sideMinGap,
        minY: pt[1] - sideTop,
        maxX: pt[0] + sideOuter,
        maxY: pt[1] + sideBot,
      },
    },
    // 4. Left of icon
    {
      cursorStartX: -(sideGap + totalAdvance),
      baselineY: fontSize * 0.34,
      box: {
        minX: pt[0] - sideOuter,
        minY: pt[1] - sideTop,
        maxX: pt[0] - sideMinGap,
        maxY: pt[1] + sideBot,
      },
    },
  ];
}

function chooseLabelCandidate(
  candidates: ReadonlyArray<LabelPlacementCandidate>,
  collisionTree: BoxCollisionIndex,
  fallbackCollisionTree?: BoxCollisionIndex,
): LabelPlacementCandidate | null {
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i]!;
    if (!collisionTree.collides(c.box)) return c;
  }
  if (fallbackCollisionTree) {
    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i]!;
      if (!fallbackCollisionTree.collides(c.box)) return c;
    }
  }
  return null;
}

function emitLabelGlyphQuads(
  target: PointSymbolWriteTarget,
  atlas: SdfGlyphAtlas,
  atlasBase: number,
  atlasPad: number,
  spec: ClassifiedPointSymbol,
  chars: ReadonlyArray<string>,
  scale: number,
  chosen: LabelPlacementCandidate,
): void {
  const { pt, fontSize, haloWidth, priority, textCategory } = spec;
  let cursorX = chosen.cursorStartX;
  const baselineY = chosen.baselineY;
  for (const ch of chars) {
    const g = atlas.glyphs[ch];
    if (!g) {
      cursorX += (atlasBase / 3) * scale;
      continue;
    }
    const x0 = cursorX + (g.glyphLeft - atlasPad) * scale;
    const y0 = baselineY - (g.glyphTop + atlasPad) * scale;
    const x1 = x0 + g.width * scale;
    const y1 = y0 + g.height * scale;
    target.verts.push(
      pt[0], pt[1], x0, y0, g.u0, g.v0, fontSize, haloWidth, priority, textCategory,
      pt[0], pt[1], x1, y0, g.u1, g.v0, fontSize, haloWidth, priority, textCategory,
      pt[0], pt[1], x1, y1, g.u1, g.v1, fontSize, haloWidth, priority, textCategory,
      pt[0], pt[1], x0, y1, g.u0, g.v1, fontSize, haloWidth, priority, textCategory,
    );
    const b = target.vBase;
    target.indices.push(b, b + 1, b + 2, b, b + 2, b + 3);
    target.vBase += 4;
    cursorX += g.glyphAdvance * scale;
  }
}

/**
 * Tries 4 cartographic anchor positions around a point marker (above, below, right, left) and
 * emits the first non-colliding placement. Reserves the box even for buffered out-of-tile
 * features so neighboring tiles agree deterministically across tile seams.
 */
export function tryPlacePointLabel(
  target: PointSymbolWriteTarget,
  atlas: SdfGlyphAtlas,
  atlasBase: number,
  atlasPad: number,
  spec: ClassifiedPointSymbol,
  zoomGrow: number,
  collisionTree: BoxCollisionIndex,
  fallbackCollisionTree?: BoxCollisionIndex,
): boolean {
  const scale = spec.fontSize / atlasBase;
  const fallbackAdvance = atlasBase * 0.5;
  const chars = Array.from(spec.name);
  let totalAdvance = 0;
  for (const ch of chars) {
    totalAdvance += (atlas.glyphs[ch]?.glyphAdvance ?? fallbackAdvance) * scale;
  }

  const candidates = buildLabelPlacementCandidates(spec.pt, spec.halfIcon, spec.fontSize, totalAdvance, zoomGrow);
  const chosen = chooseLabelCandidate(candidates, collisionTree, fallbackCollisionTree);
  if (!chosen) return false;

  collisionTree.insert(chosen.box);
  if (fallbackCollisionTree) fallbackCollisionTree.insert(chosen.box);
  if (!spec.inTileBounds) return true;

  emitLabelGlyphQuads(target, atlas, atlasBase, atlasPad, spec, chars, scale, chosen);
  return true;
}
