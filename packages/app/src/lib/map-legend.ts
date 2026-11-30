import {
  isLivingCulture,
  RURAL_LAND_USE_SPECS,
  type Culture,
  type Language,
  type Religion,
  type TransportTechParams,
} from '@fantasy-maps/core';
import type { MapStyleSpec } from '@fantasy-maps/renderer';
import {
  BIOME_GUIDE_ENTRIES,
  formatLanguageMeta,
  formatSlugLabel,
  formatStyleLabel,
} from './studioHelpers.js';

/** How a key entry's sample is drawn (see MapKeySample.svelte); each mirrors what the map's shaders draw. */
export type LegendSample =
  | { kind: 'swatch'; color: string }
  | { kind: 'swatch-hatch'; color: string; accent: string; tertiary?: string }
  | {
      kind: 'marker';
      shape:
        | 'star'
        | 'ring-dot'
        | 'dot'
        | 'ring'
        | 'volcano-active'
        | 'volcano-dormant'
        | 'rural-agriculture'
        | 'rural-orchard'
        | 'rural-livestock'
        | 'rural-mining'
        | 'rural-industry'
        | 'natural-peak'
        | 'natural-forest'
        | 'natural-lake';
    }
  | {
      kind: 'line';
      pattern: 'solid' | 'dashed' | 'cased' | 'border' | 'border-province' | 'border-municipality' | 'rail' | 'tunnel' | 'services' | 'express' | 'goods' | 'airship' | 'teleport';
      color: string;
      /** Casing, halo or fill beside the main colour, where the pattern has one. */
      accent?: string;
      /** The casing round a train service's lane (`services`, `express`, `goods`). */
      casing?: string;
      /** Active theme's map-ground fill (land or ocean) behind the line so dark map inks read cleanly on dark UI panels. */
      backdrop?: string;
      widthPx?: number;
      /** Dash and gap in px, for `dashed`. */
      dash?: readonly [number, number];
    };

export interface LegendEntry {
  id: string;
  label: string;
  description: string;
  sample: LegendSample;
}

export interface LegendSection {
  id: string;
  title: string;
  entries: LegendEntry[];
}

type Rgba = readonly number[];

function css(c: Rgba, alpha = c[3] ?? 1): string {
  return `rgb(${Math.round(c[0]! * 255)} ${Math.round(c[1]! * 255)} ${Math.round(c[2]! * 255)} / ${alpha})`;
}

function mix(a: Rgba, b: Rgba, t: number): number[] {
  return [0, 1, 2].map((i) => a[i]! * (1 - t) + b[i]! * t);
}

/** A colour uniform of one of the style's layers, or `fallback` where the style leaves it to the shader. */
function uniformOf(style: MapStyleSpec, layerId: string, name: string, fallback: Rgba): Rgba {
  const v = style.layers.find((l) => l.id === layerId)?.uniforms?.[name];
  return Array.isArray(v) && v.length >= 3 && (v[3] ?? 1) > 0.001 ? v : fallback;
}

