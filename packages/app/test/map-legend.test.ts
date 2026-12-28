import { BIOMES, type TransportTechParams } from '@fantasy-maps/core';
import {
  BIOMES_CLIMATE_STYLE,
  CLEAN_ATLAS_STYLE,
  FANTASY_PARCHMENT_STYLE,
  HYPSOMETRIC_RELIEF_STYLE,
  type MapStyleSpec,
} from '../src/lib/map-style/index.js';
import { describe, expect, it } from 'vitest';
import { mapLegend, type LegendSection } from '../src/lib/map-legend';

// Owner, 2026-11-25: the Info panel is a key to everything the map draws (biomes, roads and
// paths, rail and the rest), not biomes alone.

const tech = (on: Partial<TransportTechParams>): TransportTechParams => ({
  rail: false,
  airship: false,
  teleportation: false,
  railTunnels: false,
  railMaturity: 0.5,
  ...on,
});
const idsOf = (sections: LegendSection[]): string[] => sections.flatMap((s) => s.entries.map((e) => e.id));
const entry = (sections: LegendSection[], id: string) => sections.flatMap((s) => s.entries).find((e) => e.id === id);
const strokeOf = (style: MapStyleSpec, layerId: string): number[] =>
  style.layers.find((l) => l.id === layerId)!.uniforms!.u_strokeColor as number[];
const css = ([r, g, b, a]: number[]): string =>
  `rgb(${Math.round(r! * 255)} ${Math.round(g! * 255)} ${Math.round(b! * 255)} / ${a})`;

