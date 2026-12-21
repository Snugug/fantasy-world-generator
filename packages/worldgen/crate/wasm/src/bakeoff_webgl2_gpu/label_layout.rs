//! Pure zoom-visibility, zoom-scale, screen-box, bucket-mapping, and cache-key helpers for
//! `LabelCullGrid`.

use fmg_worldgen::bakeoff_world_gpu::{GpuLabelRecord, StudioLayerId};

/// Number of `f32` values packed per surviving symbol in `visible_symbols_snapshot()`.
pub const DRAWN_SYMBOL_STRIDE: usize = 12;
/// Number of world-level symbol layers sharing `WorldGpuLabels`.
pub const WORLD_SYMBOL_LAYER_COUNT: usize = 9;

/// Surviving drawn symbol record packed into `visible_symbols_snapshot()` (12 `f32` per entry).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct DrawnSymbolBox {
    pub left_css: f32,
    pub top_css: f32,
    pub right_css: f32,
    pub bottom_css: f32,
    pub anchor_x_css: f32,
    pub anchor_y_css: f32,
    pub lon: f32,
    pub lat: f32,
    pub category: u32,
    pub layer_id: u32,
    pub entity_id: u32,
    pub symbol_kind: u32,
}

/// Maps one of the 9 world symbol `StudioLayerId`s to its bucket index (`0..9`).
#[inline]
pub const fn world_symbol_bucket(layer_id: u32) -> Option<usize> {
    match layer_id {
        x if x == StudioLayerId::MunicipalityLabels as u32 => Some(0),
        x if x == StudioLayerId::ProvinceLabels as u32 => Some(1),
        x if x == StudioLayerId::NaturalLandmarks as u32 => Some(2),
        x if x == StudioLayerId::Volcanoes as u32 => Some(3),
        x if x == StudioLayerId::WaterfallLabels as u32 => Some(4),
        x if x == StudioLayerId::CountryLabels as u32 => Some(5),
        x if x == StudioLayerId::CityLabels as u32 => Some(6),
        x if x == StudioLayerId::MinesQuarries as u32 => Some(7),
        x if x == StudioLayerId::RuralSites as u32 => Some(8),
        _ => None,
    }
}

