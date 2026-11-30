import type { TileCoord, WorldState } from '@fantasy-maps/core';

/** The arguments of `buildTerrainFieldTile`, as its parts take them. */
export interface BuildTerrainFieldTileArgs {
  state: WorldState;
  coord: TileCoord;
}
