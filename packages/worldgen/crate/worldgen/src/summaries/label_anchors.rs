//! Interior label anchors: for each polity, province or municipality, the cell that is deepest
//! inside it (cells from its border) and near its centroid, kept clear of its capital, towns or
//! the realm label.

use crate::core::{MeshGraph, WorldState};
use crate::gen::natural_landmarks::neighbors as cell_neighbors;
use super::by_id::ById;

/// Cells-from-the-border depth of every cell whose `keys` entry is non-zero (1 on the border,
/// -1 for cells outside every region or never reached).
fn border_depths(mesh: &MeshGraph, keys: &[u32]) -> Vec<i16> {
    let n = keys.len();
    let mut depth = vec![-1i16; n];
    let mut queue: Vec<u32> = Vec::with_capacity(n);
    for c in (0..n).filter(|&c| keys[c] != 0) {
        let border = mesh.cell_boundary_flags[c] == 1 || cell_neighbors(mesh, c).iter().any(|&nb| keys[nb as usize] != keys[c]);
        if border {
            depth[c] = 1;
            queue.push(c as u32);
        }
    }
    let mut head = 0;
    while head < queue.len() {
        let cur = queue[head] as usize;
        head += 1;
        let next = depth[cur].wrapping_add(1);
        for &nb in cell_neighbors(mesh, cur) {
            let nb = nb as usize;
            if depth[nb] == -1 && keys[nb] == keys[cur] {
                depth[nb] = next;
                queue.push(nb as u32);
            }
        }
    }
    depth
}

/// `Math.hypot(a, b)` as V8 computes it (scaled by the larger magnitude, Kahan-summed).
fn js_hypot(a: f64, b: f64) -> f64 {
    let (a, b) = (a.abs(), b.abs());
    if a.is_nan() || b.is_nan() {
        return if a == f64::INFINITY || b == f64::INFINITY { f64::INFINITY } else { f64::NAN };
    }
    let max = if b > a { b } else { a };
    if max == f64::INFINITY {
        return f64::INFINITY;
    }
    if max == 0.0 {
        return 0.0;
    }
    let (mut sum, mut compensation) = (0.0, 0.0);
    for x in [a, b] {
        let n = x / max;
        let summand = n * n - compensation;
        let preliminary = sum + summand;
        compensation = (preliminary - sum) - summand;
        sum = preliminary;
    }
    sum.sqrt() * max
}

/// Polity ids of land cells (0 for sea cells and polities not in `state.polities`).
fn polity_keys(state: &WorldState, max_pid: u32) -> Vec<u32> {
    let cells = &state.cells;
    (0..state.mesh.cell_count as usize)
        .map(|c| {
            let pid = cells.polity_id[c] as u32;
            if pid > max_pid || cells.elevation_meters[c] < 0.0 { 0 } else { pid }
        })
        .collect()
}

/// The interior label anchor `[lon, lat]` of each polity, in polity order (polities with no land
/// have none).
pub fn polity_label_anchors(state: &WorldState) -> Vec<(u32, [f64; 2])> {
    let mesh = &state.mesh;
    let Some(max_pid) = state.polities.iter().map(|p| p.id).max().filter(|_| mesh.cell_count > 0) else {
        return Vec::new();
    };
    let keys = polity_keys(state, max_pid);
    let depth = border_depths(mesh, &keys);
    let slots = max_pid as usize + 1;
    let (mut sum, mut count) = (vec![[0.0f64; 2]; slots], vec![0usize; slots]);
    for (c, &pid) in keys.iter().enumerate().filter(|(_, &k)| k != 0) {
        sum[pid as usize][0] += mesh.cell_lon[c] as f64;
        sum[pid as usize][1] += mesh.cell_lat[c] as f64;
        count[pid as usize] += 1;
    }
    let capital: ById<[f64; 2]> = state.settlements.iter().map(|s| (s.id, [s.lon, s.lat])).collect();
    let (mut mean, mut cap) = (vec![[0.0f64; 2]; slots], vec![None; slots]);
    for p in &state.polities {
        let i = p.id as usize;
        if count[i] > 0 {
            mean[i] = [sum[i][0] / count[i] as f64, sum[i][1] / count[i] as f64];
        }
        if let Some(&c) = capital.get(p.capital_settlement_id) {
            cap[i] = Some(c);
        }
    }
    let mut best: Vec<Option<(usize, f64)>> = vec![None; slots];
    for (c, &pid) in keys.iter().enumerate().filter(|(_, &k)| k != 0) {
        let (lon, lat) = (mesh.cell_lon[c] as f64, mesh.cell_lat[c] as f64);
        let m = mean[pid as usize];
        let dist = ((lon - m[0]) * (lon - m[0]) + (lat - m[1]) * (lat - m[1])).sqrt();
        let d = if depth[c] > 1 { depth[c] } else { 1 };
        let cap_penalty = cap[pid as usize].map_or(0.0, |k: [f64; 2]| {
            let cd = ((lon - k[0]) * (lon - k[0]) + (lat - k[1]) * (lat - k[1])).sqrt();
            if cd < 0.55 { (0.55 - cd) * 2.2 } else { 0.0 }
        });
        let score = d as f64 * 1.4 - dist * 0.65 - cap_penalty;
        if score > best[pid as usize].map_or(f64::NEG_INFINITY, |b| b.1) {
            best[pid as usize] = Some((c, score));
        }
    }
    state
        .polities
        .iter()
        .filter_map(|p| best[p.id as usize].map(|(c, _)| (p.id, [mesh.cell_lon[c] as f64, mesh.cell_lat[c] as f64])))
        .collect()
}

