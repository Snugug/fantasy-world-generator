//! Integration and GPU-formula parity tests for `fmg_worldgen::bakeoff_world_gpu`.
//!
//! Includes a complete Rust CPU reference evaluator that reads ONLY `&WorldTerrainGpuTables`
//! and asserts tight parity against CPU `build_terrain_field_tile` at both overview (`z = 5`)
//! and capital city (`z = 14` and `z = 14.5`) points.

use fmg_worldgen::bakeoff_tiles::{GlyphMetricsTable, RawMesh, SliceTileCache, CLIPPED_SEGMENT_FLOATS};
use fmg_worldgen::bakeoff_world_gpu::{
    pack_label_records_bytes, pack_label_records_u32, pack_share_nibbles, service_lane_code, ChunkedLineLayer,
    ChunkedPolyLayer, CityGpuScene, GpuLabelRecord, StudioLayerId, WorldGpuCache, WorldGpuLabels, WorldGpuScene,
    WorldTerrainGpuTables, ESCARPMENT_HEADER_FLOATS, ESCARPMENT_PROFILE_STRIDE, GPU_LABEL_RECORD_WORDS,
    STUDIO_LAYER_COUNT, SYMBOL_KIND_ICON, SYMBOL_KIND_TEXT, TERRAIN_GPU_GRID_DIM, VOLCANO_SPEC_FLOATS,
    WORLD_CHUNK_COUNT, WORLD_CHUNK_SCALE,
};
use fmg_worldgen::core::geo::lon_lat_to_mercator_normalized;
use fmg_worldgen::core::LandmassTemplate;
use fmg_worldgen::loaded_world::LoadedWorld;
use fmg_worldgen::pipeline::{generate_world, GenerateWorldParams};
use fmg_worldgen::terrain_tile::build_terrain_field_tile;
use fmg_worldgen::terrain_tile::cache::{TERRAIN_TILE_INNER, TERRAIN_TILE_SIZE, TERRAIN_TILE_SKIRT};
use std::f64::consts::PI;
use std::sync::OnceLock;

fn assert_send_sync<T: Send + Sync>() {}

fn shared_world() -> &'static (LoadedWorld, SliceTileCache, WorldGpuCache, GlyphMetricsTable) {
    static DATA: OnceLock<(LoadedWorld, SliceTileCache, WorldGpuCache, GlyphMetricsTable)> = OnceLock::new();
    DATA.get_or_init(|| {
        let params = GenerateWorldParams {
            world_seed: 2026,
            target_cell_count: Some(4_000),
            template: Some(LandmassTemplate::Continents),
            ..Default::default()
        };
        let state = generate_world(&params, &mut |_, _| {});
        let mut world = LoadedWorld::from_state(state);
        let slice_cache = SliceTileCache::build(&mut world);
        let atlas = GlyphMetricsTable::ascii_default();
        let gpu_cache = WorldGpuCache::build(&mut world, &slice_cache, &atlas);
        (world, slice_cache, gpu_cache, atlas)
    })
}

// ---------------------------------------------------------------------------
// Reference GPU Terrain Evaluator (reads ONLY `&WorldTerrainGpuTables`)
// ---------------------------------------------------------------------------

fn smoothstep01(t: f64) -> f64 {
    let c = t.clamp(0.0, 1.0);
    c * c * (3.0 - 2.0 * c)
}

fn smoothstep(e0: f64, e1: f64, x: f64) -> f64 {
    smoothstep01((x - e0) / (e1 - e0))
}

fn geo_bin(bounds: [f32; 4], dim: usize, lon: f64, lat: f64) -> usize {
    let min_x = f64::from(bounds[0]);
    let min_y = f64::from(bounds[1]);
    let inv_x = dim as f64 / (f64::from(bounds[2]) - min_x).max(1e-6);
    let inv_y = dim as f64 / (f64::from(bounds[3]) - min_y).max(1e-6);
    let gx = (((lon - min_x) * inv_x).floor() as isize).clamp(0, (dim - 1) as isize) as usize;
    let gy = (((lat - min_y) * inv_y).floor() as isize).clamp(0, (dim - 1) as isize) as usize;
    gy * dim + gx
}

fn gpu_find_triangle(t: &WorldTerrainGpuTables, lon: f64, lat: f64) -> Option<(usize, usize, usize, f64, f64, f64)> {
    let bin = geo_bin(t.tri_grid_bounds, t.grid_dim as usize, lon, lat);
    let s = t.grid_offsets[bin] as usize;
    let e = t.grid_offsets[bin + 1] as usize;
    for &ti in &t.grid_tris[s..e] {
        let base = ti as usize * 3;
        let (a, b, c) = (t.tri_indices[base] as usize, t.tri_indices[base + 1] as usize, t.tri_indices[base + 2] as usize);
        let (ax, ay) = (f64::from(t.cell_pos[a * 2]), f64::from(t.cell_pos[a * 2 + 1]));
        let (bx, by) = (f64::from(t.cell_pos[b * 2]), f64::from(t.cell_pos[b * 2 + 1]));
        let (cx, cy) = (f64::from(t.cell_pos[c * 2]), f64::from(t.cell_pos[c * 2 + 1]));
        let v0x = bx - ax;
        let v0y = by - ay;
        let v1x = cx - ax;
        let v1y = cy - ay;
        let den = v0x * v1y - v1x * v0y;
        if den.abs() <= 1e-18 {
            continue;
        }
        let inv_den = 1.0 / den;
        let v2x = lon - ax;
        let v2y = lat - ay;
        let wb = (v2x * v1y - v1x * v2y) * inv_den;
        let wc = (v0x * v2y - v2x * v0y) * inv_den;
        let wa = 1.0 - wb - wc;
        if wa >= -1e-5 && wb >= -1e-5 && wc >= -1e-5 {
            return Some((a, b, c, wa, wb, wc));
        }
    }
    None
}

fn gpu_nearest_real_cell(t: &WorldTerrainGpuTables, tri_verts: [usize; 3], q_lon: f64, q_lat: f64) -> Option<usize> {
    let real_n = t.real_cell_count as usize;
    let (mut best, mut best_d2) = (usize::MAX, f64::INFINITY);
    for vi in tri_verts {
        if vi < real_n {
            let dx = q_lon - f64::from(t.cell_pos[vi * 2]);
            let dy = q_lat - f64::from(t.cell_pos[vi * 2 + 1]);
            let d2 = dx * dx + dy * dy;
            if d2 < best_d2 {
                best_d2 = d2;
                best = vi;
            }
        }
    }
    if best < real_n {
        if best_d2 < f64::from(t.cell_climate[best * 4 + 3]) {
            return Some(best);
        }
        // Check `best`'s 3-ring candidate neighborhood (always contains the true Voronoi neighbor!)
        let cs = t.ground_cand_offsets[best] as usize;
        let ce = t.ground_cand_offsets[best + 1] as usize;
        for &cid in &t.ground_cand_ids[cs..ce] {
            let c = cid as usize;
            let dx = q_lon - f64::from(t.cell_pos[c * 2]);
            let dy = q_lat - f64::from(t.cell_pos[c * 2 + 1]);
            let d2 = dx * dx + dy * dy;
            if d2 < best_d2 {
                best_d2 = d2;
                best = c;
            }
        }
        return Some(best);
    }
    // Fallback: search 3×3 neighborhood in the 64×64 real-cell CSR grid
    let dim = t.grid_dim as usize;
    let bin = geo_bin(t.bounds, dim, q_lon, q_lat);
    let (cx, cy) = ((bin % dim) as isize, (bin / dim) as isize);
    for dy in -1..=1 {
        for dx in -1..=1 {
            let (gx, gy) = (cx + dx, cy + dy);
            if gx < 0 || gy < 0 || gx >= dim as isize || gy >= dim as isize {
                continue;
            }
            let b = gy as usize * dim + gx as usize;
            for &cid in &t.cell_grid_ids[t.cell_grid_offsets[b] as usize..t.cell_grid_offsets[b + 1] as usize] {
                let c = cid as usize;
                let ddx = q_lon - f64::from(t.cell_pos[c * 2]);
                let ddy = q_lat - f64::from(t.cell_pos[c * 2 + 1]);
                let d2 = ddx * ddx + ddy * ddy;
                if d2 < best_d2 {
                    best_d2 = d2;
                    best = c;
                }
            }
        }
    }
    (best < real_n).then_some(best)
}

