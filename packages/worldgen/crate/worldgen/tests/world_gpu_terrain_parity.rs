//! Production GPU terrain-table formula parity tests (`WorldTerrainGpuTables` vs CPU `build_terrain_field_tile`)
//! at overview (`z = 5`) and capital city (`z = 14` / `z = 14.5`) zooms.

use fmg_worldgen::bakeoff_tiles::{GlyphMetricsTable, SliceTileCache};
use fmg_worldgen::bakeoff_world_gpu::{
    WorldGpuCache, WorldTerrainGpuTables, ESCARPMENT_HEADER_FLOATS, ESCARPMENT_PROFILE_STRIDE,
    TERRAIN_GPU_GRID_DIM, VOLCANO_SPEC_FLOATS,
};
use fmg_worldgen::core::geo::lon_lat_to_mercator_normalized;
use fmg_worldgen::core::{LandmassTemplate, MapFormatId, MapOrientation};
use fmg_worldgen::loaded_world::LoadedWorld;
use fmg_worldgen::pipeline::{generate_world, GenerateWorldParams};
use fmg_worldgen::terrain_tile::build_terrain_field_tile;
use fmg_worldgen::terrain_tile::cache::{TERRAIN_TILE_INNER, TERRAIN_TILE_SIZE, TERRAIN_TILE_SKIRT};
use std::f64::consts::PI;
use std::sync::OnceLock;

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
    let flags = vt[1].round() as u8;
    let su = if (flags & 4) != 0 { 1.0 - su } else { su };
    let sv = if (flags & 8) != 0 { 1.0 - sv } else { sv };
    let rot = flags & 3;
    let (cu, cv) = match rot {
        1 => (1.0 - sv, su),
        2 => (1.0 - su, 1.0 - sv),
        3 => (sv, 1.0 - su),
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

#[test]
fn terrain_gpu_tables_match_cpu_in_native_portrait_and_locked_rotated_frames() {
    for (turns, locked_ori, flip_h, flip_v, label) in [
        (1.0, None, false, false, "native portrait (rot_rel=0)"),
        (2.0, Some(MapOrientation::Portrait), false, false, "locked portrait on landscape (rot_rel=1)"),
        (1.0, Some(MapOrientation::Landscape), true, false, "locked landscape on portrait + E↔W flip"),
        (0.0, None, false, true, "native landscape + N↔S flip"),
    ] {
        let params = GenerateWorldParams {
            world_seed: 2026,
            target_cell_count: Some(2_000),
            template: Some(LandmassTemplate::Continents),
            format_id: Some(MapFormatId::R16x9),
            rotation_quarter_turns: Some(turns),
            landmass_orientation: locked_ori,
            flip_horizontal: flip_h.then_some(true),
            flip_vertical: flip_v.then_some(true),
            ..Default::default()
        };
        let state = generate_world(&params, &mut |_, _| {});
        let mut world = LoadedWorld::from_state(state);
        let slice_cache = SliceTileCache::build(&mut world);
        let atlas = GlyphMetricsTable::ascii_default();
        let gpu_cache = WorldGpuCache::build(&mut world, &slice_cache, &atlas);
        let t = &gpu_cache.terrain;
        let tc = world.terrain_tile_cache().unwrap();
        assert_terrain_table_shapes(t);
        assert!(t.volcano_count > 0, "{label}: expected volcanoes");

        // Overview z=5 parity across a 10×10 grid of sample pixels
        let b = &world.state.meta.bounds;
        let [nx, ny] = lon_lat_to_mercator_normalized((b.min_lon + b.max_lon) * 0.5, (b.min_lat + b.max_lat) * 0.5);
        let (z5, x5, y5) = (5u32, ((nx * 32.0).floor() as u32).min(31), ((ny * 32.0).floor() as u32).min(31));
        let cpu_z5 = build_terrain_field_tile(&world.state, tc, z5, x5, y5);
        let mut max_elev = 0.0_f32;
        for gy in 0..10 {
            for gx in 0..10 {
                let (col, row) = (12 + gx * 24, 12 + gy * 24);
                let (lon, lat) = tile_pixel_lon_lat(z5, x5, y5, col, row);
                let gpu_px = eval_terrain_gpu_reference(t, lon, lat, false);
                let cpu_px = &cpu_z5[(row * TERRAIN_TILE_SIZE + col) * 4..];
                max_elev = max_elev.max((gpu_px[0] - cpu_px[0]).abs());
                assert_eq!(gpu_px[3], cpu_px[3], "{label}: z=5 isLand mismatch at ({col},{row})");
            }
        }
        assert!(max_elev < 0.25, "{label}: z=5 max elevation diff too large: {max_elev} m");

        // Direct volcano relief parity at every volcano's (lon, lat)
        for v in &world.state.volcanoes {
            let gpu_v = gpu_eval_volcanoes(t, v.lon, v.lat);
            let cpu_v = fmg_worldgen::core::terrain_surface::volcanic_relief::evaluate_volcanic_relief_at_lon_lat(
                &tc.volcano_relief,
                v.lon,
                v.lat,
            );
            assert!(
                (gpu_v - cpu_v).abs() < 1.0 && cpu_v > 50.0,
                "{label}: volcano {} mismatch gpu={gpu_v:.3} vs cpu={cpu_v:.3}",
                v.id
            );
        }
    }
}
