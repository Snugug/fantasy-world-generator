//! Port of packages/generator/src/hydrology/sanitize-river-polyline.ts.
//!
//! `state` is passed as the `mesh` and `cells` it reads, plus the caller's nearest-cell grid cache
//! (the TS module cache of `findNearestCell`).

use super::fractal_displace_chain::clamp;
use crate::core::{MeshGraph, WorldCells};
use crate::gen::voronoi_geom::get_shared_voronoi_edge;

pub fn is_dry_land_at_float32(
    mesh: &MeshGraph,
    cells: &WorldCells,
    lon: f64,
    lat: f64,
    hint_cell: usize,
) -> bool {
    let fx = lon as f32 as f64;
    let fy = lat as f32 as f64;
    let owner = mesh.nearest_cell(fx, fy, hint_cell);
    cells.waterbody_id[owner] == -1 && cells.elevation_meters[owner] as f64 >= 0.0
}

pub fn clean_river_cell_chain(mesh: &MeshGraph, raw_chain: &[usize], in_river_count: &[u8]) -> Vec<usize> {
    // 1. Excise any repeated cell cycles
    let mut chain: Vec<usize> = Vec::new();
    let mut index_by_cell: rustc_hash::FxHashMap<usize, usize> = rustc_hash::FxHashMap::default();
    for &cid in raw_chain {
        if let Some(&prev_idx) = index_by_cell.get(&cid) {
            for k in prev_idx + 1..chain.len() {
                let dropped = chain[k];
                index_by_cell.remove(&dropped);
            }
            chain.truncate(prev_idx + 1);
        } else {
            index_by_cell.insert(cid, chain.len());
            chain.push(cid);
        }
    }

    // 2. Shortcut acute 1-cell Voronoi triangle detours (dot < -0.15) unless confluence cell
    for _ in 0..3 {
        let mut changed = false;
        let mut i = 1;
        while i + 1 < chain.len() {
            let prev = chain[i - 1];
            let curr = chain[i];
            let next = chain[i + 1];
            if in_river_count[curr] < 2 && get_shared_voronoi_edge(mesh, prev, next).is_some() {
                let ux = mesh.cell_lon[curr] as f64 - mesh.cell_lon[prev] as f64;
                let uy = mesh.cell_lat[curr] as f64 - mesh.cell_lat[prev] as f64;
                let vx = mesh.cell_lon[next] as f64 - mesh.cell_lon[curr] as f64;
                let vy = mesh.cell_lat[next] as f64 - mesh.cell_lat[curr] as f64;
                let lu = crate::math::len2(ux, uy);
                let lv = crate::math::len2(vx, vy);
                if lu > 1e-7 && lv > 1e-7 {
                    let dot = (ux * vx + uy * vy) / (lu * lv);
                    if dot < -0.15 {
                        chain.remove(i);
                        changed = true;
                        continue;
                    }
                }
            }
            i += 1;
        }
        if !changed {
            break;
        }
    }

    chain
}

#[allow(clippy::too_many_arguments)]
fn compute_segment_intersection_param(ax: f64, ay: f64, bx: f64, by: f64, cx: f64, cy: f64, dx: f64, dy: f64) -> Option<f64> {
    let r_x = bx - ax;
    let r_y = by - ay;
    let s_x = dx - cx;
    let s_y = dy - cy;
    let denom = r_x * s_y - r_y * s_x;
    if denom.abs() <= 1e-12 {
        return None;
    }
    let qp_x = cx - ax;
    let qp_y = cy - ay;
    let t = (qp_x * s_y - qp_y * s_x) / denom;
    let u = (qp_x * r_y - qp_y * r_x) / denom;
    if t > -1e-7 && t < 1.0 + 1e-7 && u > -1e-7 && u < 1.0 + 1e-7 {
        return Some(clamp(t, 0.0, 1.0));
    }
    None
}

/// `{ coords, discharges }`.
pub struct SanitizedRiver {
    pub coords: Vec<f64>,
    pub discharges: Vec<f64>,
}

pub fn sanitize_river_polyline(
    mesh: &MeshGraph,
    cells: &WorldCells,
    coords: &[f64],
    discharges: &[f64],
    hint_cell: usize,
) -> SanitizedRiver {
    let (mut pts, mut flux) = merge_coincident_vertices(coords, discharges);

    // 1. Excise any 2D self-intersecting loops
    for _ in 0..4 {
        if !excise_first_self_intersection(mesh, cells, &mut pts, &mut flux, hint_cell) {
            break;
        }
    }

    remove_reversal_folds(&mut pts, &mut flux);

    // Ensure monotonic discharge and >= 5 vertices when valid dry-land span exists
    for i in 1..flux.len() {
        if flux[i] < flux[i - 1] {
            flux[i] = flux[i - 1];
        }
    }
    densify_to_five_vertices(mesh, cells, &mut pts, &mut flux, hint_cell);

    let mut out_coords: Vec<f64> = Vec::with_capacity(pts.len() * 2);
    for [x, y] in pts {
        out_coords.push(x);
        out_coords.push(y);
    }
    SanitizedRiver { coords: out_coords, discharges: flux }
}

