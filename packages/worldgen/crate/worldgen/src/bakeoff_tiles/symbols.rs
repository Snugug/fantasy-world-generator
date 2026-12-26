//! SDF symbol buffer layout for `CountryLabels`, `CityLabels`, and `CityMicroLabels`.
//!
//! Emits 10-float vertices (`[anchor_x, anchor_y, off_x, off_y, u, v, font_size, halo_width,
//! priority, category]`) matching `SYMBOL_VERTEX_GLSL` / `SYMBOL_DEFAULT_FRAGMENT_GLSL` and
//! `bakeoff_wgsl/symbol.wgsl`.

use super::cache::SliceTileCache;
use super::city_layers::MicroLabelItem;
use super::symbol_layout::{
    compute_icon_box, emit_glyph_run, measure_text, settlement_zoom_scale, try_emit_centered, BoxCollisionIndex,
    CenteredSpec, SymbolAcc, PX_TO_TILE,
};
use super::types::{GlyphMetricsTable, GlyphRun, RawMesh, RANK_MARKER_CHARS};
use crate::tile_clip::{ClipBox, TileFrame, TILE_EXTENT};

const SYMBOL_BUF: f64 = 1024.0;
const SYMBOL_CLIP: ClipBox = ClipBox::with_buffer(SYMBOL_BUF);

#[inline]
fn in_symbol_buffer(pt: [f64; 2]) -> bool {
    pt[0] >= -SYMBOL_BUF && pt[0] <= TILE_EXTENT + SYMBOL_BUF && pt[1] >= -SYMBOL_BUF && pt[1] <= TILE_EXTENT + SYMBOL_BUF
}

struct CitySymbolSpec<'a> {
    pt: [f64; 2],
    in_tile: bool,
    name: &'a str,
    tier: u8,
    priority: f32,
    icon_size: f64,
    half_icon: f64,
    halo_width: f32,
    icon_cat: f32,
    text_cat: f32,
    marker_char: char,
    font_size: f64,
}

fn classify_city_label<'a>(name: &'a str, pt: [f64; 2], cat: f32, priority: f32) -> CitySymbolSpec<'a> {
    let rank = (cat.round() as i32).clamp(1, 4) as usize;
    let (icon_size, halo_width, font_size) = match rank {
        4 => (14.0, 3.2, 19.0),
        3 => (13.2, 3.0, 16.8),
        2 => (12.5, 2.7, 15.2),
        _ => (12.0, 2.6, 14.0),
    };
    CitySymbolSpec {
        pt,
        in_tile: pt[0] >= 0.0 && pt[0] < TILE_EXTENT && pt[1] >= 0.0 && pt[1] < TILE_EXTENT,
        name,
        tier: if rank >= 4 { 0 } else { 1 },
        priority,
        icon_size,
        half_icon: icon_size * 0.5,
        halo_width,
        icon_cat: 10.0 + cat,
        text_cat: cat,
        marker_char: RANK_MARKER_CHARS[rank - 1],
        font_size,
    }
}

fn label_candidates(pt: [f64; 2], half_icon: f64, fs: f64, total_adv: f64, zoom_grow: f64) -> [(f64, f64, [f64; 4]); 4] {
    let unit = zoom_grow * PX_TO_TILE;
    let half_w = (total_adv * 0.5 + 3.5) * unit;
    let side_gap = half_icon + 4.2;
    let side_min = (half_icon + 2.0) * unit;
    let side_out = (side_gap + total_adv + 3.8) * unit;
    let side_top = (fs * 0.48 + 2.0) * unit;
    let side_bot = (fs * 0.58 + 2.0) * unit;
    [
        (
            -total_adv * 0.5,
            -(half_icon + 3.6),
            [pt[0] - half_w, pt[1] - (half_icon + 3.6 + fs * 0.92 + 1.8) * unit, pt[0] + half_w, pt[1] - (half_icon + 1.8) * unit],
        ),
        (
            -total_adv * 0.5,
            half_icon + 3.4 + fs * 0.74,
            [pt[0] - half_w, pt[1] + (half_icon + 1.8) * unit, pt[0] + half_w, pt[1] + (half_icon + 3.4 + fs * 0.96 + 1.8) * unit],
        ),
        (side_gap, fs * 0.34, [pt[0] + side_min, pt[1] - side_top, pt[0] + side_out, pt[1] + side_bot]),
        (-(side_gap + total_adv), fs * 0.34, [pt[0] - side_out, pt[1] - side_top, pt[0] - side_min, pt[1] + side_bot]),
    ]
}

fn compile_country_labels(cache: &SliceTileCache, atlas: &GlyphMetricsTable, frame: &TileFrame, z: u32) -> RawMesh {
    let [lo, hi] = frame.normalized(SYMBOL_CLIP);
    let mut avoid = BoxCollisionIndex::default();
    let zoom_grow = settlement_zoom_scale(z);
    cache.grids.city_labels.for_each_in_box(lo, hi, |idx| {
        let c = &cache.city_labels[idx as usize];
        if c.category >= 4.0 {
            let pt = frame.to_tile([c.nx, c.ny]);
            if in_symbol_buffer(pt) {
                avoid.insert(compute_icon_box(pt, 7.0, zoom_grow));
            }
        }
    });
    let mut items: Vec<([f64; 2], &str, f32)> = Vec::new();
    cache.grids.country_labels.for_each_in_box(lo, hi, |idx| {
        let a = &cache.country_labels[idx as usize];
        if z >= a.min_zoom && !a.name.is_empty() {
            let pt = frame.to_tile([a.nx, a.ny]);
            if in_symbol_buffer(pt) {
                items.push((pt, a.name.as_str(), a.priority));
            }
        }
    });
    items.sort_by(|a, b| b.2.total_cmp(&a.2).then_with(|| a.1.cmp(b.1)));
    let mut acc = SymbolAcc::default();
    let mut tree = BoxCollisionIndex::default();
    let tracking = 2.4 * (21.0 / 24.0);
    for (pt, name, prio) in items {
        let spec = CenteredSpec {
            pt,
            text: name,
            font_size: 21.0,
            halo_width: 3.2,
            tracking,
            priority: prio,
            category: 5.0,
            collision_scale: 1.0,
        };
        try_emit_centered(&mut acc, atlas, &mut tree, Some(&avoid), &spec);
    }
    acc.into_raw()
}

