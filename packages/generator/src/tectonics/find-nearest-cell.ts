import { createNoise2D } from '../noise.js';
import { buildRegimePlates } from './build-regime-plates.js';
import { buildWarpGrid, clamp, plateVelocityAt, TECTONIC_REGIMES, type TectonicTemplateId } from './build-warp-grid.js';
import {
  type BoundaryEdgeSeg,
  evalPlatePartition,
  findSharedVoronoiVertices,
  propagateBoundaryField,
} from './extract-tectonic-boundaries.js';
import type { GenerateTectonicTopologyArgs } from './generate-tectonic-topology-args.js';
import { createPrng, decomposeAspectId, deriveSeed, getFormatLandscapeRatio, type TectonicBoundaryKind } from '@fantasy-maps/core';

/** Part of `generateTectonicTopology`: `tpl`, `regime`, `mesh`, `cells`, `n`, `formatId` and what goes with them. */
export function tectonicTopologyFindNearestCell(args: GenerateTectonicTopologyArgs) {
  const { gen, meta, state } = args;
  const tpl = meta.params.template as TectonicTemplateId;
  const regime = TECTONIC_REGIMES[tpl];
  const { mesh, cells } = state;
  const n = mesh.cellCount;
  const formatId =
    meta.params.formatId ?? decomposeAspectId(meta.params.aspectPreset ?? '16:9').format;
  const R = getFormatLandscapeRatio(formatId);
  const rng = createPrng(deriveSeed(meta.worldSeed, 'stage:tectonics'));
  const nameRng = createPrng(deriveSeed(meta.worldSeed, 'stage:tectonics-names'));
  const noise = createNoise2D(deriveSeed(meta.worldSeed, 'stage:tectonics-noise'));
  const detailNoise = createNoise2D(deriveSeed(meta.worldSeed, 'stage:tectonics-detail'));
  const warp = buildWarpGrid(R, noise);
  const { plates, hotspots, flipX, flipY, divergentPairs } = buildRegimePlates(tpl, R, rng);
  const pairKey = (a: number, b: number) => (a < b ? a * 64 + b : b * 64 + a);
  const cellX = new Float32Array(n);
  const cellY = new Float32Array(n);
  const cellU = new Float32Array(n);
  const cellV = new Float32Array(n);
  for (let c = 0; c < n; c++) {
    const u = flipX ? 1 - gen.rawNx[c]! : gen.rawNx[c]!;
    const v = flipY ? 1 - gen.rawNy[c]! : gen.rawNy[c]!;
    cellU[c] = u;
    cellV[c] = v;
    cellX[c] = u * R;
    cellY[c] = v;
  }
  for (const hs of hotspots) {
    hs.plateIdx = evalPlatePartition(hs.x, hs.y, plates, warp).bestIdx;
  }
  // 1. Assign tectonic plates to all Voronoi cells
  const plateIdArr = cells.plateId;
  const crustTypeArr = cells.crustType;
  const plateCells: number[][] = Array.from({ length: plates.length + 1 }, () => []);
  const contPlateMask = new Uint8Array(n);
  const oceanPlateMask = new Uint8Array(n);
  for (let c = 0; c < n; c++) {
    const part = evalPlatePartition(cellX[c]!, cellY[c]!, plates, warp);
    const pid = plates[part.bestIdx]!.id;
    plateIdArr[c] = pid;
    plateCells[pid]!.push(c);
    if (plates[part.bestIdx]!.crustKind === 'continental') {
      contPlateMask[c] = 1;
    } else {
      oceanPlateMask[c] = 1;
    }
  }
  // 2. Classify plate-boundary edges and seed geodesic geological fields
  const subOceanSeeds: number[] = [];
  const subOceanInten: number[] = [];
  const subOverrideContSeeds: number[] = [];
  const subOverrideContInten: number[] = [];
  const subOverrideOceanSeeds: number[] = [];
  const subOverrideOceanInten: number[] = [];
  const collisionSeeds: number[] = [];
  const collisionInten: number[] = [];
  const ridgeSeeds: number[] = [];
  const ridgeInten: number[] = [];
  const riftSeeds: number[] = [];
  const riftInten: number[] = [];
  const transformSeeds: number[] = [];
  const transformInten: number[] = [];
  const riftClearSeeds: number[] = [];
  const riftClearInten: number[] = [];
  const boundaryEdgeSegs: BoundaryEdgeSeg[] = [];
  for (let u = 0; u < n; u++) {
    const pU = plateIdArr[u]!;
    const s = mesh.cellNeighborOffsets[u]!;
    const e = mesh.cellNeighborOffsets[u + 1]!;
    for (let i = s; i < e; i++) {
      const v = mesh.cellNeighborIds[i]!;
      if (v <= u) continue;
      const pV = plateIdArr[v]!;
      if (pU === pV) continue;

      const plateU = plates[pU - 1]!;
      const plateV = plates[pV - 1]!;
      const mx = 0.5 * (cellX[u]! + cellX[v]!);
      const my = 0.5 * (cellY[u]! + cellY[v]!);
      let nx = cellX[v]! - cellX[u]!;
      let ny = cellY[v]! - cellY[u]!;
      const nLen = Math.hypot(nx, ny) || 1e-6;
      nx /= nLen;
      ny /= nLen;

      const [vxU, vyU] = plateVelocityAt(plateU, mx, my);
      const [vxV, vyV] = plateVelocityAt(plateV, mx, my);
      const dvx = vxU - vxV;
      const dvy = vyU - vyV;
      const vn = dvx * nx + dvy * ny;
      const vt = Math.abs(dvx * ny - dvy * nx);

      const plateContU = plateU.crustKind === 'continental';
      const plateContV = plateV.crustKind === 'continental';
      const bothCont = plateContU && plateContV;

      let kind: TectonicBoundaryKind;
      let intensity: number;
      let overridingPlateId: number | null = null;

      // On `continents`, NEVER seed `riftClearSeeds` from continental-vs-oceanic `isInterHemisphereRift`
      // boundaries (which dead-end at triple junctions and stamp rounded-end "eraser brush" bays!).
      // Inter-hemisphere ocean separation is handled by the continuous edge-to-edge fractal spreading
      // ocean (`evalRiftOceanRatio`), while `riftClearSeeds` ONLY separates directly touching
      // divergent continental plate pairs!
      const isPrimaryRiftPair =
        tpl === 'continents' || tpl === 'continent'
          ? bothCont && divergentPairs.has(pairKey(pU, pV))
          : divergentPairs.has(pairKey(pU, pV));
      if (isPrimaryRiftPair && vn < 0.25) {
        riftClearSeeds.push(u, v);
        riftClearInten.push(0.88, 0.88);
      }

      if (vn > 0.14 && vn >= vt * 0.55) {
        intensity = clamp(vn / 1.35, 0.22, 1.0);
        if (bothCont) {
          kind = 'convergent-collision';
          collisionSeeds.push(u, v);
          collisionInten.push(intensity, intensity);
        } else {
          kind = 'convergent-subduction';
          if (plateContU !== plateContV) {
            const ovCell = plateContU ? u : v;
            const subCell = plateContU ? v : u;
            overridingPlateId = plateIdArr[ovCell]!;
            subOverrideContSeeds.push(ovCell);
            subOverrideContInten.push(intensity);
            subOceanSeeds.push(subCell);
            subOceanInten.push(intensity);
          } else {
            const uOverrides = (pU + pV) % 2 === 0 ? pU > pV : pU < pV;
            const ovCell = uOverrides ? u : v;
            const subCell = uOverrides ? v : u;
            overridingPlateId = plateIdArr[ovCell]!;
            subOverrideOceanSeeds.push(ovCell);
            subOverrideOceanInten.push(intensity);
            subOceanSeeds.push(subCell);
            subOceanInten.push(intensity);
          }
        }
      } else if (vn < -0.14 && -vn >= vt * 0.50) {
        intensity = clamp(-vn / 1.35, 0.22, 1.0);
        if (bothCont) {
          kind = 'divergent-rift';
          riftSeeds.push(u, v);
          riftInten.push(intensity, intensity);
        } else {
          kind = 'divergent-ridge';
          ridgeSeeds.push(u, v);
          ridgeInten.push(intensity, intensity);
        }
        if (isPrimaryRiftPair) {
          riftClearSeeds.push(u, v);
          riftClearInten.push(intensity, intensity);
        }
      } else {
        kind = 'transform';
        intensity = clamp(Math.max(vt, Math.abs(vn)) / 1.35, 0.18, 1.0);
        transformSeeds.push(u, v);
        transformInten.push(intensity, intensity);
        if (isPrimaryRiftPair && vn < 0.08) {
          riftClearSeeds.push(u, v);
          riftClearInten.push(Math.max(0.5, intensity), Math.max(0.5, intensity));
        }
      }

      const sharedVerts = findSharedVoronoiVertices(mesh, u, v);
      if (sharedVerts) {
        boundaryEdgeSegs.push({
          va: sharedVerts[0],
          vb: sharedVerts[1],
          plateAId: pU,
          plateBId: pV,
          kind,
          intensity,
          overridingPlateId,
        });
      }
    }
  }
  // Only clear ocean along divergent continental plate boundaries (NOT every oceanic-oceanic ridge,
  // which previously sliced dark parallel canals through continental shelves & peninsulas!).
  // If two opposite-side continental plates are separated by an intervening oceanic plate, the
  // oceanic plate itself already forms a wide natural ocean without needing extra trench slashes!

  // 3. Geodesic propagation restricted to relevant tectonic domains
  const subOceanField = propagateBoundaryField(mesh, cellX, cellY, subOceanSeeds, subOceanInten, 0.11, oceanPlateMask);
  const subContField = propagateBoundaryField(mesh, cellX, cellY, subOverrideContSeeds, subOverrideContInten, 0.24, contPlateMask);
  const subArcField = propagateBoundaryField(mesh, cellX, cellY, subOverrideOceanSeeds, subOverrideOceanInten, 0.12, oceanPlateMask);
  const collisionField = propagateBoundaryField(mesh, cellX, cellY, collisionSeeds, collisionInten, 0.22, contPlateMask);
  const ridgeField = propagateBoundaryField(mesh, cellX, cellY, ridgeSeeds, ridgeInten, 0.24, oceanPlateMask);
  const riftField = propagateBoundaryField(mesh, cellX, cellY, riftSeeds, riftInten, 0.11, contPlateMask);
  const transformField = propagateBoundaryField(mesh, cellX, cellY, transformSeeds, transformInten, 0.075);
  const riftClearField = propagateBoundaryField(
    mesh,
    cellX,
    cellY,
    riftClearSeeds,
    riftClearInten,
    regime.riftClearance * 1.45,
  );
  // 4. Tectonics-Driven FMG Voronoi-BFS Sculptor!
  //    Uses Azgaar FMG's exact cell-count-invariant `blobPower` & `linePower` FIFO BFS propagation
  //    so continents grow from solid broad interiors out to organic fractal coasts, varied shelves,
  //    and scattered offshore island clusters — ZERO atoll rings, ZERO hollow donuts!
  const hopScale = Math.sqrt(5000 / Math.max(500, n));
  const blobPower = Math.pow(0.968, hopScale);
  const contBlobPower = Math.pow(0.956, hopScale);
  const shelfBlobPower = Math.pow(0.938, hopScale);
  const islandBlobPower = Math.pow(0.930, hopScale);
  const linePower = Math.pow(0.85, hopScale);
  const bfsStamp = new Uint32Array(n);
  const bfsChange = new Float32Array(n);
  let bfsRunId = 0;
  const nextBfsId = (): number => {
    bfsRunId += 1;
    if (bfsRunId >= 0xfffffff0) {
      bfsStamp.fill(0);
      bfsRunId = 1;
    }
    return bfsRunId;
  };
  // Start with gentle deep abyssal ocean floor (3..5) so shelves emerge organically from BFS decay
  for (let c = 0; c < n; c++) {
    gen.h[c] = 3.2 + noise.fbm(cellX[c]! * 2.8 + 4.2, cellY[c]! * 2.8 - 6.1, 2) * 1.4;
  }
  // Fast nearest-cell lookup in canonical space for seeding hills/pits at exact positions
  const findNearestCell = (tx: number, ty: number, candidates?: readonly number[]): number => {
    let best = 0;
    let bestD = Infinity;
    if (candidates && candidates.length > 0) {
      for (let i = 0; i < candidates.length; i++) {
        const c = candidates[i]!;
        const dx = cellX[c]! - tx;
        const dy = cellY[c]! - ty;
        const d = dx * dx + dy * dy;
        if (d < bestD) {
          bestD = d;
          best = c;
        }
      }
      return best;
    }
    for (let c = 0; c < n; c++) {
      const dx = cellX[c]! - tx;
      const dy = cellY[c]! - ty;
      const d = dx * dx + dy * dy;
      if (d < bestD) {
        bestD = d;
        best = c;
      }
    }
    return best;
  };
  return {
    R, bfsChange, bfsStamp, blobPower, boundaryEdgeSegs, cellU, cellV, cellX, cellY, cells, collisionField, contBlobPower, crustTypeArr, detailNoise,
    divergentPairs, findNearestCell, flipX, flipY, hopScale, hotspots, islandBlobPower, linePower, mesh, n, nameRng, nextBfsId, noise, pairKey,
    plateCells, plateIdArr, plates, regime, ridgeField, riftClearField, riftField, rng, shelfBlobPower, subArcField, subContField,
    subOceanField, tpl, transformField,
  };
}

export type TectonicTopologyFindNearestCell = ReturnType<typeof tectonicTopologyFindNearestCell>;
