//! Multi-seed, multi-template geomorphic meander invariant regression suite (#67).
//!
//! Directly measures:
//! 1. High-frequency curvature roughness & consecutive curvature sign-flip rate
//! 2. Local & global heading-reversal (inflection) density per reach length
//! 3. Bend half-wavelength relative to channel width `W` and vertex spacing `ds`
//! 4. Bend amplitude-to-width & anti-sawtooth geometry
//! 5. Anti-periodic-sine-wave irregularity (CV of bend half-wavelengths & turn excursions)
//! 6. Sinuosity bounds by slope regime (steep upland/canyon vs. gentle lowland floodplain)
//!
//! Designed so uncontrolled high-frequency squiggles, periodic sine waves, OR straight CAD
//! segments immediately fail CI.

use fmg_worldgen::core::{
    river_vertex_width_meters, LandmassTemplate, River, WorldGenerationOverrides, WorldState,
};
use fmg_worldgen::gen::hydrology::generate_climate_and_hydrology::generate_climate_and_hydrology;
use fmg_worldgen::gen::spline::Point2D;
use fmg_worldgen::gen::terrain_ground::{ground_elevation_at, TerrainGround};
use fmg_worldgen::gen::topology::generate_topology::generate_topology;
use fmg_worldgen::gen::world::recompute_world_climate::rescale_world_state;
use fmg_worldgen::gen::world::remap_world_geometry::initial_world_state;

fn build_world(seed: u32, template: LandmassTemplate, target_cell_count: u32) -> WorldState {
    let overrides = WorldGenerationOverrides {
        target_cell_count: Some(target_cell_count),
        template: Some(template),
        ..Default::default()
    };
    let mut state = initial_world_state(seed as f64, &overrides);
    generate_topology(&mut state);
    generate_climate_and_hydrology(&mut state);
    state
}

fn dist_m(state: &WorldState, a: Point2D, b: Point2D) -> f64 {
    let m_lat = state.meta.planet_radius_meters * std::f64::consts::PI / 180.0;
    let mid_lat = (a[1] + b[1]) * 0.5;
    let m_lon = m_lat * (mid_lat * std::f64::consts::PI / 180.0).cos().max(0.15);
    fmg_worldgen::math::len2((b[0] - a[0]) * m_lon, (b[1] - a[1]) * m_lat)
}

fn unpack_pts(coords: &[f32]) -> Vec<Point2D> {
    (0..coords.len() / 2)
        .map(|i| [coords[i * 2] as f64, coords[i * 2 + 1] as f64])
        .collect()
}

struct BendSample {
    half_wave_m: f64,
    excursion_deg: f64,
    mean_width_m: f64,
    mean_ds_m: f64,
    mean_slope: f64,
    start_pt: Point2D,
    end_pt: Point2D,
}

struct SineWaveWindowHit {
    river_id: u32,
    start_bend: usize,
    mean_hw_m: f64,
    mean_exc_deg: f64,
    hw_cv: f64,
    exc_cv: f64,
    axis_ratio: f64,
}

struct RiverMeanderMetrics {
    river_id: u32,
    length_m: f64,
    mean_width_m: f64,
    mean_ds_m: f64,
    mean_slope: f64,
    sinuosity: f64,
    /// RMS(kappa - smooth5(kappa)) / RMS(kappa): high-frequency curvature roughness ratio.
    hf_curvature_roughness: f64,
    /// Fraction of interior vertices where signed curvature flips sign across consecutive vertices (|turn| >= 2.5 deg).
    curv_sign_flip_rate: f64,
    /// Heading reversals (>= 15 deg excursion) per 10 km across the full stem.
    reversals_per_10km: f64,
    /// Worst heading-reversal count (>= 15 deg) in any 15 km sliding window along the stem.
    max_reversals_in_15km: usize,
    /// Worst sharp heading-reversal count (>= 30 deg) in any 15 km sliding window along the stem.
    max_sharp_reversals_in_15km: usize,
    /// Worst local turn density (sum of |turn_deg| per km) in any 10 km sliding window.
    max_turn_deg_per_km_10km: f64,
    worst_window_events: Vec<(f64, usize, f64)>,
    bends: Vec<BendSample>,
}

