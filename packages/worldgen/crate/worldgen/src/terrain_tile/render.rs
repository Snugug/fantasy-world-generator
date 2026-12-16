//! Fast Rust/WASM `260×260` RGBA32F terrain field tile rasterizer (`[elev, precip, temp, isLand]`),
//! mirroring `packages/tiles/src/terrain-tile/{build-terrain-field-tile,step4}.ts`.

use super::cache::{TerrainTileCache, TERRAIN_TILE_INNER, TERRAIN_TILE_SIZE, TERRAIN_TILE_SKIRT};
use super::escarpment::{apply_waterfall_escarpment_elevation, WaterfallEscarpmentRecord};
use super::tri::LoadedTri;
use crate::core::terrain_surface::compute_cell_elevation_gradients::surface_elevation_in_triangle;
use crate::core::terrain_surface::ground_candidates_of::{
    filter_ground_candidates_for_box, ground_candidates_of_with_elev, smooth_ground_elevation_with_candidates, GroundCandidates,
};
use crate::core::terrain_surface::volcanic_relief::{
    evaluate_volcanic_relief_specs_at_lon_lat, filter_volcano_specs_for_box,
};
use crate::core::WorldState;
#[cfg(feature = "parallel")]
use rayon::prelude::*;
use rustc_hash::FxHashMap;
use std::borrow::Cow;

#[inline]
fn mercator_lon(nx: f64) -> f64 {
    nx * 360.0 - 180.0
}

#[inline]
fn mercator_lat(ny: f64) -> f64 {
    let n = std::f64::consts::PI - 2.0 * std::f64::consts::PI * ny;
    (0.5 * (n.exp() - (-n).exp())).atan().to_degrees()
}

