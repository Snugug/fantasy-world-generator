//! AABB-accelerated settlement-to-river snapping and mouth-port proximity lookup for `river_graph`.

use super::river_mouth_exit::{RiverMouthExit, RoutesResolveRiverMouthExitResolveRiverMouthExit};
use crate::core::{river_vertex_width_meters, River, Settlement, WorldState};
use crate::core::geo::{haversine_lat_lower_bound_meters, haversine_meters};

/// Physical minimum navigable channel width (meters) for commercial barge trade routes.
pub(super) const MIN_NAVIGABLE_RIVER_WIDTH_M: f64 = 22.0;

pub(super) struct SnappedSettlement<'s> {
    pub(super) settlement: &'s Settlement,
    pub(super) river_idx: usize,
    pub(super) vertex_idx: usize,
}

/// The channel width (meters) at a river vertex: the surveyed width capped by the modelled one.
pub(super) fn channel_width_meters(rv: &River, vi: usize, map_w_km: f64) -> f64 {
    let model_w = river_vertex_width_meters(rv, vi, map_w_km);
    rv.width_meters_at_vertex
        .as_ref()
        .and_then(|w| w.get(vi).copied())
        .map(|w| (w as f64).min(model_w))
        .unwrap_or(model_w)
}

/// Each river's `[min lon, min lat, max lon, max lat]` box and its widest half-width (meters).
fn river_bounding_boxes(state: &WorldState) -> Vec<([f64; 4], f64)> {
    state
        .rivers
        .iter()
        .map(|rv| {
            let vc = rv.coordinates.len() / 2;
            let mut bb = [f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY];
            let mut max_hw = 80.0_f64;
            for vi in 0..vc {
                let x = rv.coordinates[vi * 2] as f64;
                let y = rv.coordinates[vi * 2 + 1] as f64;
                if x < bb[0] { bb[0] = x; }
                if y < bb[1] { bb[1] = y; }
                if x > bb[2] { bb[2] = x; }
                if y > bb[3] { bb[3] = y; }
            }
            if let Some(ref ws) = rv.width_meters_at_vertex {
                for &w in ws.iter() {
                    max_hw = max_hw.max((w as f64) * 0.5);
                }
            }
            (bb, max_hw)
        })
        .collect()
}

/// Snaps settlements to rivers: the search limits and per-river boxes shared by every settlement.
struct RiverSnapper<'a> {
    state: &'a WorldState,
    rme: &'a RoutesResolveRiverMouthExitResolveRiverMouthExit,
    nav_q: f64,
    r: f64,
    map_w_km: f64,
    m_per_deg_lat: f64,
    river_bbs: Vec<([f64; 4], f64)>,
}

impl RiverSnapper<'_> {
    /// The distance from settlement `s` to the bank at vertex `vi` of `rv`, when that vertex is
    /// navigable and close enough to snap to.
    fn snappable_bank_distance(&self, s: &Settlement, rv: &River, vi: usize) -> Option<f64> {
        let rme = self.rme;
        let q = rv.discharge_at_vertex.get(vi).copied().unwrap_or(0.0) as f64;
        if q < self.nav_q {
            return None;
        }
        let width_m = channel_width_meters(rv, vi, self.map_w_km);
        if width_m < MIN_NAVIGABLE_RIVER_WIDTH_M {
            return None;
        }
        let rx = rv.coordinates[vi * 2] as f64;
        let ry = rv.coordinates[vi * 2 + 1] as f64;
        let half_w = width_m * 0.5;
        let limit = rme.max_river_bank_snap_meters + half_w;
        if haversine_lat_lower_bound_meters(s.lon, s.lat, rx, ry, self.r) >= limit {
            return None;
        }
        let d = haversine_meters(s.lon, s.lat, rx, ry, self.r);
        let bank_dist = (d - half_w).max(0.0);
        if bank_dist >= rme.max_river_bank_snap_meters {
            return None;
        }
        if bank_dist > rme.max_cross_cell_river_snap_meters
            && self.state.mesh.nearest_cell(rx, ry, s.cell_id as usize) != s.cell_id as usize
        {
            return None;
        }
        Some(bank_dist)
    }

    /// The navigable river vertex nearest to settlement `s`, as `(river index, vertex, bank distance)`.
    fn nearest_navigable_vertex(&self, s: &Settlement) -> Option<(usize, usize, f64)> {
        let rme = self.rme;
        let mut best: Option<(usize, usize, f64)> = None;
        let cos_s = (s.lat * std::f64::consts::PI / 180.0).cos().max(0.15);
        for (ri, rv) in self.state.rivers.iter().enumerate() {
            let v_count = rv.coordinates.len() / 2;
            if v_count < 3 {
                continue;
            }
            let (bb, max_hw) = self.river_bbs[ri];
            let max_lim = rme.max_river_bank_snap_meters + max_hw;
            let pad_lat = max_lim / self.m_per_deg_lat;
            let pad_lon = pad_lat / cos_s;
            if s.lat < bb[1] - pad_lat || s.lat > bb[3] + pad_lat || s.lon < bb[0] - pad_lon || s.lon > bb[2] + pad_lon {
                continue;
            }
            for vi in 0..v_count - 1 {
                let Some(bank_dist) = self.snappable_bank_distance(s, rv, vi) else { continue };
                if best.is_none_or(|(_, _, bd)| bank_dist < bd) {
                    best = Some((ri, vi, bank_dist));
                }
            }
        }
        best
    }
}

