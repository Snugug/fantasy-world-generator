import { BIOME_GUIDE_ENTRIES, formatLanguageMeta, formatSlugLabel, formatStyleLabel } from '../studioHelpers.js';
import {
  css,
  GOODS_CASING,
  GOODS_COUPLING,
  INK,
  type LegendEntry,
  type LegendSection,
  LIGHT_CASING,
  mix,
  PAVED_FILL,
  PAVED_KERB,
  ROAD_CASING,
  ROAD_STYLE_SPEC,
  roundCapDash,
  SEA_DARK_CASING,
  SEA_LANE,
  SERVICE_CASING,
  TELEPORT_CASING,
  TRAIL_INK_BASE,
  uniformOf,
} from './legend-sample.js';
import type { MapLegendArgs } from './map-legend-args.js';
import { naturalFormationSections, ruralSiteEntries, seismicEntries } from './marker-entries.js';
import { isLivingCulture } from '@fantasy-maps/core';

function settlementSection(style: MapLegendArgs['style']): LegendSection {
  return {
    id: 'settlements',
    title: 'Points of Interest',
    entries: [
      { id: 'settlement-capital', label: 'Capital', description: 'Seat of a realm.', sample: { kind: 'marker', shape: 'star' } },
      { id: 'settlement-provincial', label: 'Provincial seat', description: 'Governs one of a realm’s provinces.', sample: { kind: 'marker', shape: 'ring-dot' } },
      { id: 'settlement-municipal', label: 'Municipal seat', description: 'A town that governs the country round it.', sample: { kind: 'marker', shape: 'dot' } },
      { id: 'settlement-none', label: 'Town or village', description: 'Every other settlement.', sample: { kind: 'marker', shape: 'ring' } },
      ...ruralSiteEntries(style),
    ],
  };
}

function casedDashSample(
  color: string,
  accent: string,
  continuousCasing: boolean,
  spec: { widthPx: number; coreRatio: number; periodPx: number; coreLenPx: number; casingOpacity?: number },
): LegendEntry['sample'] {
  return {
    kind: 'line',
    pattern: 'cased-dashed',
    color,
    accent,
    continuousCasing,
    casingOpacity: spec.casingOpacity,
    widthPx: spec.widthPx,
    coreRatio: spec.coreRatio,
    dash: roundCapDash(spec.periodPx, spec.coreLenPx, spec.widthPx * spec.coreRatio),
  };
}

function roadSection(style: MapLegendArgs['style']): LegendSection {
  const road = uniformOf(style, 'routes', 'u_strokeColor', INK);
  const roadCasing = uniformOf(style, 'routes', 'u_accentColor', ROAD_CASING);
  const sea = uniformOf(style, 'routes', 'u_seaStrokeColor', SEA_LANE);
  const seaLum = 0.2126 * sea[0]! + 0.7152 * sea[1]! + 0.0722 * sea[2]!;
  const seaCasing = seaLum > 0.5 ? SEA_DARK_CASING : roadCasing;
  const { paved, cart, trail, sea: seaSpec } = ROAD_STYLE_SPEC;
  return {
    id: 'roads',
    title: 'Roads & sea lanes',
    entries: [
      {
        id: 'paved-road',
        label: 'Paved road',
        description: 'A built highway; the fastest way by land.',
        sample: { kind: 'line', pattern: 'cased', color: css(PAVED_KERB), accent: css(mix(road, PAVED_FILL, 0.78), 1), widthPx: paved.widthPx, coreRatio: paved.coreRatio },
      },
      {
        id: 'unpaved-road',
        label: 'Cart road',
        description: 'An unpaved road wide enough for carts.',
        sample: casedDashSample(css(road), css(roadCasing, 1), true, { ...cart, coreLenPx: cart.periodPx * cart.duty }),
      },
      {
        id: 'trail',
        label: 'Trail',
        description: 'A footpath or pack trail.',
        sample: casedDashSample(css(mix(road, TRAIL_INK_BASE, 0.50), 0.98), css(roadCasing, 1), false, { ...trail, coreLenPx: trail.periodPx * trail.duty }),
      },
      {
        id: 'sea-lane',
        label: 'Sea or river lane',
        description: 'A shipping route between ports.',
        sample: casedDashSample(css(sea), css(seaCasing), false, seaSpec),
      },
    ],
  };
}

