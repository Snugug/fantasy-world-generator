//! Port of packages/core/src/terrain-surface/compute-cell-elevation-gradients.ts.
//!
//! The ground between cell centres: the one surface the map's relief is drawn from and the
//! railway's grades are measured on. The triangulation is the caller's (`SurfaceTriangulation`).

use crate::core::WorldState;
use fmg_js::jsb::Float32Array;
#[cfg(feature = "parallel")]
use rayon::prelude::*;

/// A Delaunay triangulation as d3-delaunay exposes it.
pub trait SurfaceTriangulation {
    fn triangles(&self) -> &[u32];
    fn halfedges(&self) -> &[i32];
    /// `delaunay.find(x, y, i)`.
    fn find(&self, x: f64, y: f64, i: u32) -> u32;
}

/// `{ gradLon, gradLat }` of `computeCellElevationGradients`.
#[derive(Clone, Debug)]
pub struct CellElevationGradients {
    pub grad_lon: Float32Array,
    pub grad_lat: Float32Array,
}

/// Computes `(grad_lon, grad_lat)` for a single cell `c` from its 1-ring neighborhood using `elev`.
#[inline]
pub fn compute_single_cell_gradient_with_elev(state: &WorldState, elev: &[f32], c: usize) -> (f32, f32) {
    let mesh = &state.mesh;
    let lon = mesh.cell_lon[c] as f64;
    let lat = mesh.cell_lat[c] as f64;
    let h0 = elev[c] as f64;
    let is_land0 = h0 >= 0.0;
    let ns = mesh.cell_neighbor_offsets[c] as usize;
    let ne = mesh.cell_neighbor_offsets[c + 1] as usize;

    let mut sxx = 0.0;
    let mut sxy = 0.0;
    let mut syy = 0.0;
    let mut sxz = 0.0;
    let mut syz = 0.0;
    let mut min_dh = 0.0;
    let mut max_dh = 0.0;
    let mut count = 0u32;

    for i in ns..ne {
        let nb = mesh.cell_neighbor_ids[i] as usize;
        let dx = mesh.cell_lon[nb] as f64 - lon;
        let dy = mesh.cell_lat[nb] as f64 - lat;
        let d2 = dx * dx + dy * dy;
        if d2 < 1e-12 {
            continue;
        }

        let h_nb_raw = elev[nb] as f64;
        let mut h_nb = h_nb_raw;
        if is_land0 && h_nb_raw < 0.0 {
            h_nb = fmg_js::max(-12.0, h_nb_raw * 0.04);
        } else if !is_land0 && h_nb_raw >= 0.0 {
            h_nb = fmg_js::min(12.0, h_nb_raw * 0.04);
        }

        let dh = h_nb - h0;
        if dh < min_dh {
            min_dh = dh;
        }
        if dh > max_dh {
            max_dh = dh;
        }

        let w = 1.0 / fmg_js::max(1e-6, d2);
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

        let mut alpha = 1.0;
        for i in ns..ne {
            let nb = mesh.cell_neighbor_ids[i] as usize;
            let mx = (mesh.cell_lon[nb] as f64 - lon) * 0.5;
            let my = (mesh.cell_lat[nb] as f64 - lat) * 0.5;
            let delta = gx * mx + gy * my;
            if delta > max_dh && delta > 1e-9 {
                alpha = fmg_js::min(alpha, max_dh / delta);
            } else if delta < min_dh && delta < -1e-9 {
                alpha = fmg_js::min(alpha, min_dh / delta);
            }
        }

        ((gx * alpha) as f32, (gy * alpha) as f32)
    } else {
        (0.0, 0.0)
    }
}

#[inline]
pub fn compute_single_cell_gradient(state: &WorldState, c: usize) -> (f32, f32) {
    compute_single_cell_gradient_with_elev(state, state.cells.elevation_meters.as_slice(), c)
}

pub fn compute_cell_elevation_gradients(state: &WorldState) -> CellElevationGradients {
    compute_cell_elevation_gradients_with_elev(state, state.cells.elevation_meters.as_slice())
}

