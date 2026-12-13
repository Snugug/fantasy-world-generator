// `calibrateSeaContour`, `fmgHeightToMeters`, `cleanUpCoastline`, `generateTopology`, `PreviewCacheEntry`, `previewMeshCache`.
import { createNoise2D } from '../noise.js';
import { finalizeTectonicVolcanoes, generateTectonicTopology, TECTONIC_TEMPLATES } from '../tectonics.js';
import { BOUNDARY_OPEN_TEMPLATES, clamp } from './get-blob-power.js';
import { HeightmapGenerator } from './heightmap-generator.js';
import { runTemplateScript } from './run-template-script.js';
import { createPrng, deriveSeed, type MeshGraph, PIN_ELEVATION, type WorldState } from '@fantasy-maps/core';

function calibrateSeaContour(
  gen: HeightmapGenerator,
  mesh: MeshGraph,
  minFrac: number,
  maxFrac: number,
  boundaryOpen: boolean,
): void {
  const n = mesh.cellCount;
  let landCount = 0;
  for (let c = 0; c < n; c++) {
    if (!boundaryOpen && mesh.cellBoundaryFlags[c] === 1) continue;
    if (gen.h[c]! >= 20) landCount++;
  }
  const frac = landCount / n;
  if (frac >= minFrac && frac <= maxFrac) return;

  const targetFrac =
    frac < minFrac ? minFrac + (maxFrac - minFrac) * 0.22 : maxFrac - (maxFrac - minFrac) * 0.22;
  const interior: number[] = [];
  for (let c = 0; c < n; c++) {
    if (!boundaryOpen && mesh.cellBoundaryFlags[c] === 1) continue;
    interior.push(gen.h[c]!);
  }
  if (interior.length === 0) return;
  interior.sort((a, b) => a - b);
  const idx = clamp(Math.floor((1 - targetFrac) * interior.length), 0, interior.length - 1);
  const rawSeaH = interior[idx]!;
  if (rawSeaH <= 1.5) {
    if (rawSeaH <= 0.05) {
      const shift = 20 - rawSeaH;
      for (let c = 0; c < n; c++) {
        if (!boundaryOpen && mesh.cellBoundaryFlags[c] === 1) continue;
        if (gen.h[c]! > 0.05) {
          gen.h[c] = clamp(gen.h[c]! + shift, 0, 99);
        }
      }
      return;
    }
    const shift = 20 - rawSeaH;
    const oceanScale = 18.0 / rawSeaH;
    for (let c = 0; c < n; c++) {
      if (!boundaryOpen && mesh.cellBoundaryFlags[c] === 1) continue;
      const v = gen.h[c]!;
      if (v >= rawSeaH) {
        gen.h[c] = clamp(v + shift, 0, 99);
      } else {
        gen.h[c] = clamp(v * oceanScale, 0, 18.0);
      }
    }
    return;
  }
  const currentSeaH = Math.max(2, rawSeaH);
  const scale = 20 / currentSeaH;

  for (let c = 0; c < n; c++) {
    if (!boundaryOpen && mesh.cellBoundaryFlags[c] === 1) continue;
    const v = gen.h[c]!;
    if (v < currentSeaH * 1.5) {
      gen.h[c] = clamp(v * scale, 0, 99);
    } else {
      gen.h[c] = clamp(v + (20 - currentSeaH) * 0.55, 0, 99);
    }
  }
}

function fmgHeightToMeters(h: number): number {
  if (h >= 20) {
    const t = Math.min(1, (h - 20) / 80);
    // Lowland-rich FMG hypsometric curve: broad plains (5..450m), foothills (450..1200m),
    // and sharp alpine peaks (1200..4100m) along tectonic ranges.
    return 6 + Math.pow(t, 2.2) * 4080;
  }
  const d = Math.min(1, (20 - h) / 20);
  if (d <= 0.25) {
    // Continental shelf (-15m .. -240m)
    return -15 - (d / 0.25) * 225;
  }
  if (d <= 0.6) {
    // Continental slope (-240m .. -1800m)
    return -240 - ((d - 0.25) / 0.35) * 1560;
  }
  // Abyssal plain (-1800m .. -3950m)
  return -1800 - ((d - 0.6) / 0.4) * 2150;
}

