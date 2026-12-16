//! Variable-topology planar braided river corridors (`2..=5` staggered threads, curvilinear
//! cross-ties, and `2..=7` dry gravel/alluvial bar polygon holes carved inside a unified `C²`-ramped
//! braidplain polygon — sweeping `braid_poly` FIRST and verifying 100% of every emitted braid
//! vertex and segment midpoint strictly inside `braid_poly.outer_ring`!).

use super::bank_polygons::sweep_river_ribbon;
use super::branching_braid_bars::{
    constrain_channel_inside_braid, pack_braid_channel, smooth_channel_dry, synthesize_braid_bars,
};
use super::terrain_surface::HydroSurface;
use crate::core::{compute_river_width_meters, Prng, RiverChannel, RiverWaterPolygon};
use crate::gen::spline::Point2D;

#[inline]
pub fn unit_normal_at(surf: &HydroSurface<'_>, pts: &[Point2D], idx: usize) -> (f64, f64) {
    let p0 = pts[idx.saturating_sub(1)];
    let p1 = pts[(idx + 1).min(pts.len() - 1)];
    let m_lon = surf.m_per_deg_lon(pts[idx][1]);
    let tx = (p1[0] - p0[0]) * m_lon;
    let ty = (p1[1] - p0[1]) * surf.m_per_deg_lat;
    let tl = (tx * tx + ty * ty).sqrt().max(1.0);
    (-ty / tl, tx / tl)
}

#[inline]
pub fn quintic_bell(u: f64) -> f64 {
    let t = (u.clamp(0.0, 1.0) * std::f64::consts::PI).sin().max(0.0);
    t * t * t * (10.0 - 15.0 * t + 6.0 * t * t)
}

