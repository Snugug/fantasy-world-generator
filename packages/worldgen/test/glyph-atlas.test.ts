import { describe, expect, it } from 'vitest';
import { ARCHITECTURAL_LABEL_EXTRA_CHARS, type WorldState } from '@fantasy-maps/core';
import {
  extractNaturalLandmarks,
  generateWorld,
  prewarmDefaultGlyphs,
  releaseWorld,
  worldGlyphAtlas,
} from '../src/index.js';
import { handleOf } from '../src/tile-accel.js';
import { cachedWorld } from './helpers/world-cache.js';

// The glyph atlas the shipped WASM builds for a world (issue #101: the atlas is built in Rust).
// Node has no canvas, so text glyphs here are the synthetic stand-ins; the packing, the texture
// and the charset are the ones the browser gets.

const world = (): WorldState =>
  cachedWorld('worldgen-glyph-atlas', () =>
    generateWorld({ worldSeed: 2031, template: 'continents', targetCellCount: 2000, polityCount: 6 }),
  );

/** The marker characters the map draws: town ranks, volcanoes, rural sites, natural landmarks. */
const MARKERS = [...'\uE000\uE001\uE002\uE003\uE004\uE005\uE006\uE007\uE008\uE009\uE00A\uE020\uE021\uE022\uE023'];

/** Every name the map can label in `state`. */
function names(state: WorldState): string[] {
  return [
    ...state.settlements.flatMap((s) => [s.name, ...s.wards.map((w) => w.name)]),
    ...state.polities.map((p) => p.name),
    ...(state.provinces ?? []).flatMap((p) => [p.name, p.name.toUpperCase()]),
    ...(state.municipalities ?? []).map((m) => m.name),
    ...state.rivers.map((r) => r.name),
    ...(state.waterfalls ?? []).map((w) => w.name),
    ...(state.volcanoes ?? []).map((v) => v.name),
    ...(state.ruralSites ?? []).map((r) => r.name),
    ...extractNaturalLandmarks(state).naturalLandmarks.map((lm) => lm.name),
  ];
}

describe("a world's glyph atlas", () => {
  it('has a glyph for every character of its names, of the default label set, and every marker', () => {
    const state = structuredClone(world());
    state.settlements[0]!.name = 'Ærøskøbing 東京';
    state.polities[0]!.name = 'Łódzkie Ðal';
    state.provinces![0]!.name = 'straße';
    const { glyphs } = worldGlyphAtlas(state);
    const wanted = new Set([...names(state).join(''), ...ARCHITECTURAL_LABEL_EXTRA_CHARS, ...MARKERS]);
    for (let code = 32; code < 127; code++) wanted.add(String.fromCharCode(code));
    expect([...wanted].filter((ch) => !glyphs[ch])).toEqual([]);
    for (const ch of MARKERS) expect(glyphs[ch]).toMatchObject({ width: 28, height: 28, glyphAdvance: 24 });
    releaseWorld(state);
  });

  it('gives each glyph its own rectangle of a texture with one byte per texel', () => {
    const state = world();
    const { glyphs } = worldGlyphAtlas(state);
    const view = handleOf(state).glyph_atlas();
    const { width, height } = view;
    const texels = view.texels();
    view.free();
    expect(texels.length).toBe(width * height);
    const owner = new Uint8Array(width * height);
    for (const [ch, g] of Object.entries(glyphs)) {
      const x0 = Math.round(g.u0 * width);
      const y0 = Math.round(g.v0 * height);
      expect(Math.round(g.u1 * width) - x0, ch).toBe(g.width);
      expect(Math.round(g.v1 * height) - y0, ch).toBe(g.height);
      expect(x0 + g.width <= width && y0 + g.height <= height, ch).toBe(true);
      for (let y = y0; y < y0 + g.height; y++) {
        for (let x = x0; x < x0 + g.width; x++) owner[y * width + x]!++;
      }
    }
    expect(owner.reduce((most, n) => Math.max(most, n), 0)).toBe(1);
    const inked = MARKERS.filter((ch) => {
      const g = glyphs[ch]!;
      const at = Math.round(g.v0 * height + g.height / 2) * width + Math.round(g.u0 * width);
      return texels.subarray(at, at + g.width).some((t) => t >= 192);
    });
    expect(inked).toEqual(MARKERS);
  });

  it('is the same atlas however often it is asked for, prewarmed or not', () => {
    const state = world();
    const before = worldGlyphAtlas(state);
    prewarmDefaultGlyphs();
    expect(worldGlyphAtlas(state)).toEqual(before);
    const again = structuredClone(state);
    expect(worldGlyphAtlas(again)).toEqual(before);
    releaseWorld(again);
  });
});