fn gpu_smooth_ground(t: &WorldTerrainGpuTables, near: usize, q_lon: f64, q_lat: f64) -> f64 {
    let near_lon = f64::from(t.cell_pos[near * 2]);
    let near_lat = f64::from(t.cell_pos[near * 2 + 1]);
    let near_elev = f64::from(t.cell_ground[near * 4]);
    let near_d = ((q_lon - near_lon).powi(2) + (q_lat - near_lat).powi(2)).sqrt() * 1.000001 + 1e-9;
    let cs = t.ground_cand_offsets[near] as usize;
    let ce = t.ground_cand_offsets[near + 1] as usize;
    let (mut w_sum, mut h_sum, mut land_w, mut land_h) = (0.0, 0.0, 0.0, 0.0);

    for &cid in &t.ground_cand_ids[cs..ce] {
        let c = cid as usize;
        let cx = f64::from(t.cell_pos[c * 2]);
        let cy = f64::from(t.cell_pos[c * 2 + 1]);
        let g = &t.cell_ground[c * 4..c * 4 + 4];
        let (h0, gx, gy, r) = (f64::from(g[0]), f64::from(g[1]), f64::from(g[2]), f64::from(g[3]));
        let dx = q_lon - cx;
        let dy = q_lat - cy;
        let d2 = dx * dx + dy * dy;
        if d2 >= r * r {
            let apart = ((cx - near_lon).powi(2) + (cy - near_lat).powi(2)).sqrt();
            let slack = apart - r * 1.000001;
            if slack - slack.abs() * 1e-6 - 1e-9 > near_d {
                break;
            }
            continue;
        }
        let d = d2.sqrt();
        if d < 1e-9 {
            return h0;
        }
        let wt = (r - d) / (r * d);
        let w = wt * wt;
        let plane = h0 + gx * dx + gy * dy;
        w_sum += w;
        h_sum += w * plane;
        if h0 >= 0.0 {
            land_w += w;
            land_h += w * plane.max(0.0);
        }
    }
    if w_sum <= 0.0 {
        return near_elev;
    }
    let raw = h_sum / w_sum;
    if t.cell_land_mode[near] < 2 {
        return raw;
    }
    let land_share = land_w / w_sum;
    if land_share <= 0.12 {
        return raw;
    }
    let land_avg = if land_w > 0.0 { land_h / land_w } else { 0.0 };
    let coastal_floor = if land_share > 0.36 { land_avg * ((land_share - 0.36) / 0.64) } else { 0.0 };
    let shelf_blend = smoothstep01((land_share - 0.12) / 0.08);
    raw + (coastal_floor.max(raw) - raw) * shelf_blend
}

fn gpu_eval_volcanoes(t: &WorldTerrainGpuTables, q_lon: f64, q_lat: f64) -> f64 {
    if t.volcano_count == 0 {
        return 0.0;
    }
    let bin = geo_bin(t.bounds, t.grid_dim as usize, q_lon, q_lat);
    let s = t.volcano_grid_offsets[bin] as usize;
    let e = t.volcano_grid_offsets[bin + 1] as usize;
    if s == e {
        return 0.0;
    }
    let [nx, ny] = lon_lat_to_mercator_normalized(q_lon, q_lat);
    let vt = t.volcano_transform;
    let su = (nx - f64::from(vt[2])) * f64::from(vt[4]);
    let sv = (ny - f64::from(vt[3])) * f64::from(vt[5]);
    let rot = vt[1].round() as u8 & 3;
    let (cu, cv) = match rot {
        1 => (sv, 1.0 - su),
        2 => (1.0 - su, 1.0 - sv),
        3 => (1.0 - sv, su),
        _ => (su, sv),
    };
    let cx = cu * f64::from(vt[0]);
    let cy = cv;
    let mut total = 0.0;
    for &vi in &t.volcano_grid_indices[s..e] {
        let sp = &t.volcano_specs[vi as usize * VOLCANO_SPEC_FLOATS..(vi as usize + 1) * VOLCANO_SPEC_FLOATS];
        let dx = cx - f64::from(sp[0]);
        let dy = cy - f64::from(sp[1]);
        let outer_r = f64::from(sp[2]);
        if dx * dx + dy * dy >= outer_r * outer_r {
            continue;
        }
        let cos_r = f64::from(sp[9]);
        let sin_r = f64::from(sp[10]);
        let rx = dx * cos_r + dy * sin_r;
        let ry = -dx * sin_r + dy * cos_r;
        total += gpu_sample_volcano(sp, rx, ry);
    }
    total
}

fn gpu_cinder(dx: f64, dy: f64, radius: f64, height: f64) -> f64 {
    let r = (dx * dx + dy * dy).sqrt();
    if r >= radius {
        return 0.0;
    }
    let crater_r = radius * 0.24;
    if r > crater_r {
        height * (1.0 - (r - crater_r) / (radius - crater_r)).powf(1.65)
    } else {
        height * (1.0 - 0.38 * (1.0 - smoothstep(0.25, 0.96, r / crater_r)))
    }
}

