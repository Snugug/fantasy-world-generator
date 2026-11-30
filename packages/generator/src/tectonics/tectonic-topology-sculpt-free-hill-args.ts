import type { TectonicTopologyFindNearestCell } from './find-nearest-cell.js';
import type { GenerateTectonicTopologyArgs } from './generate-tectonic-topology-args.js';
import type { TectonicTopologySculptTectonicRidge } from './sculpt-tectonic-ridge.js';

/** The arguments of `tectonicTopologySculptFreeHill`, as its parts take them. */
export interface TectonicTopologySculptFreeHillArgs {
  args: GenerateTectonicTopologyArgs;
  findNearestCellPart: TectonicTopologyFindNearestCell;
  sculptTectonicRidgePart: TectonicTopologySculptTectonicRidge;
}
