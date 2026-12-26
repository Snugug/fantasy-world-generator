//! What the glyph atlas guarantees the label renderer: every character asked for (and every
//! marker) has a bitmap of its own inside the texture, text glyphs become distance fields that
//! are bright inside the ink and fade outside it, and a world's atlas covers all of its names.

use fmg_worldgen::bakeoff_tiles::GlyphMetricsTable;
use fmg_worldgen::bakeoff_world_gpu::ALL_MARKER_CHARS;
use fmg_worldgen::core::{LandmassTemplate, MapAspectId};
use fmg_worldgen::glyph_atlas::{
    pack_boxes, synthetic_atlas, synthetic_glyph, world_atlas_charset, AtlasScale, GlyphAtlas, GlyphCache, InkBox, SdfEncoder,
    SdfSpec, TextExtent, ARCHITECTURAL_LABEL_EXTRA_CHARS, DEFAULT_ASCII_CHARSET,
};
use fmg_worldgen::pipeline::{generate_world, GenerateWorldParams};

/// A glyph's rectangle in atlas texels: `(x, y, width, height)`.
fn rect(atlas: &GlyphAtlas, ch: char) -> (usize, usize, usize, usize) {
    let (_, g) = atlas.glyphs.iter().find(|(c, _)| *c == ch).unwrap_or_else(|| panic!("no glyph for {ch:?}"));
    let x = (f64::from(g.u0) * atlas.width as f64).round() as usize;
    let y = (f64::from(g.v0) * atlas.height as f64).round() as usize;
    (x, y, g.width as usize, g.height as usize)
}

fn overlap(a: (usize, usize, usize, usize), b: (usize, usize, usize, usize)) -> bool {
    a.0 < b.0 + b.2 && b.0 < a.0 + a.2 && a.1 < b.1 + b.3 && b.1 < a.1 + a.3
}

/// The texels of a glyph's rectangle, row by row.
fn texels_of(atlas: &GlyphAtlas, ch: char) -> Vec<u8> {
    let (x, y, w, h) = rect(atlas, ch);
    (y..y + h).flat_map(|row| atlas.texels[row * atlas.width + x..row * atlas.width + x + w].iter().copied()).collect()
}

#[test]
fn every_character_asked_for_and_every_marker_has_its_own_rectangle_inside_the_texture() {
    let charset = format!("{DEFAULT_ASCII_CHARSET}{ARCHITECTURAL_LABEL_EXTRA_CHARS}東𝔘");
    let atlas = synthetic_atlas(&charset);
    assert_eq!(atlas.texels.len(), atlas.width * atlas.height);
    let wanted: Vec<char> = charset.chars().chain(ALL_MARKER_CHARS).collect();
    assert_eq!(atlas.glyphs.iter().map(|(c, _)| *c).collect::<Vec<_>>(), wanted, "one glyph per character, in order");
    let rects: Vec<_> = wanted.iter().map(|&ch| rect(&atlas, ch)).collect();
    for (i, a) in rects.iter().enumerate() {
        assert!(a.0 >= 1 && a.1 >= 1 && a.0 + a.2 < atlas.width + 1 && a.1 + a.3 < atlas.height + 1, "{:?} lies outside", wanted[i]);
        for (j, b) in rects.iter().enumerate().skip(i + 1) {
            assert!(!overlap(*a, *b), "{:?} and {:?} share texels", wanted[i], wanted[j]);
        }
    }
}

#[test]
fn a_character_named_twice_is_held_once_and_a_tiny_charset_still_makes_a_texture() {
    let atlas = synthetic_atlas("banana");
    let text: String = atlas.glyphs.iter().map(|(c, _)| *c).filter(|c| !ALL_MARKER_CHARS.contains(c)).collect();
    assert_eq!(text, "ban");
    let empty = synthetic_atlas("");
    assert_eq!(empty.glyphs.len(), ALL_MARKER_CHARS.len());
    assert!(empty.width >= 64 && empty.height >= 64);
}

#[test]
fn the_texture_holds_each_glyphs_bitmap_and_the_metrics_table_reads_its_line_metrics() {
    let atlas = synthetic_atlas(DEFAULT_ASCII_CHARSET);
    let blob = synthetic_glyph('A');
    assert_eq!(texels_of(&atlas, 'A'), blob.data);
    assert!(texels_of(&atlas, ' ').iter().all(|&t| t == 0), "a space has no ink");
    let table = GlyphMetricsTable::from_packed_f32(&atlas.packed_metrics());
    assert_eq!((table.base_font_size, table.atlas_pad), (24.0, 3.0));
    let a = table.get('A').expect("A");
    assert_eq!((a.width, a.height, a.xoff, a.yoff, a.xadvance), (30.0, 30.0, 1.0, 14.0, 15.0));
    assert_eq!(table.get(' ').expect("space").xadvance, 8.0);
    for ch in ALL_MARKER_CHARS {
        let m = table.get(ch).expect("marker");
        assert_eq!((m.width, m.height, m.xoff, m.yoff, m.xadvance), (28.0, 28.0, 3.0, 11.0, 24.0));
    }
}

