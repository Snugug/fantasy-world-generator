//! Smooth, zero-pinch, zero-flat-wall geomorphic lake shoreline extraction via Marching Squares
//! on a strictly C¹-continuous scalar field (`TerrainGround` + smooth log-sum-exp basin envelope +
//! multi-octave shoreline fBm + smooth ocean repulsion) — eliminating BOTH Voronoi edge cliffs
//! and Marching-Squares bbox border clipping!

use super::bank_cleanup::validate_and_fix_simple_ring_f32;
use super::bank_polygons::{point_in_ring, ring_signed_area};
pub use super::lake_selection::select_geomorphic_lakes;
use super::major_basins::LakeRecord;
use super::marching_squares::{taubin_smooth_closed, trace_marching_squares};
use crate::core::{derive_seed, WorldState};
use crate::gen::noise::create_noise_2d;
use crate::gen::spline::{sample_centripetal_catmull_rom, Point2D};
use crate::gen::terrain_ground::{ground_sampler, TerrainGround};
use rustc_hash::FxHashSet;

/// Extracts smooth, topographically conforming, strictly simple CCW lake shoreline rings for `lake`.
pub fn extract_lake_contours(
    state: &WorldState,
    tg: &TerrainGround,
    lake: &LakeRecord,
    hydro_seed: u32,
) -> Vec<Vec<[f64; 2]>> {
    if lake.cell_ids.is_empty() {
        return Vec::new();
    }
    let mesh = &state.mesh;
    let bounds = &state.meta.bounds;
    let m_per_deg_lat = state.meta.planet_radius_meters * std::f64::consts::PI / 180.0;
    let mid_lat = (bounds.min_lat + bounds.max_lat) * 0.5;
    let cos_mid = (mid_lat * std::f64::consts::PI / 180.0).cos().max(0.2);
    let m_per_deg_lon_global = m_per_deg_lat * cos_mid;
    let total_area_m2 = ((bounds.max_lon - bounds.min_lon) * m_per_deg_lon_global
        * (bounds.max_lat - bounds.min_lat)
        * m_per_deg_lat)
        .max(1.0);
    let cell_spacing_m = (total_area_m2 / (mesh.cell_count.max(1) as f64)).sqrt().max(500.0);

    // Local bounding box covering ALL Voronoi vertices (not just centroids!) of the lake's cells.
    let (mut min_lon, mut max_lon) = (f64::INFINITY, f64::NEG_INFINITY);
    let (mut min_lat, mut max_lat) = (f64::INFINITY, f64::NEG_INFINITY);
    let mut centroids: Vec<Point2D> = Vec::with_capacity(lake.cell_ids.len());
    let mut sum_lat = 0.0_f64;
    let mut max_depth = 10.0_f64;
    for &cid in &lake.cell_ids {
        let cx = mesh.cell_lon[cid] as f64;
        let cy = mesh.cell_lat[cid] as f64;
        centroids.push([cx, cy]);
        sum_lat += cy;
        min_lon = min_lon.min(cx);
        max_lon = max_lon.max(cx);
        min_lat = min_lat.min(cy);
        max_lat = max_lat.max(cy);
        let vs = mesh.cell_vertex_offsets[cid] as usize;
        let ve = mesh.cell_vertex_offsets[cid + 1] as usize;
        for vi in vs..ve {
            let vid = mesh.cell_vertex_ids[vi] as usize;
            let vx = mesh.vertex_lon[vid] as f64;
            let vy = mesh.vertex_lat[vid] as f64;
            min_lon = min_lon.min(vx);
            max_lon = max_lon.max(vx);
            min_lat = min_lat.min(vy);
            max_lat = max_lat.max(vy);
        }
        let depth = (lake.surface_elev - state.cells.elevation_meters[cid] as f64).max(0.0);
        if depth > max_depth {
            max_depth = depth;
        }
    }
    let lake_lat = sum_lat / centroids.len().max(1) as f64;
    let m_per_deg_lon = m_per_deg_lat * (lake_lat * std::f64::consts::PI / 180.0).cos().max(0.2);

    // Collect nearby ocean cell centroids (within 3 graph hops) for smooth C∞ ocean repulsion.
    let nearby_ocean = collect_nearby_ocean_centroids(state, &lake.cell_ids);

    // Generous >= 1.85 * cell_spacing_m margin beyond Voronoi cell vertices so the 0-contour NEVER
    // comes within 2 grid cells of the Marching-Squares bbox boundary!
    let pad_lon = (cell_spacing_m * 1.85) / m_per_deg_lon;
    let pad_lat = (cell_spacing_m * 1.85) / m_per_deg_lat;
    let eps_lon = (bounds.max_lon - bounds.min_lon) * 0.002;
    let eps_lat = (bounds.max_lat - bounds.min_lat) * 0.002;
    let x0 = (min_lon - pad_lon).max(bounds.min_lon + eps_lon);
    let x1 = (max_lon + pad_lon).min(bounds.max_lon - eps_lon);
    let y0 = (min_lat - pad_lat).max(bounds.min_lat + eps_lat);
    let y1 = (max_lat + pad_lat).min(bounds.max_lat - eps_lat);
    if x1 <= x0 + 1e-6 || y1 <= y0 + 1e-6 {
        return Vec::new();
    }

    let target_step_m = (cell_spacing_m / 7.5).clamp(700.0, 1450.0);
    let nx = (((x1 - x0) * m_per_deg_lon / target_step_m).ceil() as usize).clamp(36, 112);
    let ny = (((y1 - y0) * m_per_deg_lat / target_step_m).ceil() as usize).clamp(36, 112);
    let dx = (x1 - x0) / (nx - 1) as f64;
    let dy = (y1 - y0) / (ny - 1) as f64;

    let shore_noise = create_noise_2d(derive_seed(hydro_seed as f64, &format!("lake-ms:{}", lake.wid)));
    let fbm_scale = 1.0 / (cell_spacing_m * 0.54).max(1200.0);
    let fbm_amp = (max_depth * 0.22).clamp(3.6, 12.0);
    let k_soft = cell_spacing_m * 0.22;
    let r_core = cell_spacing_m * 0.48;
    let r_falloff = (cell_spacing_m * 0.42).max(500.0);
    let core_bias_max = (max_depth * 0.36).clamp(3.5, 13.0);
    let barrier_scale = max_depth * 1.15 + 28.0;
    let ocean_sigma = (cell_spacing_m * 0.62).max(900.0);
    let inv_ocean_sig2 = 1.0 / (ocean_sigma * ocean_sigma);

    // Strictly C¹-continuous scalar field (`phi < 0` inside lake, `phi > 0` outside lake).
    // ZERO discrete `if is_lake_cell` branching -> zero Voronoi wall cliffs, zero axis-aligned snapping!
    let mut field = vec![0.0_f64; nx * ny];
    let mut sampler = ground_sampler(tg, state);
    for j in 0..ny {
        let lat = y0 + j as f64 * dy;
        let edge_j = j.min(ny - 1 - j);
        for i in 0..nx {
            let lon = x0 + i as f64 * dx;
            let edge_i = i.min(nx - 1 - i);
            let edge_cells = edge_i.min(edge_j);
            if edge_cells == 0 {
                field[j * nx + i] = max_depth + 60.0;
                continue;
            }

            // Smooth log-sum-exp (soft-min) distance to the basin's Voronoi centroids (C∞ smooth!).
            let mut min_d = f64::INFINITY;
            let mut dists_buf = [0.0_f64; 32];
            let use_buf = centroids.len() <= dists_buf.len();
            for (ci, &c) in centroids.iter().enumerate() {
                let ddx = (lon - c[0]) * m_per_deg_lon;
                let ddy = (lat - c[1]) * m_per_deg_lat;
                let d = crate::math::len2(ddx, ddy);
                if d < min_d {
                    min_d = d;
                }
                if use_buf {
                    dists_buf[ci] = d;
                }
            }
            let mut exp_sum = 0.0_f64;
            if use_buf {
                for &d in &dists_buf[..centroids.len()] {
                    exp_sum += (-(d - min_d) / k_soft).exp();
                }
            } else {
                for &c in &centroids {
                    let d = crate::math::len2((lon - c[0]) * m_per_deg_lon, (lat - c[1]) * m_per_deg_lat);
                    exp_sum += (-(d - min_d) / k_soft).exp();
                }
            }
            let d_soft = min_d - k_soft * exp_sum.max(1.0).ln();

            let h_ground = sampler.sample(lon, lat);
            let h_rel = h_ground - lake.surface_elev;
            // Smooth bounded terrain term so extreme cliff outliers never crush organic shoreline coves.
            let h_span = (max_depth * 1.15).max(16.0);
            let h_eff = h_span * (h_rel / h_span).tanh();

            // Smooth basin-core negative pull (C² quintic falloff from centroid core to rim).
            let u_core = (1.0 - (d_soft / (cell_spacing_m * 0.72)).clamp(0.0, 1.0)).clamp(0.0, 1.0);
            let core_w = u_core * u_core * (3.0 - 2.0 * u_core);
            let core_pull = -core_bias_max * core_w;

            // Smooth C¹ confining rim barrier outside `r_core` (0 value & 0 slope at `d_soft <= r_core`).
            let excess = ((d_soft - r_core) / r_falloff).max(0.0);
            let barrier = excess * excess * (1.0 + 0.35 * excess) * barrier_scale;

            // Two-octave organic shoreline fBm (macro bays/peninsulas + micro coves).
            let px = lon * m_per_deg_lon * fbm_scale;
            let py = lat * m_per_deg_lat * fbm_scale;
            let n_macro = shore_noise.fbm(px, py, 3);
            let n_micro = shore_noise.fbm(px * 2.65 + 11.7, py * 2.65 - 5.3, 2);
            let noise_term = (0.62 * n_macro + 0.38 * n_micro) * fbm_amp;

            // Smooth C∞ Gaussian repulsion from nearby ocean cells (zero Voronoi ocean contact!).
            let mut ocean_rep = 0.0_f64;
            for &oc in &nearby_ocean {
                let ddx = (lon - oc[0]) * m_per_deg_lon;
                let ddy = (lat - oc[1]) * m_per_deg_lat;
                let d2 = ddx * ddx + ddy * ddy;
                if d2 < ocean_sigma * ocean_sigma * 9.0 {
                    ocean_rep += 95.0 * (-d2 * inv_ocean_sig2).exp();
                }
            }

            // Smooth outer safety frame within 3 cells of bbox border so contour NEVER touches border.
            let frame_guard = if edge_cells < 4 {
                let t = (4 - edge_cells) as f64 / 4.0;
                t * t * (max_depth + 60.0)
            } else {
                0.0
            };

            let mut phi = h_eff + core_pull + barrier + noise_term + ocean_rep + frame_guard;
            if min_d < cell_spacing_m * 0.22 && ocean_rep < 2.0 {
                let c_u = 1.0 - (min_d / (cell_spacing_m * 0.22));
                phi -= c_u * c_u * 6.0;
            }
            field[j * nx + i] = phi;
        }
    }

    let raw_loops = trace_marching_squares(&field, nx, ny, x0, y0, dx, dy);
    let mut rings: Vec<Vec<[f64; 2]>> = Vec::new();
    let clamp_min_x = bounds.min_lon + eps_lon;
    let clamp_max_x = bounds.max_lon - eps_lon;
    let clamp_min_y = bounds.min_lat + eps_lat;
    let clamp_max_y = bounds.max_lat - eps_lat;

    for mut lp in raw_loops {
        if lp.len() < 6 {
            continue;
        }
        let encloses_centroid = centroids.iter().any(|&c| point_in_ring(c, &lp));
        if !encloses_centroid {
            continue;
        }
        taubin_smooth_closed(&mut lp, 2);
        let mut curved = sample_centripetal_catmull_rom(&lp, 2.0, true);
        if curved.len() >= 2 {
            curved.pop();
        }
        for p in &mut curved {
            p[0] = p[0].clamp(clamp_min_x, clamp_max_x);
            p[1] = p[1].clamp(clamp_min_y, clamp_max_y);
        }
        if !validate_and_fix_simple_ring_f32(&mut curved, None) {
            continue;
        }
        if ring_signed_area(&curved) < 0.0 {
            curved.reverse();
        }
        if curved.len() >= 4 {
            curved.push(curved[0]);
            rings.push(curved);
        }
    }

    rings.sort_by(|a, b| ring_signed_area(b).abs().total_cmp(&ring_signed_area(a).abs()));
    rings
}

fn collect_nearby_ocean_centroids(state: &WorldState, lake_cells: &[usize]) -> Vec<Point2D> {
    let mesh = &state.mesh;
    let cells = &state.cells;
    let mut seen: FxHashSet<usize> = FxHashSet::default();
    let mut frontier: Vec<(usize, u8)> = Vec::with_capacity(lake_cells.len() * 6);
    for &c in lake_cells {
        if seen.insert(c) {
            frontier.push((c, 0));
        }
    }
    let mut ocean_pts = Vec::new();
    let mut head = 0usize;
    while head < frontier.len() {
        let (u, depth) = frontier[head];
        head += 1;
        if cells.waterbody_id[u] == 0 {
            ocean_pts.push([mesh.cell_lon[u] as f64, mesh.cell_lat[u] as f64]);
        }
        if depth >= 3 {
            continue;
        }
        let s = mesh.cell_neighbor_offsets[u] as usize;
        let e = mesh.cell_neighbor_offsets[u + 1] as usize;
        for i in s..e {
            let nb = mesh.cell_neighbor_ids[i] as usize;
            if seen.insert(nb) {
                frontier.push((nb, depth + 1));
            }
        }
    }
    ocean_pts
}
