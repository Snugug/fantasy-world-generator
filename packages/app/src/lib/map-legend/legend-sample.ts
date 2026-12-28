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

// The line shader's own constants (`glsl_line_pull_fs.rs`): what it draws where a style sets no colour.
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
