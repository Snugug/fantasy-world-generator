// `selectVolcanoes`, `finalizeTectonicVolcanoes`, `SETTING_MAP`.
import { generateInitialVolcanoName } from './build-warp-grid.js';
import {
  buildVolcanoReliefFieldFromParts,
  evaluateVolcanicReliefAtCanonical,
  type MeshGraph,
  PIN_ELEVATION,
  type Prng,
  type Volcano,
  type VolcanoActivity,
  type VolcanoKind,
  type VolcanoTectonicSetting,
  type WorldState,
} from '@fantasy-maps/core';

const SETTING_MAP: readonly VolcanoTectonicSetting[] = [
  'subduction-arc',
  'subduction-arc',
  'island-arc',
  'rift',
  'hotspot',
];

export function selectVolcanoes(
  mesh: MeshGraph,
  cellX: Float32Array,
  cellY: Float32Array,
  h: Float32Array,
  plateIdArr: Uint8Array,
  crustTypeArr: Uint8Array,
  scores: Float32Array,
  settings: Uint8Array,
  targetRange: [number, number],
  rng: Prng,
): Volcano[] {
  const n = mesh.cellCount;
  const candidates: number[] = [];
  const inCand = new Uint8Array(n);

  for (let c = 0; c < n; c++) {
    if (mesh.cellBoundaryFlags[c] === 1) continue;
    const sc = scores[c]!;
    if (sc < 0.22) continue;
    if (h[c]! < 21.5) continue;

    let isPeak = true;
    const s = mesh.cellNeighborOffsets[c]!;
    const e = mesh.cellNeighborOffsets[c + 1]!;
    for (let i = s; i < e; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      if (scores[nb]! > sc + 0.04) {
        isPeak = false;
        break;
      }
    }
    if (isPeak) {
      candidates.push(c);
      inCand[c] = 1;
    }
  }

  if (candidates.length < targetRange[0]) {
    for (let c = 0; c < n; c++) {
      if (inCand[c] || mesh.cellBoundaryFlags[c] === 1) continue;
      if (h[c]! >= 23 && scores[c]! >= 0.08) {
        candidates.push(c);
        inCand[c] = 1;
      }
    }
  }

  if (candidates.length < targetRange[0]) {
    for (let c = 0; c < n; c++) {
      if (inCand[c] || mesh.cellBoundaryFlags[c] === 1) continue;
      if (h[c]! >= 38) {
        candidates.push(c);
        inCand[c] = 1;
      }
    }
  }

  candidates.sort((a, b) => scores[b]! + h[b]! * 0.006 - (scores[a]! + h[a]! * 0.006));

  const targetCount = rng.int(targetRange[0], targetRange[1]);
  const chosen: number[] = [];
  const usedNames = new Set<string>();
  const volcanoes: Volcano[] = [];

  for (const minDist of [0.115, 0.072, 0.042]) {
    if (chosen.length >= targetCount) break;
    const minDistSq = minDist * minDist;
    for (let i = 0; i < candidates.length && chosen.length < targetCount; i++) {
      const c = candidates[i]!;
      if (chosen.includes(c)) continue;
      const cx = cellX[c]!;
      const cy = cellY[c]!;
      let tooClose = false;
      for (let j = 0; j < chosen.length; j++) {
        const o = chosen[j]!;
        const dx = cx - cellX[o]!;
        const dy = cy - cellY[o]!;
        if (dx * dx + dy * dy < minDistSq) {
          tooClose = true;
          break;
        }
      }
      if (tooClose) continue;
      chosen.push(c);
    }
  }

  for (let i = 0; i < chosen.length; i++) {
    const c = chosen[i]!;
    const sc = scores[c]!;
    const settingCode = settings[c]!;
    const tectonicSetting: VolcanoTectonicSetting = SETTING_MAP[settingCode] ?? 'subduction-arc';
    const isOceanic = crustTypeArr[c] === 0;

    let kind: VolcanoKind;
    if (tectonicSetting === 'rift') {
      kind = rng.next() < 0.72 ? 'rift-fissure' : 'caldera';
    } else if (tectonicSetting === 'hotspot') {
      kind = isOceanic ? 'shield' : rng.next() < 0.65 ? 'caldera' : 'shield';
    } else if (tectonicSetting === 'island-arc') {
      kind = rng.next() < 0.78 ? 'stratovolcano' : 'caldera';
    } else {
      kind = rng.next() < 0.82 ? 'stratovolcano' : 'caldera';
    }

    const activeProb = sc > 0.5 ? 0.72 : sc > 0.3 ? 0.5 : 0.3;
    const activity: VolcanoActivity = rng.next() < activeProb ? 'active' : 'dormant';
    const name = generateInitialVolcanoName(rng, kind, usedNames);

    volcanoes.push({
      id: i + 1,
      name,
      cellId: c,
      lon: mesh.cellLon[c]!,
      lat: mesh.cellLat[c]!,
      kind,
      activity,
      tectonicSetting,
      elevationMeters: Math.max(400, Math.round(h[c]! * 45)),
      plateId: plateIdArr[c]!,
    });
  }

  return volcanoes;
}

/**
 * Finalizes volcano elevations and cleans 1-cell coastal spikes after sea-contour calibration.
 * Preserves natural FMG asymmetric shelf bathymetry (no artificial uniform cyan halo!).
 */
