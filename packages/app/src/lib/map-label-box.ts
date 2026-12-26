import type { GlyphAtlasMetrics } from '@fantasy-maps/worldgen';

/**
 * How big the map draws a name, so the keyboard focus frame can sit exactly round it (owner,
 * 2026-11-25: the frame "doesn't cover the entire country name").
 *
 * The numbers are the map's own: the font size and letter spacing each kind of name is laid out with
 * (tiles/src/symbol-buffer.ts) and how the label shader scales it with zoom
 * (renderer/src/default-shaders.ts: realm names 0.95 to 1.32 times between zoom 3.5 and 7.5, ward
 * and landmark names 0.92 to 1.12 times between zoom 14 and 18).
 */

export type MapLabelKind = 'realm' | 'ward' | 'landmark';

const LAYOUT: Record<MapLabelKind, { fontPx: number; trackingPx: number; upper: boolean }> = {
  realm: { fontPx: 21.0, trackingPx: 2.4 * (21.0 / 24), upper: false },
  ward: { fontPx: 15.5, trackingPx: 1.8, upper: true },
  landmark: { fontPx: 16.5, trackingPx: 0.35, upper: false },
};

const smoothstep = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** How much the label shader enlarges a name of `kind` at `zoom`. */
export function mapLabelZoomScale(kind: MapLabelKind, zoom: number): number {
  return kind === 'realm'
    ? 1.0 + (1.38 - 1.0) * smoothstep(3.5, 8.0, zoom)
    : 1.0 + (1.38 - 1.0) * smoothstep(13.5, 18.0, zoom);
}

/** How much the label shader enlarges a settlement's marker & name at `zoom` (SYMBOL_VERTEX_GLSL). */
export function settlementLabelZoomScale(zoom: number): number {
  return 1.0 + (1.48 - 1.0) * smoothstep(4.0, 12.0, zoom);
}

/** Width and height, in CSS px, of `name` as the map draws it at `zoom`. */
export function mapLabelBox(
  name: string,
  kind: MapLabelKind,
  zoom: number,
  atlas: Pick<GlyphAtlasMetrics, 'glyphs' | 'baseFontSize'>,
): { width: number; height: number } {
  const { fontPx, trackingPx, upper } = LAYOUT[kind];
  const base = atlas.baseFontSize ?? 24;
  const text = [...(upper ? name.toUpperCase() : name)];
  let advance = 0;
  text.forEach((ch, i) => {
    advance += (atlas.glyphs[ch]?.glyphAdvance ?? base * 0.5) * (fontPx / base);
    if (i < text.length - 1) advance += trackingPx;
  });
  const scale = mapLabelZoomScale(kind, zoom);
  return { width: advance * scale, height: fontPx * scale };
}