/// Snaps settlements onto their nearest navigable river vertex using per-river AABB pre-filtering.
pub(super) fn snap_settlements_to_rivers<'s>(
    state: &'s WorldState,
    ordered: &[&'s Settlement],
    rme: &RoutesResolveRiverMouthExitResolveRiverMouthExit,
    nav_q: f64,
) -> Vec<SnappedSettlement<'s>> {
    let r = state.meta.planet_radius_meters;
    let snapper = RiverSnapper {
        state,
        rme,
        nav_q,
        r,
        map_w_km: state.meta.params.map_width_km.unwrap_or(3200.0),
        m_per_deg_lat: std::f64::consts::PI * r / 180.0,
        river_bbs: river_bounding_boxes(state),
    };

    let mut snapped: Vec<SnappedSettlement<'s>> = Vec::new();
    for &s in ordered {
        if let Some((ri, vi, _)) = snapper.nearest_navigable_vertex(s) {
            snapped.push(SnappedSettlement { settlement: s, river_idx: ri, vertex_idx: vi });
        }
    }
    snapped
}

/// Finds the nearest harbor settlement along `full_coords` (AABB pre-filtered) for river-to-port docking.
pub(super) fn find_mouth_port_along_reach<'s>(
    harbors: &[&'s Settlement],
    src_id: u32,
    mouth_exit: &RiverMouthExit,
    full_coords: &[f32],
    max_mouth_port_snap_meters: f64,
    planet_radius_meters: f64,
) -> Option<(&'s Settlement, usize)> {
    let pt_count = full_coords.len() / 2;
    let m_per_deg_lat = std::f64::consts::PI * planet_radius_meters / 180.0;
    let (mut fmin_x, mut fmin_y, mut fmax_x, mut fmax_y) =
        (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    for k in 0..pt_count {
        let fx = full_coords[k * 2] as f64;
        let fy = full_coords[k * 2 + 1] as f64;
        if fx < fmin_x { fmin_x = fx; }
        if fy < fmin_y { fmin_y = fy; }
        if fx > fmax_x { fmax_x = fx; }
        if fy > fmax_y { fmax_y = fy; }
    }
    let port_lim = max_mouth_port_snap_meters * 1.6;
    let port_pad_lat = port_lim / m_per_deg_lat;
    let mut mouth_port: Option<(&'s Settlement, usize)> = None;
    let mut best_port_dist = f64::INFINITY;
    for &h in harbors {
        if h.id == src_id {
            continue;
        }
        let same_mouth_cell = h.cell_id as usize == mouth_exit.mouth_cell;
        if !same_mouth_cell {
            let cos_h = (h.lat * std::f64::consts::PI / 180.0).cos().max(0.15);
            let port_pad_lon = port_pad_lat / cos_h;
            if h.lat < fmin_y - port_pad_lat
                || h.lat > fmax_y + port_pad_lat
                || h.lon < fmin_x - port_pad_lon
                || h.lon > fmax_x + port_pad_lon
            {
                continue;
            }
        }
        let mut closest_k = pt_count.saturating_sub(1);
        let mut closest_d = f64::INFINITY;
        for k in 0..pt_count {
            let px = full_coords[k * 2] as f64;
            let py = full_coords[k * 2 + 1] as f64;
            if !same_mouth_cell && (h.lat - py).abs() > port_pad_lat {
                continue;
            }
            let d = haversine_meters(h.lon, h.lat, px, py, planet_radius_meters);
            if d < closest_d {
                closest_d = d;
                closest_k = k;
            }
        }
        let near_mouth = same_mouth_cell || closest_d <= port_lim;
        if near_mouth && closest_d < best_port_dist {
            best_port_dist = closest_d;
            mouth_port = Some((h, closest_k));
        }
    }
    mouth_port
}