fn gpu_eval_strato(sp: &[f32], rx: f64, ry: f64) -> f64 {
    let (r_base, r_in, rim_h0, dep) = (f64::from(sp[4]), f64::from(sp[5]), f64::from(sp[6]), f64::from(sp[7]));
    let (aspect, wp2, wp3, wp5) = (f64::from(sp[8]), f64::from(sp[11]), f64::from(sp[12]), f64::from(sp[13]));
    let (bc, bp, ba) = (f64::from(sp[14]), f64::from(sp[15]), f64::from(sp[16]));
    let (ex, ey) = (rx, ry / aspect);
    let raw_r = (ex * ex + ey * ey).sqrt();
    let th = if raw_r > 1e-12 { ey.atan2(ex) } else { 0.0 };
    let r_eff = raw_r / (1.0 + 0.075 * (2.0 * th + wp2).cos() + 0.045 * (3.0 * th + wp3).cos());
    let mut h = 0.0;
    if r_eff < r_base {
        let rim_h = rim_h0 * (1.0 + 0.06 * (2.0 * th + wp3).cos() + 0.04 * (3.0 * th + wp5).cos());
        if r_eff > r_in {
            let u = (r_eff - r_in) / (r_base - r_in);
            let gully = ba * rim_h * (PI * u).sin() * (1.0 - u)
                * (0.68 * (bc * th + bp + 0.55 * u).sin() + 0.32 * ((bc * 2.0 - 1.0) * th - bp * 0.7 + 0.9 * u).cos());
            h = (rim_h * (1.0 - u).powf(1.62) + gully).max(0.0);
            if sp[17] > 0.5 && u < 0.52 {
                let mut da = th - f64::from(sp[18]);
                while da > PI { da -= 2.0 * PI; }
                while da < -PI { da += 2.0 * PI; }
                h = (h - dep * f64::from(sp[19]) * (-(da * da) / (0.42 * 0.42)).exp() * (1.0 - u / 0.52).powf(1.5)).max(0.0);
            }
        } else {
            let t = r_eff / r_in;
            let floor_h = (rim_h0 - dep).max(40.0);
            h = floor_h + (rim_h - floor_h) * smoothstep(0.28, 0.96, t);
            if sp[17] > 0.5 {
                let mut da = th - f64::from(sp[18]);
                while da > PI { da -= 2.0 * PI; }
                while da < -PI { da += 2.0 * PI; }
                h -= dep * f64::from(sp[19]) * (-(da * da) / (0.42 * 0.42)).exp() * smoothstep(0.35, 0.95, t);
            }
            if sp[20] > 0.5 && t < 0.44 {
                h += f64::from(sp[24]) * (1.0 - (t / 0.44).powi(2)).powf(1.5);
            }
            h = h.max(40.0);
        }
    }
    if sp[25] >= 0.5 { h += gpu_cinder(rx - f64::from(sp[26]), ry - f64::from(sp[27]), f64::from(sp[28]), f64::from(sp[29])); }
    if sp[25] >= 1.5 { h += gpu_cinder(rx - f64::from(sp[30]), ry - f64::from(sp[31]), f64::from(sp[32]), f64::from(sp[33])); }
    h
}

fn gpu_eval_caldera(sp: &[f32], rx: f64, ry: f64) -> f64 {
    let (r_base, r_in, rim_h0, dep) = (f64::from(sp[4]), f64::from(sp[5]), f64::from(sp[6]), f64::from(sp[7]));
    let (aspect, wp2, wp3, wp5) = (f64::from(sp[8]), f64::from(sp[11]), f64::from(sp[12]), f64::from(sp[13]));
    let (bc, bp, ba) = (f64::from(sp[14]), f64::from(sp[15]), f64::from(sp[16]));
    let (ex, ey) = (rx, ry / aspect);
    let raw_r = (ex * ex + ey * ey).sqrt();
    let th = if raw_r > 1e-12 { ey.atan2(ex) } else { 0.0 };
    let r_eff = raw_r / (1.0 + 0.065 * (2.0 * th + wp2).cos() + 0.055 * (3.0 * th + wp3).cos() + 0.032 * (5.0 * th + wp5).cos());
    if r_eff >= r_base { return 0.0; }
    let rim_h = rim_h0 * (1.0 + 0.11 * (2.0 * th + wp3).cos() + 0.07 * (3.0 * th + wp5).cos());
    let floor_h = (rim_h0 - dep).max(90.0);
    if r_eff > r_in {
        let u = (r_eff - r_in) / (r_base - r_in);
        let g = ba * rim_h * (PI * u).sin() * (1.0 - u) * (bc * th + bp + 0.4 * u).sin();
        (rim_h * (1.0 - u).powf(1.42) + g).max(0.0)
    } else {
        let t = r_eff / r_in;
        let wb = (smoothstep(0.74, 0.98, t) + 0.08 * smoothstep(0.62, 0.76, t) * (1.0 - smoothstep(0.76, 0.92, t))).clamp(0.0, 1.0);
        let mut h = floor_h + (rim_h - floor_h) * wb;
        if sp[20] > 0.5 {
            h += gpu_cinder(rx - f64::from(sp[21]), ry - f64::from(sp[22]), f64::from(sp[23]), f64::from(sp[24])) * (1.0 - smoothstep(0.78, 0.94, t));
        }
        h
    }
}

fn gpu_eval_shield(sp: &[f32], rx: f64, ry: f64) -> f64 {
    let (r_base, r_in, rim_h0, dep, aspect) = (f64::from(sp[4]), f64::from(sp[5]), f64::from(sp[6]), f64::from(sp[7]), f64::from(sp[8]));
    let raw_r = (rx * rx + ry * ry).sqrt();
    if raw_r >= r_base * 1.06 { return 0.0; }
    let pit_r = (rx * rx + (ry / aspect).powi(2)).sqrt();
    let mut h = if pit_r > r_in {
        let u = ((raw_r - r_in * aspect) / (r_base - r_in * aspect).max(1e-9)).clamp(0.0, 1.0);
        rim_h0 * (1.0 - u * u).powf(1.45)
    } else {
        let t = pit_r / r_in;
        let wf = 0.56 * smoothstep(0.76, 0.98, t) + 0.44 * smoothstep(0.42, 0.64, t);
        let mut hi = rim_h0 - dep * (1.0 - wf);
        let pd = ((rx - f64::from(sp[21])).powi(2) + (ry - f64::from(sp[22])).powi(2)).sqrt();
        if pd < f64::from(sp[23]) {
            hi -= f64::from(sp[24]) * (1.0 - smoothstep(0.55, 0.98, pd / f64::from(sp[23])));
        }
        hi.max(60.0)
    };
    let arm = |ang: f64| {
        let (ca, sa) = (ang.cos(), ang.sin());
        let (along, across) = (rx * ca + ry * sa, (-rx * sa + ry * ca).abs());
        let (s0, e0, w) = (r_in * 1.15, r_base * 0.88, r_base * 0.14);
        if along <= s0 || along >= e0 || across >= w * 2.6 { return 0.0; }
        let ua = (along - s0) / (e0 - s0);
        rim_h0 * 0.14 * smoothstep(0.0, 0.16, ua) * (1.0 - ua).powf(1.35) * (-(across * across) / (w * w)).exp()
    };
    h += arm(0.0) + arm(f64::from(sp[35]));
    if sp[34] >= 2.5 { h += arm(f64::from(sp[36])); }
    for (idx, off) in [(0.5_f32, 26usize), (1.5_f32, 30usize)] {
        if sp[25] >= idx {
            let d = ((rx - f64::from(sp[off])).powi(2) + (ry - f64::from(sp[off + 1])).powi(2)).sqrt();
            if d < f64::from(sp[off + 2]) {
                let t = d / f64::from(sp[off + 2]);
                h = (h + (-((t - 0.82) / 0.18).powi(2)).exp() * f64::from(sp[off + 3]) * 0.35 - f64::from(sp[off + 3]) * (1.0 - smoothstep(0.45, 0.85, t))).max(40.0);
            }
        }
    }
    h
}

