//! Deterministic quantized-zoom (`z_q = floor(zoom)`) exact world-pixel label layout solver
//! shared by `fmg-wasm` (`LabelCullGrid`) and `fmg-worldgen` invariant tests.
//!
//! Guarantees 100% parity with `c71a779d`:
//! - Exact `f64` world-pixel collision at `z_q` (zero pan flicker, zero fractional-zoom flicker,
//!   zero viewport-edge popping, zero self-collision);
//! - Strict two-phase icon-before-text layout across the 6 point layers (`city-labels ->
//!   volcanoes -> waterfall-labels -> natural-landmarks -> mines-quarries -> rural-sites`);
//! - 4-way point label placement (`above -> below -> right -> left`) with `primary_tree` fallback
//!   for `city-labels` and `volcanoes`;
//! - Separate collision trees for `country-labels` (dodging capital stars via `REALM_TITLE_SHIFTS`),
//!   `province-labels`, and `municipality-labels`.

use super::labels::{GpuLabelRecord, SYMBOL_KIND_ICON, SYMBOL_KIND_TEXT};
use super::labels_monotonic::{
    is_primary_point_layer, point_label_candidate_boxes, point_layer_rank, settlement_zoom_scale,
    BoxHashGrid, REALM_TITLE_SHIFTS, TILE_CSS_PX,
};
use super::studio_layers::StudioLayerId;
use rustc_hash::FxHashSet;

/// One surviving world symbol placement solved at quantized integer zoom `z_q`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PlacedWorldSymbol {
    /// Index into `WorldGpuLabels::records`.
    pub rec_idx: u32,
    /// `StudioLayerId as u32`.
    pub layer_id: u32,
    /// Chosen pre-baked placement slot (`0..4` for point text, `0..5` for country titles, `0` else).
    pub placement: u8,
    /// Unscaled CSS-px bounding box `[min_x, min_y, max_x, max_y]` relative to `(anchor_nx, anchor_ny)`.
    pub box_off: [f32; 4],
}

/// Cached world symbol layout solved once per `(z_q, visibility_mask)`.
#[derive(Clone, Debug, Default)]
pub struct SolvedWorldLayout {
    pub z_q: i32,
    pub visibility_mask: u64,
    pub placed: Vec<PlacedWorldSymbol>,
}

struct PartitionedRecords {
    point_icons: Vec<u32>,
    point_texts: Vec<u32>,
    countries: Vec<u32>,
    provinces: Vec<u32>,
    municipalities: Vec<u32>,
    has_point_icon: FxHashSet<(u32, u32)>,
}

fn partition_visible_records(records: &[GpuLabelRecord], visibility_mask: u64) -> PartitionedRecords {
    let mut out = PartitionedRecords {
        point_icons: Vec::new(),
        point_texts: Vec::new(),
        countries: Vec::new(),
        provinces: Vec::new(),
        municipalities: Vec::new(),
        has_point_icon: FxHashSet::default(),
    };
    for (idx, rec) in records.iter().enumerate() {
        if rec.index_count == 0 || rec.layer_id >= 64 || (visibility_mask & (1u64 << rec.layer_id)) == 0 {
            continue;
        }
        let i = idx as u32;
        if point_layer_rank(rec.layer_id).is_some() {
            if rec.symbol_kind == SYMBOL_KIND_ICON {
                out.has_point_icon.insert((rec.layer_id, rec.entity_id));
                out.point_icons.push(i);
            } else {
                out.point_texts.push(i);
            }
        } else if rec.layer_id == StudioLayerId::CountryLabels as u32 {
            out.countries.push(i);
        } else if rec.layer_id == StudioLayerId::ProvinceLabels as u32 {
            out.provinces.push(i);
        } else if rec.layer_id == StudioLayerId::MunicipalityLabels as u32 {
            out.municipalities.push(i);
        }
    }
    out
}

fn sort_point_indices(indices: &mut [u32], records: &[GpuLabelRecord]) {
    indices.sort_by(|&ai, &bi| {
        let (a, b) = (&records[ai as usize], &records[bi as usize]);
        let ra = point_layer_rank(a.layer_id).unwrap_or(255);
        let rb = point_layer_rank(b.layer_id).unwrap_or(255);
        ra.cmp(&rb)
            .then_with(|| b.priority.total_cmp(&a.priority))
            .then_with(|| a.feature_order().cmp(&b.feature_order()))
            .then_with(|| a.first_index.cmp(&b.first_index))
    });
}

fn sort_region_indices(indices: &mut [u32], records: &[GpuLabelRecord]) {
    indices.sort_by(|&ai, &bi| {
        let (a, b) = (&records[ai as usize], &records[bi as usize]);
        b.priority
            .total_cmp(&a.priority)
            .then_with(|| a.feature_order().cmp(&b.feature_order()))
            .then_with(|| a.first_index.cmp(&b.first_index))
    });
}

