//! Local meter-space clipping and bank-margin queries for `River.channels` and `River.water_polygons`
//! inside `CitySiteContext`, preserving island kinds (excluding floodable gravel bars / estuary
//! shoals) and computing per-segment polygon coverage + per-vertex tapered half-widths.

use super::clip_world_ring_to_local_box::point_in_ring_with_bbox;
use super::get_world_water_index::MeterRingWithBbox;
pub(crate) use super::local_river_extract::{extract_local_rivers_and_polys, extract_local_rivers_and_polys_at};
use crate::core::RiverIslandKind;
use crate::gen::city::geom_helpers::{dist_point_to_segment_sq, Pt};

#[derive(Clone, Debug)]
pub struct LocalRiverWaterPoly {
    pub river_id: u32,
    pub outer: MeterRingWithBbox,
    pub islands: Vec<MeterRingWithBbox>,
    pub island_kinds: Vec<RiverIslandKind>,
    /// True only for permanent habitable islands (excludes `GravelBar` and small tidal estuary shoals).
    pub island_habitable: Vec<bool>,
    pub max_mouth_blend: f64,
}

pub(super) fn poly_area_abs(ring: &[Pt]) -> f64 {
    let n = ring.len();
    if n < 3 {
        return 0.0;
    }
    let mut sum = 0.0;
    for i in 0..n {
        let a = ring[i];
        let b = ring[(i + 1) % n];
        sum += a[0] * b[1] - b[0] * a[1];
    }
    (sum * 0.5).abs()
}

fn near_ring_edges(ring: &[Pt], x: f64, y: f64, margin_sq: f64) -> bool {
    let n = ring.len();
    if n < 2 {
        return false;
    }
    for i in 0..n {
        let a = ring[i];
        let b = ring[(i + 1) % n];
        if dist_point_to_segment_sq(x, y, a[0], a[1], b[0], b[1]) <= margin_sq {
            return true;
        }
    }
    false
}

/// True if `(x, y)` lies inside a clipped river water polygon (excluding habitable non-shoal
/// island holes) OR within `extra_margin_m` of any river bank / habitable island shore edge.
pub fn point_in_local_river_polys(polys: &[LocalRiverWaterPoly], x: f64, y: f64, extra_margin_m: f64) -> bool {
    let margin = extra_margin_m.max(0.0);
    let margin_sq = margin * margin;
    for p in polys {
        let [bx0, by0, bx1, by1] = p.outer.bbox;
        if x < bx0 - margin || x > bx1 + margin || y < by0 - margin || y > by1 + margin {
            continue;
        }
        let in_outer = point_in_ring_with_bbox(x, y, &p.outer);
        if in_outer {
            let mut in_habitable_island = false;
            for (ii, isl) in p.islands.iter().enumerate() {
                if !p.island_habitable.get(ii).copied().unwrap_or(true) {
                    continue;
                }
                if point_in_ring_with_bbox(x, y, isl) {
                    in_habitable_island = true;
                    if margin > 0.0 && near_ring_edges(&isl.ring, x, y, margin_sq) {
                        return true;
                    }
                    break;
                }
            }
            if !in_habitable_island {
                return true;
            }
        } else if margin > 0.0 && near_ring_edges(&p.outer.ring, x, y, margin_sq) {
            return true;
        }
    }
    false
}

pub fn box_near_local_river_polys(
    polys: &[LocalRiverWaterPoly],
    min_x: f64,
    min_y: f64,
    max_x: f64,
    max_y: f64,
    extra_margin_m: f64,
) -> bool {
    let margin = extra_margin_m.max(0.0);
    for p in polys {
        let [bx0, by0, bx1, by1] = p.outer.bbox;
        if max_x >= bx0 - margin && min_x <= bx1 + margin && max_y >= by0 - margin && min_y <= by1 + margin {
            return true;
        }
    }
    false
}
