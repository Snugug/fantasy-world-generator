// `buildArchitecturalSpheres`, `pickPaletteColorForCulture`.
import { haversineMeters } from '../det-geo.js';
import { MinHeap } from '../min-heap.js';
import { findMajorLandmassAnchors } from './culture-step-multiplier.js';
import {
  type CellNeighborhood,
  HARD_BIOME_STYLES,
  inspectCellNeighborhood,
  isStyleBiomicallyPlausible,
} from './is-style-biomically-plausible.js';
import { isCellTooClose } from './score-cell-habitability.js';
import { scoreRegionalEcologicalFit } from './score-style-ecological-fit.js';
import {
  type ArchitecturalSphere,
  type ArchitecturalStyle,
  BIOMES,
  createPrng,
  CULTURE_PALETTE,
  DEFAULT_MAP_WIDTH_KM,
  type WorldState,
} from '@fantasy-maps/core';

/**
 * Step 1: Seeds 2–5 macro-regional Architectural Spheres filtered by `worldTone` (without forced
 * fantasy mixing or `-100` per-culture uniqueness) and assigns every dry-land cell a sphere ID.
 */
export function buildArchitecturalSpheres(
  state: WorldState,
  dryLandMask: Uint8Array,
  habitability: Float32Array,
  neighborhoods: Array<CellNeighborhood | undefined>,
  unpinnedDryCells: readonly number[],
  diagMeters: number,
  stylePool: readonly ArchitecturalStyle[],
  rng: ReturnType<typeof createPrng>,
): { spheres: ArchitecturalSphere[]; cellSphereId: Uint8Array } {
  const { meta, mesh, cells } = state;
  const n = mesh.cellCount;
  const cellSphereId = new Uint8Array(n);
  const landmasses = findMajorLandmassAnchors(state, dryLandMask, habitability);
  const mapWidthKm = meta.params.mapWidthKm ?? DEFAULT_MAP_WIDTH_KM;
  const polityCount = Math.max(1, meta.params.polityCount);

  let rawCount: number;
  if (polityCount <= 1 && landmasses.length <= 1) {
    rawCount = 1;
  } else if (mapWidthKm < 1_200 || polityCount <= 2) {
    rawCount = 2;
  } else if (mapWidthKm < 4_500) {
    rawCount = landmasses.length >= 3 || polityCount >= 10 ? 4 : 3;
  } else {
    rawCount = landmasses.length >= 3 || polityCount >= 12 ? 5 : 4;
  }
  const sphereCount = Math.max(1, Math.min(5, rawCount, unpinnedDryCells.length));

  const anchorCells: number[] = [];
  const anchorSet = new Set<number>();
  const minSpacing = diagMeters / Math.max(1.5, sphereCount * 1.05);

  // Prefer distinct major landmasses first
  for (const lm of landmasses) {
    if (anchorCells.length >= sphereCount) break;
    if (anchorSet.has(lm.bestCell)) continue;
    if (isCellTooClose(mesh, lm.bestCell, anchorCells, minSpacing * 0.55, meta.planetRadiusMeters)) {
      continue;
    }
    anchorCells.push(lm.bestCell);
    anchorSet.add(lm.bestCell);
  }

  // Fill remaining sphere anchors across top habitable regions with progressive spacing
  for (const factor of [1.0, 0.72, 0.45, 0.2, 0]) {
    if (anchorCells.length >= sphereCount) break;
    const spacing = minSpacing * factor;
    for (const c of unpinnedDryCells) {
      if (anchorCells.length >= sphereCount) break;
      if (anchorSet.has(c)) continue;
      if (factor > 0 && habitability[c]! <= 0.12) break;
      if (isCellTooClose(mesh, c, anchorCells, spacing, meta.planetRadiusMeters)) continue;
      anchorCells.push(c);
      anchorSet.add(c);
    }
  }

  const usedSphereStyles = new Set<ArchitecturalStyle>();
  const spheres: ArchitecturalSphere[] = [];
  for (let i = 0; i < anchorCells.length; i++) {
    const anchor = anchorCells[i]!;
    const aElev = cells.elevationMeters[anchor]!;
    const aBiome = BIOMES[cells.biomeId[anchor]!]!;
    const aTemp = cells.tempMeanC[anchor]!;
    const aPrecip = cells.precipMm[anchor]!;
    const aFlux = cells.runoffFlux[anchor]!;
    const aHood = neighborhoods[anchor] ?? inspectCellNeighborhood(state, anchor);

    // Sample neighborhood plausibility so macro-spheres spanning mixed biomes prefer adaptable styles
    const sampleCells: number[] = [anchor];
    const ns = mesh.cellNeighborOffsets[anchor]!;
    const ne = mesh.cellNeighborOffsets[anchor + 1]!;
    for (let k = ns; k < ne; k++) {
      const nb = mesh.cellNeighborIds[k]!;
      if (dryLandMask[nb] === 1) sampleCells.push(nb);
    }

    let bestStyle: ArchitecturalStyle = stylePool[0]!;
    let bestScore = -Infinity;
    for (const style of stylePool) {
      let score = scoreRegionalEcologicalFit(state, style, anchor, dryLandMask, neighborhoods);
      if (HARD_BIOME_STYLES.has(style)) {
        const anchorOk = isStyleBiomicallyPlausible(style, aElev, aBiome, aTemp, aPrecip, aFlux, aHood);
        let matchCount = 0;
        for (const sc of sampleCells) {
          const sh = neighborhoods[sc] ?? inspectCellNeighborhood(state, sc);
          if (
            isStyleBiomicallyPlausible(
              style,
              cells.elevationMeters[sc]!,
              BIOMES[cells.biomeId[sc]!]!,
              cells.tempMeanC[sc]!,
              cells.precipMm[sc]!,
              cells.runoffFlux[sc]!,
              sh,
            )
          ) {
            matchCount++;
          }
        }
        const matchRatio = matchCount / Math.max(1, sampleCells.length);
        if (!anchorOk) score -= 5.0;
        else if (matchRatio < 0.75) score -= 2.6;
        else score -= 0.85;
      }
      if (usedSphereStyles.has(style)) score -= 2.2;
      score += rng.range(0, 0.55);
      if (score > bestScore) {
        bestScore = score;
        bestStyle = style;
      }
    }
    usedSphereStyles.add(bestStyle);
    spheres.push({ id: i + 1, architecturalStyle: bestStyle, originCellId: anchor });
  }

  // Fast terrain-weighted Voronoi flood fill to assign every dry-land cell a sphere ID
  const bestCost = new Float64Array(n);
  bestCost.fill(1e15);
  const heap = new MinHeap();
  for (const sp of spheres) {
    bestCost[sp.originCellId] = 0;
    cellSphereId[sp.originCellId] = sp.id;
    heap.push(sp.originCellId, 0);
  }

  while (heap.size > 0) {
    const top = heap.pop()!;
    const c = top.id;
    if (top.key > bestCost[c]! + 1e-4) continue;
    const sid = cellSphereId[c]!;
    const s = mesh.cellNeighborOffsets[c]!;
    const e = mesh.cellNeighborOffsets[c + 1]!;
    for (let i = s; i < e; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      const step = haversineMeters(
        mesh.cellLon[c]!,
        mesh.cellLat[c]!,
        mesh.cellLon[nb]!,
        mesh.cellLat[nb]!,
        meta.planetRadiusMeters,
      );
      const isDry = dryLandMask[nb] === 1;
      const mult = isDry ? (cells.elevationMeters[nb]! > 1100 ? 1.9 : 1.0) : 2.8;
      const next = top.key + step * mult;
      if (next < bestCost[nb]!) {
        bestCost[nb] = next;
        cellSphereId[nb] = sid;
        heap.push(nb, next);
      }
    }
  }

  return { spheres, cellSphereId };
}