/// Computes cumulative arc length, local curvature, heading reversals (>= min_bend_deg), and roughness.
fn analyze_river(state: &WorldState, tg: &TerrainGround, r: &River) -> Option<RiverMeanderMetrics> {
    let pts = unpack_pts(&r.coordinates);
    let n = pts.len();
    if n < 10 {
        return None;
    }
    let map_w_km = state.meta.params.map_width_km.unwrap_or(3200.0);
    let m_lat = state.meta.planet_radius_meters * std::f64::consts::PI / 180.0;

    let mut cum_s = vec![0.0_f64; n];
    for i in 1..n {
        cum_s[i] = cum_s[i - 1] + dist_m(state, pts[i - 1], pts[i]);
    }
    let total_len = cum_s[n - 1];
    if total_len < 12_000.0 {
        return None;
    }

    let widths: Vec<f64> = (0..n).map(|k| river_vertex_width_meters(r, k, map_w_km)).collect();
    let elevs: Vec<f64> = pts.iter().map(|&p| ground_elevation_at(tg, state, p[0], p[1])).collect();

    // Trim final 3 km near ocean/lake mouth so shoreline alignment doesn't skew fluvial bend stats.
    let mut end_i = n - 1;
    if r.mouth_waterbody_id >= 0 {
        while end_i > 8 && total_len - cum_s[end_i] < 3_000.0 {
            end_i -= 1;
        }
    }
    let span_len = cum_s[end_i] - cum_s[0];
    if end_i < 8 || span_len < 10_000.0 {
        return None;
    }

    let chord = dist_m(state, pts[0], pts[end_i]).max(1.0);
    let sinuosity = span_len / chord;
    let mean_slope = ((elevs[0] - elevs[end_i]).max(0.0)) / span_len;
    let mean_width_m = widths[..=end_i].iter().sum::<f64>() / (end_i + 1) as f64;
    let mean_ds_m = span_len / end_i as f64;

    // 1. Signed curvature & consecutive sign flips at interior vertices.
    let mut kappa = vec![0.0_f64; end_i + 1];
    let mut abs_turn_deg = vec![0.0_f64; end_i + 1];
    let mut sign_flips = 0usize;
    let mut active_verts = 0usize;
    let mut prev_sign = 0i8;
    for i in 1..end_i {
        let a = pts[i - 1];
        let b = pts[i];
        let c = pts[i + 1];
        let m_lon = m_lat * (b[1] * std::f64::consts::PI / 180.0).cos().max(0.15);
        let ax = (b[0] - a[0]) * m_lon;
        let ay = (b[1] - a[1]) * m_lat;
        let bx = (c[0] - b[0]) * m_lon;
        let by = (c[1] - b[1]) * m_lat;
        let la = fmg_worldgen::math::len2(ax, ay);
        let lb = fmg_worldgen::math::len2(bx, by);
        if la < 5.0 || lb < 5.0 {
            continue;
        }
        let cross = ax * by - ay * bx;
        let dot = ax * bx + ay * by;
        let ang_rad = cross.atan2(dot);
        let ds_loc = 0.5 * (la + lb);
        kappa[i] = ang_rad / ds_loc;
        let deg = ang_rad.abs().to_degrees();
        abs_turn_deg[i] = deg;
        if deg >= 2.5 {
            active_verts += 1;
            let sgn = if ang_rad > 0.0 { 1 } else { -1 };
            if prev_sign != 0 && sgn != prev_sign {
                sign_flips += 1;
            }
            prev_sign = sgn;
        }
    }
    let curv_sign_flip_rate = if active_verts >= 6 {
        sign_flips as f64 / active_verts as f64
    } else {
        0.0
    };

    // High-frequency curvature roughness: residual after 5-point binomial smooth [1, 4, 6, 4, 1]/16,
    // regularized with a tiny 2°/ds curvature floor so dead-straight reaches don't divide 0/0.
    let mut energy_total = 0.0_f64;
    let mut energy_hf = 0.0_f64;
    let mut energy_cnt = 0usize;
    for i in 2..end_i.saturating_sub(1) {
        let k_low = (kappa[i - 2] + 4.0 * kappa[i - 1] + 6.0 * kappa[i] + 4.0 * kappa[i + 1] + kappa[i + 2]) / 16.0;
        let diff = kappa[i] - k_low;
        energy_total += kappa[i] * kappa[i];
        energy_hf += diff * diff;
        energy_cnt += 1;
    }
    let k_floor = 2.0_f64.to_radians() / mean_ds_m.max(100.0);
    let hf_curvature_roughness = if energy_cnt > 0 {
        let rms_total = (energy_total / energy_cnt as f64).sqrt();
        let rms_hf = (energy_hf / energy_cnt as f64).sqrt();
        rms_hf / fmg_worldgen::math::len2(rms_total, k_floor)
    } else {
        0.0
    };

    // Worst 10 km sliding-window turn density (deg / km).
    let mut max_turn_deg_per_km_10km = 0.0_f64;
    let mut win_sum = 0.0_f64;
    let mut left = 1usize;
    for right in 1..end_i {
        win_sum += abs_turn_deg[right];
        while left < right && cum_s[right] - cum_s[left] > 10_000.0 {
            win_sum -= abs_turn_deg[left];
            left += 1;
        }
        let wlen = cum_s[right] - cum_s[left];
        if wlen >= 8_000.0 {
            max_turn_deg_per_km_10km = max_turn_deg_per_km_10km.max(win_sum / (wlen / 1000.0));
        }
    }

    // 2. Unwrapped heading reversals (>= 15 deg hysteresis) & bend half-wavelengths.
    let min_bend_deg = 15.0_f64;
    let mut seg_s = Vec::with_capacity(end_i);
    let mut seg_idx = Vec::with_capacity(end_i);
    let mut unwrapped = Vec::with_capacity(end_i);
    let mut prev_a: Option<f64> = None;
    let mut acc_a = 0.0_f64;
    for i in 0..end_i {
        let mid_lat = (pts[i][1] + pts[i + 1][1]) * 0.5;
        let m_lon = m_lat * (mid_lat * std::f64::consts::PI / 180.0).cos().max(0.15);
        let dx = (pts[i + 1][0] - pts[i][0]) * m_lon;
        let dy = (pts[i + 1][1] - pts[i][1]) * m_lat;
        if fmg_worldgen::math::len2(dx, dy) < 5.0 {
            continue;
        }
        let a = dy.atan2(dx).to_degrees();
        if let Some(pa) = prev_a {
            let mut d = a - pa;
            while d > 180.0 {
                d -= 360.0;
            }
            while d <= -180.0 {
                d += 360.0;
            }
            acc_a += d;
        } else {
            acc_a = a;
        }
        prev_a = Some(a);
        seg_s.push(0.5 * (cum_s[i] + cum_s[i + 1]));
        seg_idx.push(i);
        unwrapped.push(acc_a);
    }

    let mut rev_events: Vec<(f64, usize, f64)> = Vec::new(); // (arc_s, vert_idx, excursion_deg)
    if unwrapped.len() >= 3 {
        let mut dir = 0i8;
        let mut min_v = unwrapped[0];
        let mut max_v = unwrapped[0];
        let mut ext = unwrapped[0];
        let mut ext_s = seg_s[0];
        let mut ext_idx = seg_idx[0];
        let mut start_ext = unwrapped[0];
        for k in 1..unwrapped.len() {
            let v = unwrapped[k];
            match dir {
                0 => {
                    if v < min_v {
                        min_v = v;
                    }
                    if v > max_v {
                        max_v = v;
                    }
                    if v - min_v >= min_bend_deg {
                        dir = 1;
                        start_ext = min_v;
                        ext = v;
                        ext_s = seg_s[k];
                        ext_idx = seg_idx[k];
                    } else if max_v - v >= min_bend_deg {
                        dir = -1;
                        start_ext = max_v;
                        ext = v;
                        ext_s = seg_s[k];
                        ext_idx = seg_idx[k];
                    }
                }
                1 => {
                    if v > ext {
                        ext = v;
                        ext_s = seg_s[k];
                        ext_idx = seg_idx[k];
                    } else if ext - v >= min_bend_deg {
                        rev_events.push((ext_s, ext_idx, (ext - start_ext).abs()));
                        start_ext = ext;
                        dir = -1;
                        ext = v;
                        ext_s = seg_s[k];
                        ext_idx = seg_idx[k];
                    }
                }
                _ => {
                    if v < ext {
                        ext = v;
                        ext_s = seg_s[k];
                        ext_idx = seg_idx[k];
                    } else if v - ext >= min_bend_deg {
                        rev_events.push((ext_s, ext_idx, (start_ext - ext).abs()));
                        start_ext = ext;
                        dir = 1;
                        ext = v;
                        ext_s = seg_s[k];
                        ext_idx = seg_idx[k];
                    }
                }
            }
        }
    }

    let reversals_per_10km = (rev_events.len() as f64) * 10_000.0 / span_len;

    // Worst 15 km sliding window reversal counts (>= 15 deg and >= 30 deg).
    let mut max_reversals_in_15km = 0usize;
    let mut best_win = (0usize, 0usize);
    let mut r_left = 0usize;
    for r_right in 0..rev_events.len() {
        while r_left < r_right && rev_events[r_right].0 - rev_events[r_left].0 > 15_000.0 {
            r_left += 1;
        }
        let cnt = r_right - r_left + 1;
        if cnt > max_reversals_in_15km {
            max_reversals_in_15km = cnt;
            best_win = (r_left, r_right + 1);
        }
    }
    let worst_window_events = if best_win.1 > best_win.0 {
        rev_events[best_win.0..best_win.1].to_vec()
    } else {
        Vec::new()
    };
    let sharp_events: Vec<f64> = rev_events.iter().filter(|e| e.2 >= 30.0).map(|e| e.0).collect();
    let mut max_sharp_reversals_in_15km = 0usize;
    let mut s_left = 0usize;
    for s_right in 0..sharp_events.len() {
        while s_left < s_right && sharp_events[s_right] - sharp_events[s_left] > 15_000.0 {
            s_left += 1;
        }
        max_sharp_reversals_in_15km = max_sharp_reversals_in_15km.max(s_right - s_left + 1);
    }

    // Collect bend half-wavelengths between consecutive inflection/reversal events.
    let mut bends = Vec::new();
    for pair in rev_events.windows(2) {
        let (s0, i0, _) = pair[0];
        let (s1, i1, exc) = pair[1];
        let hw = s1 - s0;
        if hw < 100.0 || i1 <= i0 {
            continue;
        }
        let cnt = (i1 - i0 + 1) as f64;
        let mw = widths[i0..=i1].iter().sum::<f64>() / cnt;
        let mds = hw / (i1 - i0) as f64;
        let mslope = ((elevs[i0] - elevs[i1]).max(0.0)) / hw;
        bends.push(BendSample {
            half_wave_m: hw,
            excursion_deg: exc,
            mean_width_m: mw,
            mean_ds_m: mds,
            mean_slope: mslope,
            start_pt: pts[i0],
            end_pt: pts[i1],
        });
    }

    Some(RiverMeanderMetrics {
        river_id: r.id,
        length_m: span_len,
        mean_width_m,
        mean_ds_m,
        mean_slope,
        sinuosity,
        hf_curvature_roughness,
        curv_sign_flip_rate,
        reversals_per_10km,
        max_reversals_in_15km,
        max_sharp_reversals_in_15km,
        max_turn_deg_per_km_10km,
        worst_window_events,
        bends,
    })
}