/// Builds a variable-topology planar braidplain reach with `2..=5` staggered threads, curvilinear
/// cross-ties strictly bounded inside the braidplain, and `2..=7` dry gravel/alluvial bar holes.
#[allow(clippy::too_many_arguments)]
pub fn build_bank_first_braid(
    surf: &HydroSurface<'_>,
    pts: &mut [Point2D],
    flux: &[f64],
    widths: &[f64],
    start: usize,
    end: usize,
    braid_intensity: f64,
    rng: &mut Prng,
) -> Option<(Vec<RiverWaterPolygon>, Vec<RiverChannel>)> {
    let seg_n = end - start + 1;
    let span_m: f64 = (start..end).map(|k| surf.dist_m(pts[k], pts[k + 1])).sum();
    if seg_n < 8 || span_m < 3200.0 {
        return None;
    }

    let orig_spine: Vec<Point2D> = pts[start..=end].to_vec();
    let w_avg = widths[start..=end].iter().sum::<f64>() / seg_n as f64;
    let intensity = braid_intensity.clamp(0.15, 1.0);
    let max_belt_hw = (w_avg * (1.35 + 0.85 * intensity)).clamp(155.0, 390.0);

    let base_threads: usize = if w_avg >= 180.0 {
        3 + (rng.next() * 3.0).floor() as usize
    } else if w_avg >= 95.0 {
        2 + (rng.next() * 3.0).floor() as usize
    } else {
        2 + usize::from(rng.next() > 0.45)
    };
    let n_threads = base_threads.clamp(2, 5);

    // 1. Place the navigable main thalweg smoothly along ONE clear outer lane (`main_side ∈ {-1, +1}`).
    let main_side = if rng.next() < 0.5 { 1.0 } else { -1.0 };
    let main_salt = rng.next() * 41.0;
    let mut main_woven = orig_spine.clone();
    let mut main_off_arr = vec![0.0_f64; seg_n];
    for k in 1..seg_n - 1 {
        let u = k as f64 / (seg_n - 1) as f64;
        let env = quintic_bell(u);
        let p = orig_spine[k];
        let (nx, ny) = unit_normal_at(surf, &orig_spine, k);
        let fbm = surf.bank_roughness(p[0], p[1], (span_m * 0.28).max(1600.0), main_salt);
        let off = main_side * max_belt_hw * (0.64 + 0.14 * fbm) * env;
        let cand = surf.offset_m(p, nx * off, ny * off);
        let h_prev = surf.sample_elev(orig_spine[k][0], orig_spine[k][1]);
        if surf.is_strictly_inland(cand, surf.nearest_cell(cand[0], cand[1], 0))
            && surf.sample_elev(cand[0], cand[1]) <= h_prev + 1.5
        {
            main_woven[k] = cand;
            main_off_arr[k] = off;
        }
    }
    smooth_channel_dry(surf, &mut main_woven, 2);

    let mut left_outer = vec![0.0_f64; seg_n];
    let mut right_outer = vec![0.0_f64; seg_n];
    for k in 0..seg_n {
        let u = k as f64 / (seg_n - 1) as f64;
        let env = quintic_bell(u);
        let w_orig = widths[start + k];
        let rough_l = 1.0 + 0.18 * surf.bank_roughness(orig_spine[k][0], orig_spine[k][1], (span_m * 0.25).max(1400.0), main_salt + 7.1);
        let rough_r = 1.0 + 0.18 * surf.bank_roughness(orig_spine[k][0], orig_spine[k][1], (span_m * 0.25).max(1400.0), main_salt + 23.7);
        left_outer[k] = 0.5 * w_orig * (1.0 - env) + (max_belt_hw * rough_l).max(0.5 * w_orig) * env;
        right_outer[k] = 0.5 * w_orig * (1.0 - env) + (max_belt_hw * rough_r).max(0.5 * w_orig) * env;
    }

    // 2. Synthesize 2..=7 staggered dry gravel bar holes & sweep `braid_poly` FIRST so every
    //    emitted braid channel can be strictly verified inside `braid_poly.outer_ring`!
    let bars = synthesize_braid_bars(
        surf,
        &orig_spine,
        &left_outer,
        &right_outer,
        &main_off_arr,
        main_side,
        w_avg,
        max_belt_hw,
        span_m,
        rng,
    );
    let mut sweep_pts = Vec::with_capacity(seg_n + 4);
    let mut lhw = Vec::with_capacity(seg_n + 4);
    let mut rhw = Vec::with_capacity(seg_n + 4);
    let pre_lo = start.saturating_sub(2);
    for k in pre_lo..start {
        sweep_pts.push(pts[k]);
        lhw.push(widths[k] * 0.5);
        rhw.push(widths[k] * 0.5);
    }
    for k in 0..seg_n {
        sweep_pts.push(orig_spine[k]);
        lhw.push(left_outer[k]);
        rhw.push(right_outer[k]);
    }
    let post_hi = (end + 2).min(pts.len() - 1);
    for k in (end + 1)..=post_hi {
        sweep_pts.push(pts[k]);
        lhw.push(widths[k] * 0.5);
        rhw.push(widths[k] * 0.5);
    }
    let blends = vec![0.0_f64; sweep_pts.len()];
    let braid_poly = sweep_river_ribbon(surf, &sweep_pts, &lhw, &rhw, &blends, 0, bars)?;
    if braid_poly.islands.is_empty() {
        return None;
    }
    let braid_outer: Vec<Point2D> = (0..braid_poly.outer_ring.len() / 2)
        .map(|k| [braid_poly.outer_ring[k * 2] as f64, braid_poly.outer_ring[k * 2 + 1] as f64])
        .collect();
    if braid_outer.len() < 4 {
        return None;
    }

    // Clamp `main_woven` inside `braid_outer` before writing to `pts[start..=end]`.
    let main_ks: Vec<usize> = (0..seg_n).collect();
    let _ = constrain_channel_inside_braid(&braid_outer, &orig_spine, &orig_spine, &main_ks, &mut main_woven);
    pts[start..=end].copy_from_slice(&main_woven);

    // 3. Build `n_threads` staggered secondary threads strictly verified inside `braid_outer`.
    let mut channels: Vec<RiverChannel> = Vec::new();
    let mut thread_paths: Vec<(usize, usize, Vec<Point2D>, Vec<f64>)> = Vec::new();

    for ti in 0..n_threads {
        let frac = (ti as f64 + 0.5) / n_threads as f64;
        let lane_sign = -main_side * (1.0 - 1.55 * frac);
        let stagger_a = if ti == 0 { 0.0 } else { (0.04 + 0.20 * rng.next()).min(0.28) };
        let stagger_b = if ti == 0 { 1.0 } else { (0.72 + 0.24 * rng.next()).max(stagger_a + 0.38).min(1.0) };
        let k0 = ((stagger_a * (seg_n - 1) as f64).round() as usize).min(seg_n - 5);
        let k1 = ((stagger_b * (seg_n - 1) as f64).round() as usize).clamp(k0 + 4, seg_n - 1);
        let salt = rng.next() * 73.0 + ti as f64 * 17.0;
        let bar_u = 0.26 + 0.48 * rng.next();
        let bar_sig_l = 0.14 + 0.12 * rng.next();
        let bar_sig_r = 0.14 + 0.14 * rng.next();
        let bar_push = (if rng.next() < 0.5 { 1.0 } else { -1.0 }) * (0.20 + 0.16 * rng.next());
        let flux_share = (0.36 / n_threads as f64 + 0.12 * rng.next()).clamp(0.12, 0.34);

        let sub_n = k1 - k0 + 1;
        let mut ch_pts = Vec::with_capacity(sub_n);
        let mut ch_offs = Vec::with_capacity(sub_n);
        let mut ch_ks = Vec::with_capacity(sub_n);
        let mut ch_flux = Vec::with_capacity(sub_n);
        let mut ch_w = Vec::with_capacity(sub_n);
        for j in 0..sub_n {
            let k = k0 + j;
            let idx = start + k;
            let u_local = j as f64 / (sub_n - 1) as f64;
            let u_glob = k as f64 / (seg_n - 1) as f64;
            let env = quintic_bell(u_local) * (0.35 + 0.65 * quintic_bell(u_glob));
            let p = orig_spine[k];
            let (nx, ny) = unit_normal_at(surf, &orig_spine, k);
            let fbm_macro = surf.bank_roughness(p[0], p[1], (span_m * 0.34).max(1900.0), salt);
            let fbm_med = surf.bank_roughness(p[0], p[1], (span_m * 0.17).max(950.0), salt + 19.3);
            let du = u_local - bar_u;
            let sig = if du < 0.0 { bar_sig_l } else { bar_sig_r };
            let bar_bump = (-0.5 * (du / sig) * (du / sig)).exp();
            let weave = lane_sign * 0.70 + 0.28 * fbm_macro + 0.15 * fbm_med + bar_push * bar_bump;
            let mut off = (max_belt_hw * 0.80 * env * weave).clamp(-right_outer[k] * 0.82, left_outer[k] * 0.82);
            let mut cand = if j == 0 || j + 1 == sub_n {
                off = main_off_arr[k];
                main_woven[k]
            } else {
                surf.offset_m(p, nx * off, ny * off)
            };
            if j > 0 && j + 1 < sub_n {
                let h_ref = surf.sample_elev(orig_spine[k][0], orig_spine[k][1]);
                if !surf.is_strictly_inland(cand, surf.nearest_cell(cand[0], cand[1], 0))
                    || surf.sample_elev(cand[0], cand[1]) > h_ref + 1.5
                {
                    off = main_off_arr[k];
                    cand = main_woven[k];
                }
            }
            ch_pts.push(cand);
            ch_offs.push(off);
            ch_ks.push(k);
            let f_loc = (flux[idx] * flux_share).max(4.0);
            ch_flux.push(f_loc);
            let w_loc = compute_river_width_meters(f_loc, surf.map_width_km).clamp(16.0, (widths[idx] * 0.52).max(24.0));
            ch_w.push(w_loc);
        }
        smooth_channel_dry(surf, &mut ch_pts, 2);
        if !constrain_channel_inside_braid(&braid_outer, &orig_spine, &main_woven, &ch_ks, &mut ch_pts) {
            continue;
        }
        channels.push(pack_braid_channel(&ch_pts, &ch_flux, &ch_w));
        thread_paths.push((k0, k1, ch_pts, ch_offs));
    }

    // 4. Curvilinear cross-braid ties strictly in `(k, lat_off)` coordinates clamped inside
    //    `[-right_outer[k] + tie_w * 0.65, +left_outer[k] - tie_w * 0.65]` & verified inside `braid_outer`.
    let n_ties = (1 + (rng.next() * 3.5).floor() as usize).clamp(1, 4).min(thread_paths.len());
    for ci in 0..n_ties {
        let (k0, k1, ref src_thread, ref src_offs) = thread_paths[ci];
        let sub_len = k1 - k0;
        if sub_len < 4 {
            continue;
        }
        let j_src = ((0.20 + 0.52 * rng.next()) * sub_len as f64).round() as usize;
        let j_clamped = j_src.min(src_thread.len() - 1);
        let k_src = k0 + j_clamped.min(sub_len - 1);
        let k_dst = (k_src + (seg_n / 6).max(2)).min(seg_n - 2);
        if k_dst <= k_src + 1 {
            continue;
        }
        let pa = src_thread[j_clamped];
        let pb = main_woven[k_dst];
        let off_a = src_offs[j_clamped];
        let off_b = main_off_arr[k_dst];
        let tie_w = (widths[start + k_src] * (0.24 + 0.12 * rng.next())).clamp(14.0, 48.0);
        let steps = (9 + (rng.next() * 7.0).floor() as usize).clamp(9, 15);
        let bow_sign = if rng.next() < 0.5 { 1.0 } else { -1.0 };
        let bow_rand = 0.45 + 0.55 * rng.next();

        let mut tie = Vec::with_capacity(steps + 1);
        let mut tie_ks = Vec::with_capacity(steps + 1);
        let mut ok = true;
        for s in 0..=steps {
            let t = s as f64 / steps as f64;
            let kf = k_src as f64 + (k_dst - k_src) as f64 * t;
            let k_lo = (kf.floor() as usize).min(seg_n - 1);
            let k_hi = (k_lo + 1).min(seg_n - 1);
            let frac_k = (kf - k_lo as f64).clamp(0.0, 1.0);
            tie_ks.push(kf.round().clamp(0.0, (seg_n - 1) as f64) as usize);

            let p = if s == 0 {
                pa
            } else if s == steps {
                pb
            } else {
                let sp = [
                    orig_spine[k_lo][0] * (1.0 - frac_k) + orig_spine[k_hi][0] * frac_k,
                    orig_spine[k_lo][1] * (1.0 - frac_k) + orig_spine[k_hi][1] * frac_k,
                ];
                let (nx0, ny0) = unit_normal_at(surf, &orig_spine, k_lo);
                let (nx1, ny1) = unit_normal_at(surf, &orig_spine, k_hi);
                let nx = nx0 * (1.0 - frac_k) + nx1 * frac_k;
                let ny = ny0 * (1.0 - frac_k) + ny1 * frac_k;
                let nl = crate::math::len2(nx, ny).max(1e-6);
                let (nx, ny) = (nx / nl, ny / nl);
                let lo_k = left_outer[k_lo] * (1.0 - frac_k) + left_outer[k_hi] * frac_k;
                let ro_k = right_outer[k_lo] * (1.0 - frac_k) + right_outer[k_hi] * frac_k;
                let max_bow = 0.22 * lo_k.min(ro_k);
                let raw_off = off_a * (1.0 - t) + off_b * t + (t * std::f64::consts::PI).sin() * bow_sign * max_bow * bow_rand;
                let min_off = -ro_k + tie_w * 0.65;
                let max_off = lo_k - tie_w * 0.65;
                let lat_off = if min_off <= max_off { raw_off.clamp(min_off, max_off) } else { 0.0 };
                let cand = surf.offset_m(sp, nx * lat_off, ny * lat_off);
                let h_max = surf.sample_elev(pa[0], pa[1]).max(surf.sample_elev(pb[0], pb[1])) + 1.2;
                if !surf.is_strictly_inland(cand, surf.nearest_cell(cand[0], cand[1], 0))
                    || surf.sample_elev(cand[0], cand[1]) > h_max
                {
                    ok = false;
                    break;
                }
                cand
            };
            tie.push(p);
        }
        if !ok || !constrain_channel_inside_braid(&braid_outer, &orig_spine, &main_woven, &tie_ks, &mut tie) {
            continue;
        }
        let tie_flux = vec![flux[start + k_src] * 0.16; tie.len()];
        let tie_ws = vec![tie_w; tie.len()];
        channels.push(pack_braid_channel(&tie, &tie_flux, &tie_ws));
    }

    if channels.is_empty() {
        return None;
    }
    Some((vec![braid_poly], channels))
}