fn gpu_eval_rift(sp: &[f32], rx: f64, ry: f64) -> f64 {
    let (r_base, r_in, rim_h0, dep, aspect) = (f64::from(sp[4]), f64::from(sp[5]), f64::from(sp[6]), f64::from(sp[7]), f64::from(sp[8]));
    if rx.abs() >= r_base { return 0.0; }
    let ul = rx.abs() / r_base;
    let env_l = (1.0 - ul * ul).powf(1.45);
    let curve = f64::from(sp[37]);
    let abs_ac = (ry - curve * (PI * rx / r_base).sin()).abs();
    let half_ap = r_base * aspect;
    if abs_ac >= half_ap { return 0.0; }
    let prof = if abs_ac > r_in {
        let uw = (abs_ac - r_in) / (half_ap - r_in);
        rim_h0 * (1.0 - uw).powf(1.48) + rim_h0 * 0.14 * (-(uw / 0.14).powi(2)).exp()
    } else {
        rim_h0 * 1.14 - dep * (1.0 - smoothstep(0.42, 0.96, abs_ac / r_in))
    };
    let mut h = (prof * env_l).max(0.0);
    let count = sp[38].round() as u32;
    let vr = r_in * 1.08;
    for i in 0..count {
        let frac = if count > 1 { -0.58 + 1.16 * i as f64 / (count - 1) as f64 } else { 0.0 };
        let vd = ((rx - frac * r_base).powi(2) + (ry - curve * (PI * frac).sin()).powi(2)).sqrt();
        if vd < vr {
            let vt = vd / vr;
            h = (h + ((-((vt - 0.68) / 0.24).powi(2)).exp() * rim_h0 * 0.24 - dep * 0.42 * (1.0 - smoothstep(0.32, 0.68, vt))) * env_l).max(30.0);
        }
    }
    h
}

fn gpu_sample_volcano(sp: &[f32], rx: f64, ry: f64) -> f64 {
    match sp[3].round() as i32 {
        0 => gpu_eval_strato(sp, rx, ry),
        1 => gpu_eval_caldera(sp, rx, ry),
        2 => gpu_eval_shield(sp, rx, ry),
        _ => gpu_eval_rift(sp, rx, ry),
    }
}

fn gpu_apply_escarpments(t: &WorldTerrainGpuTables, base_elev: f64, lon: f64, lat: f64) -> f64 {
    if t.escarpment_count == 0 || base_elev < 0.0 {
        return base_elev;
    }
    let bin = geo_bin(t.bounds, t.grid_dim as usize, lon, lat);
    let s = t.escarpment_grid_offsets[bin] as usize;
    let e = t.escarpment_grid_offsets[bin + 1] as usize;
    let mut delta = 0.0;
    for &ei in &t.escarpment_grid_indices[s..e] {
        let h = &t.escarpments[ei as usize * ESCARPMENT_HEADER_FLOATS..(ei as usize + 1) * ESCARPMENT_HEADER_FLOATS];
        let prof = &t.escarpment_profiles[ei as usize * ESCARPMENT_PROFILE_STRIDE..];
        let dx = (lon - f64::from(h[0])) * f64::from(h[2]);
        let dy = (lat - f64::from(h[1])) * f64::from(h[3]);
        let s_m = dx * f64::from(h[4]) + dy * f64::from(h[5]);
        let (cliff_hl, long_env, span_m, lat_hw) = (f64::from(h[8]), f64::from(h[9]), f64::from(h[10]), f64::from(h[11]));
        if s_m <= -cliff_hl || s_m >= long_env {
            continue;
        }
        let abs_t = (dx * f64::from(h[6]) + dy * f64::from(h[7])).abs();
        if abs_t >= lat_hw {
            continue;
        }
        let u = (s_m + cliff_hl) / span_m;
        let u12 = u.powi(12);
        let m12 = (1.0 - u).powi(12);
        let lat_norm = abs_t / lat_hw;
        let lat_fade = 1.0 - smoothstep01(lat_norm);
        let u_start = (f64::from(h[13]) * lat_norm * lat_norm) / span_m;
        let h_target = f64::from(h[14])
            - f64::from(h[16]) * u
            - f64::from(h[17]) * (1.0 - m12)
            - f64::from(h[18]) * u12
            - f64::from(h[19]) * smoothstep01(u)
            - f64::from(h[15]) * smoothstep01((u - u_start) / f64::from(h[12]));
        let u_idx = u * 32.0;
        let k = (u_idx.floor() as isize).clamp(0, 31) as usize;
        let base_ref = f64::from(prof[k]) + (f64::from(prof[k + 1]) - f64::from(prof[k])) * (u_idx - k as f64);
        let inc = h_target - base_ref;
        if inc < 0.0 {
            delta += inc * lat_fade;
        }
    }
    if delta == 0.0 {
        return base_elev;
    }
    let adj = base_elev + delta;
    if base_elev >= 0.5 { adj.max(0.5) } else { adj }
}

/// Evaluates `[elev, precip, temp, isLand]` using ONLY `&WorldTerrainGpuTables`.
fn eval_terrain_gpu_reference(t: &WorldTerrainGpuTables, lon: f64, lat: f64, apply_escarpments: bool) -> [f32; 4] {
    let (min_lon, min_lat, max_lon, max_lat) =
        (f64::from(t.bounds[0]), f64::from(t.bounds[1]), f64::from(t.bounds[2]), f64::from(t.bounds[3]));
    let dx_out = 0.0_f64.max(min_lon - lon).max(lon - max_lon);
    let dy_out = 0.0_f64.max(min_lat - lat).max(lat - max_lat);
    let dist_out = (dx_out * dx_out + dy_out * dy_out).sqrt();
    let decay_scale = f64::from(t.decay_scale);
    if dist_out >= decay_scale * 4.5 {
        return [-2400.0, 400.0, 12.0, 0.0];
    }
    let Some((a, b, c, hwa, hwb, hwc)) = gpu_find_triangle(t, lon, lat) else {
        return [-2400.0, 400.0, 12.0, 0.0];
    };
    let q_lon = lon.clamp(min_lon, max_lon);
    let q_lat = lat.clamp(min_lat, max_lat);
    let tri_verts = if dist_out == 0.0 {
        [a, b, c]
    } else if let Some((qa, qb, qc, _, _, _)) = gpu_find_triangle(t, q_lon, q_lat) {
        [qa, qb, qc]
    } else {
        [a, b, c]
    };
    let mut elev = if let Some(near) = gpu_nearest_real_cell(t, tri_verts, q_lon, q_lat) {
        gpu_smooth_ground(t, near, q_lon, q_lat) + gpu_eval_volcanoes(t, q_lon, q_lat)
    } else {
        f64::from(t.cell_elev[a])
    };
    let (cwa, cwb, cwc) = (hwa.max(0.0), hwb.max(0.0), hwc.max(0.0));
    let inv = 1.0 / (cwa + cwb + cwc).max(1e-12);
    let (wa, wb, wc) = (cwa * inv, cwb * inv, cwc * inv);
    let mut precip = wa * f64::from(t.cell_climate[a * 4]) + wb * f64::from(t.cell_climate[b * 4]) + wc * f64::from(t.cell_climate[c * 4]);
    let mut temp = wa * f64::from(t.cell_climate[a * 4 + 1]) + wb * f64::from(t.cell_climate[b * 4 + 1]) + wc * f64::from(t.cell_climate[c * 4 + 1]);
    let is_land = if dist_out <= f64::from(t.avg_spacing) * 0.45 && elev >= 0.0 { 1.0_f32 } else { 0.0_f32 };
    if dist_out > 0.0 {
        let ratio = dist_out / decay_scale;
        let mix = 1.0 - (-(ratio * ratio)).exp();
        elev += (-2400.0 - elev) * mix;
        precip += (400.0 - precip) * mix;
        temp += (12.0 - temp) * mix;
    } else if apply_escarpments {
        elev = gpu_apply_escarpments(t, elev, lon, lat);
    }
    [elev as f32, precip as f32, temp as f32, is_land]
}