#[test]
fn every_marker_is_a_distinct_shape_with_ink_and_clear_space_round_it() {
    let atlas = synthetic_atlas("");
    let glyphs: Vec<Vec<u8>> = ALL_MARKER_CHARS.iter().map(|&ch| texels_of(&atlas, ch)).collect();
    for (i, g) in glyphs.iter().enumerate() {
        assert!(g.iter().any(|&t| t >= 192), "marker {i} has no ink");
        assert!(g[..28].iter().all(|&t| t < 172), "marker {i} runs off its top edge");
        assert!(glyphs[i + 1..].iter().all(|other| other != g), "marker {i} repeats another");
    }
}

/// The first 14 texels of one row of a glyph, as the retired TypeScript atlas drew it.
const KNOWN_ROWS: [(char, usize, [u8; 14]); 12] = [
    ('\u{E000}', 13, [21, 53, 85, 117, 149, 181, 217, 249, 211, 172, 172, 172, 172, 172]),
    ('\u{E002}', 13, [2, 34, 66, 98, 130, 162, 195, 235, 255, 255, 255, 255, 255, 255]),
    ('\u{E003}', 13, [21, 55, 89, 123, 157, 191, 228, 222, 172, 172, 172, 218, 255, 255]),
    ('\u{E001}', 3, [0, 0, 0, 0, 0, 0, 0, 14, 52, 89, 127, 165, 172, 172]),
    ('\u{E004}', 20, [111, 146, 172, 172, 172, 229, 255, 255, 255, 255, 255, 255, 255, 255]),
    ('\u{E005}', 20, [104, 137, 170, 172, 211, 246, 234, 234, 234, 234, 234, 234, 234, 234]),
    ('\u{E007}', 10, [0, 24, 58, 91, 123, 153, 172, 172, 172, 172, 220, 255, 255, 255]),
    ('\u{E00A}', 13, [67, 105, 143, 172, 172, 197, 233, 255, 255, 255, 230, 172, 172, 172]),
    ('\u{E021}', 13, [51, 87, 122, 157, 172, 172, 205, 241, 227, 172, 172, 211, 247, 255]),
    ('\u{E022}', 10, [139, 172, 172, 172, 172, 172, 204, 229, 253, 237, 216, 209, 228, 253]),
    ('\u{E023}', 20, [138, 172, 172, 172, 208, 228, 246, 238, 234, 243, 239, 219, 200, 172]),
    ('A', 15, [45, 59, 73, 87, 101, 115, 129, 143, 157, 171, 185, 199, 213, 227]),
];

#[test]
fn markers_and_the_stand_in_text_glyph_keep_the_bytes_the_map_has_always_drawn() {
    let atlas = synthetic_atlas("A");
    for (ch, row, expected) in KNOWN_ROWS {
        let (_, _, width, _) = rect(&atlas, ch);
        let texels = texels_of(&atlas, ch);
        assert_eq!(texels[row * width..row * width + 14], expected, "{ch:?} row {row}");
    }
}

#[test]
fn boxes_of_any_sizes_are_packed_apart_inside_the_stated_area() {
    assert_eq!(pack_boxes(&[]).origins.len(), 0);
    let mut seed = 0x9E37_79B9_u32;
    let mut next = |span: u32| {
        seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        (1 + (seed >> 16) % span) as usize
    };
    for count in [1, 2, 7, 40, 180] {
        let sizes: Vec<(usize, usize)> = (0..count).map(|_| (next(70), next(70))).collect();
        let packing = pack_boxes(&sizes);
        let rects: Vec<_> = packing.origins.iter().zip(&sizes).map(|(&(x, y), &(w, h))| (x, y, w, h)).collect();
        let covered: usize = sizes.iter().map(|&(w, h)| w * h).sum();
        assert!(packing.width * packing.height >= covered);
        for (i, a) in rects.iter().enumerate() {
            assert!(a.0 + a.2 <= packing.width && a.1 + a.3 <= packing.height, "box {i} of {count} sticks out");
            assert!(rects[i + 1..].iter().all(|b| !overlap(*a, *b)), "box {i} of {count} overlaps another");
        }
    }
}

/// A 10x10 fully covered square, as canvas RGBA.
fn filled_square() -> (InkBox, Vec<u8>) {
    let ink = InkBox { left: 0, top: 10, width: 10, height: 10, advance: 11 };
    (ink, [0, 0, 0, 255].repeat(100))
}