export function pickPaletteColorForCulture(
  neighborColors: ReadonlySet<string>,
  slotCounts: Int32Array,
  seedOffset: number,
): string {
  // Prefer a 16-slot palette color not used by any adjacent living culture, breaking ties by least-used slot
  let bestSlot = -1;
  let bestCount = Infinity;
  for (let i = 0; i < CULTURE_PALETTE.length; i++) {
    const slot = (seedOffset + i) % CULTURE_PALETTE.length;
    const hex = CULTURE_PALETTE[slot]!.toLowerCase();
    if (neighborColors.has(hex)) continue;
    if (slotCounts[slot]! < bestCount) {
      bestCount = slotCounts[slot]!;
      bestSlot = slot;
    }
  }
  if (bestSlot < 0) {
    bestSlot = seedOffset % CULTURE_PALETTE.length;
    bestCount = slotCounts[bestSlot]!;
    for (let i = 0; i < CULTURE_PALETTE.length; i++) {
      const slot = (seedOffset + i) % CULTURE_PALETTE.length;
      if (slotCounts[slot]! < bestCount) {
        bestCount = slotCounts[slot]!;
        bestSlot = slot;
      }
    }
  }
  slotCounts[bestSlot] = slotCounts[bestSlot]! + 1;
  return CULTURE_PALETTE[bestSlot]!;
}
