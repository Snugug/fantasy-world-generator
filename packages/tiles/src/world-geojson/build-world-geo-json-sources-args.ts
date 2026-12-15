import type { WorldState } from '@fantasy-maps/core';

/** The arguments of `buildWorldGeoJsonSources`, as its parts take them. */
export interface BuildWorldGeoJsonSourcesArgs {
  state: WorldState;
  skipRivers?: boolean;
  /** Skip the 8 static polygon/line layers compiled natively by Rust/WASM (`map-ocean`, `landmass`, `lakes`, `biomes`, `polities`, `coastlines`, `borders`, `map-frame`). */
  skipStaticLayers?: boolean;
}
