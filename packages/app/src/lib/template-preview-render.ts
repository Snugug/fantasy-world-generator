// Loaded with dynamic import() by template-previews.ts, so the generator's preview
// code (topology + d3-delaunay) stays out of the main chunk.
import { renderTemplatePreviewRgba } from '@fantasy-maps/generator';
import type { CanonicalLandmassTemplate } from './studioHelpers.js';

/** A PNG data URL of the template's hypsometric preview, or '' without a 2D canvas. */
export function renderTemplatePreviewUrl(
  id: CanonicalLandmassTemplate,
  width: number,
  height: number,
  seed: number,
): string {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  const imgData = ctx.createImageData(width, height);
  imgData.data.set(renderTemplatePreviewRgba(id, width, height, seed));
  ctx.putImageData(imgData, 0, 0);
  return canvas.toDataURL('image/png');
}