pub fn build_terrain_field_tile(state: &WorldState, cache: &mut TerrainTileCache, z: u32, x: u32, y: u32) -> Vec<f32> {
    let mut out = vec![0.0_f32; TERRAIN_TILE_SIZE * TERRAIN_TILE_SIZE * 4];
    let scale = (1u64 << z) as f64;
    let skirt_center = TERRAIN_TILE_SKIRT as f64 - 0.5;
    let mut lon_of_col = [0.0_f64; TERRAIN_TILE_SIZE];
    let mut lat_of_row = [0.0_f64; TERRAIN_TILE_SIZE];
    for col in 0..TERRAIN_TILE_SIZE {
        lon_of_col[col] = mercator_lon((x as f64 + (col as f64 - skirt_center) / TERRAIN_TILE_INNER as f64) / scale);
    }
    for row in 0..TERRAIN_TILE_SIZE {
        let ny = ((y as f64 + (row as f64 - skirt_center) / TERRAIN_TILE_INNER as f64) / scale).clamp(1e-9, 1.0 - 1e-9);
        lat_of_row[row] = mercator_lat(ny);
    }

    let b = &state.meta.bounds;
    let (min_lon, min_lat, max_lon, max_lat) = (b.min_lon, b.min_lat, b.max_lon, b.max_lat);
    let tile_min_lon = lon_of_col[0];
    let tile_max_lon = lon_of_col[TERRAIN_TILE_SIZE - 1];
    let tile_max_lat = lat_of_row[0];
    let tile_min_lat = lat_of_row[TERRAIN_TILE_SIZE - 1];

    let decay_cutoff = cache.decay_scale * 4.5;
    let tile_dx_out = 0.0_f64.max(min_lon - tile_max_lon).max(tile_min_lon - max_lon);
    let tile_dy_out = 0.0_f64.max(min_lat - tile_max_lat).max(tile_min_lat - max_lat);
    if tile_dx_out.hypot(tile_dy_out) >= decay_cutoff {
        for px in out.chunks_exact_mut(4) {
            px[0] = -2400.0;
            px[1] = 400.0;
            px[2] = 12.0;
            px[3] = 0.0;
        }
        return out;
    }

    let tile_escarpments: Vec<&WaterfallEscarpmentRecord> = if z >= 7 {
        cache
            .escarpments(state)
            .iter()
            .filter(|e| e.active && e.max_lon >= tile_min_lon && e.min_lon <= tile_max_lon && e.max_lat >= tile_min_lat && e.min_lat <= tile_max_lat)
            .collect()
    } else {
        Vec::new()
    };
    let has_escarpments = !tile_escarpments.is_empty();

    let fully_inside = tile_min_lon >= min_lon && tile_max_lon <= max_lon && tile_min_lat >= min_lat && tile_max_lat <= max_lat;
    let tri_count = (cache.delaunay.triangles.len() / 3) as i32;
    let real_n = cache.real_cell_count;
    let inv_decay_scale = 1.0 / cache.decay_scale;
    let land_edge_max_dist = cache.avg_spacing * 0.45;
    let mesh = &state.mesh;

    let use_filtered = z >= 6;
    let q_min_lon = if fully_inside { tile_min_lon } else { tile_min_lon.clamp(min_lon, max_lon) };
    let q_max_lon = if fully_inside { tile_max_lon } else { tile_max_lon.clamp(min_lon, max_lon) };
    let q_min_lat = if fully_inside { tile_min_lat } else { tile_min_lat.clamp(min_lat, max_lat) };
    let q_max_lat = if fully_inside { tile_max_lat } else { tile_max_lat.clamp(min_lat, max_lat) };
    let tile_volcano_specs = filter_volcano_specs_for_box(&cache.volcano_relief, q_min_lon, q_max_lon, q_min_lat, q_max_lat);

    const BAND_ROWS: usize = 16;
    let init_tri = cache.last_tri;
    let init_cell = cache.last_cell.min(real_n.saturating_sub(1));
    let cache_ref: &TerrainTileCache = cache;

    let render_band = |(band_idx, band_out): (usize, &mut [f32])| {
        let row_start = band_idx * BAND_ROWS;
        let band_row_count = band_out.len() / (TERRAIN_TILE_SIZE * 4);
        let mut tile_cand_map: FxHashMap<usize, GroundCandidates> = FxHashMap::default();
        let mut tri = LoadedTri::empty();
        let mut last_cell = init_cell;
        if tri_count > 0 && init_tri >= 0 && init_tri < tri_count {
            tri.load(cache_ref, init_tri);
        }
        let mut row_start_tri = tri.idx;
        let mut row_start_cell = last_cell;
        let mut last_cand_cell = usize::MAX;
        let mut last_cand_lon = 0.0;
        let mut last_cand_lat = 0.0;
        let mut last_cand_elev = 0.0;
        let mut last_cand_owned: Option<GroundCandidates> = None;

        for local_row in 0..band_row_count {
            let row = row_start + local_row;
            let lat = lat_of_row[row];
            let dy_out = if fully_inside { 0.0 } else { 0.0_f64.max(min_lat - lat).max(lat - max_lat) };
            let q_lat = if fully_inside { lat } else { lat.clamp(min_lat, max_lat) };
            if local_row > 0 {
                if row_start_tri >= 0 && row_start_tri != tri.idx {
                    tri.load(cache_ref, row_start_tri);
                }
                last_cell = row_start_cell;
            }
            let row_base = local_row * TERRAIN_TILE_SIZE;

            for col in 0..TERRAIN_TILE_SIZE {
                let lon = lon_of_col[col];
                let base = (row_base + col) * 4;

                let mut dist_out = 0.0;
                if !fully_inside {
                    let dx_out = 0.0_f64.max(min_lon - lon).max(lon - max_lon);
                    if dx_out > 0.0 || dy_out > 0.0 {
                        dist_out = (dx_out * dx_out + dy_out * dy_out).sqrt();
                        if dist_out >= decay_cutoff {
                            band_out[base] = -2400.0;
                            band_out[base + 1] = 400.0;
                            band_out[base + 2] = 12.0;
                            band_out[base + 3] = 0.0;
                            continue;
                        }
                    }
                }

                let mut hit: Option<(f64, f64, f64)> = None;
                if tri.valid {
                    let v2x = lon - tri.ax;
                    let v2y = lat - tri.ay;
                    let wb = (v2x * tri.v1y - tri.v1x * v2y) * tri.inv_den;
                    let wc = (tri.v0x * v2y - v2x * tri.v0y) * tri.inv_den;
                    let wa = 1.0 - wb - wc;
                    if wa >= -1e-6 && wb >= -1e-6 && wc >= -1e-6 {
                        hit = Some((wa, wb, wc));
                    }
                }
                if hit.is_none() && tri_count > 0 {
                    if tri.idx >= 0 {
                        hit = tri.try_walk(cache_ref, tri.idx, 6, lon, lat);
                    }
                    if hit.is_none() {
                        let c0 = cache_ref.neighbors.nearest(cache_ref.pts.as_chunks::<2>().0, [lon, lat], last_cell);
                        last_cell = c0;
                        let seed_tri = cache_ref.site_start_tri[c0];
                        if seed_tri >= 0 {
                            hit = tri.try_walk(cache_ref, seed_tri, 32, lon, lat);
                        }
                    }
                }

                let (mut final_elev, mut final_precip, mut final_temp, is_land);
                if let Some((hwa, hwb, hwc)) = hit {
                    if dist_out == 0.0 {
                        let mut exact: Option<usize> = None;
                        for &vi in &[tri.a, tri.b, tri.c] {
                            if vi < real_n {
                                let dx = cache_ref.pts[vi * 2] - lon;
                                let dy = cache_ref.pts[vi * 2 + 1] - lat;
                                if dx * dx + dy * dy < 1e-11 {
                                    exact = Some(vi);
                                    break;
                                }
                            }
                        }
                        if let Some(ec) = exact {
                            let mut h = cache_ref.elev[ec] as f64;
                            if has_escarpments {
                                h = apply_waterfall_escarpment_elevation(h, &tile_escarpments, lon, lat);
                            }
                            band_out[base] = h as f32;
                            band_out[base + 1] = cache_ref.precip[ec];
                            band_out[base + 2] = cache_ref.temp[ec];
                            band_out[base + 3] = if h >= 0.0 { 1.0 } else { 0.0 };
                            if col == 0 {
                                row_start_tri = tri.idx;
                                row_start_cell = last_cell;
                            }
                            continue;
                        }
                    }

                    let q_lon = if fully_inside { lon } else { lon.clamp(min_lon, max_lon) };
                    let mut near = last_cell;
                    let mut known_nearest = false;
                    if near < real_n {
                        let ndx = q_lon - mesh.cell_lon[near] as f64;
                        let ndy = q_lat - mesh.cell_lat[near] as f64;
                        if ndx * ndx + ndy * ndy < cache_ref.min_half_dist_sq[near] {
                            known_nearest = true;
                        }
                    }
                    if !known_nearest {
                        let mut best_seed = last_cell;
                        let mut best_d2 = f64::INFINITY;
                        for &vi in &[tri.a, tri.b, tri.c] {
                            if vi < real_n {
                                let vdx = q_lon - mesh.cell_lon[vi] as f64;
                                let vdy = q_lat - mesh.cell_lat[vi] as f64;
                                let vd2 = vdx * vdx + vdy * vdy;
                                if vd2 < best_d2 {
                                    best_d2 = vd2;
                                    best_seed = vi;
                                }
                            }
                        }
                        if best_seed < real_n && best_d2 < cache_ref.min_half_dist_sq[best_seed] {
                            near = best_seed;
                            last_cell = near;
                        } else {
                            near = cache_ref.neighbors.nearest(cache_ref.pts.as_chunks::<2>().0, [q_lon, q_lat], best_seed);
                            if near >= real_n {
                                let mut best_grid_d2 = f64::INFINITY;
                                let mut best_id = near;
                                cache_ref.grid.for_each_within(state, q_lon, q_lat, cache_ref.avg_spacing * 3.0, |cid, d2| {
                                    if d2 < best_grid_d2 {
                                        best_grid_d2 = d2;
                                        best_id = cid;
                                    }
                                });
                                near = best_id;
                            } else {
                                last_cell = near;
                            }
                        }
                    }

                    if near < real_n {
                        if near != last_cand_cell {
                            last_cand_cell = near;
                            last_cand_lon = mesh.cell_lon[near] as f64;
                            last_cand_lat = mesh.cell_lat[near] as f64;
                            last_cand_elev = cache_ref.base_elev[near] as f64;
                            if use_filtered {
                                let entry = tile_cand_map.entry(near).or_insert_with(|| {
                                    let full = ground_candidates_of_with_elev(
                                        state, &cache_ref.ground, near as u32, &cache_ref.cand_table, &cache_ref.base_elev,
                                    );
                                    match filter_ground_candidates_for_box(full, q_min_lon, q_max_lon, q_min_lat, q_max_lat) {
                                        Cow::Borrowed(b) => b.clone(),
                                        Cow::Owned(o) => o,
                                    }
                                });
                                last_cand_owned = Some(entry.clone());
                            } else {
                                last_cand_owned = None;
                            }
                        }
                        let cands: &GroundCandidates = match &last_cand_owned {
                            Some(o) => o,
                            None => ground_candidates_of_with_elev(
                                state, &cache_ref.ground, near as u32, &cache_ref.cand_table, &cache_ref.base_elev,
                            ),
                        };
                        final_elev = smooth_ground_elevation_with_candidates(
                            cands, last_cand_lon, last_cand_lat, last_cand_elev, q_lon, q_lat,
                        );
                        if !tile_volcano_specs.is_empty() {
                            final_elev += evaluate_volcanic_relief_specs_at_lon_lat(
                                &cache_ref.volcano_relief,
                                &tile_volcano_specs,
                                q_lon,
                                q_lat,
                            );
                        }
                    } else {
                        final_elev = surface_elevation_in_triangle(
                            &cache_ref.pts, &cache_ref.elev, &cache_ref.grad_lon, &cache_ref.grad_lat,
                            tri.a as u32, tri.b as u32, tri.c as u32, hwa, hwb, hwc, lon, lat,
                        );
                    }

                    let cwa = hwa.max(0.0);
                    let cwb = hwb.max(0.0);
                    let cwc = hwc.max(0.0);
                    let inv_w = 1.0 / (cwa + cwb + cwc).max(1e-12);
                    let (wa, wb, wc) = (cwa * inv_w, cwb * inv_w, cwc * inv_w);
                    final_precip = wa * tri.pa + wb * tri.pb + wc * tri.pc;
                    final_temp = wa * tri.ta + wb * tri.tb + wc * tri.tc;
                    is_land = if dist_out <= land_edge_max_dist && final_elev >= 0.0 { 1.0_f32 } else { 0.0_f32 };
                } else {
                    let c0 = cache_ref.neighbors.nearest(cache_ref.pts.as_chunks::<2>().0, [lon, lat], last_cell);
                    last_cell = c0;
                    final_elev = cache_ref.elev[c0] as f64;
                    final_precip = cache_ref.precip[c0] as f64;
                    final_temp = cache_ref.temp[c0] as f64;
                    is_land = if dist_out <= land_edge_max_dist && final_elev >= 0.0 { 1.0_f32 } else { 0.0_f32 };
                }

                if dist_out > 0.0 {
                    let ratio = dist_out * inv_decay_scale;
                    let abyss_mix = 1.0 - (-(ratio * ratio)).exp();
                    final_elev += (-2400.0 - final_elev) * abyss_mix;
                    final_precip += (400.0 - final_precip) * abyss_mix;
                    final_temp += (12.0 - final_temp) * abyss_mix;
                } else if has_escarpments {
                    final_elev = apply_waterfall_escarpment_elevation(final_elev, &tile_escarpments, lon, lat);
                }

                band_out[base] = final_elev as f32;
                band_out[base + 1] = final_precip as f32;
                band_out[base + 2] = final_temp as f32;
                band_out[base + 3] = is_land;
                if col == 0 {
                    row_start_tri = tri.idx;
                    row_start_cell = last_cell;
                }
            }
        }
    };

    #[cfg(feature = "parallel")]
    out.par_chunks_mut(TERRAIN_TILE_SIZE * 4 * BAND_ROWS).enumerate().for_each(render_band);
    #[cfg(not(feature = "parallel"))]
    out.chunks_mut(TERRAIN_TILE_SIZE * 4 * BAND_ROWS).enumerate().for_each(render_band);
    out
}
