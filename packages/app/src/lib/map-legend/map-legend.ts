// `mapLegend`.
import { mapLegendLandBackdrop } from './land-backdrop.js';
import type { LegendSection } from './legend-sample.js';
import type { MapLegendArgs } from './map-legend-args.js';
import { mapLegendSections } from './sections.js';
import type { Culture, Language, Religion, TransportTechParams } from '@fantasy-maps/core';
import type { MapStyleSpec } from '@fantasy-maps/renderer';

/**
 * Everything the map draws, in the colours of the style shown, grouped for the map key. Ways of
 * travel the world was built without are left out (the map has none of them to show).
 */
export function mapLegend(
  style: MapStyleSpec,
  tech: TransportTechParams,
  religions: readonly Religion[] = [],
  languages: readonly Language[] = [],
  cultures: readonly Culture[] = [],
  options: { hasTectonics?: boolean } = {},
): LegendSection[] {
  const args: MapLegendArgs = { style, tech, religions, languages, cultures, options };
  const sectionsPart = mapLegendSections(args);
  const landBackdropPart = mapLegendLandBackdrop(args, sectionsPart);
  const { sections } = sectionsPart;
  return sections;
}
