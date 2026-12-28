//! Centered region-label collision placement (`country-labels`, `province-labels`,
//! `municipality-labels`) shared by `labels_layout.rs`.

use super::labels::GpuLabelRecord;
use super::labels_layout::PlacedWorldSymbol;
use super::labels_monotonic::{BoxHashGrid, REALM_TITLE_SHIFTS};

pub(super) fn place_country_titles(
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

pub(super) fn place_centered_region_layer(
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