#[inline]
fn smoothstep(edge0: f32, edge1: f32, x: f32) -> f32 {
    let t = ((x - edge0) / (edge1 - edge0)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

/// Exact zoom scale factor matching `SYMBOL_VS` (`glsl_scene.rs`).
#[inline]
pub fn label_zoom_scale(cat: u32, zoom: f32) -> f32 {
    let mix = |a: f32, b: f32, t: f32| a + (b - a) * t;
    match cat {
        5 => mix(1.0, 1.38, smoothstep(3.5, 8.0, zoom)),
        6 => mix(1.0, 1.34, smoothstep(4.0, 10.0, zoom)),
        7 => mix(1.0, 1.34, smoothstep(5.5, 12.0, zoom)),
        20..=29 => mix(1.0, 1.38, smoothstep(13.5, 18.0, zoom)),
        _ => mix(1.0, 1.48, smoothstep(4.0, 12.0, zoom)),
    }
}

#[inline]
const fn layer_min_zoom(layer_id: u32) -> f32 {
    match layer_id {
        x if x == StudioLayerId::MunicipalityLabels as u32 => 6.0,
        x if x == StudioLayerId::ProvinceLabels as u32 => 4.0,
        x if x == StudioLayerId::WaterfallLabels as u32 => 5.5,
        x if x == StudioLayerId::CityMicroLabels as u32 => 14.0,
        _ => 0.0,
    }
}

/// Exact category + layer zoom visibility matching `SYMBOL_FS` across all 10 symbol layers.
#[inline]
pub fn label_zoom_visible(rec: &GpuLabelRecord, zoom: f32) -> bool {
    if zoom < rec.min_zoom || zoom > rec.max_zoom || zoom < layer_min_zoom(rec.layer_id) {
        return false;
    }
    match rec.category {
        1..=4 => zoom < 14.5,
        5 => true,
        6 => (4.8..12.5).contains(&zoom),
        7 => (5.8..13.5).contains(&zoom),
        11..=14 => zoom < 11.0,
        20 => zoom >= 14.0,
        21..=29 => zoom >= 15.0,
        30..=39 => true,
        40..=45 => (6.5..14.0).contains(&zoom),
        50..=59 => zoom < 14.0,
        60..=63 => zoom >= 4.0,
        70..=73 => true,
        _ => true,
    }
}

/// Computes the default CSS-pixel bounding box `[x0, y0, x1, y1]` of a `GpuLabelRecord` around
/// `(sx, sy)` (centered for region/icon/micro records; default `above` slot for point text).
#[inline]
pub fn label_screen_box(rec: &GpuLabelRecord, sx: f64, sy: f64, zoom: f32) -> [f64; 4] {
    let sc = f64::from(label_zoom_scale(rec.category, zoom));
    let hw = f64::from(rec.half_w_px) * sc;
    let hh = f64::from(rec.half_h_px) * sc;
    let half_icon: Option<f64> = match rec.category {
        4 => Some(7.0),
        3 => Some(6.6),
        2 => Some(6.25),
        1 => Some(6.0),
        30..=31 | 60..=63 => Some(6.4),
        40..=45 => Some(6.5),
        _ => None,
    };
    if let Some(hi) = half_icon {
        let top = sy - (hi + 3.6 + f64::from(rec.half_h_px) * 1.45) * sc;
        let bot = sy - (hi + 1.8) * sc;
        [sx - hw, top, sx + hw, bot]
    } else {
        [sx - hw, sy - hh, sx + hw, sy + hh]
    }
}

/// Tight glyph-quad bounding box offset `[min_x, min_y, max_x, max_y]` (unscaled CSS px) for
/// `DrawnSymbolBox` hit-testing and focus frames, stripping collision-avoidance padding from
/// centered region titles (`country`, `province`, `municipality`) to match `c71a779d`.
#[inline]
pub fn drawn_symbol_box_off(rec: &GpuLabelRecord, box_off: [f32; 4]) -> [f64; 4] {
    let region_fs = match rec.category {
        5 => Some(21.0_f64),
        6 => Some(15.5_f64),
        7 => Some(12.8_f64),
        _ => None,
    };
    if let Some(fs) = region_fs {
        let adv = f64::from(rec.text_advance_px());
        if adv > 0.0 {
            let dy = 0.5 * (f64::from(box_off[1]) + f64::from(box_off[3]));
            return [-adv * 0.5, dy - fs * 0.45, adv * 0.5, dy + fs * 0.40];
        }
    }
    [f64::from(box_off[0]), f64::from(box_off[1]), f64::from(box_off[2]), f64::from(box_off[3])]
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct LayoutCacheKey {
    z_q: i32,
    visibility_mask: u64,
    records_ptr: usize,
    records_len: usize,
    first_sig: u64,
    last_sig: u64,
}

#[inline]
fn record_sig(r: &GpuLabelRecord) -> u64 {
    let a = (u64::from(r.entity_id) << 32) | (u64::from(r.layer_id) << 16) | u64::from(r.category);
    let b = (u64::from(r.first_index) << 32) | u64::from(r.anchor_nx.to_bits());
    a ^ b.rotate_left(17) ^ u64::from(r.priority.to_bits()).rotate_left(7)
}

pub(super) fn cache_key_for(z_q: i32, visibility_mask: u64, records: &[GpuLabelRecord]) -> LayoutCacheKey {
    let first_sig = records.first().map_or(0, record_sig);
    let last_sig = records.last().map_or(0, record_sig);
    LayoutCacheKey {
        z_q,
        visibility_mask,
        records_ptr: records.as_ptr() as usize,
        records_len: records.len(),
        first_sig,
        last_sig,
    }
}
