import type { TectonicTopologyFindNearestCell } from './find-nearest-cell.js';
import type { GenerateTectonicTopologyArgs } from './generate-tectonic-topology-args.js';
import type { TectonicTopologySculptPlateHill } from './sculpt-plate-hill.js';
import type { TectonicTopologySculptTectonicRidge } from './sculpt-tectonic-ridge.js';

/**
 * Part of `generateTectonicTopology`: `volcanoCandidateScore`, `volcanoCandidateSetting`, `orog`, `sculptBeltRanges`, `subBeltMask`, `subRangesBuilt` and what goes with them.
 */
export function tectonicTopologySculptBeltRanges(
  args: GenerateTectonicTopologyArgs, findNearestCellPart: TectonicTopologyFindNearestCell,
  sculptPlateHillPart: TectonicTopologySculptPlateHill, sculptTectonicRidgePart: TectonicTopologySculptTectonicRidge,
) {
  const { gen } = args;
  const {
    cellX, cellY, cells, collisionField, findNearestCell, mesh, n, plateCells, plateIdArr, plates, regime, rng, subContField, tpl,
  } = findNearestCellPart;
  const { walkSpine } = sculptPlateHillPart;
  const { sculptTectonicRidge } = sculptTectonicRidgePart;
  // --- 4B. Sculpt sharp branching FMG Mountain Ranges guided by REAL tectonic boundaries! ---
  const volcanoCandidateScore = new Float32Array(n);
  const volcanoCandidateSetting = new Uint8Array(n);
  const orog = regime.orogenyScale;
  /**
   * Finds connected clusters of land cells inside an active tectonic orogenic belt and traces
   * authentic FMG mountain spines (`sculptTectonicRidge`) with passes & lateral spurs!
   */
  const sculptBeltRanges = (
    beltMask: Uint8Array,
    peakRange: [number, number],
    maxRanges: number,
    minSpan: number,
    volcSettingCode: number,
    saltOffset: number,
  ): number => {
    const visited = new Uint8Array(n);
    const clusters: number[][] = [];
    for (let c = 0; c < n; c++) {
      if (beltMask[c] === 0 || visited[c] === 1) continue;
      visited[c] = 1;
      const q = [c];
      for (let qi = 0; qi < q.length; qi++) {
        const u = q[qi]!;
        const s = mesh.cellNeighborOffsets[u]!;
        const e = mesh.cellNeighborOffsets[u + 1]!;
        for (let i = s; i < e; i++) {
          const nb = mesh.cellNeighborIds[i]!;
          if (beltMask[nb] === 1 && visited[nb] === 0) {
            visited[nb] = 1;
            q.push(nb);
          }
        }
      }
      if (q.length >= 6) clusters.push(q);
    }

    clusters.sort((a, b) => b.length - a.length);
    let built = 0;
    const usedPlatesForCall = new Set<number>();

    for (let ci = 0; ci < clusters.length && built < maxRanges; ci++) {
      const comp = clusters[ci]!;
      const domPlate = plateIdArr[comp[0]!]!;
      if ((tpl === 'continents' || tpl === 'continent') && usedPlatesForCall.has(domPlate)) {
        continue;
      }
      // Approximate diameter endpoints of this tectonic belt cluster
      const p0 = comp[0]!;
      let endA = p0;
      let maxD = -1;
      for (const c of comp) {
        const d = Math.hypot(cellX[c]! - cellX[p0]!, cellY[c]! - cellY[p0]!);
        if (d > maxD) {
          maxD = d;
          endA = c;
        }
      }
      let endB = endA;
      maxD = -1;
      for (const c of comp) {
        const d = Math.hypot(cellX[c]! - cellX[endA]!, cellY[c]! - cellY[endA]!);
        if (d > maxD) {
          maxD = d;
          endB = c;
        }
      }
      if (maxD < minSpan) continue;

      // Pick a gently deflected interior waypoint inside the cluster so the cordillera arcs naturally
      // (mild bend <= 0.14 prevents U-turn horseshoe mountain rings!)
      const midX = 0.5 * (cellX[endA]! + cellX[endB]!);
      const midY = 0.5 * (cellY[endA]! + cellY[endB]!);
      const dx = cellX[endB]! - cellX[endA]!;
      const dy = cellY[endB]! - cellY[endA]!;
      const bend = rng.range(-0.14, 0.14);
      const wpCell = findNearestCell(midX - dy * bend, midY + dx * bend, comp);

      const used = new Set<number>();
      const s1 = walkSpine(endA, wpCell, used, true, beltMask);
      const s2 = walkSpine(wpCell, endB, used, true, beltMask);
      const spine = [...s1, ...s2.slice(1)];
      if (spine.length >= 4) {
        sculptTectonicRidge(
          spine,
          rng.range(peakRange[0], peakRange[1]) * orog,
          saltOffset + built,
          true,
          volcSettingCode,
          volcanoCandidateScore,
          volcanoCandidateSetting,
        );
        usedPlatesForCall.add(domPlate);
        built++;
      }
    }
    return built;
  };
  // 1) Leading-edge inland subduction cordilleras (Andes/Rockies style: ONLY on the continent's
  //    true advancing flank `leadAlign >= 0.35`, offset cleanly inland 0.040..0.160, NEVER wrapping
  //    into a 180-270° volcanic crater rim!)
  const subBeltMask = new Uint8Array(n);
  for (let c = 0; c < n; c++) {
    const d = subContField.dist[c]!;
    if (gen.h[c]! >= 20.5 && d >= 0.038 && d <= 0.160) {
      const p = plates[plateIdArr[c]! - 1]!;
      const vLen = Math.hypot(p.vx, p.vy);
      if (vLen > 0.05 && (tpl === 'continents' || tpl === 'continent')) {
        const relX = cellX[c]! - p.cx;
        const relY = cellY[c]! - p.cy;
        const rLen = Math.hypot(relX, relY) || 1;
        const leadAlign = (relX * p.vx + relY * p.vy) / (rLen * vLen);
        if (leadAlign < 0.35) continue;
      }
      if (tpl === 'pangea') {
        // Coastal subduction ranges on Pangaea ONLY where an oceanic plate is genuinely
        // converging strongly (intensity >= 0.52) and well clear of interior collision sutures —
        // never wrapping the coastline in artificial coastal mountains!
        if (
          d > 0.130 ||
          subContField.intensity[c]! < 0.52 ||
          collisionField.dist[c]! <= 0.10
        ) {
          continue;
        }
      }
      subBeltMask[c] = 1;
    }
  }
    // Only build the E-W Alpine/Himalayan collision suture on `old-world` (no vertical coastal
    // rain-shadow wall blocking subtropical trade winds across Eurasia/Africa).
    if (tpl === 'old-world') {
      subBeltMask.fill(0);
    }
    const subRangesBuilt = sculptBeltRanges(
      subBeltMask,
      tpl === 'pangea' ? [40, 54] : [46, 62],
      tpl === 'pangea' ? 1 : 4,
      0.09,
      1,
      10,
    );
  // 2) Continent-continent collision sutures (Himalayan/Alpine & Central Pangean / Uralian spines)
  const collBeltMask = new Uint8Array(n);
  for (let c = 0; c < n; c++) {
    if (gen.h[c]! >= 20.0 && collisionField.dist[c]! <= 0.085) {
      collBeltMask[c] = 1;
    }
  }
  const collRangesBuilt = sculptBeltRanges(
    collBeltMask,
    tpl === 'pangea' ? [52, 68] : [50, 66],
    3,
    0.08,
    0,
    30,
  );
  // 3) Ancient craton interior ranges (Appalachian / Ural style) on broad continents so every world
  //    has realistic interior mountain divides even on quieter passive plates!
  //    Skip on `old-world` when its E-W collision belt is already built so prevailing westerlies
  //    aren't blocked by an artificial N-S western rain-shadow wall across subtropical Eurasia/Africa.
  const targetInteriorRanges =
    tpl === 'old-world' && subRangesBuilt + collRangesBuilt >= 1
      ? 0
      : tpl === 'pangea'
        ? collRangesBuilt >= 2
          ? 0
          : 1
        : subRangesBuilt + collRangesBuilt < 2
          ? 3
          : 1;
  let interiorBuilt = 0;
  for (const plate of plates) {
    if (interiorBuilt >= targetInteriorRanges) break;
    if (plate.crustKind !== 'continental') continue;
    const landCells = plateCells[plate.id]!.filter((c) => gen.h[c]! >= 20.5);
    if (landCells.length < 20) continue;
    let bestA = -1;
    let bestB = -1;
    let bestD = 0;
    for (let attempt = 0; attempt < 30; attempt++) {
      const a = landCells[rng.int(0, landCells.length - 1)]!;
      const b = landCells[rng.int(0, landCells.length - 1)]!;
      const d = Math.hypot(cellX[b]! - cellX[a]!, cellY[b]! - cellY[a]!);
      if (d >= 0.12 && d <= 0.44 && d > bestD) {
        bestA = a;
        bestB = b;
        bestD = d;
      }
    }
    if (bestA >= 0 && bestB >= 0) {
      const midX = 0.5 * (cellX[bestA]! + cellX[bestB]!);
      const midY = 0.5 * (cellY[bestA]! + cellY[bestB]!);
      const dx = cellX[bestB]! - cellX[bestA]!;
      const dy = cellY[bestB]! - cellY[bestA]!;
      const bend = rng.range(-0.26, 0.26);
      const wpCell = findNearestCell(midX - dy * bend, midY + dx * bend, landCells);
      const used = new Set<number>();
      const s1 = walkSpine(bestA, wpCell, used, true);
      const s2 = walkSpine(wpCell, bestB, used, true);
      const peakRng: [number, number] = subRangesBuilt + collRangesBuilt < 2 ? [46, 62] : [26, 38];
      sculptTectonicRidge(
        [...s1, ...s2.slice(1)],
        rng.range(peakRng[0], peakRng[1]) * orog,
        60 + interiorBuilt,
        true,
        0,
        volcanoCandidateScore,
        volcanoCandidateSetting,
      );
      interiorBuilt++;
    }
  }
  // --- 4C. Tectonic ocean bathymetry, volcanic island arcs, rifts, hotspots & seismic hazard ---
  const seismicArr = cells.seismicHazard;
  const arcScale = regime.islandArcScale;
  return { arcScale, seismicArr, volcanoCandidateScore, volcanoCandidateSetting };
}

export type TectonicTopologySculptBeltRanges = ReturnType<typeof tectonicTopologySculptBeltRanges>;
