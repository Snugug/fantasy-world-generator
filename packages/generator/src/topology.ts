import { deriveSeed, PIN_ELEVATION, type WorldState } from '@fantasy-maps/core';
import { evaluateTemplateMask } from './mesh.js';
import { createNoise2D } from './noise.js';

export function generateTopology(state: WorldState): void {
  const { meta, mesh, cells } = state;
  const shapeNoise = createNoise2D(deriveSeed(meta.worldSeed, 'stage:topology-shape'));
  const ridgeNoise = createNoise2D(deriveSeed(meta.worldSeed, 'stage:topology-ridges'));
  const detailNoise = createNoise2D(deriveSeed(meta.worldSeed, 'stage:topology-detail'));

  const { minLon, minLat, maxLon, maxLat } = meta.bounds;
  const spanLon = maxLon - minLon;
  const spanLat = maxLat - minLat;

  for (let c = 0; c < mesh.cellCount; c++) {
    if ((cells.pinnedMask[c]! & PIN_ELEVATION) !== 0) continue;

    const nx = (mesh.cellLon[c]! - minLon) / spanLon;
    const ny = (mesh.cellLat[c]! - minLat) / spanLat;

    const macroShape = evaluateTemplateMask(
      nx,
      ny,
      meta.params.template,
      shapeNoise.fbm(nx * 3.2, ny * 3.2, 5),
    );
    const tectonic = ridgeNoise.ridge(nx * 4.5 + 11.3, ny * 4.5 - 7.1, 4);
    const detail = detailNoise.fbm(nx * 14.0, ny * 14.0, 4);

    let elevMeters: number;
    if (macroShape >= 0) {
      const landBase = Math.pow(Math.min(1.4, macroShape * 1.45), 1.2) * 1400;
      const mountains = Math.pow(Math.max(0, tectonic - 0.42) / 0.58, 2.1) * 3400 * Math.min(1, macroShape * 4);
      elevMeters = landBase + mountains + detail * 220 + meta.params.seaLevelOffsetMeters;
      if (elevMeters < 5) elevMeters = 5;
    } else {
      const shelf = Math.max(-4200, macroShape * 4800 + detail * 180 + meta.params.seaLevelOffsetMeters);
      elevMeters = Math.min(-5, shelf);
    }

    // Force map edges slightly oceanic on continent/archipelago templates so islands close cleanly
    if (
      mesh.cellBoundaryFlags[c] === 1 &&
      (meta.params.template === 'continent' || meta.params.template === 'archipelago')
    ) {
      elevMeters = Math.min(elevMeters, -120);
    }

    cells.elevationMeters[c] = elevMeters;
  }
}