struct PointTrees {
    full: BoxHashGrid,
    primary: BoxHashGrid,
    capitals: BoxHashGrid,
    accepted_anchors: FxHashSet<(u32, u32)>,
}

fn place_point_icons(
    records: &[GpuLabelRecord],
    icon_indices: &[u32],
    z_q: i32,
    world_px: f64,
    zoom_grow: f64,
    trees: &mut PointTrees,
    out: &mut Vec<PlacedWorldSymbol>,
) {
    for &idx in icon_indices {
        let rec = &records[idx as usize];
        if (rec.min_zoom.floor() as i32) > z_q {
            continue;
        }
        let wx = f64::from(rec.anchor_nx) * world_px;
        let wy = f64::from(rec.anchor_ny) * world_px;
        let hw = f64::from(rec.half_w_px);
        let hh = f64::from(rec.half_h_px);
        let box_w = [wx - hw * zoom_grow, wy - hh * zoom_grow, wx + hw * zoom_grow, wy + hh * zoom_grow];
        if !rec.is_monotonic() && trees.full.collides(box_w) {
            continue;
        }
        trees.full.insert(box_w);
        if is_primary_point_layer(rec.layer_id) {
            trees.primary.insert(box_w);
        }
        if rec.layer_id == StudioLayerId::CityLabels as u32 && rec.category == 14 {
            trees.capitals.insert(box_w);
        }
        trees.accepted_anchors.insert((rec.layer_id, rec.entity_id));
        out.push(PlacedWorldSymbol {
            rec_idx: idx,
            layer_id: rec.layer_id,
            placement: 0,
            box_off: [-rec.half_w_px, -rec.half_h_px, rec.half_w_px, rec.half_h_px],
        });
    }
}

fn choose_point_text_slot(
    wx: f64,
    wy: f64,
    zoom_grow: f64,
    cands: &[[f64; 4]; 4],
    n_cands: usize,
    primary: bool,
    trees: &PointTrees,
) -> Option<(usize, [f64; 4])> {
    for (k, &off) in cands.iter().take(n_cands).enumerate() {
        let b = [wx + off[0] * zoom_grow, wy + off[1] * zoom_grow, wx + off[2] * zoom_grow, wy + off[3] * zoom_grow];
        if !trees.full.collides(b) {
            return Some((k, b));
        }
    }
    if primary {
        for (k, &off) in cands.iter().take(n_cands).enumerate() {
            let b = [wx + off[0] * zoom_grow, wy + off[1] * zoom_grow, wx + off[2] * zoom_grow, wy + off[3] * zoom_grow];
            if !trees.primary.collides(b) {
                return Some((k, b));
            }
        }
    }
    None
}

fn place_point_texts(
    records: &[GpuLabelRecord],
    text_indices: &[u32],
    has_point_icon: &FxHashSet<(u32, u32)>,
    z_q: i32,
    world_px: f64,
    zoom_grow: f64,
    trees: &mut PointTrees,
    out: &mut Vec<PlacedWorldSymbol>,
) {
    for &idx in text_indices {
        let rec = &records[idx as usize];
        if rec.symbol_kind != SYMBOL_KIND_TEXT || (rec.min_zoom.floor() as i32) > z_q {
            continue;
        }
        let key = (rec.layer_id, rec.entity_id);
        if has_point_icon.contains(&key) && !trees.accepted_anchors.contains(&key) {
            continue;
        }
        let wx = f64::from(rec.anchor_nx) * world_px;
        let wy = f64::from(rec.anchor_ny) * world_px;
        let cands = point_label_candidate_boxes(rec.category, f64::from(rec.text_advance_px()));
        let n_cands = if rec.placement_count() >= 4 { 4 } else { 1 };
        let primary = is_primary_point_layer(rec.layer_id);
        let Some((slot, box_w)) = choose_point_text_slot(wx, wy, zoom_grow, &cands, n_cands, primary, trees) else {
            continue;
        };
        trees.full.insert(box_w);
        if primary {
            trees.primary.insert(box_w);
        }
        let off = cands[slot];
        out.push(PlacedWorldSymbol {
            rec_idx: idx,
            layer_id: rec.layer_id,
            placement: slot as u8,
            box_off: [off[0] as f32, off[1] as f32, off[2] as f32, off[3] as f32],
        });
    }
}

