import type {
  LandmassTemplate,
  MapFormatId,
  MapOrientation,
  WorldState,
} from '@fantasy-maps/core';
import { getWasm } from './init-wasm.js';
import { encodeJsb } from './jsb.js';
import { handles } from './tile-accel.js';

export interface TemplatePreviewSheetOptions {
  targetCellCount?: number;
  formatId?: MapFormatId;
  orientation?: MapOrientation;
  landmassOrientation?: MapOrientation;
  rotationQuarterTurns?: 0 | 1 | 2 | 3;
  flipHorizontal?: boolean;
  flipVertical?: boolean;
}

function normalizeDim(value: number): number {
  return Math.max(8, Math.round(value)) >>> 0;
}

function buildSheetPayload(
  width: number,
  height: number,
  seed: number,
  options?: TemplatePreviewSheetOptions,
): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    width: normalizeDim(width),
    height: normalizeDim(height),
    seed: seed >>> 0,
  };
  if (options?.targetCellCount !== undefined) payload.targetCellCount = options.targetCellCount >>> 0;
  if (options?.formatId !== undefined) payload.formatId = options.formatId;
  if (options?.orientation !== undefined) payload.orientation = options.orientation;
  if (options?.landmassOrientation !== undefined) {
    payload.landmassOrientation = options.landmassOrientation;
  }
  if (options?.rotationQuarterTurns !== undefined) {
    payload.rotationQuarterTurns = options.rotationQuarterTurns;
  }
  if (options?.flipHorizontal !== undefined) payload.flipHorizontal = options.flipHorizontal;
  if (options?.flipVertical !== undefined) payload.flipVertical = options.flipVertical;
  return payload;
}

/** Renders a `(width × height × 4)` RGBA hypsometric + hillshaded template preview. */
export function renderTemplatePreviewRgba(
  template: LandmassTemplate,
  width: number = 96,
  height: number = 54,
  seed: number = 2026,
  options?: TemplatePreviewSheetOptions,
  residentWorld?: WorldState | null,
): Uint8ClampedArray {
  const w = normalizeDim(width);
  const h = normalizeDim(height);
  const s = seed >>> 0;
  if (!options && !residentWorld) {
    const bytes = getWasm().render_template_preview_rgba(encodeJsb(template), w, h, s);
    return new Uint8ClampedArray(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  const encoded = encodeJsb({ template, ...buildSheetPayload(w, h, s, options) });
  const handle = residentWorld ? handles.get(residentWorld) : undefined;
  const bytes = handle
    ? handle.render_template_preview_rgba(encoded)
    : getWasm().render_template_preview_options_rgba(encoded);
  return new Uint8ClampedArray(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/**
 * Renders a batch of templates on one shared mesh in parallel via Rayon, returning concatenated
 * RGBA frames (`templates.length * width * height * 4` bytes).
 */
export function renderTemplatePreviewBatchRgba(
  templates: readonly LandmassTemplate[],
  width: number,
  height: number,
  seed: number,
  options?: TemplatePreviewSheetOptions,
  residentWorld?: WorldState | null,
): Uint8ClampedArray {
  if (templates.length === 0) return new Uint8ClampedArray(0);
  const encoded = encodeJsb({ templates: [...templates], ...buildSheetPayload(width, height, seed, options) });
  const handle = residentWorld ? handles.get(residentWorld) : undefined;
  const bytes = handle
    ? handle.render_template_preview_batch_rgba(encoded)
    : getWasm().render_template_preview_batch_rgba(encoded);
  return new Uint8ClampedArray(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}