fn percentile(sorted: &[f64], p: f64) -> f64 {
    if sorted.is_empty() {
        return 0.0;
    }
    let idx = ((sorted.len() - 1) as f64 * p.clamp(0.0, 1.0)).round() as usize;
    sorted[idx]
}

fn coeff_of_variation(vals: &[f64]) -> f64 {
    if vals.len() < 4 {
        return 0.0;
    }
    let mean = vals.iter().sum::<f64>() / vals.len() as f64;
    if mean.abs() < 1e-9 {
        return 0.0;
    }
    let var = vals.iter().map(|&v| (v - mean) * (v - mean)).sum::<f64>() / vals.len() as f64;
    var.sqrt() / mean
}

fn audit_meander_geometry(label: &str, state: &WorldState) {
    let tg = TerrainGround::new();
    let metrics: Vec<RiverMeanderMetrics> = state
        .rivers
        .iter()
        .filter_map(|r| analyze_river(state, &tg, r))
        .collect();
    assert!(!metrics.is_empty(), "{label}: expected >= 1 river >= 12 km");

    let mut hf_vals: Vec<f64> = metrics.iter().map(|m| m.hf_curvature_roughness).collect();
    let mut flip_vals: Vec<f64> = metrics.iter().map(|m| m.curv_sign_flip_rate).collect();
    let mut rev10_vals: Vec<f64> = metrics.iter().map(|m| m.reversals_per_10km).collect();
    let mut turn_km_vals: Vec<f64> = metrics.iter().map(|m| m.max_turn_deg_per_km_10km).collect();
    let max_rev_15km = metrics.iter().map(|m| m.max_reversals_in_15km).max().unwrap_or(0);
    let max_sharp_rev_15km = metrics.iter().map(|m| m.max_sharp_reversals_in_15km).max().unwrap_or(0);

    let mut all_hw_m = Vec::new();
    let mut all_hw_over_ds = Vec::new();
    let mut all_excursions = Vec::new();
    let mut lowland_lambda_over_w = Vec::new();
    let mut lowland_sinu = Vec::new();
    let mut upland_sinu = Vec::new();
    let mut all_sinu = Vec::new();

    for m in &metrics {
        all_sinu.push(m.sinuosity);
        if m.mean_slope <= 0.0028 {
            lowland_sinu.push(m.sinuosity);
        } else if m.mean_slope >= 0.0075 {
            upland_sinu.push(m.sinuosity);
        }
        for b in &m.bends {
            all_hw_m.push(b.half_wave_m);
            all_hw_over_ds.push(b.half_wave_m / b.mean_ds_m.max(1.0));
            all_excursions.push(b.excursion_deg);
            if b.mean_slope <= 0.0028 && b.mean_width_m >= 75.0 {
                lowland_lambda_over_w.push((2.0 * b.half_wave_m) / b.mean_width_m);
            }
        }
    }

    hf_vals.sort_by(|a, b| a.total_cmp(b));
    flip_vals.sort_by(|a, b| a.total_cmp(b));
    rev10_vals.sort_by(|a, b| a.total_cmp(b));
    turn_km_vals.sort_by(|a, b| a.total_cmp(b));
    all_hw_m.sort_by(|a, b| a.total_cmp(b));
    all_hw_over_ds.sort_by(|a, b| a.total_cmp(b));
    lowland_lambda_over_w.sort_by(|a, b| a.total_cmp(b));
    lowland_sinu.sort_by(|a, b| a.total_cmp(b));
    upland_sinu.sort_by(|a, b| a.total_cmp(b));
    all_sinu.sort_by(|a, b| a.total_cmp(b));

    let med_hf = percentile(&hf_vals, 0.50);
    let p90_hf = percentile(&hf_vals, 0.90);
    let max_hf = *hf_vals.last().unwrap_or(&0.0);
    let med_flip = percentile(&flip_vals, 0.50);
    let p90_flip = percentile(&flip_vals, 0.90);
    let med_rev10 = percentile(&rev10_vals, 0.50);
    let max_rev10 = *rev10_vals.last().unwrap_or(&0.0);
    let p90_turn_km = percentile(&turn_km_vals, 0.90);
    let max_turn_km = *turn_km_vals.last().unwrap_or(&0.0);
    let med_hw = percentile(&all_hw_m, 0.50);
    let p10_hw = percentile(&all_hw_m, 0.10);
    let med_hw_ds = percentile(&all_hw_over_ds, 0.50);
    let p10_hw_ds = percentile(&all_hw_over_ds, 0.10);
    let hw_cv = coeff_of_variation(&all_hw_m);
    let exc_cv = coeff_of_variation(&all_excursions);
    let med_low_lam_w = percentile(&lowland_lambda_over_w, 0.50);
    let med_low_sinu = percentile(&lowland_sinu, 0.50);
    let med_up_sinu = percentile(&upland_sinu, 0.50);
    let med_all_sinu = percentile(&all_sinu, 0.50);
    let max_all_sinu = *all_sinu.last().unwrap_or(&1.0);

    let worst_rev = metrics.iter().max_by(|a, b| a.reversals_per_10km.total_cmp(&b.reversals_per_10km)).unwrap();
    let worst_15k = metrics.iter().max_by_key(|m| m.max_reversals_in_15km).unwrap();
    let worst_hf = metrics.iter().max_by(|a, b| a.hf_curvature_roughness.total_cmp(&b.hf_curvature_roughness)).unwrap();
    println!(
        "[{label}] n={} bends={} hf(med={med_hf:.3} p90={p90_hf:.3} max={max_hf:.3} worstHf=r{} sinu={:.3} W={:.0}m) flip(med={med_flip:.3} p90={p90_flip:.3}) rev10k(med={med_rev10:.2} max={max_rev10:.2} worst=r{} len={:.0}km W={:.0}m ds={:.0}m) maxRev15k={max_rev_15km}(sharp={max_sharp_rev_15km} r{} W={:.0}m sinu={:.2} len={:.0}km) turnDegKm(p90={p90_turn_km:.1} max={max_turn_km:.1}) hw(p10={p10_hw:.0}m med={med_hw:.0}m p10/ds={p10_hw_ds:.1} med/ds={med_hw_ds:.1}) lowLam/W={med_low_lam_w:.1} cv(hw={hw_cv:.2} exc={exc_cv:.2}) sinu(allMed={med_all_sinu:.3} lowMed={med_low_sinu:.3} upMed={med_up_sinu:.3} max={max_all_sinu:.3})",
        metrics.len(),
        all_hw_m.len(),
        worst_hf.river_id,
        worst_hf.sinuosity,
        worst_hf.mean_width_m,
        worst_rev.river_id,
        worst_rev.length_m / 1000.0,
        worst_rev.mean_width_m,
        worst_rev.mean_ds_m,
        worst_15k.river_id,
        worst_15k.mean_width_m,
        worst_15k.sinuosity,
        worst_15k.length_m / 1000.0,
    );

    // 1. Curvature smoothness / anti-squiggle roughness invariants.
    assert!(
        med_hf <= 0.24,
        "{label}: median high-frequency curvature roughness {med_hf:.3} > 0.24 (squiggly vertex-scale jitter!)"
    );
    assert!(
        p90_hf <= 0.36,
        "{label}: p90 high-frequency curvature roughness {p90_hf:.3} > 0.36"
    );
    assert!(
        med_flip <= 0.14,
        "{label}: median consecutive curvature sign-flip rate {med_flip:.3} > 0.14 (high-frequency oscillations!)"
    );
    assert!(
        p90_flip <= 0.24,
        "{label}: p90 consecutive curvature sign-flip rate {p90_flip:.3} > 0.24"
    );

    // 2. Inflection / heading-reversal density & turn-per-km bounds (catches squiggly reaches!).
    assert!(
        med_rev10 <= 2.2,
        "{label}: median heading reversals per 10 km is {med_rev10:.2} > 2.2"
    );
    assert!(
        max_rev10 <= 4.2,
        "{label}: worst river heading reversals per 10 km is {max_rev10:.2} > 4.2"
    );
    assert!(
        max_rev_15km <= 9,
        "{label}: worst 15 km reach (r{}) has {max_rev_15km} >=15° heading reversals (> 9: dense squiggles!) events={:?}",
        worst_15k.river_id,
        worst_15k.worst_window_events
    );
    assert!(
        max_sharp_rev_15km <= 7,
        "{label}: worst 15 km reach has {max_sharp_rev_15km} >=30° sharp reversals (> 7: dense squiggles!)"
    );
    assert!(
        p90_turn_km <= 42.0,
        "{label}: p90 worst-10km turn density {p90_turn_km:.1}°/km > 42°/km"
    );
    assert!(
        max_turn_km <= 74.0,
        "{label}: worst-10km turn density {max_turn_km:.1}°/km > 74°/km"
    );

    // 3. Dominant bend half-wavelength relative to mesh spacing & channel width `W`.
    if all_hw_m.len() >= 6 {
        assert!(
            med_hw >= 2_400.0,
            "{label}: median bend half-wavelength {med_hw:.0} m < 2400 m (short-wavelength squiggles!)"
        );
        assert!(
            med_hw_ds >= 7.0,
            "{label}: median bend half-wavelength is only {med_hw_ds:.1} × ds (< 7.0: under-resolved polygonal squiggles!)"
        );
        assert!(
            p10_hw_ds >= 3.5,
            "{label}: p10 bend half-wavelength is only {p10_hw_ds:.1} × ds (< 3.5: tight kinks!)"
        );
    }
    if lowland_lambda_over_w.len() >= 5 {
        assert!(
            med_low_lam_w >= 8.0,
            "{label}: lowland median meander wavelength/width ratio {med_low_lam_w:.1} < 8.0 (Leopold-Wolman violation!)"
        );
    }

    // 4. Anti-periodic-sine-wave check: bends must be non-periodic & organically irregular,
    //    BOTH world-wide AND on every individual river and every 8-bend sliding reach window!
    if all_hw_m.len() >= 8 {
        assert!(
            hw_cv >= 0.25,
            "{label}: bend half-wavelength CV {hw_cv:.2} < 0.25 (suspiciously periodic sine-wave bends!)"
        );
        assert!(
            exc_cv >= 0.25,
            "{label}: bend excursion CV {exc_cv:.2} < 0.25 (suspiciously uniform sine-wave amplitude!)"
        );
    }
    let mut sine_hits: Vec<SineWaveWindowHit> = Vec::new();
    for m in &metrics {
        if m.bends.len() >= 16 {
            let r_hws: Vec<f64> = m.bends.iter().map(|b| b.half_wave_m).collect();
            let r_excs: Vec<f64> = m.bends.iter().map(|b| b.excursion_deg).collect();
            let r_hw_cv = coeff_of_variation(&r_hws);
            let r_exc_cv = coeff_of_variation(&r_excs);
            assert!(
                r_hw_cv >= 0.22 && r_exc_cv >= 0.20 && (r_hw_cv + r_exc_cv) >= 0.50,
                "{label}: river r{} ({} bends) has periodic/uniform bends cv(hw={r_hw_cv:.2} exc={r_exc_cv:.2})",
                m.river_id,
                m.bends.len()
            );
        }
        let mut worst: Option<SineWaveWindowHit> = None;
        for &win in &[8usize, 10usize] {
            if m.bends.len() < win {
                continue;
            }
            for k in 0..=m.bends.len() - win {
                let sl = &m.bends[k..k + win];
                let hws: Vec<f64> = sl.iter().map(|b| b.half_wave_m).collect();
                let excs: Vec<f64> = sl.iter().map(|b| b.excursion_deg).collect();
                let mean_hw_m = hws.iter().sum::<f64>() / win as f64;
                let mean_exc_deg = excs.iter().sum::<f64>() / win as f64;
                if mean_exc_deg < 50.0 {
                    continue;
                }
                let w_hw_cv = coeff_of_variation(&hws);
                let w_exc_cv = coeff_of_variation(&excs);
                let inf_path: f64 = sl.iter().map(|b| dist_m(state, b.start_pt, b.end_pt)).sum();
                let end_chord = dist_m(state, sl[0].start_pt, sl[win - 1].end_pt).max(1.0);
                let axis_ratio = inf_path / end_chord;
                let flagged = if win == 8 {
                    axis_ratio < 1.030 && w_hw_cv < 0.22 && w_exc_cv < 0.18
                } else {
                    (axis_ratio < 1.035 && w_hw_cv < 0.26 && w_exc_cv < 0.22)
                        || (w_hw_cv < 0.22 && w_exc_cv < 0.20)
                };
                if flagged {
                    let cand = SineWaveWindowHit {
                        river_id: m.river_id,
                        start_bend: k,
                        mean_hw_m,
                        mean_exc_deg,
                        hw_cv: w_hw_cv,
                        exc_cv: w_exc_cv,
                        axis_ratio,
                    };
                    if worst.as_ref().is_none_or(|w| cand.exc_cv + cand.hw_cv < w.exc_cv + w.hw_cv) {
                        worst = Some(cand);
                    }
                }
            }
        }
        if let Some(hit) = worst {
            sine_hits.push(hit);
        }
    }
    assert!(
        sine_hits.is_empty(),
        "{label}: {} river(s) contain periodic sine-wave reaches (8-bend window): {}",
        sine_hits.len(),
        sine_hits
            .iter()
            .take(6)
            .map(|h| format!(
                "r{}[b{}] hw={:.0}m exc={:.1}° cv(hw={:.2} exc={:.2}) axis={:.3}",
                h.river_id, h.start_bend, h.mean_hw_m, h.mean_exc_deg, h.hw_cv, h.exc_cv, h.axis_ratio
            ))
            .collect::<Vec<_>>()
            .join("; ")
    );

    // 5. Slope-dependent sinuosity bounds (anti-straight CAD AND anti-spaghetti).
    assert!(
        med_all_sinu >= 1.07 && med_all_sinu <= 1.65,
        "{label}: median river sinuosity {med_all_sinu:.3} outside [1.07, 1.65]"
    );
    assert!(
        max_all_sinu <= 3.0,
        "{label}: max river sinuosity {max_all_sinu:.3} > 3.0 (excessive looping/spaghetti)"
    );
    if lowland_sinu.len() >= 3 {
        assert!(
            med_low_sinu >= 1.07 && med_low_sinu <= 1.85,
            "{label}: lowland floodplain median sinuosity {med_low_sinu:.3} outside [1.07, 1.85]"
        );
    }
    if upland_sinu.len() >= 3 {
        assert!(
            med_up_sinu >= 1.01 && med_up_sinu <= 1.42,
            "{label}: steep upland median sinuosity {med_up_sinu:.3} outside [1.01, 1.42]"
        );
    }
    if lowland_sinu.len() >= 3 && upland_sinu.len() >= 3 {
        assert!(
            med_low_sinu >= med_up_sinu - 0.04,
            "{label}: lowland sinuosity ({med_low_sinu:.3}) should not collapse below upland ({med_up_sinu:.3})"
        );
    }
}

#[test]
fn test_meander_invariants_continents_32k_and_16k_seed_2026_and_42() {
    for &cells in &[16_000u32, 32_000u32] {
        for &seed in &[2026u32, 42u32] {
            let mut state = build_world(seed, LandmassTemplate::Continents, cells);
            audit_meander_geometry(&format!("continents:{seed}@{}k", cells / 1000), &state);
            if cells == 32_000 && seed == 2026 {
                rescale_world_state(&mut state, 3200.0);
                audit_meander_geometry("continents:2026@32k->rescale(3200)", &state);
            }
        }
    }
}

#[test]
fn test_meander_invariants_all_five_templates_multi_seed() {
    let templates = [
        LandmassTemplate::Continents,
        LandmassTemplate::Pangea,
        LandmassTemplate::Archipelago,
        LandmassTemplate::Shattered,
        LandmassTemplate::Mediterranean,
    ];
    let seeds = [2026u32, 42u32, 7u32];
    for tpl in templates {
        for &seed in &seeds {
            let state = build_world(seed, tpl, 8_000);
            audit_meander_geometry(&format!("{tpl:?}:{seed}@8k"), &state);
        }
    }
}
