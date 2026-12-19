import type { VtLikeFeature } from '../polygon-buffer.js';
import {
  NATURAL_MARKER_CHARS,
  RANK_MARKER_CHARS,
  RURAL_SITE_MARKER_CHARS,
  VOLCANO_ACTIVE_CHAR,
  VOLCANO_DORMANT_CHAR,
} from '../sdf-atlas.js';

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

interface CommonPointMeta {
  pt: [number, number];
  inTileBounds: boolean;
  name: string;
  category: number;
  minZoom: number;
  priority: number;
  iconMonotonic: boolean;
}

function classifyVolcanoSymbol(meta: CommonPointMeta, tileZoom: number): ClassifiedPointSymbol {
  const isActive = meta.category >= 30.5;
  const iconSize = 12.8;
  return {
    pt: meta.pt,
    inTileBounds: meta.inTileBounds,
    name: meta.name,
    kind: 'volcano',
    iconTier: 0,
    tierSubOrder: 1,
    iconMonotonic: meta.iconMonotonic,
    priority: meta.priority,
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

function classifySecondaryPointSymbol(
  meta: CommonPointMeta,
  isNaturalFeature: boolean,
  tileZoom: number,
): ClassifiedPointSymbol {
  const iconSize = isNaturalFeature ? 12.8 : 13.0;
  const markerKey = isNaturalFeature
    ? (Math.max(60, Math.min(63, Math.round(meta.category))) as 60 | 61 | 62 | 63)
    : (Math.max(40, Math.min(44, Math.round(meta.category))) as 40 | 41 | 42 | 43 | 44);
  return {
    pt: meta.pt,
    inTileBounds: meta.inTileBounds,
    name: meta.name,
    kind: isNaturalFeature ? 'natural' : 'rural',
    iconTier: 2,
    tierSubOrder: 0,
    iconMonotonic: meta.iconMonotonic,
    priority: meta.priority,
    iconSize,
    halfIcon: iconSize * 0.5,
    haloWidth: isNaturalFeature ? 1.9 : 1.85,
    iconCategory: markerKey + 10,
    textCategory: markerKey,
    markerChar: isNaturalFeature
      ? NATURAL_MARKER_CHARS[markerKey as 60 | 61 | 62 | 63]
      : RURAL_SITE_MARKER_CHARS[markerKey as 40 | 41 | 42 | 43 | 44],
    fontSize: isNaturalFeature ? 12.5 : 12.2,
    showLabel: isNaturalFeature ? tileZoom >= Math.max(4, meta.minZoom) : tileZoom >= 6,
  };
}

function classifyCitySymbol(meta: CommonPointMeta): ClassifiedPointSymbol {
  const { category } = meta;
  const iconSize = category >= 4 ? 14.0 : category === 3 ? 13.2 : category === 2 ? 12.5 : 12.0;
  const rankKey = (Number.isFinite(category) ? Math.max(1, Math.min(4, Math.round(category))) : 1) as
    | 1
    | 2
    | 3
    | 4;
  return {
    pt: meta.pt,
    inTileBounds: meta.inTileBounds,
    name: meta.name,
    kind: 'city',
    iconTier: category >= 4 ? 0 : 1,
    tierSubOrder: 0,
    iconMonotonic: meta.iconMonotonic,
    priority: meta.priority,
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

  const meta: CommonPointMeta = {
    pt,
    inTileBounds: pt[0] >= 0 && pt[0] < 4096 && pt[1] >= 0 && pt[1] < 4096,
    name,
    category,
    minZoom,
    priority: Number(f.tags?.priority ?? category),
    iconMonotonic: Number(f.tags?.iconMonotonic ?? 0) === 1,
  };

  if (isVolcano) return classifyVolcanoSymbol(meta, tileZoom);
  if (isNaturalFeature || isRuralSite) return classifySecondaryPointSymbol(meta, isNaturalFeature, tileZoom);
  return classifyCitySymbol(meta);
}
