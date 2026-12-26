import type { AdministrativeTier } from '@fantasy-maps/core';
import type { GlyphAtlasMetrics } from '@fantasy-maps/worldgen';
import type { MapA11yFeature } from './map-a11y/model.js';
import { mapLabelBox, settlementLabelZoomScale } from './map-label-box.js';

/**
 * Which map label or town marker a pointer position hits (owner, 2026-11-25 & 2026-11-29).
 *
 * Geometry and zoom visibility mirror `tiles/src/symbol-buffer.ts` and
 * `renderer/src/default-shaders.ts` (`SYMBOL_VERTEX_GLSL` / `SYMBOL_DEFAULT_FRAGMENT_GLSL`) so
 * hovering over any drawn label switches the cursor to a pointer and clicking opens its inspector.
 */

export interface TownOnScreen {
  id: number;
  name: string;
  tier: AdministrativeTier;
  /** Where its marker is drawn, CSS px. */
  x: number;
  y: number;
}

export type LabelAtlas = Pick<GlyphAtlasMetrics, 'glyphs' | 'baseFontSize'>;

/** Marker width and name height in px at 1x scale, by tier (tiles/src/symbol-buffer.ts). */
const DRAWN: Record<AdministrativeTier, { marker: number; font: number }> = {
  capital: { marker: 14.5, font: 19.0 },
  provincial: { marker: 11.5, font: 16.8 },
  municipal: { marker: 9.5, font: 15.2 },
  none: { marker: 8.0, font: 14.0 },
};
/** Room round a marker or label that still counts as a click/hover on it, px. */
const MARGIN_PX = 6;
/** Fallback glyph advance share of font size when no glyph atlas is supplied. */
const LETTER_WIDTH_SHARE = 0.56;
/** Non-capital towns are drawn from this zoom (tiles/src/world-geojson.ts). */
const TOWN_MIN_ZOOM = 4;
/** Settlement markers hide at z >= 11 (SYMBOL_DEFAULT_FRAGMENT_GLSL iconShown). */
const TOWN_ICON_MAX_ZOOM = 11.0;
/** Settlement macro names hide at z >= 14.5 (SYMBOL_DEFAULT_FRAGMENT_GLSL macroShown). */
const TOWN_LABEL_MAX_ZOOM = 14.5;
/** Ward labels appear from z >= 14.0 (SYMBOL_DEFAULT_FRAGMENT_GLSL wardShown). */
const WARD_LABEL_MIN_ZOOM = 14.0;
/** Landmark labels appear from z >= 15.0 (SYMBOL_DEFAULT_FRAGMENT_GLSL landmarkShown). */
const LANDMARK_LABEL_MIN_ZOOM = 15.0;

function measureTextWidth(name: string, fontPx: number, atlas?: LabelAtlas): number {
  if (!atlas) return name.length * fontPx * LETTER_WIDTH_SHARE;
  const base = atlas.baseFontSize ?? 24;
  let advance = 0;
  for (const ch of name) {
    advance += (atlas.glyphs[ch]?.glyphAdvance ?? base * 0.5) * (fontPx / base);
  }
  return advance;
}

/** The box, relative to a town's marker, in which a click or hover hits the town. */
export function townClickBox(
  name: string,
  tier: AdministrativeTier,
  zoom: number = 4,
  atlas?: LabelAtlas,
  options: { showLabel?: boolean; showIcon?: boolean } = {},
): { left: number; right: number; top: number; bottom: number } {
  const { marker, font } = DRAWN[tier];
  const scale = settlementLabelZoomScale(zoom);
  const showIcon = options.showIcon ?? zoom < TOWN_ICON_MAX_ZOOM;
  const showLabel = options.showLabel ?? zoom < TOWN_LABEL_MAX_ZOOM;

  const halfMarker = (marker / 2) * scale;
  const baselineOffset = (marker / 2 + 3.5) * scale;
  const scaledFont = font * scale;
  const halfName = showLabel ? (measureTextWidth(name, font, atlas) * scale) / 2 : 0;
  const halfWidth = Math.max(halfName, showIcon ? halfMarker : 0) + MARGIN_PX;

  const top = showLabel ? -(baselineOffset + scaledFont + MARGIN_PX) : -(halfMarker + MARGIN_PX);
  const bottom = showIcon ? halfMarker + MARGIN_PX : -baselineOffset + MARGIN_PX;

  return { left: -halfWidth, right: halfWidth, top, bottom };
}

/**
 * The town a click at `x`, `y` is on, or null. Where the boxes of several towns hold the click, the
 * one whose marker is nearest wins. Towns the map does not draw at `zoom` cannot be clicked.
 */