function cleanUpCoastline(gen: HeightmapGenerator, mesh: MeshGraph): void {
  const n = mesh.cellCount;
  // 2 passes removing 1-cell coastal spikes/teeth (<= 1 land neighbor) & filling 1-cell sawtooth notches
  for (let pass = 0; pass < 2; pass++) {
    const next = Float32Array.from(gen.h);
    for (let c = 0; c < n; c++) {
      const s = mesh.cellNeighborOffsets[c]!;
      const e = mesh.cellNeighborOffsets[c + 1]!;
      const deg = e - s;
      if (deg < 3) continue;
      let landNb = 0;
      for (let i = s; i < e; i++) {
        if (gen.h[mesh.cellNeighborIds[i]!]! >= 20) landNb++;
      }
      const isLand = gen.h[c]! >= 20;
      if (isLand && landNb <= 1) {
        next[c] = 17;
      } else if (!isLand && mesh.cellBoundaryFlags[c] !== 1 && deg >= 4 && landNb >= deg - 1) {
        next[c] = 22;
      }
    }
    gen.h.set(next);
  }

  // Final sweep ensuring cascading 1-cell tips exposed on pass 2 are also smoothed
  for (let sweep = 0; sweep < 6; sweep++) {
    let changed = false;
    for (let c = 0; c < n; c++) {
      if (gen.h[c]! < 20) continue;
      const s = mesh.cellNeighborOffsets[c]!;
      const e = mesh.cellNeighborOffsets[c + 1]!;
      let landNb = 0;
      for (let i = s; i < e; i++) {
        if (gen.h[mesh.cellNeighborIds[i]!]! >= 20) landNb++;
      }
      if (landNb <= 1) {
        gen.h[c] = 17;
        changed = true;
      }
    }
    if (!changed) break;
  }
}