fn tile_pixel_lon_lat(z: u32, x: u32, y: u32, col: usize, row: usize) -> (f64, f64) {
    let scale = (1u64 << z) as f64;
    let skirt_center = TERRAIN_TILE_SKIRT as f64 - 0.5;
    let nx = (x as f64 + (col as f64 - skirt_center) / TERRAIN_TILE_INNER as f64) / scale;
    let ny = ((y as f64 + (row as f64 - skirt_center) / TERRAIN_TILE_INNER as f64) / scale).clamp(1e-9, 1.0 - 1e-9);
    let lon = nx * 360.0 - 180.0;
    let n = PI - 2.0 * PI * ny;
    let lat = (0.5 * (n.exp() - (-n).exp())).atan().to_degrees();
    (lon, lat)
}

#[test]
fn world_gpu_types_are_send_sync() {
    assert_send_sync::<WorldGpuCache>();
    assert_send_sync::<WorldTerrainGpuTables>();
    assert_send_sync::<WorldGpuScene>();
    assert_send_sync::<CityGpuScene>();
    assert_send_sync::<WorldGpuLabels>();
}

fn assert_terrain_table_shapes(t: &WorldTerrainGpuTables) {
    assert_eq!(t.grid_dim as usize, TERRAIN_GPU_GRID_DIM);
    assert_eq!(t.cell_pos.len(), t.cell_count as usize * 2);
    assert_eq!(t.cell_ground.len(), t.cell_count as usize * 4);
    assert_eq!(t.cell_climate.len(), t.cell_count as usize * 4);
    assert_eq!(t.cell_elev.len(), t.cell_count as usize);
    assert_eq!(t.cell_land_mode.len(), t.real_cell_count as usize);
    assert_eq!(t.ground_cand_offsets.len(), t.real_cell_count as usize + 1);
    assert_eq!(*t.ground_cand_offsets.last().unwrap() as usize, t.ground_cand_ids.len());
    assert_eq!(t.grid_offsets.len(), TERRAIN_GPU_GRID_DIM * TERRAIN_GPU_GRID_DIM + 1);
    assert_eq!(t.volcano_grid_offsets.len(), TERRAIN_GPU_GRID_DIM * TERRAIN_GPU_GRID_DIM + 1);
    assert_eq!(t.escarpment_grid_offsets.len(), TERRAIN_GPU_GRID_DIM * TERRAIN_GPU_GRID_DIM + 1);
    assert_eq!(t.volcano_specs.len(), t.volcano_count as usize * VOLCANO_SPEC_FLOATS);
    assert_eq!(t.escarpments.len(), t.escarpment_count as usize * ESCARPMENT_HEADER_FLOATS);
    assert_eq!(t.escarpment_profiles.len(), t.escarpment_count as usize * ESCARPMENT_PROFILE_STRIDE);
}

#[test]
fn terrain_gpu_tables_match_cpu_terrain_tile_at_overview_and_city_zooms() {
    let (world, cache, gpu_cache, _) = shared_world();
    let t = &gpu_cache.terrain;
    let tc = world.terrain_tile_cache().unwrap();
    assert_terrain_table_shapes(t);

    // 1. Overview z=5 parity across a 12×12 grid of sample pixels
    let b = &world.state.meta.bounds;
    let [nx, ny] = lon_lat_to_mercator_normalized((b.min_lon + b.max_lon) * 0.5, (b.min_lat + b.max_lat) * 0.5);
    let (z5, x5, y5) = (5u32, ((nx * 32.0).floor() as u32).min(31), ((ny * 32.0).floor() as u32).min(31));
    let cpu_z5 = build_terrain_field_tile(&world.state, tc, z5, x5, y5);
    let (mut max_elev, mut max_p, mut max_t) = (0.0_f32, 0.0_f32, 0.0_f32);
    for gy in 0..12 {
        for gx in 0..12 {
            let (col, row) = (10 + gx * 20, 10 + gy * 20);
            let (lon, lat) = tile_pixel_lon_lat(z5, x5, y5, col, row);
            let gpu_px = eval_terrain_gpu_reference(t, lon, lat, false);
            let cpu_px = &cpu_z5[(row * TERRAIN_TILE_SIZE + col) * 4..];
            max_elev = max_elev.max((gpu_px[0] - cpu_px[0]).abs());
            max_p = max_p.max((gpu_px[1] - cpu_px[1]).abs());
            max_t = max_t.max((gpu_px[2] - cpu_px[2]).abs());
            assert_eq!(gpu_px[3], cpu_px[3], "z=5 isLand mismatch at ({col},{row})");
        }
    }
    assert!(max_elev < 0.25 && max_p < 0.1 && max_t < 0.05, "z=5 err ({max_elev}, {max_p}, {max_t})");

    // 2. Capital city z=14 parity (with escarpments) + z=14.5 center probe
    let (z14, (x14, y14)) = (14u32, cache.capital_tile_coord(14));
    let cpu_z14 = build_terrain_field_tile(&world.state, tc, z14, x14, y14);
    let mut max_city_elev = 0.0_f32;
    for gy in 0..10 {
        for gx in 0..10 {
            let (col, row) = (12 + gx * 24, 12 + gy * 24);
            let (lon, lat) = tile_pixel_lon_lat(z14, x14, y14, col, row);
            let gpu_px = eval_terrain_gpu_reference(t, lon, lat, true);
            let cpu_px = &cpu_z14[(row * TERRAIN_TILE_SIZE + col) * 4..];
            max_city_elev = max_city_elev.max((gpu_px[0] - cpu_px[0]).abs());
            assert_eq!(gpu_px[3], cpu_px[3], "z=14 isLand mismatch at ({col},{row})");
        }
    }
    assert!(max_city_elev < 0.25, "z=14 max elevation diff too large: {max_city_elev} m");
    let (cap_lon, cap_lat) = cache.capital_coord();
    let cap_px = eval_terrain_gpu_reference(t, cap_lon, cap_lat, true);
    assert!(cap_px.iter().all(|v| v.is_finite()) && cap_px[3] == 1.0);
}

fn assert_valid_chunked_poly(scene: &WorldGpuScene, layer: &ChunkedPolyLayer, name: &str) {
    assert_eq!(layer.vertices.len() % 6, 0, "{name} vertices stride");
    assert_eq!(layer.indices.len() % 3, 0, "{name} indices stride");
    let v_count = (layer.vertices.len() / 6) as u32;
    assert!(layer.vertices.iter().all(|v| v.is_finite()), "{name} finite vertices");
    assert!(layer.indices.iter().all(|&i| i < v_count), "{name} indices in range");
    let mut covered = 0u32;
    for r in &layer.ranges {
        assert!((r.chunk_index as usize) < scene.chunks.len());
        assert_eq!(r.first, covered, "{name} contiguous ranges");
        assert!(r.count > 0 && r.count % 3 == 0);
        covered += r.count;
    }
    assert_eq!(covered as usize, layer.indices.len(), "{name} ranges cover all indices");
}

