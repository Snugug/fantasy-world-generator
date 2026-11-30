// `cultureStepMultiplier`, `findMajorLandmassAnchors`.
import { type CellNeighborhood, FOREST_BIOMES, HARD_BIOME_STYLES, isStyleBiomicallyPlausible } from './is-style-biomically-plausible.js';
import { type ArchitecturalStyle, BIOMES, type CultureType, type WorldState } from '@fantasy-maps/core';

export function cultureStepMultiplier(
  state: WorldState,
  cultureType: CultureType,
  fromCell: number,
  toCell: number,
  majorRiverFlux: number,
  hoodTo: CellNeighborhood,
  architecturalStyle?: ArchitecturalStyle,
): number {
  const { cells } = state;
  const widFrom = cells.waterbodyId[fromCell]!;
  const widTo = cells.waterbodyId[toCell]!;
  const elevTo = cells.elevationMeters[toCell]!;

  if (widTo === 0) {
    const embarkPenalty =
      widFrom === -1 ? (cultureType === 'naval' || cultureType === 'lake' ? 1.4 : 4.2) : 0;
    if (cultureType === 'naval') {
      return (elevTo > -650 ? 1.35 : 4.8) + embarkPenalty;
    }
    if (cultureType === 'river' || cultureType === 'lake' || cultureType === 'generic') {
      return (elevTo > -650 ? 4.8 : 13.5) + embarkPenalty;
    }
    return (elevTo > -650 ? 6.5 : 16.0) + embarkPenalty;
  }
  if (widTo >= 1) {
    if (cultureType === 'lake' || cultureType === 'naval') return 1.15;
    if (cultureType === 'river') return 2.1;
    return 4.0;
  }

  const elevFrom = Math.max(0, cells.elevationMeters[fromCell]!);
  const climb = Math.abs(elevTo - elevFrom);

  let elevFactor: number;
  if (cultureType === 'highland') {
    elevFactor = elevTo >= 500 ? 0.82 : 1.05;
  } else if (elevTo <= 550) {
    elevFactor = 0.9 + climb / 1000;
  } else if (elevTo <= 1300) {
    elevFactor = 1.2 + (elevTo - 550) / 700 + climb / 800;
  } else {
    elevFactor = Math.min(6.5, 2.8 + (elevTo - 1300) / 400 + climb / 600);
  }

  const biome = BIOMES[cells.biomeId[toCell]!]!;
  let biomeFactor = 1.0;
  if (cultureType === 'naval') {
    biomeFactor = hoodTo.oceanNeighbors > 0 ? 0.72 : 1.22;
  } else if (cultureType === 'nomadic') {
    if (biome === 'temperate-grassland') biomeFactor = 0.65;
    else if (biome === 'savanna') biomeFactor = 0.72;
    else if (biome === 'mediterranean-scrub') biomeFactor = 0.85;
    else if (biome === 'desert' || biome === 'tundra') biomeFactor = 0.95;
    else if (FOREST_BIOMES.has(biome)) biomeFactor = 2.2;
    else if (biome === 'wetland') biomeFactor = 2.4;
  } else if (cultureType === 'hunting') {
    if (FOREST_BIOMES.has(biome)) biomeFactor = 0.7;
    else if (biome === 'wetland') biomeFactor = 0.85;
    else if (biome === 'tundra') biomeFactor = 0.95;
    else if (biome === 'desert') biomeFactor = 1.9;
  } else if (cultureType === 'river') {
    if (biome === 'wetland') biomeFactor = 0.8;
    else if (biome === 'desert') biomeFactor = 1.5;
  } else if (cultureType === 'lake') {
    if (biome === 'wetland') biomeFactor = 0.8;
    else if (hoodTo.lakeNeighbors > 0) biomeFactor = 0.76;
  } else if (cultureType === 'highland') {
    if (biome === 'alpine') biomeFactor = 0.85;
  } else {
    if (
      biome === 'temperate-grassland' ||
      biome === 'temperate-deciduous-forest' ||
      biome === 'mediterranean-scrub' ||
      biome === 'savanna'
    ) {
      biomeFactor = 0.9;
    } else if (biome === 'desert' || biome === 'tundra' || biome === 'wetland') {
      biomeFactor = 1.45;
    } else if (biome === 'ice' || biome === 'alpine') {
      biomeFactor = 2.3;
    }
  }

  if (
    architecturalStyle &&
    HARD_BIOME_STYLES.has(architecturalStyle) &&
    !isStyleBiomicallyPlausible(
      architecturalStyle,
      elevTo,
      biome,
      cells.tempMeanC[toCell]!,
      cells.precipMm[toCell]!,
      cells.runoffFlux[toCell]!,
      hoodTo,
    )
  ) {
    biomeFactor *= 3.8;
  }

  const fluxTo = cells.runoffFlux[toCell]!;
  let riverFactor = 1.0;
  if (cultureType === 'river') {
    riverFactor = fluxTo >= 4 ? 0.72 : 1.1;
  } else if (cultureType === 'lake') {
    riverFactor = fluxTo >= 4 || hoodTo.lakeNeighbors > 0 ? 0.78 : 1.05;
  } else if (fluxTo > majorRiverFlux) {
    riverFactor = Math.min(3.5, 1.85 + (fluxTo - majorRiverFlux) / (majorRiverFlux * 2.5));
  }

  return elevFactor * biomeFactor * riverFactor;
}

/**
 * Connected dry-land landmass components (4+ cells), returning each major landmass's best habitable
 * cell sorted descending by component size.
 */
export function findMajorLandmassAnchors(
  state: WorldState,
  dryLandMask: Uint8Array,
  habitability: Float32Array,
): Array<{ size: number; bestCell: number }> {
  const { mesh } = state;
  const n = mesh.cellCount;
  const visited = new Uint8Array(n);
  const queue = new Int32Array(n);
  const landmasses: Array<{ size: number; bestCell: number }> = [];

  for (let start = 0; start < n; start++) {
    if (dryLandMask[start] === 0 || visited[start] === 1) continue;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    visited[start] = 1;
    let bestCell = start;
    let bestHab = habitability[start]!;
    while (head < tail) {
      const c = queue[head++]!;
      const hab = habitability[c]!;
      if (hab > bestHab || (hab === bestHab && c < bestCell)) {
        bestHab = hab;
        bestCell = c;
      }
      const s = mesh.cellNeighborOffsets[c]!;
      const e = mesh.cellNeighborOffsets[c + 1]!;
      for (let i = s; i < e; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        if (dryLandMask[nb] === 1 && visited[nb] === 0) {
          visited[nb] = 1;
          queue[tail++] = nb;
        }
      }
    }
    if (tail >= 4) {
      landmasses.push({ size: tail, bestCell });
    }
  }

  landmasses.sort((a, b) => b.size - a.size || a.bestCell - b.bestCell);
  return landmasses;
}
