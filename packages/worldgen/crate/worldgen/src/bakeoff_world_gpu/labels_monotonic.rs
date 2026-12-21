//! Global zoom-monotonic icon visibility solver (`solve_monotonic_icon_zooms`), exact `f64`
//! spatial-hash collision index (`BoxHashGrid`), and shared cartographic placement geometry
//! matching the `c71a779d` baseline (`compute-monotonic-icon-zooms.ts`, `point-label-placement.ts`,
//! `emit-centered-text.ts`).

use super::studio_layers::StudioLayerId;
use rustc_hash::FxHashMap;

/// Logical CSS pixels per Mercator tile (world Mercator pixels at zoom `z` = `512 * 2^z`).
pub const TILE_CSS_PX: f64 = 512.0;
/// Maximum integer zoom solved by global monotonic icon collision (`0..=14`).
pub const MAX_MONOTONIC_ZOOM: u32 = 14;
/// Vertical shift multipliers (in title half-heights) for `country-labels` dodging capital stars.
pub const REALM_TITLE_SHIFTS: [f64; 5] = [0.0, -2.0, 2.0, -3.0, 3.0];

const MAX_CELLS_PER_BOX: usize = 16;

/// Exact match to `SYMBOL_VS` / `settlementZoomScale`: `mix(1.0, 1.48, smoothstep(4.0, 12.0, z))`.
#[inline]
pub fn settlement_zoom_scale(zoom: f64) -> f64 {
    let t = ((zoom - 4.0) / 8.0).clamp(0.0, 1.0);
    1.0 + 0.48 * t * t * (3.0 - 2.0 * t)
}

/// Canonical point-symbol layer priority rank (`0..6`) matching `c71a779d`:
/// `city-labels -> volcanoes -> waterfall-labels -> natural-landmarks -> mines-quarries -> rural-sites`.
#[inline]
pub const fn point_layer_rank(layer_id: u32) -> Option<u8> {
    match layer_id {
        x if x == StudioLayerId::CityLabels as u32 => Some(0),
        x if x == StudioLayerId::Volcanoes as u32 => Some(1),
        x if x == StudioLayerId::WaterfallLabels as u32 => Some(2),
        x if x == StudioLayerId::NaturalLandmarks as u32 => Some(3),
        x if x == StudioLayerId::MinesQuarries as u32 => Some(4),
        x if x == StudioLayerId::RuralSites as u32 => Some(5),
        _ => None,
    }
}

/// Returns `true` for primary point layers (`city-labels` and `volcanoes`) whose labels fall back
/// to `primary_tree` so dense secondary icons never suppress city or volcano names.
#[inline]
pub const fn is_primary_point_layer(layer_id: u32) -> bool {
    layer_id == StudioLayerId::CityLabels as u32 || layer_id == StudioLayerId::Volcanoes as u32
}

/// Unscaled CSS-px half-size of a point symbol's analytical SDF icon keyed by text category.
#[inline]
pub const fn point_half_icon(text_cat: u32) -> f64 {
    match text_cat {
        4 => 7.0,
        3 => 6.6,
        2 => 6.25,
        1 => 6.0,
        30..=31 | 60..=63 => 6.4,
        40..=44 => 6.5,
        _ => 6.0,
    }
}

/// Unscaled CSS-px font size of a point symbol's text run keyed by text category.
#[inline]
pub const fn point_font_size(text_cat: u32) -> f64 {
    match text_cat {
        4 => 19.0,
        3 => 16.8,
        2 => 15.2,
        1 => 14.0,
        31 => 13.0,
        30 => 12.4,
        60..=63 => 12.5,
        40..=44 => 12.2,
        _ => 14.0,
    }
}

/// Unscaled CSS-px `(cursor_start_x, baseline_y)` offsets for all 4 cartographic point label
/// placements (`above`, `below`, `right`, `left`), matching `point-label-placement.ts`.
#[inline]
pub fn point_label_text_origins(half_icon: f64, font_size: f64, total_advance: f64) -> [(f64, f64); 4] {
    let side_gap = half_icon + 4.2;
    [
        (-total_advance * 0.5, -(half_icon + 3.6)),
        (-total_advance * 0.5, half_icon + 3.4 + font_size * 0.74),
        (side_gap, font_size * 0.34),
        (-(side_gap + total_advance), font_size * 0.34),
    ]
}

/// Unscaled CSS-px collision boxes `[min_x, min_y, max_x, max_y]` relative to anchor for all 4
/// cartographic point label placements (`above`, `below`, `right`, `left`).
#[inline]
pub fn point_label_candidate_boxes(text_cat: u32, total_advance: f64) -> [[f64; 4]; 4] {
    let hi = point_half_icon(text_cat);
    let fs = point_font_size(text_cat);
    let hw = total_advance * 0.5 + 3.5;
    let side_gap = hi + 4.2;
    let side_min = hi + 2.0;
    let side_outer = side_gap + total_advance + 3.8;
    let side_top = fs * 0.48 + 2.0;
    let side_bot = fs * 0.58 + 2.0;
    [
        [-hw, -(hi + 3.6 + fs * 0.92 + 1.8), hw, -(hi + 1.8)],
        [-hw, hi + 1.8, hw, hi + 3.4 + fs * 0.96 + 1.8],
        [side_min, -side_top, side_outer, side_bot],
        [-side_outer, -side_top, -side_min, side_bot],
    ]
}

#[inline]
fn cell_key(gx: i32, gy: i32) -> u64 {
    ((gx as u32 as u64) << 32) | (gy as u32 as u64)
}

#[inline]
fn aabb_overlaps(a: [f64; 4], b: [f64; 4]) -> bool {
    a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1]
}