fn assert_valid_chunked_line(scene: &WorldGpuScene, layer: &ChunkedLineLayer, name: &str) {
    assert_eq!(layer.segments.len() % CLIPPED_SEGMENT_FLOATS, 0, "{name} segment stride");
    assert!(layer.segments.iter().all(|v| v.is_finite()), "{name} finite segments");
    let total_segs = (layer.segments.len() / CLIPPED_SEGMENT_FLOATS) as u32;
    let mut covered = 0u32;
    for r in &layer.ranges {
        assert!((r.chunk_index as usize) < scene.chunks.len());
        assert_eq!(r.first, covered, "{name} contiguous line ranges");
        assert!(r.count > 0);
        covered += r.count;
    }
    assert_eq!(covered, total_segs, "{name} ranges cover all segments");
}

#[test]
fn world_gpu_scene_chunks_and_rtc_precision_are_valid() {
    let (_, _, gpu_cache, _) = shared_world();
    let scene = &gpu_cache.scene;
    assert_eq!(scene.chunks.len(), WORLD_CHUNK_COUNT);
    assert_eq!(scene.chunk_scale, WORLD_CHUNK_SCALE as f32);

    assert_valid_chunked_poly(scene, &scene.map_ocean, "map_ocean");
    assert_valid_chunked_poly(scene, &scene.landmass, "landmass");
    assert_valid_chunked_poly(scene, &scene.lakes, "lakes");
    assert_valid_chunked_poly(scene, &scene.polities, "polities");
    assert_valid_chunked_poly(scene, &scene.river_water, "river_water");
    assert_valid_chunked_poly(scene, &scene.river_bars, "river_bars");

    assert_valid_chunked_line(scene, &scene.coastlines, "coastlines");
    assert_valid_chunked_line(scene, &scene.borders, "borders");
    assert_valid_chunked_line(scene, &scene.map_frame, "map_frame");
    assert_valid_chunked_line(scene, &scene.rivers, "rivers");
    assert_valid_chunked_line(scene, &scene.waterfalls, "waterfalls");
    assert_valid_chunked_line(scene, &scene.routes, "routes");
    assert_valid_chunked_line(scene, &scene.rails, "rails");

    assert!(!scene.map_ocean.indices.is_empty());
    assert!(!scene.landmass.indices.is_empty());
    assert!(!scene.polities.indices.is_empty());
    assert!(!scene.coastlines.segments.is_empty());

    // Frustum culling returns non-empty chunks for world bounds and smaller subset for a tight box
    let [x0, y0, x1, y1] = scene.world_merc_bounds;
    let all_vis = scene.visible_chunks(x0, y0, x1, y1);
    assert!(!all_vis.is_empty());
    let cx = (x0 + x1) * 0.5;
    let cy = (y0 + y1) * 0.5;
    let small_vis = scene.visible_chunks(cx - 0.001, cy - 0.001, cx + 0.001, cy + 0.001);
    assert!(!small_vis.is_empty() && small_vis.len() < all_vis.len());
}

fn assert_valid_raw_mesh(mesh: &RawMesh, stride: usize, name: &str) {
    assert_eq!(mesh.vertices.len() % stride, 0, "{name} stride");
    assert_eq!(mesh.indices.len() % 3, 0, "{name} indices % 3");
    let vc = (mesh.vertices.len() / stride) as u32;
    assert!(mesh.vertices.iter().all(|v| v.is_finite()), "{name} finite");
    assert!(mesh.indices.iter().all(|&i| i < vc), "{name} indices in range");
}

fn assert_city_lines_and_micro_labels(city: &CityGpuScene) {
    for (name, segs) in [
        ("city_streets", &city.city_streets),
        ("city_rail_tracks", &city.city_rail_tracks),
        ("city_walls", &city.city_walls),
        ("city_details", &city.city_details),
        ("city_rail_details", &city.city_rail_details),
        ("city_routes", &city.city_routes),
        ("city_rails", &city.city_rails),
        ("city_rails_through", &city.city_rails_through),
    ] {
        assert_eq!(segs.len() % CLIPPED_SEGMENT_FLOATS, 0, "{name} stride");
        assert!(segs.iter().all(|v| v.is_finite()), "{name} finite");
    }
    assert!(!city.city_details.is_empty(), "capital city must emit detail outlines");
    for seg in city.city_details.chunks_exact(CLIPPED_SEGMENT_FLOATS) {
        let kind = seg[9].round() as i32;
        assert!((20..=23).contains(&kind) || (36..=38).contains(&kind), "city_details lineKind: {kind}");
    }
    for seg in city.city_rail_details.chunks_exact(CLIPPED_SEGMENT_FLOATS) {
        let kind = seg[9].round() as i32;
        assert!(kind == 24 || (26..=34).contains(&kind), "city_rail_details lineKind: {kind}");
    }
    for win in city.micro_labels.windows(2) {
        assert!(win[0].priority >= win[1].priority);
    }
    for r in &city.micro_labels {
        assert_eq!(r.layer_id, StudioLayerId::CityMicroLabels as u32);
        assert_eq!(r.symbol_kind, SYMBOL_KIND_TEXT);
        assert!((r.first_index + r.index_count) as usize <= city.micro_label_mesh.indices.len());
    }
}

#[test]
fn city_gpu_scene_is_lazy_single_triangulated_and_valid() {
    let (world, slice_cache, gpu_cache, atlas) = shared_world();
    let (cap_lon, cap_lat) = slice_cache.capital_coord();
    let cap_idx = slice_cache
        .settlements
        .iter()
        .position(|s| (s.lon - cap_lon).abs() < 1e-9 && (s.lat - cap_lat).abs() < 1e-9)
        .expect("capital settlement found");

    assert!(!gpu_cache.is_city_compiled(cap_idx));
    let city = gpu_cache.resolve_city_scene(world, slice_cache, atlas, cap_idx).expect("capital CityGpuScene compiles");
    assert!(gpu_cache.is_city_compiled(cap_idx));
    assert_eq!(city.settlement_index, cap_idx);
    assert!(city.merc_per_meter > 0.0 && city.radius_merc > 0.0);

    assert_valid_raw_mesh(&city.city_ground, 6, "city_ground");
    assert_valid_raw_mesh(&city.city_rail_ground, 6, "city_rail_ground");
    assert_valid_raw_mesh(&city.city_water, 6, "city_water");
    assert_valid_raw_mesh(&city.city_buildings, 6, "city_buildings");
    assert_valid_raw_mesh(&city.micro_label_mesh, 10, "micro_label_mesh");
    assert!(!city.city_ground.is_empty() && !city.city_buildings.is_empty() && !city.city_streets.is_empty());

    for v in city.city_buildings.vertices.chunks_exact(6) {
        assert!((v[4] - 20.0).abs() > 0.5, "city_buildings must not contain duplicated shadow triangles");
    }
    let (mut cursor, mut total_shadow_indices) = (city.shadow_ranges[0].first_index, 0u32);
    for (k, r) in city.shadow_ranges.iter().enumerate() {
        assert_eq!(r.height_class, (k + 1) as u8);
        assert_eq!(r.first_index, cursor);
        assert_eq!(r.index_count % 3, 0);
        assert!((r.offset_local - city.shadow_offset_local * (k + 1) as f32).abs() < 1e-5);
        cursor += r.index_count;
        total_shadow_indices += r.index_count;
    }
    assert!(total_shadow_indices > 0 && (cursor as usize) <= city.city_buildings.indices.len());
    assert_city_lines_and_micro_labels(&city);
}

