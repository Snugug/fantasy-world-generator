// `tectonicTopologySculptFreeHill`.
import type { TectonicTopologyFindNearestCell } from './find-nearest-cell.js';
import type { GenerateTectonicTopologyArgs } from './generate-tectonic-topology-args.js';
import { tectonicTopologySculptFreeHillSculptFreeHill } from './sculpt-free-hill-2.js';
import type { TectonicTopologySculptTectonicRidge } from './sculpt-tectonic-ridge.js';
import { tectonicTopologySculptFreeHillStraitBlock } from './strait-block.js';
import type { TectonicTopologySculptFreeHillArgs } from './tectonic-topology-sculpt-free-hill-args.js';

/**
 * Part of `generateTectonicTopology`: the block at `contPlates`, `isThree`, `coreBlobPower`, `lobeBlobPower`, `capeBlobPower`, `dragBase` and what goes with them.
 */
export function tectonicTopologySculptFreeHill(
  args: GenerateTectonicTopologyArgs, findNearestCellPart: TectonicTopologyFindNearestCell,
  sculptTectonicRidgePart: TectonicTopologySculptTectonicRidge,
): void {
  const given: TectonicTopologySculptFreeHillArgs = { args, findNearestCellPart, sculptTectonicRidgePart };
  const sculptFreeHillPart = tectonicTopologySculptFreeHillSculptFreeHill(given);
  const straitBlockPart = tectonicTopologySculptFreeHillStraitBlock(sculptFreeHillPart);
}
