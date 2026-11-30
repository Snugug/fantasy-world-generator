// `renderTemplatePreviewRgba`.
import { generateTopology } from './generate-topology.js';
import { clamp } from './get-blob-power.js';
import { COL_INLAND_LAKE, getPreviewCacheEntry, sampleHypsometricRamp } from './get-preview-cache-entry.js';
import { createEmptyWorldCells, createWorldMeta, type LandmassTemplate, type WorldState } from '@fantasy-maps/core';

/**
 * Renders a crisp `(width × height × 4)` RGBA hypsometric + hillshaded preview of the real
 * procedural heightmap for `template` using a cached 1,000-cell mini `MeshGraph`.
 */
export function renderTemplatePreviewRgba(
  template: LandmassTemplate,
  width: number = 96,
  height: number = 54,
  seed: number = 2026,
): Uint8ClampedArray {
  const w = Math.max(8, Math.round(width));
  const h = Math.max(8, Math.round(height));
  const entry = getPreviewCacheEntry(seed, w, h);

  const meta = createWorldMeta(seed, {
    targetCellCount: 1000,
    template,
    formatId: '16:9',
    orientation: entry.orientation,
  });
  const state: WorldState = {
    meta,
    mesh: entry.mesh,
    cells: createEmptyWorldCells(entry.mesh.cellCount),
    waterbodies: [],
    landmassPolygons: [],
    rivers: [],
    tectonicPlates: [],
    tectonicBoundaries: [],
    volcanoes: [],
    cultures: [],
    languages: [],
    religions: [],
    namebases: [],
    polities: [],
    provinces: [],
    municipalities: [],
    settlements: [],
    routes: [],
  };
  generateTopology(state);

  const cellElev = state.cells.elevationMeters;
  const totalPixels = w * h;
  const elevGrid = new Float32Array(totalPixels);
  const { triC0, triC1, triC2, triW0, triW1 } = entry;

  for (let p = 0; p < totalPixels; p++) {
    const w0 = triW0[p]!;
    const w1 = triW1[p]!;
    const w2 = 1 - w0 - w1;
    elevGrid[p] =
      w0 * cellElev[triC0[p]!]! + w1 * cellElev[triC1[p]!]! + w2 * cellElev[triC2[p]!]!;
  }

  // For closed endorheic continental basins (e.g. Taklamakan), identify the lowest interior
  // Lop-Nur terminal lake threshold (~1.8% of interior pixels) so the preview clearly shows
  // the central lake + green lowland basin ringed by towering red perimeter mountain ranges!
  let endorheicLakeCutoff = -Infinity;
  let hasOceanPixels = false;
  for (let p = 0; p < totalPixels; p++) {
    if (elevGrid[p]! < 0) {
      hasOceanPixels = true;
      break;
    }
  }
  if (!hasOceanPixels) {
    const interiorElevs: number[] = [];
    for (let py = 3; py < h - 3; py++) {
      for (let px = 4; px < w - 4; px++) {
        interiorElevs.push(elevGrid[py * w + px]!);
      }
    }
    if (interiorElevs.length > 0) {
      interiorElevs.sort((a, b) => a - b);
      const maxPerim = interiorElevs[interiorElevs.length - 1]!;
      const minInt = interiorElevs[0]!;
      if (maxPerim - minInt > 800) {
        const idx = Math.max(2, Math.floor(interiorElevs.length * 0.028));
        endorheicLakeCutoff = interiorElevs[idx]!;
      }
    }
  }

  const out = new Uint8ClampedArray(totalPixels * 4);
  const zScale = 520;

  for (let py = 0; py < h; py++) {
    const yPrev = py > 0 ? py - 1 : 0;
    const yNext = py < h - 1 ? py + 1 : h - 1;
    for (let px = 0; px < w; px++) {
      const xPrev = px > 0 ? px - 1 : 0;
      const xNext = px < w - 1 ? px + 1 : w - 1;
      const p = py * w + px;
      const elev = elevGrid[p]!;
      const isEndorheicLake =
        !hasOceanPixels &&
        px >= 4 &&
        px < w - 4 &&
        py >= 3 &&
        py < h - 3 &&
        elev <= endorheicLakeCutoff;

      // 3x3 Sobel elevation gradient for crisp NW relief hillshading
      const tl = elevGrid[yPrev * w + xPrev]!;
      const tc = elevGrid[yPrev * w + px]!;
      const tr = elevGrid[yPrev * w + xNext]!;
      const ml = elevGrid[py * w + xPrev]!;
      const mr = elevGrid[py * w + xNext]!;
      const bl = elevGrid[yNext * w + xPrev]!;
      const bc = elevGrid[yNext * w + px]!;
      const br = elevGrid[yNext * w + xNext]!;

      const dzdx = (tr + 2 * mr + br - (tl + 2 * ml + bl)) * 0.125;
      const dzdy = (bl + 2 * bc + br - (tl + 2 * tc + tr)) * 0.125;
      const invLen = 1 / Math.hypot(dzdx, dzdy, zScale);
      const shade = clamp((-dzdx * 0.62 - dzdy * 0.62 + zScale * 0.48) * invLen, 0, 1);

      let [r, g, b] = isEndorheicLake
        ? [COL_INLAND_LAKE[0], COL_INLAND_LAKE[1], COL_INLAND_LAKE[2]]
        : sampleHypsometricRamp(elev);

      if (elev >= 0 && !isEndorheicLake) {
        const light = 0.74 + 0.44 * shade;
        r *= light;
        g *= light;
        b *= light;

        // Crisp Azgaar FMG shoreline darkening right at the 0m transition
        if (tc < 0 || bc < 0 || ml < 0 || mr < 0) {
          r *= 0.55;
          g *= 0.58;
          b *= 0.62;
        }
      } else {
        const oceanLight = 0.92 + 0.15 * shade;
        r *= oceanLight;
        g *= oceanLight;
        b *= oceanLight;
      }

      const o = p * 4;
      out[o] = r;
      out[o + 1] = g;
      out[o + 2] = b;
      out[o + 3] = 255;
    }
  }

  return out;
}
