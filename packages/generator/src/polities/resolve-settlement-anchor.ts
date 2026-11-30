// `isCoastalLandCell`, `pointInRing`, `isOnRenderedDryLand`, `resolveSettlementAnchor`, `computeAutoSettlementCount`, `terrainExpansionMultiplier` and what goes with them.
import { countAdjacentOceanCells } from '../cultures.js';
import { findNearestCell, getSharedVoronoiEdge } from '../voronoi-geom.js';
import { BIOMES, DEFAULT_MAP_WIDTH_KM, type PolityRegime, type WorldState } from '@fantasy-maps/core';

export const PALETTE = [
  '#c94a4a',
  '#3b7ea1',
  '#4c9a65',
  '#c88a32',
  '#7e57c2',
  '#b85d8e',
  '#2f9e95',
  '#8d6e63',
  '#5c6bc0',
  '#9ccc65',
];

export const REGIMES: readonly PolityRegime[] = [
  'monarchy',
  'republic',
  'oligarchy',
  'theocracy',
  'magocracy',
  'stratocracy',
  'confederation',
];

export function isCoastalLandCell(state: WorldState, c: number): boolean {
  return countAdjacentOceanCells(state, c) > 0;
}

function pointInRing(lon: number, lat: number, ring: ReadonlyArray<[number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i]![0];
    const yi = ring[i]![1];
    const xj = ring[j]![0];
    const yj = ring[j]![1];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function isOnRenderedDryLand(state: WorldState, lon: number, lat: number): boolean {
  if (state.landmassPolygons.length === 0) return true;
  let parity = 0;
  for (const ring of state.landmassPolygons) {
    if (pointInRing(lon, lat, ring)) parity ^= 1;
  }
  if (parity !== 1) return false;
  for (const wb of state.waterbodies) {
    if (wb.kind === 'ocean') continue;
    let lakeParity = 0;
    for (const ring of wb.polygonRings) {
      if (pointInRing(lon, lat, ring)) lakeParity ^= 1;
    }
    if (lakeParity === 1) return false;
  }
  return true;
}

export function resolveSettlementAnchor(
  state: WorldState,
  c: number,
  riverMouthByCell: ReadonlyMap<number, [number, number]>,
): [number, number] {
  const { mesh, cells } = state;
  const cx = mesh.cellLon[c]!;
  const cy = mesh.cellLat[c]!;
  if (!isCoastalLandCell(state, c)) {
    return [cx, cy];
  }

  // 1. If an ocean-draining river mouths through cell `c`, snap right onto the estuary waterfront!
  const mouth = riverMouthByCell.get(c);
  if (mouth) {
    for (const alpha of [0.84, 0.74, 0.64, 0.52, 0.40, 0.28]) {
      const lx = Math.fround(cx + (mouth[0] - cx) * alpha);
      const ly = Math.fround(cy + (mouth[1] - cy) * alpha);
      if (findNearestCell(mesh, lx, ly, c) === c && isOnRenderedDryLand(state, lx, ly)) {
        return [lx, ly];
      }
    }
  }

  // 2. FMG-style haven/shoreline snap: pick the best sheltered coastal edge & snap onto the waterfront
  const s = mesh.cellNeighborOffsets[c]!;
  const e = mesh.cellNeighborOffsets[c + 1]!;
  let bestTarget: [number, number] | null = null;
  let bestHavenScore = -Infinity;

  for (let i = s; i < e; i++) {
    const nb = mesh.cellNeighborIds[i]!;
    if (cells.waterbodyId[nb] !== 0) continue;
    const edge = getSharedVoronoiEdge(mesh, c, nb);
    if (!edge) continue;
    const edgeSpan = Math.hypot(edge.v1[0] - edge.v0[0], edge.v1[1] - edge.v0[1]);
    // Prefer shallower sheltered shelf havens with generous waterfront span
    const depthScore = cells.elevationMeters[nb]! > -450 ? 1.35 : 1.0;
    const score = edgeSpan * depthScore;
    if (score > bestHavenScore) {
      bestHavenScore = score;
      bestTarget = [edge.midpoint[0], edge.midpoint[1]];
    }
  }

  if (bestTarget) {
    // Refine toward the exact rendered coastline vertex near `bestTarget` if available
    let shoreTarget = bestTarget;
    let bestD2 = Math.hypot(bestTarget[0] - cx, bestTarget[1] - cy) ** 2 * 0.65;
    for (const ring of state.landmassPolygons) {
      for (let i = 0; i < ring.length; i++) {
        const pt = ring[i]!;
        const dx = pt[0] - bestTarget[0];
        const dy = pt[1] - bestTarget[1];
        const d2 = dx * dx + dy * dy;
        if (d2 < bestD2) {
          bestD2 = d2;
          shoreTarget = pt;
        }
      }
    }

    for (const alpha of [0.84, 0.74, 0.64, 0.52, 0.40, 0.28]) {
      const lx = Math.fround(cx + (shoreTarget[0] - cx) * alpha);
      const ly = Math.fround(cy + (shoreTarget[1] - cy) * alpha);
      if (findNearestCell(mesh, lx, ly, c) === c && isOnRenderedDryLand(state, lx, ly)) {
        return [lx, ly];
      }
    }
  }

  return [cx, cy];
}

export function computeAutoSettlementCount(
  state: WorldState,
  habitableCellCount: number,
): number {
  if (habitableCellCount <= 0) return 0;
  const targetCapitals = Math.min(
    state.meta.params.polityCount,
    Math.max(1, Math.floor(habitableCellCount / 8)),
  );
  const landFrac = habitableCellCount / Math.max(1, state.mesh.cellCount);
  const meshResFactor = Math.pow(Math.max(1000, state.mesh.cellCount) / 32_000, 0.45);
  const mapWidthKm = state.meta.params.mapWidthKm ?? DEFAULT_MAP_WIDTH_KM;
  const widthScale = Math.pow(Math.max(400, mapWidthKm) / DEFAULT_MAP_WIDTH_KM, 0.75);
  const raw = Math.round(860 * landFrac * meshResFactor * widthScale);
  const minCount = Math.min(habitableCellCount, Math.max(targetCapitals * 2, 16));
  const maxCount = Math.min(
    habitableCellCount,
    Math.min(850, Math.max(24, Math.floor(habitableCellCount * 0.65))),
  );
  const clampedMax = Math.max(minCount, maxCount);
  return Math.max(minCount, Math.min(clampedMax, raw));
}

export function terrainExpansionMultiplier(
  state: WorldState,
  fromCell: number,
  toCell: number,
  majorRiverFlux: number,
): number {
  const { cells } = state;
  const elevTo = cells.elevationMeters[toCell]!;
  const widTo = cells.waterbodyId[toCell]!;

  // Allow crossing shallow coastal shelf straits or lakes at high maritime frontier cost
  if (widTo === 0) {
    return elevTo > -650 ? 4.4 : 11.0;
  }
  if (widTo >= 1) {
    return 3.8;
  }

  const elevFrom = Math.max(0, cells.elevationMeters[fromCell]!);
  const climb = Math.abs(elevTo - elevFrom);

  // Lowland plains & rolling countryside are cheap; high mountain crests (> 1300m) form strong 3.5x..8x natural frontiers
  let elevFactor: number;
  if (elevTo <= 550) {
    elevFactor = 0.85 + climb / 900;
  } else if (elevTo <= 1300) {
    elevFactor = 1.15 + (elevTo - 550) / 650 + climb / 750;
  } else {
    elevFactor = Math.min(8.0, 3.6 + (elevTo - 1300) / 360 + climb / 500);
  }

  // Biome traversability
  const biome = BIOMES[cells.biomeId[toCell]!]!;
  let biomeFactor = 1.0;
  if (
    biome === 'temperate-grassland' ||
    biome === 'temperate-deciduous-forest' ||
    biome === 'mediterranean-scrub' ||
    biome === 'savanna'
  ) {
    biomeFactor = 0.9;
  } else if (biome === 'desert' || biome === 'tundra' || biome === 'wetland') {
    biomeFactor = 1.75;
  } else if (biome === 'ice' || biome === 'alpine') {
    biomeFactor = 3.2;
  }

  // Major river crossing acts as a natural political border (3.4x..5.5x step cost)
  const fluxTo = cells.runoffFlux[toCell]!;
  const riverFactor =
    fluxTo > majorRiverFlux
      ? Math.min(5.5, 3.2 + (fluxTo - majorRiverFlux) / (majorRiverFlux * 2))
      : 1.0;

  return elevFactor * biomeFactor * riverFactor;
}
