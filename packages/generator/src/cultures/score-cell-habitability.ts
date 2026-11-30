// `scoreCellHabitability`, `isCellTooClose`.
import { haversineMeters } from '../det-geo.js';
import { countAdjacentOceanCells, DEG_TO_RAD } from './is-style-biomically-plausible.js';
import { BIOMES, type MeshGraph, type WorldState } from '@fantasy-maps/core';

export function scoreCellHabitability(state: WorldState, c: number): number {
  const { mesh, cells } = state;
  const elev = cells.elevationMeters[c]!;
  if (elev < 0 || cells.waterbodyId[c]! >= 0) return 0;

  const biome = BIOMES[cells.biomeId[c]!]!;
  if (biome === 'ice' || biome === 'alpine') return 0.02;

  const temp = cells.tempMeanC[c]!;
  const tempScore =
    temp >= 2 && temp <= 28
      ? 1.0
      : temp >= -10 && temp < 2
        ? 0.68 + ((temp + 10) / 12) * 0.32
        : temp > 28 && temp <= 30
          ? 0.9 + ((30 - temp) / 2) * 0.1
          : temp < -10
            ? Math.max(0.05, 0.68 * (1 - (-10 - temp) / 16))
            : Math.max(0.08, 0.9 * (1 - (temp - 30) / 14));

  const precip = cells.precipMm[c]!;
  const flux = Math.max(0, cells.runoffFlux[c]!);
  const alluvialMm = flux > 1 ? Math.min(600, Math.sqrt(flux) * 70) : 0;
  const effectiveWaterMm = precip + alluvialMm;
  const waterScore =
    effectiveWaterMm >= 350 && effectiveWaterMm <= 1800
      ? 0.95 + ((effectiveWaterMm - 350) / 1450) * 0.1
      : effectiveWaterMm < 350
        ? Math.max(0.08, (effectiveWaterMm / 350) * 0.95)
        : Math.max(0.75, 1.05 - ((effectiveWaterMm - 1800) / 2600) * 0.3);

  let elevScore = elev < 750 ? 1.0 : Math.max(0.15, 1 - (elev - 750) / 2300);
  if (elev >= 500) {
    const s = mesh.cellNeighborOffsets[c]!;
    const e = mesh.cellNeighborOffsets[c + 1]!;
    let higherCount = 0;
    let minNbElev = Infinity;
    let maxNbElev = 0;
    let maxRelief = 0;
    for (let i = s; i < e; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      const nbElev = cells.elevationMeters[nb]!;
      if (nbElev > elev) higherCount++;
      if (nbElev > maxNbElev) maxNbElev = nbElev;
      const nbDry = nbElev >= 0 && cells.waterbodyId[nb] === -1 ? nbElev : 0;
      if (nbDry < minNbElev) minNbElev = nbDry;
      maxRelief = Math.max(maxRelief, Math.abs(elev - Math.max(0, nbElev)));
    }
    const maxDrop = elev - (Number.isFinite(minNbElev) ? minNbElev : 0);
    if (higherCount === 0 && maxDrop >= 60) {
      elevScore *= 0.14;
    } else if (higherCount <= 1 && maxDrop >= 90) {
      elevScore *= 0.28;
    } else if (maxRelief > 260 || maxNbElev >= 760 || elev >= 620) {
      elevScore *= 0.34;
    }
  }

  let biomeFactor = 0.85;
  let arableBonus = 0;
  if (
    biome === 'temperate-deciduous-forest' ||
    biome === 'temperate-grassland' ||
    biome === 'mediterranean-scrub' ||
    biome === 'savanna' ||
    biome === 'tropical-seasonal-forest'
  ) {
    biomeFactor = 1.0;
    arableBonus = elev < 750 ? 0.16 : 0.06;
  } else if (
    biome === 'boreal-forest' ||
    biome === 'tropical-rainforest' ||
    biome === 'temperate-rainforest'
  ) {
    biomeFactor = 0.9;
    arableBonus = elev < 750 ? 0.08 : 0;
  } else if (biome === 'wetland') {
    biomeFactor = 0.72;
  } else if (biome === 'tundra') {
    biomeFactor = 0.55;
  } else if (biome === 'desert') {
    biomeFactor = flux >= 6 ? 0.95 : 0.45;
    arableBonus = flux >= 10 && elev < 750 ? 0.12 : 0;
  }

  const riverBonus = Math.min(0.42, flux / 30);
  const oceanNeighbors = countAdjacentOceanCells(state, c);
  const harborBonus =
    oceanNeighbors === 1 || oceanNeighbors === 2
      ? 0.36
      : oceanNeighbors >= 3
        ? 0.22
        : 0;
  const estuaryBonus = oceanNeighbors > 0 && flux >= 9 ? 0.24 : 0;
  const inlandConfluenceBonus =
    oceanNeighbors === 0 && flux >= 9 ? Math.min(0.26, 0.08 + Math.sqrt(flux) * 0.032) : 0;

  return (
    tempScore * waterScore * elevScore * biomeFactor +
    arableBonus +
    riverBonus +
    harborBonus +
    estuaryBonus +
    inlandConfluenceBonus
  );
}

export function isCellTooClose(
  mesh: MeshGraph,
  cellId: number,
  placedCells: readonly number[],
  minDistMeters: number,
  planetRadiusMeters: number,
): boolean {
  if (minDistMeters <= 0 || placedCells.length === 0) return false;
  const cLon = mesh.cellLon[cellId]!;
  const cLat = mesh.cellLat[cellId]!;
  const metersPerDegLat = DEG_TO_RAD * planetRadiusMeters;

  for (let i = 0; i < placedCells.length; i++) {
    const pc = placedCells[i]!;
    const pcLat = mesh.cellLat[pc]!;
    if (Math.abs(cLat - pcLat) * metersPerDegLat * 0.999 >= minDistMeters) continue;
    if (haversineMeters(cLon, cLat, mesh.cellLon[pc]!, pcLat, planetRadiusMeters) < minDistMeters) {
      return true;
    }
  }
  return false;
}
