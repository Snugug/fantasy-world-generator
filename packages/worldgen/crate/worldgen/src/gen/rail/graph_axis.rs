//! The axis of a station: the one line every track there leaves along.

use super::dry_land::merc_segment_stays_dry_land;
use super::graph::PlanarRailGraphState;
use crate::math::dot;

/// Fixes the axis of a station of `g` once it has two tracks: the line through its two most
/// opposite tracks (or the tangent of a pinned route there).
pub fn settle_station_axis(g: &mut PlanarRailGraphState, station: u32) {
    if g.station_axis.contains_key(&station) {
        return;
    }
    let Some(existing) = g.node_neighbors.get(&station) else { return };
    if existing.len() < 2 {
        return;
    }
    if let Some(&pinned) = g.pinned_tangent.get(&station) {
        g.station_axis.insert(station, pinned);
        return;
    }
    let existing: Vec<u32> = existing.iter().copied().collect();
    let mut sorted = existing.clone();
    sorted.sort_unstable();
    let dirs: Vec<[f64; 2]> = sorted.iter().map(|&nb| g.dir_from(station, nb)).collect();
    let (mut bi, mut bj, mut min_dot) = (0usize, 1usize, f64::INFINITY);
    for i in 0..dirs.len() {
        for j in i + 1..dirs.len() {
            let d = dot(dirs[i], dirs[j]);
            if d < min_dot {
                (min_dot, bi, bj) = (d, i, j);
            }
        }
    }
    let (sx, sy) = (g.node_nx(station), g.node_ny(station));
    let reach = existing.iter().fold(f64::INFINITY, |m, &nb| f64::min(m, crate::math::len2(g.node_nx(nb) - sx, g.node_ny(nb) - sy))) * 0.07;
    let axis = leaned_axis(g, station, dirs[bi], dirs[bj], reach);
    g.station_axis.insert(station, axis);
}

/// The axis halving the turn between tracks `a` and `b`. Where the track could not leave along it
/// for `reach` (a town at the water's edge), it leans towards one track or the other until it can.
fn leaned_axis(g: &PlanarRailGraphState, station: u32, a: [f64; 2], b: [f64; 2], reach: f64) -> [f64; 2] {
    let (sx, sy) = (g.node_nx(station), g.node_ny(station));
    let deep_dry = g.ring_cache.deep_dry(g.state);
    let mut chosen: Option<[f64; 2]> = None;
    for lean in [0.5, 0.35, 0.65, 0.2, 0.8, 0.0, 1.0] {
        let ax = lean * b[0] - (1.0 - lean) * a[0];
        let ay = lean * b[1] - (1.0 - lean) * a[1];
        let len = crate::math::len2(ax, ay);
        if len < 1e-6 {
            continue;
        }
        let axis = [ax / len, ay / len];
        chosen.get_or_insert(axis);
        let dry_to = |sign: f64| {
            merc_segment_stays_dry_land(g.tg, g.state, deep_dry, [sx, sy], [sx + sign * axis[0] * reach, sy + sign * axis[1] * reach], station, 6)
        };
        if dry_to(1.0) && dry_to(-1.0) {
            return axis;
        }
    }
    chosen.unwrap_or([-a[1], a[0]])
}