/// Exact floating-point AABB spatial hash grid (matching `c71a779d:BoxCollisionIndex`).
#[derive(Clone, Debug)]
pub struct BoxHashGrid {
    inv_cell: f64,
    boxes: Vec<[f64; 4]>,
    buckets: FxHashMap<u64, Vec<u32>>,
    large: Vec<u32>,
}

impl Default for BoxHashGrid {
    fn default() -> Self {
        Self::new(32.0)
    }
}

impl BoxHashGrid {
    pub fn new(cell_size: f64) -> Self {
        Self {
            inv_cell: 1.0 / cell_size.max(1.0),
            boxes: Vec::new(),
            buckets: FxHashMap::default(),
            large: Vec::new(),
        }
    }

    pub fn clear(&mut self) {
        self.boxes.clear();
        self.buckets.clear();
        self.large.clear();
    }

    pub fn insert(&mut self, b: [f64; 4]) {
        let id = self.boxes.len() as u32;
        self.boxes.push(b);
        let gx0 = (b[0] * self.inv_cell).floor() as i32;
        let gx1 = (b[2] * self.inv_cell).floor() as i32;
        let gy0 = (b[1] * self.inv_cell).floor() as i32;
        let gy1 = (b[3] * self.inv_cell).floor() as i32;
        let span_x = (i64::from(gx1) - i64::from(gx0) + 1).max(0) as usize;
        let span_y = (i64::from(gy1) - i64::from(gy0) + 1).max(0) as usize;
        if span_x.saturating_mul(span_y) > MAX_CELLS_PER_BOX {
            self.large.push(id);
            return;
        }
        for gy in gy0..=gy1 {
            for gx in gx0..=gx1 {
                self.buckets.entry(cell_key(gx, gy)).or_default().push(id);
            }
        }
    }

    pub fn collides(&self, b: [f64; 4]) -> bool {
        for &id in &self.large {
            if aabb_overlaps(b, self.boxes[id as usize]) {
                return true;
            }
        }
        let gx0 = (b[0] * self.inv_cell).floor() as i32;
        let gx1 = (b[2] * self.inv_cell).floor() as i32;
        let gy0 = (b[1] * self.inv_cell).floor() as i32;
        let gy1 = (b[3] * self.inv_cell).floor() as i32;
        let span_x = (i64::from(gx1) - i64::from(gx0) + 1).max(0) as usize;
        let span_y = (i64::from(gy1) - i64::from(gy0) + 1).max(0) as usize;
        if span_x.saturating_mul(span_y) > MAX_CELLS_PER_BOX * 4 {
            return self.boxes.iter().any(|&other| aabb_overlaps(b, other));
        }
        for gy in gy0..=gy1 {
            for gx in gx0..=gx1 {
                if let Some(list) = self.buckets.get(&cell_key(gx, gy)) {
                    for &id in list {
                        if aabb_overlaps(b, self.boxes[id as usize]) {
                            return true;
                        }
                    }
                }
            }
        }
        false
    }
}

/// One point-icon candidate for global monotonic zoom solving across `z = 0..=14`.
#[derive(Clone, Copy, Debug)]
pub struct MonotonicCandidate {
    pub nx: f64,
    pub ny: f64,
    pub base_min_zoom: u32,
    pub layer_rank: u8,
    pub priority: f64,
    pub feature_index: u32,
    pub base_rad_px: f64,
    pub appear_zoom: u32,
}

/// Computes a globally consistent, strictly zoom-monotonic `appear_zoom` (`0..=15`) for every
/// point icon across all 6 point symbol layers (`city-labels -> volcanoes -> waterfall-labels ->
/// natural-landmarks -> mines-quarries -> rural-sites`).
pub fn solve_monotonic_icon_zooms(candidates: &mut [MonotonicCandidate]) {
    if candidates.is_empty() {
        return;
    }
    let mut order: Vec<usize> = (0..candidates.len()).collect();
    order.sort_by(|&ai, &bi| {
        let (a, b) = (&candidates[ai], &candidates[bi]);
        a.base_min_zoom
            .cmp(&b.base_min_zoom)
            .then_with(|| a.layer_rank.cmp(&b.layer_rank))
            .then_with(|| b.priority.total_cmp(&a.priority))
            .then_with(|| a.feature_index.cmp(&b.feature_index))
    });
    for c in candidates.iter_mut() {
        c.appear_zoom = MAX_MONOTONIC_ZOOM + 1;
    }

    let mut placed: Vec<usize> = Vec::with_capacity(candidates.len());
    let mut unplaced: Vec<usize> = order;
    let mut still_unplaced: Vec<usize> = Vec::with_capacity(unplaced.len());
    let mut tree = BoxHashGrid::new(32.0);

    for z in 0..=MAX_MONOTONIC_ZOOM {
        if unplaced.is_empty() {
            break;
        }
        let world_px = TILE_CSS_PX * 2.0_f64.powi(z as i32);
        let scale = settlement_zoom_scale(f64::from(z));
        tree.clear();
        for &pi in &placed {
            let p = &candidates[pi];
            let (x, y, r) = (p.nx * world_px, p.ny * world_px, p.base_rad_px * scale);
            tree.insert([x - r, y - r, x + r, y + r]);
        }

        still_unplaced.clear();
        for &ci in &unplaced {
            let c = &candidates[ci];
            if c.base_min_zoom > z {
                still_unplaced.push(ci);
                continue;
            }
            let (x, y, r) = (c.nx * world_px, c.ny * world_px, c.base_rad_px * scale);
            let b = [x - r, y - r, x + r, y + r];
            if tree.collides(b) {
                still_unplaced.push(ci);
            } else {
                candidates[ci].appear_zoom = z;
                tree.insert(b);
                placed.push(ci);
            }
        }
        std::mem::swap(&mut unplaced, &mut still_unplaced);
    }
}