fn place_city_icons<'a>(
    specs: Vec<CitySymbolSpec<'a>>,
    atlas: &GlyphMetricsTable,
    zoom_grow: f64,
    tree: &mut BoxCollisionIndex,
    acc: &mut SymbolAcc,
) -> Vec<CitySymbolSpec<'a>> {
    let mut accepted = Vec::with_capacity(specs.len());
    for s in specs {
        let ibox = compute_icon_box(s.pt, s.half_icon, zoom_grow);
        if tree.collides(ibox) {
            continue;
        }
        tree.insert(ibox);
        if s.in_tile {
            if let Some(g) = atlas.get(s.marker_char) {
                let h = s.half_icon as f32;
                acc.push_quad(
                    [s.pt[0] as f32, s.pt[1] as f32],
                    [-h, -h, h, h],
                    [g.u0, g.v0, g.u1, g.v1],
                    [s.icon_size as f32, s.halo_width, s.priority, s.icon_cat],
                );
            }
        }
        accepted.push(s);
    }
    accepted
}

fn compile_city_labels(cache: &SliceTileCache, atlas: &GlyphMetricsTable, frame: &TileFrame, z: u32) -> RawMesh {
    let [lo, hi] = frame.normalized(SYMBOL_CLIP);
    let mut specs: Vec<CitySymbolSpec<'_>> = Vec::new();
    cache.grids.city_labels.for_each_in_box(lo, hi, |idx| {
        let a = &cache.city_labels[idx as usize];
        if z >= a.min_zoom && !a.name.is_empty() {
            let pt = frame.to_tile([a.nx, a.ny]);
            if in_symbol_buffer(pt) {
                specs.push(classify_city_label(&a.name, pt, a.category, a.priority));
            }
        }
    });
    specs.sort_by(|a, b| a.tier.cmp(&b.tier).then_with(|| b.priority.total_cmp(&a.priority)).then_with(|| a.name.cmp(b.name)));

    let zoom_grow = settlement_zoom_scale(z);
    let mut tree = BoxCollisionIndex::default();
    let mut acc = SymbolAcc::default();
    let accepted = place_city_icons(specs, atlas, zoom_grow, &mut tree, &mut acc);

    for s in &accepted {
        let total_adv = measure_text(s.name, atlas, s.font_size, 0.0);
        let cands = label_candidates(s.pt, s.half_icon, s.font_size, total_adv, zoom_grow);
        let Some(&(sx, by, bx)) = cands.iter().find(|c| !tree.collides(c.2)) else { continue };
        tree.insert(bx);
        if s.in_tile {
            let params = [s.font_size as f32, s.halo_width, s.priority, s.text_cat];
            emit_glyph_run(
                &mut acc, atlas, s.pt,
                GlyphRun { text: s.name, start_x: sx, baseline_y: by, font_size: s.font_size, tracking: 0.0 }, params,
            );
        }
    }
    acc.into_raw()
}

fn compile_micro_labels(items: &[MicroLabelItem], atlas: &GlyphMetricsTable, z: u32) -> RawMesh {
    if items.is_empty() {
        return RawMesh::default();
    }
    let mut order: Vec<usize> = (0..items.len()).filter(|&i| z >= items[i].min_zoom).collect();
    order.sort_by(|&a, &b| items[b].priority.total_cmp(&items[a].priority).then_with(|| items[a].text.cmp(&items[b].text)));
    let mut tree = BoxCollisionIndex::default();
    let mut acc = SymbolAcc::default();
    for i in order {
        let item = &items[i];
        let upper;
        let text = if item.is_ward {
            upper = item.text.to_uppercase();
            upper.as_str()
        } else {
            item.text.as_str()
        };
        let spec = CenteredSpec {
            pt: [item.x, item.y],
            text,
            font_size: if item.is_ward { 15.5 } else { 16.5 },
            halo_width: if item.is_ward { 2.8 } else { 2.9 },
            tracking: if item.is_ward { 1.8 } else { 0.35 },
            priority: item.priority,
            category: if item.is_ward { 20.0 } else { 21.0 },
            collision_scale: 0.95,
        };
        try_emit_centered(&mut acc, atlas, &mut tree, None, &spec);
    }
    acc.into_raw()
}

/// Compiles all 3 representative symbol layers (`CountryLabels`, `CityLabels`, `CityMicroLabels`).
pub fn compile_symbol_layers(
    cache: &SliceTileCache,
    atlas: &GlyphMetricsTable,
    micro_labels: &[MicroLabelItem],
    z: u32,
    x: u32,
    y: u32,
) -> (RawMesh, RawMesh, RawMesh) {
    let frame = TileFrame::new(z, x, y);
    let country = compile_country_labels(cache, atlas, &frame, z);
    let city = compile_city_labels(cache, atlas, &frame, z);
    let micro = compile_micro_labels(micro_labels, atlas, z);
    (country, city, micro)
}