#[test]
fn a_text_glyph_is_brightest_deep_in_its_ink_crosses_the_edge_value_at_its_outline_and_fades_to_nothing() {
    let spec = SdfSpec { buffer: 12, radius: 12.0, cutoff: 0.25 };
    let (ink, rgba) = filled_square();
    let glyph = SdfEncoder::new(spec, 96).glyph(&ink, &rgba);
    assert_eq!((glyph.width, glyph.height, glyph.left, glyph.top, glyph.advance), (34, 34, 0, 10, 11));
    let at = |x: usize, y: usize| glyph.data[y * 34 + x];
    // The edge of the ink sits at 255 * (1 - cutoff) = 191.25.
    assert!(at(12, 17) > 191 && at(11, 17) < 191, "the outline runs between the last blank and first inked texel");
    let across: Vec<u8> = (0..=17).map(|x| at(x, 17)).collect();
    assert!(across.windows(2).all(|w| w[0] <= w[1]), "brightness climbs from the margin to the middle: {across:?}");
    assert_eq!(at(0, 0), 0, "nothing this far from the ink");
    assert_eq!(at(17, 17), at(16, 16), "the square is symmetric");
}

#[test]
fn a_character_without_ink_keeps_its_advance_and_an_empty_padded_bitmap() {
    let spec = SdfSpec { buffer: 12, radius: 12.0, cutoff: 0.25 };
    let space = InkBox::of(&TextExtent { left: 0.0, right: 0.0, ascent: 0.0, descent: 0.0, advance: 12.5 }, 72);
    assert!(space.is_empty());
    let glyph = SdfEncoder::new(spec, 96).glyph(&space, &[]);
    assert_eq!((glyph.width, glyph.height, glyph.advance), (24, 24, 13));
    assert!(glyph.data.iter().all(|&t| t == 0));
}

#[test]
fn an_ink_box_grows_outward_to_whole_pixels_and_never_past_its_limit() {
    let extent = TextExtent { left: -1.2, right: 20.1, ascent: 30.5, descent: 4.25, advance: 21.5 };
    let ink = InkBox::of(&extent, 72);
    assert_eq!(ink, InkBox { left: 1, top: 31, width: 20, height: 36, advance: 22 });
    let overhang = InkBox::of(&TextExtent { left: 2.5, ..extent }, 72);
    assert_eq!((overhang.left, overhang.width), (-3, 24));
    let huge = InkBox::of(&TextExtent { right: 500.0, ascent: 300.0, ..extent }, 72);
    assert_eq!((huge.width, huge.height), (72, 72));
}

#[test]
fn glyphs_are_drawn_once_however_many_atlases_hold_them() {
    let mut cache = GlyphCache::default();
    let mut drawn = Vec::new();
    let mut draw = |ch: char| {
        drawn.push(ch);
        synthetic_glyph(ch)
    };
    let first = cache.build_atlas("abca", AtlasScale::SYNTHETIC, &mut draw);
    let second = cache.build_atlas("cabd", AtlasScale::SYNTHETIC, &mut draw);
    assert_eq!(drawn, ['a', 'b', 'c', 'd'], "markers are never asked of the text drawer");
    assert_eq!(texels_of(&first, 'a'), texels_of(&second, 'a'));
}

#[test]
fn a_worlds_charset_holds_every_character_of_its_names_once_in_utf16_order() {
    let params = GenerateWorldParams {
        world_seed: 2031,
        template: Some(LandmassTemplate::Continents),
        aspect_preset: Some(MapAspectId::R16x9),
        target_cell_count: Some(2000),
        polity_count: Some(6),
        ..Default::default()
    };
    let mut state = generate_world(&params, &mut |_, _| {});
    state.settlements[0].name = "Ærøskøbing 😀".into();
    state.polities[0].name = "Łódzkie".into();
    state.provinces[0].name = "straße".into();
    state.rivers[0].name = "Río".into();
    let charset = world_atlas_charset(&state, ["Žďár \u{E010}"]);
    let has = |s: &str| s.chars().all(|c| charset.contains(c));
    assert!(has(DEFAULT_ASCII_CHARSET) && has(ARCHITECTURAL_LABEL_EXTRA_CHARS));
    assert!(has("Ærøskøbing 😀") && has("Łódzkie") && has("Río") && has("Žďár \u{E010}"));
    assert!(has("straße") && has("STRASSE"), "a province's name is also written in capitals");
    for s in &state.settlements {
        assert!(has(&s.name) && s.wards.iter().all(|w| has(&w.name)), "{}", s.name);
    }
    let units: Vec<Vec<u16>> = charset.chars().map(|c| c.encode_utf16(&mut [0; 2]).to_vec()).collect();
    assert!(units.windows(2).all(|w| w[0] < w[1]), "strictly ascending by UTF-16 code unit");
    let (emoji, private_use) = (charset.find('😀').expect("emoji"), charset.find('\u{E010}').expect("private use"));
    assert!(emoji < private_use, "a surrogate pair sorts before U+E000 and above");
}
