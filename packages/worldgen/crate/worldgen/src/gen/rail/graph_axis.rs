//! Port of packages/generator/src/rail/graph-axis.ts.
//!
//! The axis of a station: the one line every track there leaves along.

use super::dry_land::merc_segment_stays_dry_land;
use super::graph::PlanarRailGraphState;
use fmg_js::math::hypot2;
use fmg_js::sort::v8_sort_copy;

/// Fixes the axis of a station of `g` once it has two tracks: the line through its two most
/// opposite tracks (`settleStationAxis(g, state, station)`; the state is `g`'s).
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
    v8_sort_copy(&mut sorted, |a, b| a as f64 - b as f64);
    let dirs: Vec<[f64; 2]> = sorted.iter().map(|&nb| g.dir_from(station, nb)).collect();
    let mut bi = 0usize;
    let mut bj = 1usize;
    let mut min_dot = f64::INFINITY;
    for i in 0..dirs.len() {
        for j in i + 1..dirs.len() {
            let dot = dirs[i][0] * dirs[j][0] + dirs[i][1] * dirs[j][1];
            if dot < min_dot {
                min_dot = dot;
                bi = i;
                bj = j;
            }
        }
    }
    let a = dirs[bi];
    let b = dirs[bj];
    // The axis halves the turn between the two tracks. Where the track could not leave along that
    // (a town at the water's edge), lean the axis towards one track or the other until it can.
    let sx = g.node_nx(station);
    let sy = g.node_ny(station);
    let mut reach = f64::INFINITY;
    for &nb in &existing {
        reach = fmg_js::min(reach, hypot2(g.node_nx(nb) - sx, g.node_ny(nb) - sy));
    }
    reach *= 0.07;
    let state = g.state;
    let tg = g.tg;
    let rings = g.ring_cache.clone();
    let deep_dry = rings.deep_dry(state);
    let mut chosen: Option<[f64; 2]> = None;
    for lean in [0.5, 0.35, 0.65, 0.2, 0.8, 0.0, 1.0] {
        let ax = lean * b[0] - (1.0 - lean) * a[0];
        let ay = lean * b[1] - (1.0 - lean) * a[1];
        let len = hypot2(ax, ay);
        if len < 1e-6 {
            continue;
        }
        let axis = [ax / len, ay / len];
        if chosen.is_none() {
            chosen = Some(axis);
        }
        if merc_segment_stays_dry_land(tg, state, deep_dry, sx, sy, sx + axis[0] * reach, sy + axis[1] * reach, station, 6)
            && merc_segment_stays_dry_land(tg, state, deep_dry, sx, sy, sx - axis[0] * reach, sy - axis[1] * reach, station, 6)
        {
            chosen = Some(axis);
            break;
        }
    }
    g.station_axis.insert(station, chosen.unwrap_or([-a[1], a[0]]));
}