/// The interior label anchor of each region of `region_ids` (dry land only), kept clear of the
/// points in `avoid` by region, in the order the regions are first met in cell order.
pub fn region_label_anchors(state: &WorldState, region_ids: &[u16], avoid: &ById<Vec<[f64; 2]>>) -> Vec<(u32, [f64; 2])> {
    let (mesh, cells) = (&state.mesh, &state.cells);
    let n = mesh.cell_count as usize;
    if n == 0 || region_ids.len() != n {
        return Vec::new();
    }
    let dry = |c: usize| cells.elevation_meters[c] >= 0.0 && cells.waterbody_id[c] == -1;
    let keys: Vec<u32> = (0..n).map(|c| if dry(c) { region_ids[c] as u32 } else { 0 }).collect();
    let depth = border_depths(mesh, &keys);
    let mut sums: ById<([f64; 2], usize)> = ById::default();
    for (c, &rid) in keys.iter().enumerate().filter(|(_, &k)| k != 0) {
        let e = sums.slot(rid).get_or_insert(([0.0, 0.0], 0));
        e.0[0] += mesh.cell_lon[c] as f64;
        e.0[1] += mesh.cell_lat[c] as f64;
        e.1 += 1;
    }
    let b = &state.meta.bounds;
    let span = f64::min(f64::max(1e-3, b.max_lon - b.min_lon), f64::max(1e-3, b.max_lat - b.min_lat));
    let avoid_radius = f64::max(0.08, span * 0.028);
    let mut order: Vec<u32> = Vec::new();
    let mut best: ById<(usize, f64)> = ById::default();
    for (c, &rid) in keys.iter().enumerate().filter(|(_, &k)| k != 0) {
        let (cx, cy) = (mesh.cell_lon[c] as f64, mesh.cell_lat[c] as f64);
        let (sum, cnt) = *sums.get(rid).expect("every region met has a sum");
        let dist = js_hypot(cx - sum[0] / cnt as f64, cy - sum[1] / cnt as f64);
        let penalty = avoid.get(rid).map_or(0.0, |pts| {
            pts.iter().fold(0.0, |acc, p| {
                let d = js_hypot(cx - p[0], cy - p[1]);
                if d < avoid_radius { acc + ((avoid_radius - d) / avoid_radius) * 1.4 } else { acc }
            })
        });
        let score = f64::from(depth[c].max(1)) * 1.4 - dist * 0.65 - penalty;
        match best.slot(rid) {
            Some(prev) if score > prev.1 => *prev = (c, score),
            Some(_) => {}
            slot @ None => {
                order.push(rid);
                *slot = Some((c, score));
            }
        }
    }
    order.iter().filter_map(|&rid| best.get(rid).map(|b| (rid, b.0))).map(|(rid, c)| (rid, [mesh.cell_lon[c] as f64, mesh.cell_lat[c] as f64])).collect()
}
