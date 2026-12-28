//! The ground between cell centres: the one surface the map's relief is drawn from and the
//! railway's grades are measured on. The triangulation is the caller's (`SurfaceTriangulation`).

use crate::core::WorldState;
use crate::jsb::Float32Array;
use rayon::prelude::*;

/// `{ gradLon, gradLat }` of `computeCellElevationGradients`.
#[derive(Clone, Debug)]
pub struct CellElevationGradients {
    pub grad_lon: Float32Array,
    pub grad_lat: Float32Array,
}

#[inline]
fn compute_gradient_limiter(
    mesh: &crate::core::MeshGraph,
    [ns, ne]: [usize; 2],
    [lon, lat]: [f64; 2],
    [gx, gy]: [f64; 2],
    [min_dh, max_dh]: [f64; 2],
) -> f64 {
    let mut alpha = 1.0;
    for i in ns..ne {
        let nb = mesh.cell_neighbor_ids[i] as usize;
        let mx = (mesh.cell_lon[nb] as f64 - lon) * 0.5;
        let my = (mesh.cell_lat[nb] as f64 - lat) * 0.5;
        let delta = gx * mx + gy * my;
        if delta > max_dh && delta > 1e-9 {
            alpha = f64::min(alpha, max_dh / delta);
        } else if delta < min_dh && delta < -1e-9 {
            alpha = f64::min(alpha, min_dh / delta);
        }
    }
    alpha
}

/// Computes `(grad_lon, grad_lat)` for a single cell `c` from its 1-ring neighborhood using `elev`,
/// overriding cell `moved` to `moved_h` without cloning `elev`.
#[inline]
pub fn compute_single_cell_gradient_with_override(
    state: &WorldState,
    elev: &[f32],
    c: usize,
    moved: usize,
    moved_h: f32,
) -> (f32, f32) {
    let mesh = &state.mesh;
    let lon = mesh.cell_lon[c] as f64;
    let lat = mesh.cell_lat[c] as f64;
    let h0 = (if c == moved { moved_h } else { elev[c] }) as f64;
    let is_land0 = h0 >= 0.0;
    let ns = mesh.cell_neighbor_offsets[c] as usize;
    let ne = mesh.cell_neighbor_offsets[c + 1] as usize;

    let (mut sxx, mut sxy, mut syy, mut sxz, mut syz) = (0.0, 0.0, 0.0, 0.0, 0.0);
    let (mut min_dh, mut max_dh) = (0.0, 0.0);
    let mut count = 0u32;

    for i in ns..ne {
        let nb = mesh.cell_neighbor_ids[i] as usize;
        let dx = mesh.cell_lon[nb] as f64 - lon;
        let dy = mesh.cell_lat[nb] as f64 - lat;
        let d2 = dx * dx + dy * dy;
        if d2 < 1e-12 {
            continue;
        }

        let h_nb_raw = (if nb == moved { moved_h } else { elev[nb] }) as f64;
        let h_nb = if is_land0 && h_nb_raw < 0.0 {
            f64::max(-12.0, h_nb_raw * 0.04)
        } else if !is_land0 && h_nb_raw >= 0.0 {
            f64::min(12.0, h_nb_raw * 0.04)
        } else {
            h_nb_raw
        };

        let dh = h_nb - h0;
        if dh < min_dh {
            min_dh = dh;
        }
        if dh > max_dh {
            max_dh = dh;
        }

        let w = 1.0 / f64::max(1e-6, d2);
        sxx += w * dx * dx;
        sxy += w * dx * dy;
        syy += w * dy * dy;
        sxz += w * dx * dh;
        syz += w * dy * dh;
        count += 1;
    }

    let det = sxx * syy - sxy * sxy;
    if count >= 2 && det > 1e-12 {
        let gx = ((syy * sxz - sxy * syz) / det) * 0.8;
        let gy = ((sxx * syz - sxy * sxz) / det) * 0.8;
        let alpha = compute_gradient_limiter(mesh, [ns, ne], [lon, lat], [gx, gy], [min_dh, max_dh]);
        ((gx * alpha) as f32, (gy * alpha) as f32)
    } else {
        (0.0, 0.0)
    }
}

/// Computes `(grad_lon, grad_lat)` for a single cell `c` from its 1-ring neighborhood using `elev`.
#[inline]
pub fn compute_single_cell_gradient_with_elev(state: &WorldState, elev: &[f32], c: usize) -> (f32, f32) {
    compute_single_cell_gradient_with_override(state, elev, c, usize::MAX, 0.0)
}

#[inline]
pub fn compute_single_cell_gradient(state: &WorldState, c: usize) -> (f32, f32) {
    compute_single_cell_gradient_with_elev(state, state.cells.elevation_meters.as_slice(), c)
}