export function finalizeTectonicVolcanoes(state: WorldState): void {
  const { mesh, cells } = state;

  // 1. Gently eliminate 1-cell-wide isolated coastal land spikes surrounded by >=5 sea cells
  for (let pass = 0; pass < 2; pass++) {
    const demote: number[] = [];
    for (let c = 0; c < mesh.cellCount; c++) {
      if ((cells.pinnedMask[c]! & PIN_ELEVATION) !== 0) continue;
      if (cells.elevationMeters[c]! < 0) continue;
      let landNb = 0;
      const s = mesh.cellNeighborOffsets[c]!;
      const e = mesh.cellNeighborOffsets[c + 1]!;
      for (let i = s; i < e; i++) {
        if (cells.elevationMeters[mesh.cellNeighborIds[i]!]! >= 0) landNb++;
      }
      if (landNb <= 1) demote.push(c);
    }
    if (demote.length === 0) break;
    for (const c of demote) cells.elevationMeters[c] = -60;
  }

  // 2. Two-ring offshore trench guard so deep abyssal cliffs don't sit directly on the beach
  //    (preserves asymmetric BFS shelves while keeping coastal terrain-surface interpolation >= 0 m).
  const ring1 = new Uint8Array(mesh.cellCount);
  for (let c = 0; c < mesh.cellCount; c++) {
    if (cells.elevationMeters[c]! >= 0) continue;
    const s = mesh.cellNeighborOffsets[c]!;
    const e = mesh.cellNeighborOffsets[c + 1]!;
    for (let i = s; i < e; i++) {
      if (cells.elevationMeters[mesh.cellNeighborIds[i]!]! >= 0) {
        ring1[c] = 1;
        break;
      }
    }
    if (ring1[c] && (cells.pinnedMask[c]! & PIN_ELEVATION) === 0 && cells.elevationMeters[c]! < -160) {
      cells.elevationMeters[c] = -160 + (cells.elevationMeters[c]! + 160) * 0.08;
    }
  }
  for (let c = 0; c < mesh.cellCount; c++) {
    if (cells.elevationMeters[c]! >= 0 || ring1[c]) continue;
    const s = mesh.cellNeighborOffsets[c]!;
    const e = mesh.cellNeighborOffsets[c + 1]!;
    for (let i = s; i < e; i++) {
      if (ring1[mesh.cellNeighborIds[i]!]) {
        if ((cells.pinnedMask[c]! & PIN_ELEVATION) === 0 && cells.elevationMeters[c]! < -420) {
          cells.elevationMeters[c] = -420 + (cells.elevationMeters[c]! + 420) * 0.12;
        }
        break;
      }
    }
  }

  if (state.volcanoes.length === 0) return;

  const kept: Volcano[] = [];
  const preElev: number[] = [];
  for (const v of state.volcanoes) {
    let cid = v.cellId;
    if (cells.elevationMeters[cid]! < 15) {
      let bestNb = -1;
      let bestElev = 15;
      const s = mesh.cellNeighborOffsets[cid]!;
      const e = mesh.cellNeighborOffsets[cid + 1]!;
      for (let i = s; i < e; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        if (mesh.cellBoundaryFlags[nb] === 1) continue;
        const elev = cells.elevationMeters[nb]!;
        if (elev > bestElev) {
          bestElev = elev;
          bestNb = nb;
        }
      }
      if (bestNb < 0) continue;
      cid = bestNb;
    }

    if (cells.elevationMeters[cid]! < 240) {
      cells.elevationMeters[cid] = Math.max(cells.elevationMeters[cid]!, 320 + ((v.id * 137) % 480));
    }

    preElev.push(cells.elevationMeters[cid]!);
    kept.push({
      ...v,
      id: kept.length + 1,
      cellId: cid,
      lon: mesh.cellLon[cid]!,
      lat: mesh.cellLat[cid]!,
      elevationMeters: Math.round(cells.elevationMeters[cid]!),
      plateId: cells.plateId[cid]!,
    });
  }

  // Sculpt realistic macro volcanic edifices (stratovolcano cones, calderas, shields, rift ridges)
  // in canonical sheet space so cell elevations stay invariant to mapWidthKm, climate, and rotation.
  if (kept.length > 0 && mesh.canonicalCellU && mesh.canonicalCellV) {
    const { meta } = state;
    const formatId = meta.params.formatId ?? '16:9';
    const rawRot = meta.params.rotationQuarterTurns ?? (meta.params.orientation === 'portrait' ? 1 : 0);
    const rot = (((rawRot % 4) + 4) % 4) as 0 | 1 | 2 | 3;
    const field = buildVolcanoReliefFieldFromParts(
      kept,
      meta.worldSeed,
      meta.params.template,
      formatId,
      rot,
      meta.bounds,
      mesh.canonicalCellU,
      mesh.canonicalCellV,
    );
    const r = field.aspectRatio;
    for (let c = 0; c < mesh.cellCount; c++) {
      if ((cells.pinnedMask[c]! & PIN_ELEVATION) !== 0) continue;
      if (cells.elevationMeters[c]! < 0) continue;
      const delta = evaluateVolcanicReliefAtCanonical(
        field,
        mesh.canonicalCellU[c]! * r,
        mesh.canonicalCellV[c]!,
      );
      if (delta > 0) {
        cells.elevationMeters[c] = cells.elevationMeters[c]! + delta;
      }
    }
    for (let i = 0; i < kept.length; i++) {
      kept[i]!.elevationMeters = Math.round(preElev[i]! + field.specs[i]!.rimHeightMeters);
    }
  }
  state.volcanoes = kept;
}