pub fn compute_cell_elevation_gradients_with_elev(state: &WorldState, elev: &[f32]) -> CellElevationGradients {
    let n = state.mesh.cell_count as usize;
    let mut grad_lon = Float32Array::zeros(n);
    let mut grad_lat = Float32Array::zeros(n);
    #[cfg(feature = "parallel")]
    {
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
    #[cfg(not(feature = "parallel"))]
    for c in 0..n {
        let (gx, gy) = compute_single_cell_gradient_with_elev(state, elev, c);
        grad_lon[c] = gx;
        grad_lat[c] = gy;
    }
    CellElevationGradients { grad_lon, grad_lat }
}

/// Barycentric weights of (px, py) in triangle a, b, c of `pts` (x, y pairs).
pub fn surface_barycentric(pts: &[f64], a: u32, b: u32, c: u32, px: f64, py: f64) -> [f64; 3] {
    let (a, b, c) = (a as usize, b as usize, c as usize);
    let ax = pts[a * 2];
    let ay = pts[a * 2 + 1];
    let v0x = pts[b * 2] - ax;
    let v0y = pts[b * 2 + 1] - ay;
    let v1x = pts[c * 2] - ax;
    let v1y = pts[c * 2 + 1] - ay;
    let den = v0x * v1y - v1x * v0y;
    if den.abs() <= 1e-18 {
        return [-1.0, -1.0, -1.0];
    }
    let v2x = px - ax;
    let v2y = py - ay;
    let inv_den = 1.0 / den;
    let wb = (v2x * v1y - v1x * v2y) * inv_den;
    let wc = (v0x * v2y - v2x * v0y) * inv_den;
    let wa = 1.0 - wb - wc;
    [wa, wb, wc]
}

/// A walker over a triangulation that remembers where it last was.
pub struct SurfaceLocator<'a, T: SurfaceTriangulation> {
    pub pts: &'a [f64],
    pub delaunay: &'a T,
    /// A triangle each site starts, for seeding a walk.
    pub site_start_tri: Vec<i32>,
    pub last_cell: u32,
    pub last_tri: i32,
}

/// The first triangle of each site in `delaunay`.
pub fn site_start_triangles<T: SurfaceTriangulation>(delaunay: &T, site_count: usize) -> Vec<i32> {
    let mut out = vec![-1i32; site_count];
    let triangles = delaunay.triangles();
    for (e, &v) in triangles.iter().enumerate() {
        let v = v as usize;
        if out[v] == -1 {
            out[v] = (e / 3) as i32;
        }
    }
    out
}

/// `[a, b, c, wa, wb, wc]` of `findSurfaceTriangle`.
pub type SurfaceHit = (u32, u32, u32, f64, f64, f64);

fn try_walk<T: SurfaceTriangulation>(
    loc: &mut SurfaceLocator<'_, T>,
    lon: f64,
    lat: f64,
    start_tri: i32,
    max_steps: u32,
) -> Option<SurfaceHit> {
    let triangles = loc.delaunay.triangles();
    let halfedges = loc.delaunay.halfedges();
    let mut cur_tri = start_tri;
    let mut prev_tri = -1i32;
    for _step in 0..max_steps {
        let e0 = cur_tri as usize * 3;
        let a = triangles[e0];
        let b = triangles[e0 + 1];
        let c = triangles[e0 + 2];
        let [wa, wb, wc] = surface_barycentric(loc.pts, a, b, c, lon, lat);
        if wa >= -1e-6 && wb >= -1e-6 && wc >= -1e-6 {
            loc.last_tri = cur_tri;
            return Some((a, b, c, wa, wb, wc));
        }
        // Half-edge e0 connects a->b (opp c), e0+1 connects b->c (opp a), e0+2 connects c->a (opp b)
        let mut best_coord = 0.0;
        let mut best_halfedge = -1i32;
        let mut check_exit = |coord: f64, he_idx: usize| {
            if coord < best_coord {
                let opp = halfedges[he_idx];
                if opp >= 0 {
                    let nxt_tri = opp / 3;
                    if nxt_tri != prev_tri {
                        best_coord = coord;
                        best_halfedge = opp;
                    }
                }
            }
        };
        check_exit(wa, e0 + 1);
        check_exit(wb, e0 + 2);
        check_exit(wc, e0);
        if best_halfedge < 0 {
            if wa >= -1e-3 && wb >= -1e-3 && wc >= -1e-3 {
                loc.last_tri = cur_tri;
                return Some((a, b, c, wa, wb, wc));
            }
            return None;
        }
        prev_tri = cur_tri;
        cur_tri = best_halfedge / 3;
    }
    None
}