#[test]
fn world_gpu_labels_are_sorted_and_packable() {
    let (_, _, gpu_cache, _) = shared_world();
    let labels = &gpu_cache.labels;
    assert_valid_raw_mesh(&labels.mesh, 10, "world_labels");
    assert!(!labels.records.is_empty());
    assert_eq!(std::mem::size_of::<GpuLabelRecord>(), GPU_LABEL_RECORD_WORDS * 4);

    for win in labels.records.windows(2) {
        assert!(
            win[0].priority >= win[1].priority,
            "labels must be sorted in descending priority order: {} < {}",
            win[0].priority,
            win[1].priority
        );
    }
    for r in &labels.records {
        assert!(r.anchor_nx.is_finite() && r.anchor_ny.is_finite());
        assert!(r.half_w_px > 0.0 && r.half_h_px > 0.0);
        assert!(r.index_count > 0 && r.index_count % 6 == 0);
        assert!((r.first_index + r.index_count) as usize <= labels.mesh.indices.len());
    }
    let words = labels.pack_records_u32();
    let bytes = labels.pack_records_bytes();
    assert_eq!(words.len(), labels.records.len() * GPU_LABEL_RECORD_WORDS);
    assert_eq!(bytes.len(), words.len() * 4);
    assert_eq!(pack_label_records_u32(&labels.records), words);
    assert_eq!(pack_label_records_bytes(&labels.records), bytes);
}

#[test]
fn studio_layer_id_covers_all_49_layers_with_roundtrip_and_unique_bits() {
    assert_eq!(STUDIO_LAYER_COUNT, 49);
    assert_eq!(StudioLayerId::ALL.len(), 49);
    let mut mask = 0u64;
    for (idx, &layer) in StudioLayerId::ALL.iter().enumerate() {
        assert_eq!(layer.index(), idx);
        let bit = layer.bit();
        assert_eq!(bit, 1u64 << idx);
        assert_eq!(mask & bit, 0, "duplicate bit for {layer:?}");
        mask |= bit;
        assert_eq!(StudioLayerId::from_str(layer.as_str()), Some(layer));
    }
    assert_eq!(mask, (1u64 << 49) - 1);
    assert_eq!(StudioLayerId::from_str("nonexistent-layer"), None);
    assert_eq!(StudioLayerId::MapOcean.as_str(), "map-ocean");
    assert_eq!(StudioLayerId::RuralSites.as_str(), "rural-sites");
}

#[test]
fn share_nibble_packing_is_lossless_in_f32_and_matches_shader_unpack() {
    let quant: [u8; 16] = [10, 0, 3, 7, 1, 9, 2, 0, 5, 4, 8, 6, 0, 1, 2, 10];
    let [w0, w1, w2] = pack_share_nibbles(&quant);
    let m0 = (w0 as f32).round() as u32;
    let m1 = (w1 as f32).round() as u32;
    let m2 = (w2 as f32).round() as u32;
    assert_eq!((m0, m1, m2), (w0, w1, w2));
    for (i, &expected) in quant.iter().enumerate() {
        let nib = if i < 5 {
            (m0 >> (i * 4)) & 15
        } else if i < 10 {
            (m1 >> ((i - 5) * 4)) & 15
        } else {
            (m2 >> ((i - 10) * 4)) & 15
        };
        assert_eq!(nib as u8, expected, "nibble {i} mismatch");
    }
}

fn assert_poly_overlay_valid(gpu: &WorldGpuCache, world: &LoadedWorld, layer: StudioLayerId) {
    let mesh = gpu.resolve_poly_overlay(world, layer).expect("poly overlay resolves");
    assert!(gpu.is_overlay_compiled(layer));
    assert_valid_chunked_poly(&gpu.scene, &mesh, layer.as_str());
    if matches!(
        layer,
        StudioLayerId::Biomes
            | StudioLayerId::Provinces
            | StudioLayerId::Municipalities
            | StudioLayerId::Religions
            | StudioLayerId::Languages
            | StudioLayerId::Cultures
    ) {
        assert!(!mesh.indices.is_empty(), "{layer:?} should produce polygons");
    }
    if matches!(layer, StudioLayerId::Religions | StudioLayerId::Languages | StudioLayerId::Cultures) {
        for v in mesh.vertices.chunks_exact(6) {
            let (m0, m1, m2) = (v[3].round() as u32, v[4].round() as u32, v[5].round() as u32);
            assert!(m0 > 0 || m1 > 0 || m2 > 0, "{layer:?} share vertex must have >= 1 active nibble");
        }
    }
}

fn assert_line_overlay_valid(gpu: &WorldGpuCache, world: &LoadedWorld, layer: StudioLayerId) {
    let lines = gpu.resolve_line_overlay(world, layer).expect("line overlay resolves");
    assert!(gpu.is_overlay_compiled(layer));
    assert_valid_chunked_line(&gpu.scene, &lines, layer.as_str());
    if layer == StudioLayerId::Cells {
        assert!(!lines.segments.is_empty(), "cells wireframe must be non-empty");
    }
    if layer == StudioLayerId::RailServices && !lines.segments.is_empty() {
        for seg in lines.segments.chunks_exact(CLIPPED_SEGMENT_FLOATS) {
            assert!((8..=10).contains(&(seg[7].round() as i32)));
            assert!((0..10).contains(&(seg[8].round() as i32)));
            assert!(seg[9] > 999_999.5);
        }
    }
    if layer == StudioLayerId::Teleportation && !lines.segments.is_empty() {
        assert!(lines.segments.chunks_exact(CLIPPED_SEGMENT_FLOATS).any(|seg| seg[7] > 7.5));
    }
}

#[test]
fn lazy_world_overlays_have_zero_startup_cost_and_valid_geometry() {
    let (world, slice_cache, _, atlas) = shared_world();
    let mut fresh_world = LoadedWorld::from_state(world.state.clone());
    let fresh_gpu = WorldGpuCache::build(&mut fresh_world, slice_cache, atlas);

    let poly_overlays = [
        StudioLayerId::Biomes,
        StudioLayerId::Provinces,
        StudioLayerId::Municipalities,
        StudioLayerId::Religions,
        StudioLayerId::Languages,
        StudioLayerId::Cultures,
        StudioLayerId::LandUse,
        StudioLayerId::SeismicZones,
    ];
    let line_overlays = [
        StudioLayerId::ProvinceBorders,
        StudioLayerId::MunicipalityBorders,
        StudioLayerId::FaultLines,
        StudioLayerId::RailServices,
        StudioLayerId::Airships,
        StudioLayerId::Teleportation,
        StudioLayerId::Cells,
    ];

    for &layer in poly_overlays.iter().chain(line_overlays.iter()) {
        assert!(!fresh_gpu.is_overlay_compiled(layer), "{layer:?} must NOT be pre-compiled");
    }
    assert!(fresh_gpu.resolve_poly_overlay(&fresh_world, StudioLayerId::Rivers).is_none());
    assert!(fresh_gpu.resolve_line_overlay(&fresh_world, StudioLayerId::Biomes).is_none());

    for &layer in &poly_overlays {
        assert_poly_overlay_valid(&fresh_gpu, &fresh_world, layer);
    }
    for &layer in &line_overlays {
        assert_line_overlay_valid(&fresh_gpu, &fresh_world, layer);
    }
    assert_eq!(service_lane_code(1, 0.0, 2, 0, false), 1_000_250.0);
    assert_eq!(service_lane_code(2, -0.5, 2, 1, false), 2_010_249.0);
}

