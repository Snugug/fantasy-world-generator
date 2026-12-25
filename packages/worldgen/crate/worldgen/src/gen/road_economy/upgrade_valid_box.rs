//! Exact conservative geographic bounding boxes for spatial invalidation of lazy greedy road
//! upgrades (`run_paved_step.rs`).
//!
//! A link upgrade search `find_upgrade_line(li)` reads only edges inside its raw-distance ellipse,
//! its `network_per_tonne` cost ellipse, its own cells, and a 3-step `through_towns_on_the_way`
//! margin (plus the 2 global `has_surface` bits). Any upgrade whose modified edges lie completely
//! outside `link_valid_box` and does not flip `surface_flags` cannot change `find_upgrade_line(li)`.

use super::UPGRADE_SEARCH_BOUND_RATIO;
use super::find_upgrade_line::{find_upgrade_line, UpgradeLine};
use crate::core::WorldState;
use crate::gen::economy_trade::{UpgradeCandidate, UpgradeTier};
use crate::gen::land_network::LandNetwork;
use crate::gen::road_graph::get_route_spatial_cache;
use std::f64::consts::PI;

/// What every search of one upgrade step (cart or paved) shares.
pub(super) struct UpgradeStep<'a> {
    pub(super) state: &'a WorldState,
    pub(super) tier: UpgradeTier,
    pub(super) river_threshold: f64,
}

pub(super) struct PoolEntry {
    pub(super) link_idx: usize,
    pub(super) link_id: u32,
    pub(super) w: f64,
    pub(super) line: UpgradeLine,
    pub(super) ratio: f64,
    pub(super) version: u32,
    pub(super) valid_box: [f64; 4],
}

/// Benefit per unit of build cost of a candidate (Infinity for a free line that saves anything).
pub(super) fn benefit_per_cost(c: &UpgradeCandidate) -> f64 {
    let mut cost = 0.0;
    for v in c.build_cost_by_polity.values() {
        cost += v;
    }
    let benefit = c.status_quo_cost - c.new_travel_cost;
    if cost > 0.0 {
        benefit / cost
    } else if benefit > 0.0 {
        f64::INFINITY
    } else {
        0.0
    }
}

#[inline]
pub(super) fn better_entry(x: &PoolEntry, y: &PoolEntry) -> bool {
    x.ratio > y.ratio || (x.ratio == y.ratio && x.link_id < y.link_id)
}

/// Refreshes `pool[best_idx]` only if an upgrade since `c.version` overlapped `c.valid_box`.
/// Returns `true` when `pool[best_idx]` stays the top candidate to apply.
pub(super) fn refresh_if_dirty(
    step: &UpgradeStep<'_>,
    net: &LandNetwork,
    pool: &mut Vec<PoolEntry>,
    best_idx: usize,
    dirty_boxes: &[[f64; 4]],
    eligible: &impl Fn(&LandNetwork, usize) -> bool,
    searches: &mut u32,
) -> bool {
    let version = dirty_boxes.len() as u32;
    let c = &pool[best_idx];
    let touched = dirty_boxes[c.version as usize..].iter().any(|&db| boxes_overlap(c.valid_box, db));
    if !touched {
        pool[best_idx].version = version;
        return true;
    }
    *searches += 1;
    let (li, w) = (c.link_idx, c.w);
    let Some(line) = find_upgrade_line(step.state, net, li, step.tier, w, step.river_threshold, false) else {
        pool.remove(best_idx);
        return false;
    };
    let vbox = line.valid_box;
    let c = &mut pool[best_idx];
    c.ratio = benefit_per_cost(&line.candidate);
    c.line = line;
    c.version = version;
    c.valid_box = vbox;
    let c = &pool[best_idx];
    !pool.iter().enumerate().any(|(k, o)| k != best_idx && eligible(net, o.link_idx) && better_entry(o, c))
}

/// Empty bounding box ready for cell accumulation.
pub(crate) const EMPTY_BOX: [f64; 4] = [f64::INFINITY, f64::NEG_INFINITY, f64::INFINITY, f64::NEG_INFINITY];

/// Expands `[min_lon, max_lon, min_lat, max_lat]` to include cell `c`.
#[inline]
pub(crate) fn include_cell(state: &WorldState, b: &mut [f64; 4], c: usize) {
    let lon = state.mesh.cell_lon[c] as f64;
    let lat = state.mesh.cell_lat[c] as f64;
    if lon < b[0] { b[0] = lon; }
    if lon > b[1] { b[1] = lon; }
    if lat < b[2] { b[2] = lat; }
    if lat > b[3] { b[3] = lat; }
}

/// Geographic bounding box `[min_lon, max_lon, min_lat, max_lat]` of a list of cell indices.
#[inline]
pub(crate) fn bbox_of_cells(state: &WorldState, cells: &[usize]) -> [f64; 4] {
    let mut b = EMPTY_BOX;
    for &c in cells {
        include_cell(state, &mut b, c);
    }
    b
}

#[inline]
pub(crate) fn union_box(a: [f64; 4], b: [f64; 4]) -> [f64; 4] {
    [a[0].min(b[0]), a[1].max(b[1]), a[2].min(b[2]), a[3].max(b[3])]
}

#[inline]
pub(crate) fn boxes_overlap(a: [f64; 4], b: [f64; 4]) -> bool {
    a[1] >= b[0] && b[1] >= a[0] && a[3] >= b[2] && b[3] >= a[2]
}

/// Bounding box around `(start, goal)` covering every cell with `dist(start, P) + dist(P, goal)
/// <= max_raw_m / 0.985` plus a 4-cell margin (`through_towns_on_the_way` + `would_cross_existing_at`).
pub(crate) fn search_ellipse_box(state: &WorldState, start: usize, goal: usize, current_length_km: f64) -> [f64; 4] {
    let spatial = get_route_spatial_cache(state);
    let pad_m = 4.0 * (spatial.max_half_edge_dist_meters as f64).max(1_000.0);
    let r_m = 0.51 * UPGRADE_SEARCH_BOUND_RATIO * current_length_km * 1000.0 + pad_m;
    let mesh = &state.mesh;
    let (lon_a, lat_a) = (mesh.cell_lon[start] as f64, mesh.cell_lat[start] as f64);
    let (lon_b, lat_b) = (mesh.cell_lon[goal] as f64, mesh.cell_lat[goal] as f64);
    let m_per_deg_lat = state.meta.planet_radius_meters * PI / 180.0;
    let d_lat = r_m / m_per_deg_lat;
    let max_abs_lat = (lat_a.abs().max(lat_b.abs()) + d_lat).min(89.0);
    let d_lon = r_m / (m_per_deg_lat * (max_abs_lat * PI / 180.0).cos());
    [lon_a.min(lon_b) - d_lon, lon_a.max(lon_b) + d_lon, lat_a.min(lat_b) - d_lat, lat_a.max(lat_b) + d_lat]
}
