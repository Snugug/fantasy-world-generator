import type { LegendEntry, LegendSection } from './legend-sample.js';
import type { MapLegendArgs } from './map-legend-args.js';

/** The natural landmark and volcano markers, as a section while their map layers are shown. */
export function naturalFormationSections(style: MapLegendArgs['style'], options: MapLegendArgs['options']): LegendSection[] {
  const naturalEntries: LegendEntry[] = [];
  if (style.layers.some((l) => l.id === 'natural-landmarks' && l.visible !== false)) {
    naturalEntries.push(
      {
        id: 'natural-peak',
        label: 'Mountain peak',
        description: 'Major alpine summit.',
        sample: { kind: 'marker', shape: 'natural-peak' },
      },
      {
        id: 'natural-forest',
        label: 'Forest',
        description: 'Named woodland tract.',
        sample: { kind: 'marker', shape: 'natural-forest' },
      },
      {
        id: 'natural-lake',
        label: 'Lake',
        description: 'Named inland lake or loch.',
        sample: { kind: 'marker', shape: 'natural-lake' },
      },
    );
  }
  if (
    options.hasTectonics &&
    style.layers.some((l) => l.id === 'volcanoes' && l.visible !== false)
  ) {
    naturalEntries.push(
      {
        id: 'volcano-active',
        label: 'Active volcano',
        description: 'Active subduction-arc, island-arc, rift, or mantle-hotspot peak.',
        sample: { kind: 'marker', shape: 'volcano-active' },
      },
      {
        id: 'volcano-dormant',
        label: 'Dormant volcano',
        description: 'Quiescent or aging volcanic cone along a tectonic belt or hotspot trail.',
        sample: { kind: 'marker', shape: 'volcano-dormant' },
      },
    );
  }
  return naturalEntries.length > 0
    ? [{ id: 'natural-formations', title: 'Natural formations', entries: naturalEntries }]
    : [];
}

/** The seismic zones and plate boundaries, listed while the seismic-zones layer is shown. */
export function seismicEntries(style: MapLegendArgs['style']): LegendEntry[] {
  const showSeismic = style.layers.some((l) => l.id === 'seismic-zones' && l.visible !== false);
  const geoEntries: LegendEntry[] = [];
  if (showSeismic) {
    geoEntries.push(
      {
        id: 'seismic-moderate',
        label: 'Moderate seismic zone',
        description: 'Rift flanks, mid-ocean ridges, and outer deformation belts.',
        sample: { kind: 'swatch', color: '#e6a83a' },
      },
      {
        id: 'seismic-high',
        label: 'High seismic zone',
        description: 'Active transform faults, collision ranges, and volcanic arcs.',
        sample: { kind: 'swatch', color: '#df5b26' },
      },
      {
        id: 'seismic-severe',
        label: 'Severe seismic zone',
        description: 'Megathrust subduction trenches and major plate collision sutures.',
        sample: { kind: 'swatch', color: '#b31b2c' },
      },
      {
        id: 'fault-line',
        label: 'Active plate boundary',
        description: 'Primary subduction, collision, transform, or rift fault zone.',
        sample: { kind: 'line', pattern: 'dashed', color: '#a81f29', widthPx: 1.8, dash: [6, 4] },
      },
    );
  }
  return geoEntries;
}

/** The countryside site markers, each listed only while the map layer that draws it is shown. */
export function ruralSiteEntries(style: MapLegendArgs['style']): LegendEntry[] {
  const shown = (id: string) => style.layers.some((l) => l.id === id && l.visible !== false);
  const entries: LegendEntry[] = [];
  if (shown('rural-sites')) {
    entries.push(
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
    );
  }
  if (shown('mines-quarries')) {
    entries.push({
      id: 'rural-site-mining',
      label: 'Mine, quarry, or saltworks',
      description: 'Ore workings, gemstone mine, quarry, or evaporation pans.',
      sample: { kind: 'marker', shape: 'rural-mining' },
    });
  }
  if (shown('rural-sites')) {
    entries.push({
      id: 'rural-site-industry',
      label: 'Rural industry',
      description: 'Watermill, windmill, smelter, kiln, winery, or tannery.',
      sample: { kind: 'marker', shape: 'rural-industry' },
    });
  }
  return entries;
}
