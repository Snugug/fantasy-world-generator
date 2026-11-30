import { css, uniformOf } from './legend-sample.js';
import type { MapLegendArgs } from './map-legend-args.js';
import type { MapLegendSections } from './sections.js';
import { RURAL_LAND_USE_SPECS } from '@fantasy-maps/core';

/** Part of `mapLegend`: `landBackdrop`, `oceanBackdrop`. */
export function mapLegendLandBackdrop(args: MapLegendArgs, sectionsPart: MapLegendSections) {
  const { style } = args;
  const { sections, showEconomyLegend } = sectionsPart;
  if (showEconomyLegend) {
    sections.push({
      id: 'land-use',
      title: 'Economy',
      entries: [
        ...RURAL_LAND_USE_SPECS.map((spec) => ({
          id: `land-use-${spec.kind}`,
          label: spec.label,
          description: spec.description,
          sample: { kind: 'swatch' as const, color: spec.colorHex },
        })),
        {
          id: 'rural-site-agriculture',
          label: 'Farmstead',
          description: 'Arable estate, grain farm, or wetland terrace complex.',
          sample: { kind: 'marker', shape: 'rural-agriculture' },
        },
        {
          id: 'rural-site-orchard',
          label: 'Orchard or timber camp',
          description: 'Vineyard, grove estate, charcoal works, or logging camp.',
          sample: { kind: 'marker', shape: 'rural-orchard' },
        },
        {
          id: 'rural-site-livestock',
          label: 'Ranch or pasture',
          description: 'Sheep farm, dairy farm, horse ranch, or cattle range.',
          sample: { kind: 'marker', shape: 'rural-livestock' },
        },
        {
          id: 'rural-site-mining',
          label: 'Mine, quarry, or saltworks',
          description: 'Ore workings, gemstone mine, quarry, or evaporation pans.',
          sample: { kind: 'marker', shape: 'rural-mining' },
        },
        {
          id: 'rural-site-industry',
          label: 'Rural industry',
          description: 'Watermill, windmill, smelter, kiln, winery, or tannery.',
          sample: { kind: 'marker', shape: 'rural-industry' },
        },
      ],
    });
  }
  const landBackdrop = css(uniformOf(style, 'landmass', 'u_fillColor', [0.95, 0.94, 0.9, 1]), 1);
  const oceanBackdrop = css(uniformOf(style, 'map-ocean', 'u_fillColor', [0.33, 0.47, 0.66, 1]), 1);
  for (const section of sections) {
    for (const entry of section.entries) {
      if (entry.sample.kind === 'line' && !entry.sample.backdrop) {
        entry.sample.backdrop = entry.id === 'sea-lane' ? oceanBackdrop : landBackdrop;
      }
    }
  }
}

export type MapLegendLandBackdrop = ReturnType<typeof mapLegendLandBackdrop>;
