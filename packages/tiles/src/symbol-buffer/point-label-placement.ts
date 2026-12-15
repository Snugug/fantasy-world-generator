// `PointSymbolWriteTarget`, `ClassifiedPointSymbol`, `settlementZoomScale`, `computeIconBox`, `classifyPointSymbol`, `emitPointMarkerQuad`, `tryPlacePointLabel`.
import type { VtLikeFeature } from '../polygon-buffer.js';
import {
  NATURAL_MARKER_CHARS,
  RANK_MARKER_CHARS,
  RURAL_SITE_MARKER_CHARS,
  type SdfGlyphAtlas,
  VOLCANO_ACTIVE_CHAR,
  VOLCANO_DORMANT_CHAR,
} from '../sdf-atlas.js';
import type { BBoxItem } from './symbol-gpu-buffers.js';
import type RBush from 'rbush';

export const PX_TO_TILE = 8;

export interface PointSymbolWriteTarget {
  verts: number[];
  indices: number[];
  vBase: number;
}

export interface ClassifiedPointSymbol {
  pt: [number, number];
  inTileBounds: boolean;
  name: string;
  kind: 'city' | 'volcano' | 'natural' | 'rural';
  /** 0 = always-visible primary landmark/capital, 1 = standard settlement, 2 = secondary landmark/rural. */
  iconTier: 0 | 1 | 2;
  /** Ordering within `iconTier === 0`: capitals (0) ahead of volcanoes (1). */
  tierSubOrder: 0 | 1;
  /** True when `minZoom` was solved globally by `applyMonotonicIconZooms` (never re-culled). */
  iconMonotonic: boolean;
  priority: number;
  iconSize: number;
  halfIcon: number;
  haloWidth: number;
  iconCategory: number;
  textCategory: number;
  markerChar: string;
  fontSize: number;
  showLabel: boolean;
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

/** Classifies a point-with-icon feature (settlement, volcano, natural landmark, or rural site). */
export function classifyPointSymbol(
  f: VtLikeFeature,
  tileZoom: number,
): ClassifiedPointSymbol | null {
  if (f.type !== 1) return null;
  const name = typeof f.tags?.name === 'string' ? f.tags.name : '';
  if (!name) return null;
  const pt = f.geometry[0] as [number, number] | undefined;
  if (!pt) return null;

  const category = Number(f.tags?.category ?? 1);
  // Realm (5), province (6), municipality (7), and micro labels (20..29) are centered text only.
  if ((category >= 4.5 && category < 7.5) || (category >= 19.5 && category < 29.5)) {
    return null;
  }

  const isVolcano = category >= 29.5 && category < 34.5;
  const isRuralSite = category >= 39.5 && category < 45.5;
  const isNaturalFeature = category >= 59.5 && category < 63.5;

  const minZoom =
    f.tags?.minZoom !== undefined
      ? Number(f.tags.minZoom)
      : isRuralSite
        ? 4
        : isNaturalFeature
          ? 3
          : isVolcano || category >= 4
            ? 0
            : 4;
  if (tileZoom < minZoom) return null;
  if (f.tags?.maxZoom !== undefined && tileZoom > Number(f.tags.maxZoom)) return null;

  const inTileBounds = pt[0] >= 0 && pt[0] < 4096 && pt[1] >= 0 && pt[1] < 4096;
  const priority = Number(f.tags?.priority ?? category);
  const iconMonotonic = Number(f.tags?.iconMonotonic ?? 0) === 1;

  if (isVolcano) {
    const isActive = category >= 30.5;
    const iconSize = 12.8;
    return {
      pt,
      inTileBounds,
      name,
      kind: 'volcano',
      iconTier: 0,
      tierSubOrder: 1,
      iconMonotonic,
      priority,
      iconSize,
      halfIcon: iconSize * 0.5,
      haloWidth: 1.85,
      iconCategory: isActive ? 33 : 32,
      textCategory: isActive ? 31 : 30,
      markerChar: isActive ? VOLCANO_ACTIVE_CHAR : VOLCANO_DORMANT_CHAR,
      fontSize: isActive ? 13.0 : 12.4,
      showLabel: tileZoom >= 5,
    };
  }

  if (isNaturalFeature || isRuralSite) {
    const iconSize = isNaturalFeature ? 12.8 : 13.0;
    const markerKey = isNaturalFeature
      ? (Math.max(60, Math.min(63, Math.round(category))) as 60 | 61 | 62 | 63)
      : (Math.max(40, Math.min(44, Math.round(category))) as 40 | 41 | 42 | 43 | 44);
    return {
      pt,
      inTileBounds,
      name,
      kind: isNaturalFeature ? 'natural' : 'rural',
      iconTier: 2,
      tierSubOrder: 0,
      iconMonotonic,
      priority,
      iconSize,
      halfIcon: iconSize * 0.5,
      haloWidth: isNaturalFeature ? 1.9 : 1.85,
      iconCategory: markerKey + 10,
      textCategory: markerKey,
      markerChar: isNaturalFeature
        ? NATURAL_MARKER_CHARS[markerKey as 60 | 61 | 62 | 63]
        : RURAL_SITE_MARKER_CHARS[markerKey as 40 | 41 | 42 | 43 | 44],
      fontSize: isNaturalFeature ? 12.5 : 12.2,
      showLabel: isNaturalFeature ? tileZoom >= Math.max(4, minZoom) : tileZoom >= 6,
    };
  }

  const iconSize = category >= 4 ? 14.0 : category === 3 ? 13.2 : category === 2 ? 12.5 : 12.0;
  const rankKey = (Number.isFinite(category) ? Math.max(1, Math.min(4, Math.round(category))) : 1) as
    | 1
    | 2
    | 3
    | 4;
  return {
    pt,
    inTileBounds,
    name,
    kind: 'city',
    iconTier: category >= 4 ? 0 : 1,
    tierSubOrder: 0,
    iconMonotonic,
    priority,
    iconSize,
    halfIcon: iconSize * 0.5,
    haloWidth: category >= 4 ? 3.2 : category === 3 ? 3.0 : category === 2 ? 2.7 : 2.6,
    iconCategory: 10 + category,
    textCategory: category,
    markerChar: RANK_MARKER_CHARS[rankKey],
    fontSize: category >= 4 ? 19.0 : category === 3 ? 16.8 : category === 2 ? 15.2 : 14.0,
    showLabel: true,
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
  collisionTree: RBush<BBoxItem>,
  fallbackCollisionTree?: RBush<BBoxItem>,
): boolean {
  const { pt, inTileBounds, name, halfIcon, fontSize, haloWidth, priority, textCategory } = spec;
  const scale = fontSize / atlasBase;
  const fallbackAdvance = atlasBase * 0.5;
  const chars = Array.from(name);
  let totalAdvance = 0;
  for (const ch of chars) {
    totalAdvance += (atlas.glyphs[ch]?.glyphAdvance ?? fallbackAdvance) * scale;
  }

  const unit = zoomGrow * PX_TO_TILE;
  const halfW = (totalAdvance * 0.5 + 3.5) * unit;
  const sideGap = halfIcon + 4.2;
  const sideMinGap = (halfIcon + 2.0) * unit;
  const sideOuter = (sideGap + totalAdvance + 3.8) * unit;
  const sideTop = (fontSize * 0.48 + 2.0) * unit;
  const sideBot = (fontSize * 0.58 + 2.0) * unit;

  const candidates: LabelPlacementCandidate[] = [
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

  let chosen: LabelPlacementCandidate | null = null;
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i]!;
    if (!collisionTree.collides(c.box)) {
      chosen = c;
      break;
    }
  }
  if (!chosen && fallbackCollisionTree) {
    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i]!;
      if (!fallbackCollisionTree.collides(c.box)) {
        chosen = c;
        break;
      }
    }
  }
  if (!chosen) return false;

  collisionTree.insert(chosen.box);
  if (fallbackCollisionTree) fallbackCollisionTree.insert(chosen.box);
  if (!inTileBounds) return true;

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
  return true;
}
