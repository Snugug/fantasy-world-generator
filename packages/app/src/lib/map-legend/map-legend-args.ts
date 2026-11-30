import type { Culture, Language, Religion, TransportTechParams } from '@fantasy-maps/core';
import type { MapStyleSpec } from '@fantasy-maps/renderer';

/** The arguments of `mapLegend`, as its parts take them. */
export interface MapLegendArgs {
  style: MapStyleSpec;
  tech: TransportTechParams;
  religions: readonly Religion[];
  languages: readonly Language[];
  cultures: readonly Culture[];
  options: { hasTectonics?: boolean };
}
