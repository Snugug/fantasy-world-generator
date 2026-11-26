import { describe, expect, it } from 'vitest';
import { mapLabelBox, mapLabelZoomScale } from '../src/lib/map-label-box';

// Owner, 2026-11-25: the keyboard focus frame did not cover the whole country name. It is sized
// from the map's own label layout (tiles/src/symbol-buffer.ts: a realm name is set at 18.5 px with
// 2.0 x 18.5/24 px between letters; a ward name in capitals at 12.6 px with 1.6 px between) and the
// label shader's zoom scale (renderer/src/default-shaders.ts).

/** An atlas whose every glyph advances half the base font size. */
const atlas = { baseFontSize: 24, glyphs: Object.fromEntries([...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ '].map((c) => [c, { glyphAdvance: 12 }])) } as never;

describe('the size the map draws a name', () => {
  it('a realm name is as wide as its letters at 18.5 px plus the spacing between them, at the zoom scale', () => {
    // 4 letters x (12 x 18.5/24) + 3 gaps x (2 x 18.5/24), times 0.95 below zoom 3.5.
    const box = mapLabelBox('Abcd', 'realm', 3, atlas);
    expect(box.width).toBeCloseTo((4 * 9.25 + 3 * (2 * 18.5) / 24) * 0.95, 5);
    expect(box.height).toBeCloseTo(18.5 * 0.95, 5);
  });

  it('a realm name is drawn 1.32 times its set size from zoom 7.5', () => {
    expect(mapLabelZoomScale('realm', 7.5)).toBeCloseTo(1.32, 5);
    expect(mapLabelZoomScale('realm', 12)).toBeCloseTo(1.32, 5);
    expect(mapLabelBox('Abcd', 'realm', 9, atlas).width).toBeCloseTo((4 * 9.25 + 3 * (2 * 18.5) / 24) * 1.32, 5);
  });

  it('a ward name is measured in capitals, which the map draws it in', () => {
    const narrowLower = { baseFontSize: 24, glyphs: { a: { glyphAdvance: 6 }, A: { glyphAdvance: 18 } } } as never;
    // 2 letters x (18 x 12.6/24) + 1 gap x 1.6, times 0.92 below zoom 14.
    expect(mapLabelBox('aa', 'ward', 13, narrowLower).width).toBeCloseTo((2 * 18 * (12.6 / 24) + 1.6) * 0.92, 5);
  });

  it('a longer name is wider', () => {
    expect(mapLabelBox('Tianmingmen', 'realm', 6, atlas).width).toBeGreaterThan(mapLabelBox('Tian', 'realm', 6, atlas).width);
  });
});