describe('the map key', () => {
  it('names every biome a world can hold', () => {
    const ids = idsOf(mapLegend(CLEAN_ATLAS_STYLE, tech({})));
    for (const biome of BIOMES) expect(ids).toContain(`biome-${biome}`);
  });

  it('shows the three road surfaces and the sea lane the map draws', () => {
    const ids = idsOf(mapLegend(CLEAN_ATLAS_STYLE, tech({})));
    expect(ids).toEqual(expect.arrayContaining(['paved-road', 'unpaved-road', 'trail', 'sea-lane']));
  });

  it('shows a marker for each of the four administrative tiers', () => {
    const ids = idsOf(mapLegend(CLEAN_ATLAS_STYLE, tech({})));
    expect(ids).toEqual(
      expect.arrayContaining(['settlement-capital', 'settlement-provincial', 'settlement-municipal', 'settlement-none']),
    );
  });

  it('leaves out the ways of travel the world was built without', () => {
    const ids = idsOf(mapLegend(CLEAN_ATLAS_STYLE, tech({})));
    for (const id of ['railway', 'railway-tunnel', 'train-routes', 'express-trains', 'goods-trains', 'airship', 'teleportation']) expect(ids).not.toContain(id);
  });

  it('shows rail without tunnels where tunnels are switched off, and each other way of travel when built', () => {
    const railOnly = idsOf(mapLegend(CLEAN_ATLAS_STYLE, tech({ rail: true })));
    expect(railOnly).toEqual(expect.arrayContaining(['railway', 'train-routes', 'express-trains', 'goods-trains']));
    expect(railOnly).not.toContain('railway-tunnel');
    expect(railOnly).not.toContain('airship');

    const all = idsOf(mapLegend(CLEAN_ATLAS_STYLE, tech({ rail: true, railTunnels: true, airship: true, teleportation: true })));
    expect(all).toEqual(expect.arrayContaining(['railway', 'railway-tunnel', 'train-routes', 'goods-trains', 'airship', 'teleportation']));
  });

  it('tells goods trains from passenger trains as the map does (a chain of wagons in a dark casing)', () => {
    const sections = mapLegend(CLEAN_ATLAS_STYLE, tech({ rail: true }));
    const passenger = entry(sections, 'train-routes')!.sample;
    const goods = entry(sections, 'goods-trains')!.sample;
    expect(goods.kind === 'line' && goods.pattern).toBe('goods');
    expect(passenger.kind === 'line' && goods.kind === 'line' && goods.casing !== passenger.casing).toBe(true);
    // Both are train lines: shown beside each other, under rail.
    const travel = sections.find((s) => s.entries.some((e) => e.id === 'goods-trains'))!;
    expect(travel.entries.map((e) => e.id)).toContain('train-routes');
  });

  it('tells express trains from all-stations and goods trains as the map does (a double line)', () => {
    const sections = mapLegend(CLEAN_ATLAS_STYLE, tech({ rail: true }));
    const express = entry(sections, 'express-trains')!.sample;
    expect(express.kind === 'line' && express.pattern).toBe('express');
    const travel = sections.find((s) => s.entries.some((e) => e.id === 'express-trains'))!;
    expect(travel.entries.map((e) => e.id)).toEqual(expect.arrayContaining(['train-routes', 'goods-trains']));
  });

  it("draws each sample in the active style's own colours", () => {
    // The two styles colour their roads and rivers differently; the key must follow the one shown.
    expect(strokeOf(CLEAN_ATLAS_STYLE, 'routes')).not.toEqual(strokeOf(FANTASY_PARCHMENT_STYLE, 'routes'));
    for (const style of [CLEAN_ATLAS_STYLE, FANTASY_PARCHMENT_STYLE]) {
      const sections = mapLegend(style, tech({ rail: true }));
      const road = entry(sections, 'unpaved-road')!.sample;
      const river = entry(sections, 'river')!.sample;
      const rail = entry(sections, 'railway')!.sample;
      expect(road.kind === 'line' && road.color).toBe(css(strokeOf(style, 'routes')));
      expect(river.kind === 'line' && river.color).toBe(css(strokeOf(style, 'rivers')));
      expect(rail.kind === 'line' && rail.color).toBe(css(strokeOf(style, 'rails')));
    }
  });

  it('adds a Languages section listing living languages when supplied', () => {
    const sections = mapLegend(CLEAN_ATLAS_STYLE, tech({}), [], [
      {
        id: 1,
        name: 'Tirilmic',
        kind: 'language',
        status: 'living',
        namebaseId: 'medieval-romance',
        colorHex: '#3b7ea1',
        pinned: false,
      },
      {
        id: 2,
        name: 'Karic',
        kind: 'language',
        status: 'living',
        namebaseId: 'germanic',
        colorHex: '#c96846',
        pinned: false,
      },
    ]);
    const langSection = sections.find((s) => s.id === 'languages');
    expect(langSection).toBeDefined();
    expect(langSection!.entries.map((e) => e.label)).toEqual(['Tirilmic', 'Karic']);
    expect(langSection!.entries.every((e) => e.description === '')).toBe(true);
  });

  it('assigns theme-matched land or ocean backdrops to every line sample for dark-panel legibility', () => {
    for (const style of [CLEAN_ATLAS_STYLE, FANTASY_PARCHMENT_STYLE]) {
      const sections = mapLegend(style, tech({ rail: true, railTunnels: true, airship: true, teleportation: true }), [], [], [], { hasTectonics: true });
      const landFill = style.layers.find((l) => l.id === 'landmass')!.uniforms!.u_fillColor as number[];
      const oceanFill = style.layers.find((l) => l.id === 'map-ocean')!.uniforms!.u_fillColor as number[];
      const lineEntries = sections.flatMap((s) => s.entries).filter((e) => e.sample.kind === 'line');
      expect(lineEntries.length).toBeGreaterThanOrEqual(8);
      for (const e of lineEntries) {
        expect(e.sample.kind === 'line' && e.sample.backdrop).toBe(
          e.id === 'sea-lane' ? css(oceanFill) : css(landFill),
        );
      }
    }
  });

  it('adds a Cultures section listing only living cultures when supplied', () => {
    const sections = mapLegend(
      CLEAN_ATLAS_STYLE,
      tech({}),
      [],
      [],
      [
        {
          id: 1,
          name: 'Tirilmi',
          cultureType: 'generic',
          primaryLanguageId: 1,
          namebaseId: 'medieval-romance',
          colorHex: '#3b7ea1',
          originCellId: 10,
          expansionism: 1,
          status: 'living',
          architecturalStyle: 'greco-roman',
          pinned: false,
        },
        {
          id: 2,
          name: 'Aureli',
          cultureType: 'highland',
          primaryLanguageId: 2,
          namebaseId: 'roman',
          colorHex: '#888888',
          originCellId: 20,
          expansionism: 1,
          status: 'extinct',
          architecturalStyle: 'cyclopean-primordial',
          pinned: false,
        },
        {
          id: 3,
          name: 'Vaelori',
          cultureType: 'river',
          primaryLanguageId: 3,
          namebaseId: 'germanic',
          colorHex: '#aa6644',
          originCellId: 30,
          expansionism: 1,
          status: 'subsumed',
          architecturalStyle: 'east-asian',
          pinned: false,
        },
      ],
    );
    const cultSection = sections.find((s) => s.id === 'cultures');
    expect(cultSection).toBeDefined();
    expect(cultSection!.entries.map((e) => e.label)).toEqual(['Tirilmi']);
    expect(cultSection!.entries[0]!.description).toBe('Greco-Roman.');
  });

  it('gives every road tier and sea lane distinct cased styling with >= 3:1 WCAG AA contrast across all 4 styles', () => {
    const relLum = (cssRgb: string): number => {
      const m = cssRgb.match(/rgb\((\d+)\s+(\d+)\s+(\d+)/);
      expect(m, `expected rgb() string, got ${cssRgb}`).not.toBeNull();
      const ch = [Number(m![1]) / 255, Number(m![2]) / 255, Number(m![3]) / 255].map((c) =>
        c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4,
      );
      return 0.2126 * ch[0]! + 0.7152 * ch[1]! + 0.0722 * ch[2]!;
    };
    const contrast = (a: string, b: string): number => {
      const la = relLum(a);
      const lb = relLum(b);
      return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
    };

    for (const style of [CLEAN_ATLAS_STYLE, FANTASY_PARCHMENT_STYLE, HYPSOMETRIC_RELIEF_STYLE, BIOMES_CLIMATE_STYLE]) {
      const sections = mapLegend(style, tech({}));
      const paved = entry(sections, 'paved-road')!.sample;
      const cart = entry(sections, 'unpaved-road')!.sample;
      const trail = entry(sections, 'trail')!.sample;
      const sea = entry(sections, 'sea-lane')!.sample;

      expect(paved.kind === 'line' && paved.pattern).toBe('cased');
      expect(cart.kind === 'line' && cart.pattern).toBe('cased-dashed');
      expect(cart.kind === 'line' && cart.continuousCasing).toBe(true);
      expect(trail.kind === 'line' && trail.pattern).toBe('cased-dashed');
      expect(trail.kind === 'line' && trail.continuousCasing).toBe(false);
      expect(sea.kind === 'line' && sea.pattern).toBe('cased-dashed');

      if (paved.kind === 'line' && cart.kind === 'line' && trail.kind === 'line' && sea.kind === 'line') {
        expect(contrast(paved.color, paved.accent!)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(cart.color, cart.accent!)).toBeGreaterThanOrEqual(7.0);
        expect(contrast(trail.color, trail.accent!)).toBeGreaterThanOrEqual(9.0);
        expect(contrast(sea.color, sea.accent!)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(sea.color, sea.backdrop!)).toBeGreaterThanOrEqual(3.5);

        // Lock clear visual width ladder matching the WebGL2 line shader (paved >= 1.4x cart >= 1.15x trail).
        expect(paved.widthPx! / cart.widthPx!).toBeGreaterThanOrEqual(1.4);
        expect(cart.widthPx! / trail.widthPx!).toBeGreaterThanOrEqual(1.15);

        // Lock 1:1 round-cap dash fidelity against `eval_cased_dash` (cart 8.4/5.6, trail 4.14/4.86, sea 7.2/6.8).
        const drawnOnOff = (s: Extract<typeof cart, { kind: 'line' }>) => {
          const coreW = s.widthPx! * s.coreRatio!;
          return [s.dash![0] + coreW, s.dash![1] - coreW] as const;
        };
        const [cartOn, cartOff] = drawnOnOff(cart);
        expect(cartOn).toBeCloseTo(8.4, 1);
        expect(cartOff).toBeCloseTo(5.6, 1);
        expect(cart.casingOpacity).toBeCloseTo(0.78, 2);

        const [trailOn, trailOff] = drawnOnOff(trail);
        expect(trailOn).toBeCloseTo(4.14, 1);
        expect(trailOff).toBeCloseTo(4.86, 1);

        const [seaOn, seaOff] = drawnOnOff(sea);
        expect(seaOn).toBeCloseTo(7.2, 1);
        expect(seaOff).toBeCloseTo(6.8, 1);
      }
    }
  });
});