// The line shader's own constants (renderer/src/default-shaders.ts): what it draws where a style sets no colour.
const PAVED_KERB: Rgba = [0.26, 0.13, 0.06, 1];
const PAVED_FILL: Rgba = [0.94, 0.6, 0.22, 1];
const SEA_LANE: Rgba = [0.88, 0.94, 1.0, 0.62];
const LIGHT_CASING: Rgba = [0.98, 0.99, 1.0, 1];
const TELEPORT_CASING: Rgba = [1.0, 0.96, 0.76, 1];
const INK: Rgba = [0.2, 0.2, 0.2, 1];
const SERVICE_CASING: Rgba = [0.98, 0.98, 0.96, 1];
const GOODS_CASING: Rgba = [0.17, 0.14, 0.11, 1];
const GOODS_COUPLING: Rgba = [0.95, 0.93, 0.88, 1];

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
  const road = uniformOf(style, 'routes', 'u_strokeColor', INK);
  const sections: LegendSection[] = [
    {
      id: 'settlements',
      title: 'Settlements',
      entries: [
        { id: 'settlement-capital', label: 'Capital', description: 'Seat of a realm.', sample: { kind: 'marker', shape: 'star' } },
        { id: 'settlement-provincial', label: 'Provincial seat', description: 'Governs one of a realm’s provinces.', sample: { kind: 'marker', shape: 'ring-dot' } },
        { id: 'settlement-municipal', label: 'Municipal seat', description: 'A town that governs the country round it.', sample: { kind: 'marker', shape: 'dot' } },
        { id: 'settlement-none', label: 'Town or village', description: 'Every other settlement.', sample: { kind: 'marker', shape: 'ring' } },
      ],
    },
    {
      id: 'roads',
      title: 'Roads & sea lanes',
      entries: [
        {
          id: 'paved-road',
          label: 'Paved road',
          description: 'A built highway; the fastest way by land.',
          sample: { kind: 'line', pattern: 'cased', color: css(PAVED_KERB), accent: css(mix(road, PAVED_FILL, 0.72), 1), widthPx: 5 },
        },
        {
          id: 'unpaved-road',
          label: 'Cart road',
          description: 'An unpaved road wide enough for carts.',
          sample: { kind: 'line', pattern: 'dashed', color: css(road), widthPx: 2.2, dash: [6.6, 4.4] },
        },
        {
          id: 'trail',
          label: 'Trail',
          description: 'A footpath or pack trail; drawn from closer in.',
          sample: { kind: 'line', pattern: 'dashed', color: css(road, (road[3] ?? 1) * 0.66), widthPx: 1.4, dash: [2.9, 3.6] },
        },
        {
          id: 'sea-lane',
          label: 'Sea or river lane',
          description: 'A shipping route between ports.',
          sample: { kind: 'line', pattern: 'dashed', color: css(uniformOf(style, 'routes', 'u_seaStrokeColor', SEA_LANE)), widthPx: 1.8, dash: [5.8, 6.2] },
        },
      ],
    },
  ];

  const travel: LegendEntry[] = [];
  if (tech.rail) {
    const rail = css(uniformOf(style, 'rails', 'u_strokeColor', INK));
    const casing = css(uniformOf(style, 'rails', 'u_accentColor', LIGHT_CASING), 1);
    travel.push({ id: 'railway', label: 'Railway', description: 'Track, drawn as two rails on sleepers.', sample: { kind: 'line', pattern: 'rail', color: rail, accent: casing } });
    if (tech.railTunnels) {
      travel.push({ id: 'railway-tunnel', label: 'Railway tunnel', description: 'Track under a hill, between the ticks at its portals.', sample: { kind: 'line', pattern: 'tunnel', color: rail, accent: casing } });
    }
    travel.push({
      id: 'train-routes',
      label: 'Passenger trains',
      description:
        'One colour for each train service; services sharing track run side by side. Zoomed in to the streets, each is drawn on the track its trains run on: on both running tracks of the line, and through a station along the platform, through or bay track its trains use, sharing the track with the others that use it.',
      sample: { kind: 'line', pattern: 'services', color: 'rgb(217 28 28)', accent: 'rgb(33 150 51)', casing: css(SERVICE_CASING) },
    });
    travel.push({
      id: 'express-trains',
      label: 'Express trains',
      description: 'An express, calling only at the principal towns and junctions, drawn as a double line beside the all-stations trains on the same track.',
      sample: { kind: 'line', pattern: 'express', color: 'rgb(217 28 28)', accent: css(SERVICE_CASING), casing: css(SERVICE_CASING) },
    });
    travel.push({
      id: 'goods-trains',
      label: 'Goods trains',
      description: 'A goods service, drawn as a chain of wagons; it runs on the same track as passenger trains. At street zoom, where a town\'s goods go to a depot, a short trip train of its own colour carries the wagons between the station\'s exchange sidings and the depot.',
      sample: { kind: 'line', pattern: 'goods', color: 'rgb(217 28 28)', accent: css(GOODS_COUPLING), casing: css(GOODS_CASING) },
    });
  }
  if (tech.airship) {
    travel.push({
      id: 'airship',
      label: 'Airship skyway',
      description: 'A scheduled airship run between skyports.',
      sample: { kind: 'line', pattern: 'airship', color: css(uniformOf(style, 'airships', 'u_strokeColor', INK)), accent: css(uniformOf(style, 'airships', 'u_accentColor', LIGHT_CASING), 1) },
    });
  }
  if (tech.teleportation) {
    travel.push({
      id: 'teleportation',
      label: 'Teleportation link',
      description: 'A link between two teleportation circles.',
      sample: { kind: 'line', pattern: 'teleport', color: css(uniformOf(style, 'teleportation', 'u_strokeColor', INK)), accent: css(uniformOf(style, 'teleportation', 'u_accentColor', TELEPORT_CASING), 1) },
    });
  }
  if (travel.length > 0) sections.push({ id: 'travel', title: 'Rail & other travel', entries: travel });

  const borderEntries: LegendEntry[] = [
    {
      id: 'border',
      label: 'Realm border',
      description: 'Where one realm’s land meets another’s.',
      sample: {
        kind: 'line',
        pattern: 'border',
        color: css(uniformOf(style, 'borders', 'u_strokeColor', INK)),
        accent: css(uniformOf(style, 'borders', 'u_accentColor', LIGHT_CASING)),
      },
    },
  ];
  if (style.layers.find((l) => l.id === 'province-borders')?.visible === true) {
    borderEntries.push({
      id: 'border-province',
      label: 'Provincial border',
      description: 'Divides provinces within a realm.',
      sample: {
        kind: 'line',
        pattern: 'border-province',
        color: css(uniformOf(style, 'province-borders', 'u_strokeColor', INK)),
        accent: css(uniformOf(style, 'province-borders', 'u_accentColor', LIGHT_CASING)),
      },
    });
  }
  if (style.layers.find((l) => l.id === 'municipality-borders')?.visible === true) {
    borderEntries.push({
      id: 'border-municipality',
      label: 'Municipal border',
      description: 'Divides local districts within a province.',
      sample: {
        kind: 'line',
        pattern: 'border-municipality',
        color: css(uniformOf(style, 'municipality-borders', 'u_strokeColor', INK)),
        accent: css(uniformOf(style, 'municipality-borders', 'u_accentColor', LIGHT_CASING)),
      },
    });
  }

  sections.push(
    {
      id: 'lines',
      title: 'Borders & water',
      entries: [
        ...borderEntries,
        {
          id: 'river',
          label: 'River',
          description: 'Wider where it carries more water.',
          sample: { kind: 'line', pattern: 'solid', color: css(uniformOf(style, 'rivers', 'u_strokeColor', INK)), widthPx: 2.4 },
        },
        {
          id: 'coastline',
          label: 'Coastline',
          description: 'The edge of the land.',
          sample: { kind: 'line', pattern: 'solid', color: css(uniformOf(style, 'coastlines', 'u_strokeColor', INK)), widthPx: 1.6 },
        },
      ],
    },
    ...((): LegendSection[] => {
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
    })(),
    {
      id: 'biomes',
      title: 'Biomes',
      entries: BIOME_GUIDE_ENTRIES.map((b) => ({
        id: `biome-${b.id}`,
        label: b.label,
        description: b.description,
        sample: { kind: 'swatch', color: b.swatchHex },
      })),
    },
  );

  if (religions.length > 0) {
    sections.push({
      id: 'religions',
      title: 'Religions',
      entries: religions.map((r) => ({
        id: `religion-${r.id}`,
        label: r.name,
        description: `${formatSlugLabel(r.form)}${r.originKind !== 'original' ? ` (${formatSlugLabel(r.originKind)})` : ''} · ${r.tenets.slice(0, 2).join(', ')}.`,
        sample: { kind: 'swatch' as const, color: r.colorHex },
      })),
    });
  }

  const livingLanguages = languages.filter((l) => l.status === 'living');
  if (livingLanguages.length > 0) {
    sections.push({
      id: 'languages',
      title: 'Languages',
      entries: livingLanguages.map((l) => {
        const meta = formatLanguageMeta(l, languages);
        const childDialects = livingLanguages
          .filter((d) => d.kind === 'dialect' && d.parentLanguageId === l.id)
          .map((d) => d.name);
        const description = meta
          ? `${meta}.`
          : childDialects.length > 0
            ? `Dialects: ${childDialects.join(', ')}.`
            : '';
        return {
          id: `language-${l.id}`,
          label: l.name,
          description,
          sample: { kind: 'swatch' as const, color: l.colorHex },
        };
      }),
    });
  }

  const livingCultures = cultures.filter(isLivingCulture);
  if (livingCultures.length > 0) {
    sections.push({
      id: 'cultures',
      title: 'Cultures',
      entries: livingCultures.map((c) => ({
        id: `culture-${c.id}`,
        label: c.name,
        description: c.architecturalStyle ? `${formatStyleLabel(c.architecturalStyle)}.` : '',
        sample: { kind: 'swatch' as const, color: c.colorHex },
      })),
    });
  }

  if (options.hasTectonics) {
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
    if (geoEntries.length > 0) {
      sections.push({
        id: 'geology',
        title: 'Geology & Hazards',
        entries: geoEntries,
      });
    }
  }

  const showEconomyLegend = style.layers.some(
    (l) =>
      (l.id === 'land-use' || l.id === 'rural-sites' || l.id === 'mines-quarries') &&
      l.visible !== false,
  );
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

  return sections;
}