function travelEntries(style: MapLegendArgs['style'], tech: MapLegendArgs['tech']): LegendEntry[] {
  const travel: LegendEntry[] = [];
  if (tech.rail) {
    const rail = css(uniformOf(style, 'rails', 'u_strokeColor', INK));
    const casing = css(uniformOf(style, 'rails', 'u_accentColor', LIGHT_CASING), 1);
    travel.push({ id: 'railway', label: 'Railway', description: 'Track, drawn as two rails on sleepers.', sample: { kind: 'line', pattern: 'rail', color: rail, accent: casing } });
    if (tech.railTunnels) {
      travel.push({ id: 'railway-tunnel', label: 'Railway tunnel', description: 'Track under a hill, between the ticks at its portals.', sample: { kind: 'line', pattern: 'tunnel', color: rail, accent: casing } });
    }
    travel.push(
      {
        id: 'train-routes',
        label: 'Passenger trains',
        description:
          'One colour for each train service; services sharing track run side by side. Zoomed in to the streets, each is drawn on the track its trains run on: on both running tracks of the line, and through a station along the platform, through or bay track its trains use, sharing the track with the others that use it.',
        sample: { kind: 'line', pattern: 'services', color: 'rgb(217 28 28)', accent: 'rgb(33 150 51)', casing: css(SERVICE_CASING) },
      },
      {
        id: 'express-trains',
        label: 'Express trains',
        description: 'An express, calling only at the principal towns and junctions, drawn as a double line beside the all-stations trains on the same track.',
        sample: { kind: 'line', pattern: 'express', color: 'rgb(217 28 28)', accent: css(SERVICE_CASING), casing: css(SERVICE_CASING) },
      },
      {
        id: 'goods-trains',
        label: 'Goods trains',
        description: 'A goods service, drawn as a chain of wagons; it runs on the same track as passenger trains. At street zoom, where a town\'s goods go to a depot, a short trip train of its own colour carries the wagons between the station\'s exchange sidings and the depot.',
        sample: { kind: 'line', pattern: 'goods', color: 'rgb(217 28 28)', accent: css(GOODS_COUPLING), casing: css(GOODS_CASING) },
      },
    );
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
  return travel;
}

function borderAndWaterSection(style: MapLegendArgs['style']): LegendSection {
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
  return {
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
  };
}

function worldLoreSections(args: MapLegendArgs): LegendSection[] {
  const { cultures, languages, religions } = args;
  const sections: LegendSection[] = [];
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
  return sections;
}

/** Part of `mapLegend`: `road`, `sections`, `travel`, `borderEntries`, `livingLanguages`, `livingCultures` and what goes with them. */
export function mapLegendSections(args: MapLegendArgs) {
  const { options, style, tech } = args;
  const sections: LegendSection[] = [settlementSection(style), roadSection(style)];
  const travel = travelEntries(style, tech);
  if (travel.length > 0) sections.push({ id: 'travel', title: 'Rail & other travel', entries: travel });
  sections.push(
    borderAndWaterSection(style),
    ...naturalFormationSections(style, options),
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
    ...worldLoreSections(args),
  );
  if (options.hasTectonics) {
    const geoEntries = seismicEntries(style);
    if (geoEntries.length > 0) sections.push({ id: 'geology', title: 'Geology & Hazards', entries: geoEntries });
  }
  const showEconomyLegend = style.layers.some(
    (l) =>
      (l.id === 'land-use' || l.id === 'rural-sites' || l.id === 'mines-quarries') &&
      l.visible !== false,
  );
  return { sections, showEconomyLegend };
}

export type MapLegendSections = ReturnType<typeof mapLegendSections>;