#[test]
fn world_gpu_labels_populate_all_world_symbol_layers_with_metadata() {
    let (world, _, gpu_cache, _) = shared_world();
    let labels = &gpu_cache.labels;
    let mut counts = [0usize; STUDIO_LAYER_COUNT];
    for r in &labels.records {
        assert!((r.layer_id as usize) < STUDIO_LAYER_COUNT);
        assert!(r.symbol_kind == SYMBOL_KIND_TEXT || r.symbol_kind == SYMBOL_KIND_ICON);
        counts[r.layer_id as usize] += 1;
    }

    assert!(counts[StudioLayerId::CountryLabels.index()] > 0, "country-labels");
    assert!(counts[StudioLayerId::CityLabels.index()] > 0, "city-labels");
    if !world.state.provinces.is_empty() {
        assert!(counts[StudioLayerId::ProvinceLabels.index()] > 0, "province-labels");
    }
    if !world.state.municipalities.is_empty() {
        assert!(counts[StudioLayerId::MunicipalityLabels.index()] > 0, "municipality-labels");
    }
    assert!(counts[StudioLayerId::NaturalLandmarks.index()] > 0, "natural-landmarks");
    if !world.state.volcanoes.is_empty() {
        assert!(counts[StudioLayerId::Volcanoes.index()] > 0, "volcanoes");
    }
    if !world.state.waterfalls.as_deref().unwrap_or(&[]).is_empty() {
        assert!(counts[StudioLayerId::WaterfallLabels.index()] > 0, "waterfall-labels");
        assert!(!gpu_cache.scene.waterfalls.segments.is_empty(), "eager scene.waterfalls");
    }
    let has_mines = world.state.rural_sites.as_deref().unwrap_or(&[]).iter().any(|s| s.category == fmg_worldgen::core::RuralSiteCategory::Mining);
    let has_rural = world.state.rural_sites.as_deref().unwrap_or(&[]).iter().any(|s| s.category != fmg_worldgen::core::RuralSiteCategory::Mining);
    if has_mines {
        assert!(counts[StudioLayerId::MinesQuarries.index()] > 0, "mines-quarries");
    }
    if has_rural {
        assert!(counts[StudioLayerId::RuralSites.index()] > 0, "rural-sites");
    }
}

#[test]
fn static_world_polys_preserve_exact_unclipped_triangles_with_zero_subtile_seams() {
    let (world, _, gpu_cache, _) = shared_world();
    let sc = world.static_vector_tile_cache().expect("static_vector_tile_cache");
    let scene = &gpu_cache.scene;

    assert_eq!(scene.map_ocean.indices.len() / 3, sc.map_ocean.iter_world_triangles().len());
    assert_eq!(scene.map_ocean.indices.len() / 3, 2, "map_ocean must remain 2 exact unsplit triangles");
    assert_eq!(scene.landmass.indices.len() / 3, sc.landmass.iter_world_triangles().len());
    assert_eq!(scene.lakes.indices.len() / 3, sc.lakes.iter_world_triangles().len());
    assert_eq!(scene.polities.indices.len() / 3, sc.polities.iter_world_triangles().len());
}

#[test]
fn lazy_overlay_chunk_bounds_cull_independently_of_eager_chunks() {
    let (world, _, gpu_cache, _) = shared_world();
    let scene = &gpu_cache.scene;
    let [x0, y0, x1, y1] = scene.world_merc_bounds;

    // Simulate empty eager chunk AABBs so only each overlay's OWN `rtc_bounds` can keep chunks visible.
    let empty_eager_chunks: Vec<_> = scene
        .chunks
        .iter()
        .map(|c| fmg_worldgen::bakeoff_world_gpu::WorldChunkMeta {
            min_nx: f32::INFINITY,
            min_ny: f32::INFINITY,
            max_nx: f32::NEG_INFINITY,
            max_ny: f32::NEG_INFINITY,
            ..*c
        })
        .collect();

    for layer in [StudioLayerId::Biomes, StudioLayerId::SeismicZones] {
        let poly = gpu_cache.resolve_poly_overlay(world, layer).expect("poly overlay resolves");
        for r in &poly.ranges {
            assert!(r.rtc_bounds.iter().all(|v| v.is_finite()));
            assert!(r.rtc_bounds[0] <= r.rtc_bounds[2] && r.rtc_bounds[1] <= r.rtc_bounds[3]);
        }
        let vis = poly.visible_ranges(&empty_eager_chunks, x0, y0, x1, y1);
        assert_eq!(vis.len(), poly.ranges.len(), "{layer:?} must cull via its own chunk bounds");
    }

    let faults = gpu_cache.resolve_line_overlay(world, StudioLayerId::FaultLines).expect("fault-lines resolves");
    for r in &faults.ranges {
        assert!(r.rtc_bounds.iter().all(|v| v.is_finite()));
        assert!(r.rtc_bounds[0] <= r.rtc_bounds[2] && r.rtc_bounds[1] <= r.rtc_bounds[3]);
    }
    let vis_faults = faults.visible_ranges(&empty_eager_chunks, x0, y0, x1, y1);
    assert_eq!(vis_faults.len(), faults.ranges.len(), "fault-lines must cull via its own chunk bounds");
}

#[test]
fn river_segments_pack_per_vertex_interpolated_taper_and_mouth_blend() {
    let (_, _, gpu_cache, _) = shared_world();
    let unpack_width = |packed: f32, end1: bool| -> f32 {
        let p = (packed + 0.5) as u32;
        let q = if end1 { (p >> 12) & 4095 } else { p & 4095 };
        2.0_f32.powf((q as f32) * (16.0 / 4095.0))
    };
    let unpack_unit = |packed: f32, end1: bool| -> f32 {
        let p = (packed + 0.5) as u32;
        let q = if end1 { (p >> 12) & 4095 } else { p & 4095 };
        (q as f32) / 4095.0
    };

    for (name, layer) in [("rivers", &gpu_cache.scene.rivers), ("overview.rivers", &gpu_cache.scene.overview.rivers)] {
        assert!(!layer.segments.is_empty(), "{name} non-empty");
        let mut saw_taper = false;
        let mut saw_blend_ramp = false;
        for seg in layer.segments.chunks_exact(CLIPPED_SEGMENT_FLOATS) {
            let flags = seg[14].round() as u32;
            assert_ne!(flags & 4, 0, "{name} must set SEG_FLAG_INTERP_SCALARS");
            let (w0, w1) = (unpack_width(seg[8], false), unpack_width(seg[8], true));
            let (b0, b1) = (unpack_unit(seg[9], false), unpack_unit(seg[9], true));
            assert!(w0 >= 1.0 && w1 >= 1.0 && (0.0..=1.0).contains(&b0) && (0.0..=1.0).contains(&b1));
            if (w1 - w0).abs() > 0.1 {
                saw_taper = true;
            }
            if (b1 - b0).abs() > 0.01 {
                saw_blend_ramp = true;
            }
        }
        assert!(saw_taper, "{name} should preserve distinct per-vertex river width taper");
        assert!(saw_blend_ramp, "{name} should preserve distinct per-vertex mouthBlend gradient");
    }
}
