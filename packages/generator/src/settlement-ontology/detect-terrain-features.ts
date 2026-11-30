// `pickPantheonFigureTag`, `primaryInstitutionKindFor`, `religionTagFor`, `detectTerrainFeatures`, `buildSettlementBoundary`.
import { offsetLonLatMeters } from '../det-geo.js';
import { detCos, detSin } from '../det-math.js';
import { sampleCentripetalCatmullRom } from '../spline.js';
import type { InstitutionKind, Religion, SettlementTerrainFeature, WorldState } from '@fantasy-maps/core';

function pickPantheonFigureTag(
  r: Religion,
  features: readonly SettlementTerrainFeature[],
  elev: number,
  landTrade: number,
  seaTrade: number,
): string {
  const lessers = r.deities.filter((d) => d.rank === 'lesser');
  const matchSphere = (needle: string) => lessers.find((d) => d.sphere.toLowerCase().includes(needle));
  let chosen = r.deities[0];
  if (features.includes('harbor')) {
    chosen = matchSphere('sea') ?? matchSphere('trade') ?? chosen;
  } else if (elev > 650) {
    chosen = matchSphere('forge') ?? matchSphere('hunt') ?? chosen;
  } else if (landTrade + seaTrade >= 0.9) {
    chosen = matchSphere('trade') ?? matchSphere('sun') ?? chosen;
  } else {
    chosen = matchSphere('harvest') ?? chosen;
  }
  return chosen ? `${chosen.name} (${r.name})` : r.name;
}

export function primaryInstitutionKindFor(
  r: Religion,
  population: number,
  isHolySite: boolean,
): InstitutionKind {
  switch (r.form) {
    case 'discipline':
      return isHolySite ? 'temple' : 'monastery';
    case 'veneration':
      return population >= 4_000 || isHolySite ? 'necropolis' : 'shrine';
    case 'animism':
      return population >= 8_000 || isHolySite ? 'temple' : 'shrine';
    case 'mystery':
      return isHolySite ? 'temple' : 'shrine';
    default:
      return population >= 1_200 || isHolySite ? 'temple' : 'shrine';
  }
}

export function religionTagFor(
  r: Religion,
  features: readonly SettlementTerrainFeature[],
  elev: number,
  landTrade: number,
  seaTrade: number,
): string {
  if (r.form === 'pantheon') {
    return pickPantheonFigureTag(r, features, elev, landTrade, seaTrade);
  }
  if (r.form === 'patron' && r.deities[0]) {
    return `${r.deities[0].name} (${r.name})`;
  }
  return r.name;
}

export function detectTerrainFeatures(state: WorldState, cellId: number): SettlementTerrainFeature[] {
  const { mesh, cells } = state;
  const features: SettlementTerrainFeature[] = [];
  const s = mesh.cellNeighborOffsets[cellId]!;
  const e = mesh.cellNeighborOffsets[cellId + 1]!;

  let oceanNeighbors = 0;
  let landNeighbors = 0;
  let maxRelief = 0;
  const elev = cells.elevationMeters[cellId]!;

  for (let i = s; i < e; i++) {
    const nb = mesh.cellNeighborIds[i]!;
    if (cells.waterbodyId[nb] === 0) oceanNeighbors++;
    else landNeighbors++;
    maxRelief = Math.max(maxRelief, Math.abs(elev - Math.max(0, cells.elevationMeters[nb]!)));
  }

  if (oceanNeighbors > 0) features.push('harbor');
  if (oceanNeighbors > 0 && landNeighbors <= 1) features.push('island');
  if (cells.runoffFlux[cellId]! > 12) features.push('river-crossing');
  if (maxRelief > 260) features.push('bluffs');
  if (elev < 65 && cells.runoffFlux[cellId]! > 22 && oceanNeighbors > 0) features.push('canals');

  return features;
}

export function buildSettlementBoundary(
  lon: number,
  lat: number,
  population: number,
  planetRadiusMeters: number,
  rngNext: () => number,
): Array<[number, number]> {
  // Realistic pre-industrial urban density ~8,000-14,000 people/km^2 + peri-urban margin
  const areaSqMeters = Math.max(40_000, (population / 9500) * 1_000_000);
  const baseRadiusM = Math.sqrt(areaSqMeters / Math.PI);
  const vertices = 12;
  const controlPts: Array<[number, number]> = [];
  for (let i = 0; i < vertices; i++) {
    const angle = (i / vertices) * Math.PI * 2;
    const r = baseRadiusM * (0.86 + rngNext() * 0.28);
    controlPts.push(
      offsetLonLatMeters(lon, lat, detCos(angle) * r, detSin(angle) * r, planetRadiusMeters),
    );
  }
  return sampleCentripetalCatmullRom(controlPts, 3, true);
}
