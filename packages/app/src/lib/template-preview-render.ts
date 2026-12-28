// Loaded only on demand (e.g. direct unit tests); production UI renders previews on the world worker.
import { renderTemplatePreviewRgba, type TemplatePreviewSheetOptions } from '@fantasy-maps/worldgen';
import type { CanonicalLandmassTemplate } from './studioHelpers.js';
import { encodeRgbaToPngBytes, rgbaToPngDataUrl } from './template-preview-png.js';

export { encodeRgbaToPngBytes, rgbaToPngDataUrl };

/** A lossless PNG data URL of the template's hypsometric preview. */
export function renderTemplatePreviewUrl(
  id: CanonicalLandmassTemplate,
  width: number,
  height: number,
  seed: number,
  options?: TemplatePreviewSheetOptions,
): string {
  const rgba = renderTemplatePreviewRgba(id, width, height, seed, options);
  return rgbaToPngDataUrl(rgba, width, height);
}