export function townAtClick<T extends TownOnScreen>(
  x: number,
  y: number,
  zoom: number,
  towns: Iterable<T>,
  atlas?: LabelAtlas,
): T | null {
  if (zoom >= TOWN_LABEL_MAX_ZOOM) return null;
  let best: T | null = null;
  let bestDist = Infinity;
  for (const t of towns) {
    if (t.tier !== 'capital' && zoom < TOWN_MIN_ZOOM) continue;
    const box = townClickBox(t.name, t.tier, zoom, atlas);
    const dx = x - t.x;
    const dy = y - t.y;
    if (dx < box.left || dx > box.right || dy < box.top || dy > box.bottom) continue;
    const d = Math.hypot(dx, dy);
    if (d < bestDist) {
      bestDist = d;
      best = t;
    }
  }
  return best;
}

export interface LabelCandidate {
  feature: MapA11yFeature;
  /** Screen position of the label's anchor, CSS px. */
  x: number;
  y: number;
  /** Required for `city` candidates so hit box and minZoom match the rendered tier. */
  tier?: AdministrativeTier;
}

export interface LabelHitOptions {
  atlas?: LabelAtlas;
  countryLabelsVisible?: boolean;
  cityLabelsVisible?: boolean;
}

const KIND_PRIORITY: Record<MapA11yFeature['kind'], number> = {
  landmark: 4,
  ward: 3,
  city: 2,
  'rural-site': 2,
  realm: 1,
};

/**
 * Returns the highest-priority visible clickable map label under screen coordinates `(x, y)`,
 * or `null` if the pointer is over open map space.
 *
 * Priority when boxes overlap: landmark > ward > city > realm; within the same kind, nearest anchor wins.
 */
export function labelAtPoint(
  x: number,
  y: number,
  zoom: number,
  candidates: Iterable<LabelCandidate>,
  options: LabelHitOptions = {},
): MapA11yFeature | null {
  const { atlas, countryLabelsVisible = true, cityLabelsVisible = true } = options;
  let best: MapA11yFeature | null = null;
  let bestPriority = -1;
  let bestDist = Infinity;

  for (const c of candidates) {
    const f = c.feature;
    const priority = KIND_PRIORITY[f.kind];
    if (priority < bestPriority) continue;

    const dx = x - c.x;
    const dy = y - c.y;

    if (f.kind === 'city') {
      const tier = c.tier ?? 'none';
      if (tier !== 'capital' && zoom < TOWN_MIN_ZOOM) continue;
      if (zoom >= TOWN_LABEL_MAX_ZOOM) continue;
      const showIcon = zoom < TOWN_ICON_MAX_ZOOM;
      const showLabel = cityLabelsVisible;
      if (!showIcon && !showLabel) continue;
      const box = townClickBox(f.name, tier, zoom, atlas, { showLabel, showIcon });
      if (dx < box.left || dx > box.right || dy < box.top || dy > box.bottom) continue;
    } else if (f.kind === 'realm') {
      if (!countryLabelsVisible) continue;
      const size = atlas
        ? mapLabelBox(f.name, 'realm', zoom, atlas)
        : { width: f.name.length * 21.0 * 0.62, height: 21.0 };
      const halfW = size.width * 0.5 + MARGIN_PX;
      const halfH = size.height * 0.5 + MARGIN_PX;
      if (Math.abs(dx) > halfW || Math.abs(dy) > halfH) continue;
    } else if (f.kind === 'rural-site') {
      if (zoom < 6.5 || zoom >= TOWN_LABEL_MAX_ZOOM) continue;
      const box = townClickBox(f.name, 'none', zoom, atlas, {
        showLabel: cityLabelsVisible,
        showIcon: true,
      });
      if (dx < box.left || dx > box.right || dy < box.top || dy > box.bottom) continue;
    } else if (f.kind === 'ward') {
      if (!cityLabelsVisible || zoom < WARD_LABEL_MIN_ZOOM) continue;
      const size = atlas
        ? mapLabelBox(f.name, 'ward', zoom, atlas)
        : { width: f.name.length * 15.5 * 0.72, height: 15.5 };
      const halfW = size.width * 0.5 + MARGIN_PX;
      const halfH = size.height * 0.5 + MARGIN_PX;
      if (Math.abs(dx) > halfW || Math.abs(dy) > halfH) continue;
    } else {
      // landmark
      if (!cityLabelsVisible || zoom < LANDMARK_LABEL_MIN_ZOOM) continue;
      const size = atlas
        ? mapLabelBox(f.name, 'landmark', zoom, atlas)
        : { width: f.name.length * 16.5 * 0.58, height: 16.5 };
      const halfW = size.width * 0.5 + MARGIN_PX;
      const halfH = size.height * 0.5 + MARGIN_PX;
      if (Math.abs(dx) > halfW || Math.abs(dy) > halfH) continue;
    }

    const d = Math.hypot(dx, dy);
    if (priority > bestPriority || d < bestDist) {
      bestPriority = priority;
      bestDist = d;
      best = f;
    }
  }

  return best;
}