/// The vertices of the packed polyline with runs of coincident points merged, each keeping the
/// largest discharge of its run.
fn merge_coincident_vertices(coords: &[f64], discharges: &[f64]) -> (Vec<[f64; 2]>, Vec<f64>) {
    let mut pts: Vec<[f64; 2]> = Vec::new();
    let mut flux: Vec<f64> = Vec::new();
    for i in 0..discharges.len() {
        let x = coords[i * 2];
        let y = coords[i * 2 + 1];
        if let Some(prev) = pts.last() {
            if crate::math::len2(x - prev[0], y - prev[1]) < 1e-7 {
                let l = flux.len() - 1;
                flux[l] = f64::max(flux[l], discharges[i]);
                continue;
            }
        }
        pts.push([x, y]);
        flux.push(discharges[i]);
    }
    (pts, flux)
}

/// Cuts out the loop at the first place the polyline crosses itself, leaving the crossing
/// point in its place when that is dry land. Returns whether it found one.
fn excise_first_self_intersection(
    mesh: &MeshGraph,
    cells: &WorldCells,
    pts: &mut Vec<[f64; 2]>,
    flux: &mut Vec<f64>,
    hint_cell: usize,
) -> bool {
    let mut i = 0usize;
    while (i as i64) < pts.len() as i64 - 3 {
        let mut j = i + 2;
        while (j as i64) < pts.len() as i64 - 1 {
            let t = compute_segment_intersection_param(
                pts[i][0],
                pts[i][1],
                pts[i + 1][0],
                pts[i + 1][1],
                pts[j][0],
                pts[j][1],
                pts[j + 1][0],
                pts[j + 1][1],
            );
            if let Some(t) = t {
                let ix = (pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t) as f32 as f64;
                let iy = (pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t) as f32 as f64;
                if is_dry_land_at_float32(mesh, cells, ix, iy, hint_cell) {
                    let fj = flux[j];
                    pts.splice(i + 1..j + 1, [[ix, iy]]);
                    flux.splice(i + 1..j + 1, [fj]);
                } else {
                    pts.drain(i + 1..j + 1);
                    flux.drain(i + 1..j + 1);
                }
                return true;
            }
            j += 1;
        }
        i += 1;
    }
    false
}

/// 2. Remove sharp backward reversal folds (dot <= -0.82)
fn remove_reversal_folds(pts: &mut Vec<[f64; 2]>, flux: &mut Vec<f64>) {
    for _ in 0..4 {
        let mut folded = false;
        let mut i = 1;
        while i + 1 < pts.len() {
            let ux = pts[i][0] - pts[i - 1][0];
            let uy = pts[i][1] - pts[i - 1][1];
            let vx = pts[i + 1][0] - pts[i][0];
            let vy = pts[i + 1][1] - pts[i][1];
            let lu = crate::math::len2(ux, uy);
            let lv = crate::math::len2(vx, vy);
            if lu < 1e-7 || (lv > 1e-7 && (ux * vx + uy * vy) / (lu * lv) <= -0.82) {
                pts.remove(i);
                flux.remove(i);
                folded = true;
                continue;
            }
            i += 1;
        }
        if !folded {
            break;
        }
    }
}

/// Inserts dry-land midpoints, one at a time, until the polyline has five vertices or no
/// midpoint is on dry land.
fn densify_to_five_vertices(
    mesh: &MeshGraph,
    cells: &WorldCells,
    pts: &mut Vec<[f64; 2]>,
    flux: &mut Vec<f64>,
    hint_cell: usize,
) {
    while pts.len() >= 2 && pts.len() < 5 {
        let mut inserted = false;
        for i in 0..pts.len() - 1 {
            let mx = ((pts[i][0] + pts[i + 1][0]) * 0.5) as f32 as f64;
            let my = ((pts[i][1] + pts[i + 1][1]) * 0.5) as f32 as f64;
            if is_dry_land_at_float32(mesh, cells, mx, my, hint_cell) {
                pts.insert(i + 1, [mx, my]);
                let f = (flux[i] + flux[i + 1]) * 0.5;
                flux.insert(i + 1, f);
                inserted = true;
                break;
            }
        }
        if !inserted {
            break;
        }
    }
}
