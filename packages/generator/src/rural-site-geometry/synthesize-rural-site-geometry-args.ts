import type { RuralSite, WorldState } from '@fantasy-maps/core';

/** The arguments of `synthesizeRuralSiteGeometry`, as its parts take them. */
export interface SynthesizeRuralSiteGeometryArgs {
  state: WorldState;
  site: RuralSite;
}
