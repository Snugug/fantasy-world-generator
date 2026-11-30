// `generateTectonicTopology`.
import type { TectonicHeightmapTarget } from './extract-tectonic-boundaries.js';
import { tectonicTopologyFindNearestCell } from './find-nearest-cell.js';
import type { GenerateTectonicTopologyArgs } from './generate-tectonic-topology-args.js';
import { tectonicTopologyPlateCounts } from './plate-counts.js';
import { tectonicTopologySculptBeltRanges } from './sculpt-belt-ranges.js';
import { tectonicTopologySculptFreeHill } from './sculpt-free-hill.js';
import { tectonicTopologySculptPlateHill } from './sculpt-plate-hill.js';
import { tectonicTopologySculptTectonicRidge } from './sculpt-tectonic-ridge.js';
import type { WorldMeta, WorldState } from '@fantasy-maps/core';

/**
 * Runs the Tectonics-Driven FMG Sculpting Engine for the five Wilson-cycle templates:
 *   1. Real plate-tectonic kinematics (interlocking plates, spreading axes, convergent/divergent/
 *      transform boundaries, subduction arcs, trenches, rifts, and hotspots).
 *   2. Plate-constrained Azgaar FMG Voronoi-BFS hill percolation (`sculptPlateHill`) for solid,
 *      broad, asymmetric continental cores with natural fractal coasts, offshore island clusters,
 *      and varied continental shelves (zero atoll/donut rings!).
 *   3. Boundary-guided FMG branching alpine spines (`sculptTectonicRidge`) with mountain passes
 *      and lateral spurs along real subduction cordilleras and collision sutures.
 */
export function generateTectonicTopology(
  state: WorldState,
  gen: TectonicHeightmapTarget,
  meta: WorldMeta,
): [number, number] {
  const args: GenerateTectonicTopologyArgs = { state, gen, meta };
  const findNearestCellPart = tectonicTopologyFindNearestCell(args);
  const sculptPlateHillPart = tectonicTopologySculptPlateHill(args, findNearestCellPart);
  const sculptTectonicRidgePart = tectonicTopologySculptTectonicRidge(args, findNearestCellPart);
  const { R, cellU, cellV, findNearestCell, plateCells, plates, regime, riftClearField, rng, shelfBlobPower, tpl } = findNearestCellPart;
  const { sculptPit, sculptPlateHill } = sculptPlateHillPart;
  if (tpl === 'continents' || tpl === 'continent') {
    tectonicTopologySculptFreeHill(args, findNearestCellPart, sculptTectonicRidgePart);
  } else if (tpl === 'pangea') {
    // Solid sprawling central supercontinent sculpted with overlapping FMG hills + eastern Tethys bay
    for (let i = 0; i < 10; i++) {
      const tx = rng.range(0.18, 0.56) * R;
      const ty = rng.range(0.18, 0.82);
      sculptPlateHill(findNearestCell(tx, ty), rng.range(44, 60), 0, 0);
    }
    for (let i = 0; i < 9; i++) {
      const tx = rng.range(0.44, 0.82) * R;
      const ty = rng.range(0.18, 0.82);
      sculptPlateHill(findNearestCell(tx, ty), rng.range(42, 58), 0, 0);
    }
    // Open-sided eastern Tethys embayment + gentle coastal bays
    for (let i = 0; i < 3; i++) {
      const tx = rng.range(0.70, 0.90) * R;
      const ty = rng.range(0.38, 0.62);
      sculptPit(findNearestCell(tx, ty), rng.range(24, 38), shelfBlobPower);
    }
  } else if (tpl === 'old-world') {
    // Eurasia + Afro-Arabia reaching N/E/S borders, open western ocean & deep Mediterranean/Black sea bays
    for (let i = 0; i < 8; i++) {
      sculptPlateHill(findNearestCell(rng.range(0.46, 0.96) * R, rng.range(0.10, 0.90)), rng.range(42, 56), 0, 0);
    }
    for (let i = 0; i < 6; i++) {
      sculptPlateHill(findNearestCell(rng.range(0.24, 0.74) * R, rng.range(0.60, 0.94)), rng.range(38, 52), 0, 0);
    }
    for (let i = 0; i < 5; i++) {
      sculptPlateHill(findNearestCell(rng.range(0.26, 0.76) * R, rng.range(0.06, 0.36)), rng.range(36, 50), 0, 0);
    }
    // Deep western Atlantic ocean + central Mediterranean & Black Sea bays bringing moisture inland
    for (let i = 0; i < 4; i++) {
      sculptPit(findNearestCell(rng.range(0.02, 0.20) * R, rng.range(0.10, 0.90)), rng.range(24, 38));
    }
    for (let i = 0; i < 4; i++) {
      sculptPit(findNearestCell(rng.range(0.22, 0.66) * R, rng.range(0.38, 0.62)), rng.range(24, 38), shelfBlobPower);
    }
  } else if (tpl === 'shattered') {
    // 6-7 clearly separated continental fragments sculpted with compact FMG hills
    for (const plate of plates) {
      if (plate.crustKind !== 'continental') continue;
      const pCells = plateCells[plate.id]!.filter((c) => {
        const eu = Math.min(cellU[c]!, 1 - cellU[c]!);
        const ev = Math.min(cellV[c]!, 1 - cellV[c]!);
        return eu > 0.12 && ev > 0.12 && riftClearField.dist[c]! >= regime.riftClearance * 0.85;
      });
      if (pCells.length === 0) continue;
      const cnt = rng.int(3, 4);
      for (let k = 0; k < cnt; k++) {
        const seed = pCells[rng.int(0, pCells.length - 1)]!;
        sculptPlateHill(seed, rng.range(32, 46), plate.id, regime.riftClearance, shelfBlobPower);
      }
    }
  } else {
    // fractious: active tectonic mosaic across open borders
    for (const plate of plates) {
      if (plate.crustKind !== 'continental') continue;
      const pCells = plateCells[plate.id]!.filter(
        (c) => riftClearField.dist[c]! >= regime.riftClearance * 0.75,
      );
      if (pCells.length === 0) continue;
      const cnt = rng.int(3, 4);
      for (let k = 0; k < cnt; k++) {
        const seed = pCells[rng.int(0, pCells.length - 1)]!;
        sculptPlateHill(seed, rng.range(34, 48), plate.id, regime.riftClearance, shelfBlobPower);
      }
    }
    for (let i = 0; i < 4; i++) {
      sculptPit(findNearestCell(rng.range(0.14, 0.86) * R, rng.range(0.14, 0.86)), rng.range(22, 34), shelfBlobPower);
    }
  }
  const sculptBeltRangesPart = tectonicTopologySculptBeltRanges(args, findNearestCellPart, sculptPlateHillPart, sculptTectonicRidgePart);
  const plateCountsPart = tectonicTopologyPlateCounts(args, findNearestCellPart, sculptTectonicRidgePart, sculptBeltRangesPart);
  return regime.targetLandFrac;
}