pub fn compute_cell_elevation_gradients_with_elev(state: &WorldState, elev: &[f32]) -> CellElevationGradients {
    let n = state.mesh.cell_count as usize;
    let mut grad_lon = Float32Array::zeros(n);
    let mut grad_lat = Float32Array::zeros(n);
    // Avoid nested Rayon fork-join when already running on a worker thread (prevents work-stealing
    // stack inversion if TerrainGround initializes lazily inside a concurrent per-city task).
    if rayon::current_thread_index().is_some() {
        let glon = grad_lon.as_mut_slice();
        let glat = grad_lat.as_mut_slice();
        for c in 0..n {
            let (gx, gy) = compute_single_cell_gradient_with_elev(state, elev, c);
            glon[c] = gx;
            glat[c] = gy;
        }
    } else {
        grad_lon
            .as_mut_slice()
            .par_chunks_mut(2048)
            .zip(grad_lat.as_mut_slice().par_chunks_mut(2048))
            .enumerate()
            .for_each(|(ci, (glon_c, glat_c))| {
                let base = ci * 2048;
                for off in 0..glon_c.len() {
                    let (gx, gy) = compute_single_cell_gradient_with_elev(state, elev, base + off);
                    glon_c[off] = gx;
                    glat_c[off] = gy;
                }
            });
    }
    CellElevationGradients { grad_lon, grad_lat }
}

pub fn smoothstep01(t: f64) -> f64 {
    let c = crate::math::clamp_nan_hi(t, 0.0, 1.0);
    c * c * (3.0 - 2.0 * c)
}

/// Elevation at (lon, lat) inside triangle a, b, c (raw barycentric weights wa, wb, wc).
pub fn surface_elevation_in_triangle(
    pts: &[f64],
    elev: &[f32],
    grad_lon: &[f32],
    grad_lat: &[f32],
    [a, b, c]: [u32; 3],
    [raw_wa, raw_wb, raw_wc]: [f64; 3],
    [lon, lat]: [f64; 2],
) -> f64 {
    let (a, b, c) = (a as usize, b as usize, c as usize);
    let cwa = f64::max(0.0, raw_wa);
    let cwb = f64::max(0.0, raw_wb);
    let cwc = f64::max(0.0, raw_wc);
    let w_sum = f64::max(1e-12, cwa + cwb + cwc);
    let wa = cwa / w_sum;
    let wb = cwb / w_sum;
    let wc = cwc / w_sum;

    let sa = wa * wa * (3.0 - 2.0 * wa);
    let sb = wb * wb * (3.0 - 2.0 * wb);
    let sc = wc * wc * (3.0 - 2.0 * wc);
    let s_sum = f64::max(1e-12, sa + sb + sc);

    let elev_a = elev[a] as f64;
    let elev_b = elev[b] as f64;
    let elev_c = elev[c] as f64;

    let ha = elev_a + grad_lon[a] as f64 * (lon - pts[a * 2]) + grad_lat[a] as f64 * (lat - pts[a * 2 + 1]);
    let hb = elev_b + grad_lon[b] as f64 * (lon - pts[b * 2]) + grad_lat[b] as f64 * (lat - pts[b * 2 + 1]);
    let hc = elev_c + grad_lon[c] as f64 * (lon - pts[c * 2]) + grad_lat[c] as f64 * (lat - pts[c * 2 + 1]);

    let raw_elev = (sa * ha + sb * hb + sc * hc) / s_sum;

    // Smooth coastal land-shelf preservation across mixed land/ocean triangles
    let land_weight_sum = (if elev_a >= 0.0 { wa } else { 0.0 })
        + (if elev_b >= 0.0 { wb } else { 0.0 })
        + (if elev_c >= 0.0 { wc } else { 0.0 });
    if land_weight_sum > 0.3 {
        let land_numer = (if elev_a >= 0.0 { sa * f64::max(0.0, ha) } else { 0.0 })
            + (if elev_b >= 0.0 { sb * f64::max(0.0, hb) } else { 0.0 })
            + (if elev_c >= 0.0 { sc * f64::max(0.0, hc) } else { 0.0 });
        let land_denom = (if elev_a >= 0.0 { sa } else { 0.0 })
            + (if elev_b >= 0.0 { sb } else { 0.0 })
            + (if elev_c >= 0.0 { sc } else { 0.0 });
        let land_plane_avg = if land_denom > 1e-12 { land_numer / land_denom } else { 0.0 };
        let coastal_floor =
            if land_weight_sum > 0.42 { land_plane_avg * ((land_weight_sum - 0.42) / 0.58) } else { 0.0 };
        let shelf_blend = smoothstep01((land_weight_sum - 0.3) / 0.16);
        let target_land_elev = f64::max(coastal_floor, raw_elev);
        return raw_elev + (target_land_elev - raw_elev) * shelf_blend;
    }
    raw_elev
}

/// Each cell's reach for the smooth ground: this many times the distance to its farthest neighbour.
pub const GROUND_REACH_FACTOR: f64 = 1.1;

/// Rings of neighbours around the nearest cell searched for cells whose reach covers a point.
pub const GROUND_CANDIDATE_RINGS: usize = 3;

/// Per-cell data of the smooth ground: slopes (see compute_cell_elevation_gradients) and reach (degrees).
#[derive(Clone, Debug)]
pub struct GroundField {
    pub grad_lon: Float32Array,
    pub grad_lat: Float32Array,
    pub reach: Float32Array,
}
