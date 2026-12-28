// `LegendSample`, `LegendEntry`, `LegendSection`, `Rgba`, `css`, `mix` and what goes with them.
import type { MapStyleSpec } from '../map-style/index.js';

/** How a key entry's sample is drawn (see MapKeySample.svelte); each mirrors what the map's shaders draw. */
export type LegendSample =
  | { kind: 'swatch'; color: string }
  | { kind: 'swatch-hatch'; color: string; accent: string; tertiary?: string }
  | {
      kind: 'marker';
      shape:
        | 'star'
        | 'ring-dot'
        | 'dot'
        | 'ring'
        | 'volcano-active'
        | 'volcano-dormant'
        | 'rural-agriculture'
        | 'rural-orchard'
        | 'rural-livestock'
        | 'rural-mining'
        | 'rural-industry'
        | 'natural-peak'
        | 'natural-forest'
        | 'natural-lake';
    }
  | {
      kind: 'line';
      pattern: 'solid' | 'dashed' | 'cased' | 'cased-dashed' | 'border' | 'border-province' | 'border-municipality' | 'rail' | 'tunnel' | 'services' | 'express' | 'goods' | 'airship' | 'teleport';
      color: string;
      /** Casing, halo or fill beside the main colour, where the pattern has one. */
      accent?: string;
      /** The casing round a train service's lane (`services`, `express`, `goods`). */
      casing?: string;
      /** When true on `cased-dashed`, draws a continuous casing band under the dashes (cart road); when false, hugs each dash pill (trail / sea lane). */
      continuousCasing?: boolean;
      /** Ratio of inner core stroke width to outer `widthPx`, matching the line shader. */
      coreRatio?: number;
      /** Opacity of the continuous casing band on `cased-dashed`, matching the line shader. */
      casingOpacity?: number;
      /** Active theme's map-ground fill (land or ocean) behind the line so dark map inks read cleanly on dark UI panels. */
      backdrop?: string;
      widthPx?: number;
      /** Dash and gap in px, for `dashed` and `cased-dashed`. */
      dash?: readonly [number, number];
    };

export interface LegendEntry {
  id: string;
  label: string;
  description: string;
  sample: LegendSample;
}

export interface LegendSection {
  id: string;
  title: string;
  entries: LegendEntry[];
}

export type Rgba = readonly number[];

export function css(c: Rgba, alpha = c[3] ?? 1): string {
  return `rgb(${Math.round(c[0]! * 255)} ${Math.round(c[1]! * 255)} ${Math.round(c[2]! * 255)} / ${alpha})`;
}

export function mix(a: Rgba, b: Rgba, t: number): number[] {
  return [0, 1, 2].map((i) => a[i]! * (1 - t) + b[i]! * t);
}

/** A colour uniform of one of the style's layers, or `fallback` where the style leaves it to the shader. */
export function uniformOf(style: MapStyleSpec, layerId: string, name: string, fallback: Rgba): Rgba {
  const v = style.layers.find((l) => l.id === layerId)?.uniforms?.[name];
  return Array.isArray(v) && v.length >= 3 && (v[3] ?? 1) > 0.001 ? v : fallback;
}

// The line shader's own constants (`glsl_line_pull.rs` & `glsl_line_pull_fs.rs`): single source of
// truth so the Map Key matches the rendered road hierarchy (width ladder, core ratio, dash cadence) 1:1.
export const ROAD_STYLE_SPEC = {
  paved: { widthPx: 5.0, coreRatio: 0.56 },
  cart: { widthPx: 3.3, coreRatio: 0.58, periodPx: 14.0, duty: 0.6, casingOpacity: 0.78 },
  trail: { widthPx: 2.75, coreRatio: 0.56, periodPx: 9.0, duty: 0.46 },
  sea: { widthPx: 2.75, coreRatio: 0.52, periodPx: 14.0, coreLenPx: 7.2 },
} as const;

/**
 * Converts a visual dash/period spec (matching `eval_cased_dash` in `glsl_line_pull_modes.rs`)
 * into an SVG `stroke-dasharray` for `stroke-linecap="round"`, compensating for the `+coreW`
 * rounded-cap extension so drawn ink/gap lengths match the WebGL2 shader 1:1.
 */
export function roundCapDash(periodPx: number, coreLenPx: number, coreWidthPx: number): readonly [number, number] {
  const on = Math.max(0.2, Math.round((coreLenPx - coreWidthPx) * 100) / 100);
  const off = Math.round((periodPx - on) * 100) / 100;
  return [on, off];
}

export const PAVED_KERB: Rgba = [0.22, 0.10, 0.04, 1];

export const PAVED_FILL: Rgba = [0.92, 0.62, 0.22, 1];

export const ROAD_CASING: Rgba = [0.98, 0.96, 0.91, 0.94];

export const TRAIL_INK_BASE: Rgba = [0.11, 0.06, 0.03, 1];

export const SEA_LANE: Rgba = [0.95, 0.98, 1.0, 0.92];

export const SEA_DARK_CASING: Rgba = [0.10, 0.21, 0.36, 0.68];

export const LIGHT_CASING: Rgba = [0.98, 0.99, 1.0, 1];

export const TELEPORT_CASING: Rgba = [1.0, 0.96, 0.76, 1];

export const INK: Rgba = [0.2, 0.2, 0.2, 1];

export const SERVICE_CASING: Rgba = [0.98, 0.98, 0.96, 1];

export const GOODS_CASING: Rgba = [0.17, 0.14, 0.11, 1];

export const GOODS_COUPLING: Rgba = [0.95, 0.93, 0.88, 1];
