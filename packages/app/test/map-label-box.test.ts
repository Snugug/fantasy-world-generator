import { describe, expect, it } from 'vitest';
import { mapLabelBox, mapLabelZoomScale } from '../src/lib/map-label-box';

// Owner, 2026-11-25: the keyboard focus frame did not cover the whole country name. It is sized
// from the map's own label layout (tiles/src/symbol-buffer.ts: a realm name is set at 18.5 px with
// 2.0 x 18.5/24 px between letters; a ward name in capitals at 12.6 px with 1.6 px between) and the
// label shader's zoom scale (renderer/src/default-shaders.ts).

/** An atlas whose every glyph advances half the base font size. */
const atlas = { baseFontSize: 24, glyphs: Object.fromEntries([...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ '].map((c) => [c, { glyphAdvance: 12 }])) } as never;

describe('the size the map draws a name', () => {
  it('a realm name is as wide as its letters at 21 px plus the spacing between them, at the zoom scale', () => {
    // 4 letters x (12 x 21/24) + 3 gaps x (2.4 x 21/24), times 1.0 below zoom 3.5.
    const box = mapLabelBox('Abcd', 'realm', 3, atlas);
    expect(box.width).toBeCloseTo(4 * 10.5 + 3 * ((2.4 * 21) / 24), 5);
    expect(box.height).toBeCloseTo(21.0, 5);
  });

  it('a realm name is drawn 1.38 times its set size from zoom 8.0', () => {
    expect(mapLabelZoomScale('realm', 8.0)).toBeCloseTo(1.38, 5);
    expect(mapLabelZoomScale('realm', 12)).toBeCloseTo(1.38, 5);
    expect(mapLabelBox('Abcd', 'realm', 9, atlas).width).toBeCloseTo((4 * 10.5 + 3 * ((2.4 * 21) / 24)) * 1.38, 5);
  });

  it('a ward name is measured in capitals, which the map draws it in', () => {
    const narrowLower = { baseFontSize: 24, glyphs: { a: { glyphAdvance: 6 }, A: { glyphAdvance: 18 } } } as never;
    // 2 letters x (18 x 15.5/24) + 1 gap x 1.8, times 1.0 below zoom 13.5.
    expect(mapLabelBox('aa', 'ward', 13, narrowLower).width).toBeCloseTo(2 * 18 * (15.5 / 24) + 1.8, 5);
  });

  it('a longer name is wider', () => {
    expect(mapLabelBox('Tianmingmen', 'realm', 6, atlas).width).toBeGreaterThan(mapLabelBox('Tian', 'realm', 6, atlas).width);
  });
});