/// The triangle around (lon, lat) and its barycentric weights, or `None` outside the triangulation.
pub fn find_surface_triangle<T: SurfaceTriangulation>(loc: &mut SurfaceLocator<'_, T>, lon: f64, lat: f64) -> Option<SurfaceHit> {
    let tri_count = (loc.delaunay.triangles().len() / 3) as i32;
    if tri_count == 0 {
        return None;
    }
    if loc.last_tri >= 0 && loc.last_tri < tri_count {
        let fast_hit = try_walk(loc, lon, lat, loc.last_tri, 6);
        if fast_hit.is_some() {
            return fast_hit;
        }
    }
    let c0 = loc.delaunay.find(lon, lat, loc.last_cell);
    loc.last_cell = c0;
    let seed_tri = loc.site_start_tri[c0 as usize];
    if seed_tri >= 0 {
        let seeded_hit = try_walk(loc, lon, lat, seed_tri, 32);
        if seeded_hit.is_some() {
            return seeded_hit;
        }
    }
    None
}

pub fn smoothstep01(t: f64) -> f64 {
    let c = fmg_js::max(0.0, fmg_js::min(1.0, t));
    c * c * (3.0 - 2.0 * c)
}

/// Elevation at (lon, lat) inside triangle a, b, c (raw barycentric weights wa, wb, wc).
#[allow(clippy::too_many_arguments)]
pub fn surface_elevation_in_triangle(
    pts: &[f64],
    elev: &[f32],
    grad_lon: &[f32],
    grad_lat: &[f32],
    a: u32,
    b: u32,
    c: u32,
    raw_wa: f64,
    raw_wb: f64,
    raw_wc: f64,
    lon: f64,
    lat: f64,
) -> f64 {
    let (a, b, c) = (a as usize, b as usize, c as usize);
    let cwa = fmg_js::max(0.0, raw_wa);
    let cwb = fmg_js::max(0.0, raw_wb);
    let cwc = fmg_js::max(0.0, raw_wc);
    let w_sum = fmg_js::max(1e-12, cwa + cwb + cwc);
    let wa = cwa / w_sum;
    let wb = cwb / w_sum;
    let wc = cwc / w_sum;

    let sa = wa * wa * (3.0 - 2.0 * wa);
    let sb = wb * wb * (3.0 - 2.0 * wb);
    let sc = wc * wc * (3.0 - 2.0 * wc);
    let s_sum = fmg_js::max(1e-12, sa + sb + sc);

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
        let land_numer = (if elev_a >= 0.0 { sa * fmg_js::max(0.0, ha) } else { 0.0 })
            + (if elev_b >= 0.0 { sb * fmg_js::max(0.0, hb) } else { 0.0 })
            + (if elev_c >= 0.0 { sc * fmg_js::max(0.0, hc) } else { 0.0 });
        let land_denom = (if elev_a >= 0.0 { sa } else { 0.0 })
            + (if elev_b >= 0.0 { sb } else { 0.0 })
            + (if elev_c >= 0.0 { sc } else { 0.0 });
        let land_plane_avg = if land_denom > 1e-12 { land_numer / land_denom } else { 0.0 };
        let coastal_floor =
            if land_weight_sum > 0.42 { land_plane_avg * ((land_weight_sum - 0.42) / 0.58) } else { 0.0 };
        let shelf_blend = smoothstep01((land_weight_sum - 0.3) / 0.16);
        let target_land_elev = fmg_js::max(coastal_floor, raw_elev);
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
