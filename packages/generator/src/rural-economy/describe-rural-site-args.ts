import type { AgrarianRegime, ArchitecturalStyle, Biome, RuralSiteKind } from '@fantasy-maps/core';

/** The arguments of `describeRuralSite`, as its parts take them. */
export interface DescribeRuralSiteArgs {
  kind: RuralSiteKind;
  regime: AgrarianRegime;
  biome: Biome;
  style: ArchitecturalStyle;
  elev: number;
  tempC: number;
  seismic: number;
  onCoast: boolean;
  hasTectonics: boolean;
  roll: number;
}