export function generateTopology(state: WorldState): void {
  const { meta, mesh, cells } = state;
  const tpl = meta.params.template;
  const boundaryOpen = BOUNDARY_OPEN_TEMPLATES.has(tpl);

  const rng = createPrng(deriveSeed(meta.worldSeed, 'stage:topology'));
  const microNoise = createNoise2D(deriveSeed(meta.worldSeed, 'stage:topology-detail'));

  // Reset tectonic metadata cleanly before generating
  state.tectonicPlates = [];
  state.tectonicBoundaries = [];
  state.volcanoes = [];
  cells.plateId.fill(0);
  cells.crustType.fill(0);
  cells.seismicHazard.fill(0);

  const gen = new HeightmapGenerator(mesh, meta, rng);
  const [minFrac, maxFrac] = TECTONIC_TEMPLATES.has(tpl)
    ? generateTectonicTopology(state, gen, meta)
    : runTemplateScript(gen, meta, rng);
  calibrateSeaContour(gen, mesh, minFrac, maxFrac, boundaryOpen);
  // Post-calibration enclosed-lagoon fill on `continents`: guarantees ZERO hollow interior seawater
  // holes ("atoll lagoons") can re-open after sea-level calibration (freshwater lakes are carved
  // properly later by hydrology where rivers actually drain!).
  if (tpl === 'continents' || tpl === 'continent' || tpl === 'pangea') {
    const n = mesh.cellCount;
    const oceanReach = new Uint8Array(n);
    const oq: number[] = [];
    for (let c = 0; c < n; c++) {
      if (mesh.cellBoundaryFlags[c] === 1 && gen.h[c]! < 20) {
        oceanReach[c] = 1;
        oq.push(c);
      }
    }
    for (let qi = 0; qi < oq.length; qi++) {
      const u = oq[qi]!;
      const s = mesh.cellNeighborOffsets[u]!;
      const e = mesh.cellNeighborOffsets[u + 1]!;
      for (let i = s; i < e; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        if (oceanReach[nb] === 0 && gen.h[nb]! < 20) {
          oceanReach[nb] = 1;
          oq.push(nb);
        }
      }
    }
    if (tpl === 'pangea') {
      // Only fill small accidental interior saltwater puddles (<= 2% of map),
      // never a large embayment or inland sea.
      const seen = new Uint8Array(n);
      const maxPuddle = Math.floor(n * 0.02);
      for (let c = 0; c < n; c++) {
        if (gen.h[c]! >= 20 || oceanReach[c] !== 0 || seen[c] !== 0) continue;
        const comp: number[] = [c];
        seen[c] = 1;
        for (let qi = 0; qi < comp.length; qi++) {
          const u = comp[qi]!;
          const s = mesh.cellNeighborOffsets[u]!;
          const e = mesh.cellNeighborOffsets[u + 1]!;
          for (let i = s; i < e; i++) {
            const nb = mesh.cellNeighborIds[i]!;
            if (seen[nb] === 0 && oceanReach[nb] === 0 && gen.h[nb]! < 20) {
              seen[nb] = 1;
              comp.push(nb);
            }
          }
        }
        if (comp.length <= maxPuddle) {
          for (let i = 0; i < comp.length; i++) {
            const cc = comp[i]!;
            const nx = gen.rawNx[cc]!;
            const ny = gen.rawNy[cc]!;
            gen.h[cc] = 22.4 + Math.max(0, microNoise.fbm(nx * 8.0, ny * 8.0, 2) * 2.6);
          }
        }
      }
    } else {
      for (let c = 0; c < n; c++) {
        if (gen.h[c]! < 20 && oceanReach[c] === 0) {
          const nx = gen.rawNx[c]!;
          const ny = gen.rawNy[c]!;
          gen.h[c] = 22.4 + Math.max(0, microNoise.fbm(nx * 8.0, ny * 8.0, 2) * 2.6);
        }
      }
    }
  }
  if (tpl === 'mediterranean' || tpl === 'inland-sea') {
    gen.preserveStraitAndIslands();
  }
  if (!boundaryOpen) {
    for (let c = 0; c < mesh.cellCount; c++) {
      if (mesh.cellBoundaryFlags[c] === 1) {
        gen.h[c] = Math.min(gen.h[c]!, 10);
      }
    }
  }
  if (!(tpl === 'atoll' && mesh.cellCount < 4000)) {
    cleanUpCoastline(gen, mesh);
  }
  if (tpl === 'mediterranean' || tpl === 'inland-sea') {
    gen.preserveStraitAndIslands();
  }

  // Post-calibration relief scaling for island templates (preserves exact calibrated land/sea contour)
  if (tpl === 'low-island') {
    gen.modify('land', 6, 0.78);
  } else if (tpl === 'atoll') {
    gen.modify('land', 1, 0.48);
  } else if (tpl === 'high-island' || tpl === 'volcano') {
    gen.modify('land', 6, 1.38);
  }

  for (let c = 0; c < mesh.cellCount; c++) {
    if ((cells.pinnedMask[c]! & PIN_ELEVATION) !== 0) continue;

    const nx = gen.rawNx[c]!;
    const ny = gen.rawNy[c]!;
    const detail = microNoise.fbm(nx * 16.0, ny * 16.0, 3);
    const ridgeDetail = microNoise.ridge(nx * 22.0 + 3.7, ny * 22.0 - 4.9, 3);

    let hVal = gen.h[c]!;
    if (!boundaryOpen && mesh.cellBoundaryFlags[c] === 1) {
      hVal = Math.min(hVal, 12);
    }

    const baseMeters = fmgHeightToMeters(hVal);
    const mountainRelief = baseMeters > 900 ? (ridgeDetail - 0.35) * 260 : 0;
    let elevMeters =
      baseMeters +
      (baseMeters >= 0 ? detail * 26 + mountainRelief : detail * 90) +
      meta.params.seaLevelOffsetMeters;

    if (hVal >= 20 && meta.params.seaLevelOffsetMeters >= 0 && elevMeters < 5) {
      elevMeters = 5;
    } else if (hVal < 20 && meta.params.seaLevelOffsetMeters <= 0 && elevMeters > -8) {
      elevMeters = -8;
    }

    if (!boundaryOpen && mesh.cellBoundaryFlags[c] === 1) {
      elevMeters = Math.min(elevMeters, -120);
    }

    cells.elevationMeters[c] = elevMeters;
  }

  if (TECTONIC_TEMPLATES.has(tpl)) {
    finalizeTectonicVolcanoes(state);
  }
}

export interface PreviewCacheEntry {
  mesh: MeshGraph;
  orientation: 'landscape' | 'portrait';
  triC0: Uint16Array;
  triC1: Uint16Array;
  triC2: Uint16Array;
  triW0: Float32Array;
  triW1: Float32Array;
}

export const previewMeshCache = new Map<string, PreviewCacheEntry>();