fn place_country_titles(
    records: &[GpuLabelRecord],
    country_indices: &[u32],
    z_q: i32,
    world_px: f64,
    capitals: &BoxHashGrid,
    out: &mut Vec<PlacedWorldSymbol>,
) {
    let mut country_tree = BoxHashGrid::new(32.0);
    for &idx in country_indices {
        let rec = &records[idx as usize];
        if (rec.min_zoom.floor() as i32) > z_q {
            continue;
        }
        let wx = f64::from(rec.anchor_nx) * world_px;
        let wy = f64::from(rec.anchor_ny) * world_px;
        let hw = f64::from(rec.half_w_px);
        let hh = f64::from(rec.half_h_px);
        let n_shifts = if rec.placement_count() >= REALM_TITLE_SHIFTS.len() as u32 {
            REALM_TITLE_SHIFTS.len()
        } else {
            1
        };
        let mut chosen_slot = 0usize;
        for (k, &mult) in REALM_TITLE_SHIFTS.iter().take(n_shifts).enumerate() {
            let dy = mult * hh;
            let b = [wx - hw, wy + dy - hh, wx + hw, wy + dy + hh];
            if !capitals.collides(b) && !country_tree.collides(b) {
                chosen_slot = k;
                break;
            }
        }
        let dy = REALM_TITLE_SHIFTS[chosen_slot] * hh;
        let b = [wx - hw, wy + dy - hh, wx + hw, wy + dy + hh];
        if country_tree.collides(b) {
            continue;
        }
        country_tree.insert(b);
        out.push(PlacedWorldSymbol {
            rec_idx: idx,
            layer_id: rec.layer_id,
            placement: chosen_slot as u8,
            box_off: [-rec.half_w_px, (dy - hh) as f32, rec.half_w_px, (dy + hh) as f32],
        });
    }
}

fn place_centered_region_layer(
    records: &[GpuLabelRecord],
    indices: &[u32],
    z_q: i32,
    world_px: f64,
    out: &mut Vec<PlacedWorldSymbol>,
) {
    let mut tree = BoxHashGrid::new(32.0);
    for &idx in indices {
        let rec = &records[idx as usize];
        if (rec.min_zoom.floor() as i32) > z_q {
            continue;
        }
        let wx = f64::from(rec.anchor_nx) * world_px;
        let wy = f64::from(rec.anchor_ny) * world_px;
        let hw = f64::from(rec.half_w_px);
        let hh = f64::from(rec.half_h_px);
        let b = [wx - hw, wy - hh, wx + hw, wy + hh];
        if tree.collides(b) {
            continue;
        }
        tree.insert(b);
        out.push(PlacedWorldSymbol {
            rec_idx: idx,
            layer_id: rec.layer_id,
            placement: 0,
            box_off: [-rec.half_w_px, -rec.half_h_px, rec.half_w_px, rec.half_h_px],
        });
    }
}

/// Solves deterministic global world-pixel symbol placement at quantized integer zoom `z_q`
/// for all 9 world symbol layers enabled in `visibility_mask`.
pub fn solve_world_label_layout(
    records: &[GpuLabelRecord],
    z_q: i32,
    visibility_mask: u64,
) -> SolvedWorldLayout {
    let z_clamped = z_q.clamp(0, 22);
    let world_px = TILE_CSS_PX * 2.0_f64.powi(z_clamped);
    let zoom_grow = settlement_zoom_scale(f64::from(z_clamped));

    let mut part = partition_visible_records(records, visibility_mask);
    sort_point_indices(&mut part.point_icons, records);
    sort_point_indices(&mut part.point_texts, records);
    sort_region_indices(&mut part.countries, records);
    sort_region_indices(&mut part.provinces, records);
    sort_region_indices(&mut part.municipalities, records);

    let mut placed = Vec::with_capacity(
        part.point_icons.len() + part.point_texts.len() + part.countries.len() + part.provinces.len() + part.municipalities.len(),
    );
    let mut trees = PointTrees {
        full: BoxHashGrid::new(32.0),
        primary: BoxHashGrid::new(32.0),
        capitals: BoxHashGrid::new(32.0),
        accepted_anchors: FxHashSet::default(),
    };

    place_point_icons(records, &part.point_icons, z_clamped, world_px, zoom_grow, &mut trees, &mut placed);
    place_point_texts(
        records,
        &part.point_texts,
        &part.has_point_icon,
        z_clamped,
        world_px,
        zoom_grow,
        &mut trees,
        &mut placed,
    );
    place_country_titles(records, &part.countries, z_clamped, world_px, &trees.capitals, &mut placed);
    place_centered_region_layer(records, &part.provinces, z_clamped, world_px, &mut placed);
    place_centered_region_layer(records, &part.municipalities, z_clamped, world_px, &mut placed);

    SolvedWorldLayout { z_q: z_clamped, visibility_mask, placed }
}
