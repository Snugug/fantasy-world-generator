//! World-wide meander invariants: smoothness, reversal density, bend wavelength, non-periodicity
//! and slope-dependent sinuosity (reach by reach), over every river of 12 km or more.

use super::analyze::{analyze_river, RiverMeanderMetrics, LOWLAND_SLOPE};
use super::periodicity::check_periodicity;
use super::{coeff_of_variation, percentile};
use fmg_worldgen::core::WorldState;
use fmg_worldgen::gen::terrain_ground::TerrainGround;

/// The sorted per-river and per-bend samples of a world.
#[derive(Default)]
struct Samples {
    hf_vals: Vec<f64>,
    flip_vals: Vec<f64>,
    rev10_vals: Vec<f64>,
    turn_km_vals: Vec<f64>,
    all_hw_m: Vec<f64>,
    all_hw_over_ds: Vec<f64>,
    all_excursions: Vec<f64>,
    lowland_lambda_over_w: Vec<f64>,
    lowland_sinu: Vec<f64>,
    upland_sinu: Vec<f64>,
    all_sinu: Vec<f64>,
}

fn samples_of(metrics: &[RiverMeanderMetrics]) -> Samples {
    let mut s = Samples {
        hf_vals: metrics.iter().map(|m| m.hf_curvature_roughness).collect(),
        flip_vals: metrics.iter().map(|m| m.curv_sign_flip_rate).collect(),
        rev10_vals: metrics.iter().map(|m| m.reversals_per_10km).collect(),
        turn_km_vals: metrics.iter().map(|m| m.max_turn_deg_per_km_10km).collect(),
        ..Default::default()
    };
    for m in metrics {
        s.all_sinu.push(m.sinuosity);
        for r in &m.reaches {
            if r.upland {
                s.upland_sinu.push(r.sinuosity);
            } else {
                s.lowland_sinu.push(r.sinuosity);
            }
        }
        for b in &m.bends {
            s.all_hw_m.push(b.half_wave_m);
            s.all_hw_over_ds.push(b.half_wave_m / b.mean_ds_m.max(1.0));
            s.all_excursions.push(b.excursion_deg);
            if b.mean_slope <= LOWLAND_SLOPE && b.mean_width_m >= 75.0 {
                s.lowland_lambda_over_w.push((2.0 * b.half_wave_m) / b.mean_width_m);
            }
        }
    }
    for v in [
        &mut s.hf_vals,
        &mut s.flip_vals,
        &mut s.rev10_vals,
        &mut s.turn_km_vals,
        &mut s.all_hw_m,
        &mut s.all_hw_over_ds,
        &mut s.lowland_lambda_over_w,
        &mut s.lowland_sinu,
        &mut s.upland_sinu,
        &mut s.all_sinu,
    ] {
        v.sort_by(|a, b| a.total_cmp(b));
    }
    s
}

/// The world's summary statistics.
#[derive(Clone, Copy)]
struct Summary {
    med_hf: f64,
    p90_hf: f64,
    max_hf: f64,
    med_flip: f64,
    p90_flip: f64,
    med_rev10: f64,
    max_rev10: f64,
    p90_turn_km: f64,
    max_turn_km: f64,
    med_hw: f64,
    p10_hw: f64,
    med_hw_ds: f64,
    p10_hw_ds: f64,
    hw_cv: f64,
    exc_cv: f64,
    med_low_lam_w: f64,
    med_low_sinu: f64,
    med_up_sinu: f64,
    med_all_sinu: f64,
    max_all_sinu: f64,
    max_rev_15km: usize,
    max_sharp_rev_15km: usize,
}

fn summary_of(metrics: &[RiverMeanderMetrics], s: &Samples) -> Summary {
    Summary {
        med_hf: percentile(&s.hf_vals, 0.50),
        p90_hf: percentile(&s.hf_vals, 0.90),
        max_hf: *s.hf_vals.last().unwrap_or(&0.0),
        med_flip: percentile(&s.flip_vals, 0.50),
        p90_flip: percentile(&s.flip_vals, 0.90),
        med_rev10: percentile(&s.rev10_vals, 0.50),
        max_rev10: *s.rev10_vals.last().unwrap_or(&0.0),
        p90_turn_km: percentile(&s.turn_km_vals, 0.90),
        max_turn_km: *s.turn_km_vals.last().unwrap_or(&0.0),
        med_hw: percentile(&s.all_hw_m, 0.50),
        p10_hw: percentile(&s.all_hw_m, 0.10),
        med_hw_ds: percentile(&s.all_hw_over_ds, 0.50),
        p10_hw_ds: percentile(&s.all_hw_over_ds, 0.10),
        hw_cv: coeff_of_variation(&s.all_hw_m),
        exc_cv: coeff_of_variation(&s.all_excursions),
        med_low_lam_w: percentile(&s.lowland_lambda_over_w, 0.50),
        med_low_sinu: percentile(&s.lowland_sinu, 0.50),
        med_up_sinu: percentile(&s.upland_sinu, 0.50),
        med_all_sinu: percentile(&s.all_sinu, 0.50),
        max_all_sinu: *s.all_sinu.last().unwrap_or(&1.0),
        max_rev_15km: metrics.iter().map(|m| m.max_reversals_in_15km).max().unwrap_or(0),
        max_sharp_rev_15km: metrics.iter().map(|m| m.max_sharp_reversals_in_15km).max().unwrap_or(0),
    }
}

fn print_summary(label: &str, metrics: &[RiverMeanderMetrics], s: &Samples, x: &Summary) {
    let Summary { med_hf, p90_hf, max_hf, med_flip, p90_flip, med_rev10, max_rev10, p90_turn_km, max_turn_km, .. } = *x;
    let Summary { med_hw, p10_hw, med_hw_ds, p10_hw_ds, hw_cv, exc_cv, med_low_lam_w, med_low_sinu, med_up_sinu, .. } = *x;
    let Summary { med_all_sinu, max_all_sinu, max_rev_15km, max_sharp_rev_15km, .. } = *x;
    let all_hw_m = &s.all_hw_m;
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
}

/// 1. Curvature smoothness / anti-squiggle roughness invariants.
fn check_smoothness(label: &str, x: &Summary) {
    let Summary { med_hf, p90_hf, med_flip, p90_flip, .. } = *x;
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
}

/// 2. Inflection / heading-reversal density & turn-per-km bounds (catches squiggly reaches!).
fn check_reversals(label: &str, metrics: &[RiverMeanderMetrics], x: &Summary) {
    let Summary { med_rev10, max_rev10, max_rev_15km, max_sharp_rev_15km, p90_turn_km, max_turn_km, .. } = *x;
    let worst_15k = metrics.iter().max_by_key(|m| m.max_reversals_in_15km).unwrap();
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
}

/// 3. Dominant bend half-wavelength relative to mesh spacing & channel width `W`.
fn check_wavelengths(label: &str, s: &Samples, x: &Summary) {
    let Summary { med_hw, med_hw_ds, p10_hw_ds, med_low_lam_w, .. } = *x;
    if s.all_hw_m.len() >= 6 {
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
    if s.lowland_lambda_over_w.len() >= 5 {
        assert!(
            med_low_lam_w >= 8.0,
            "{label}: lowland median meander wavelength/width ratio {med_low_lam_w:.1} < 8.0 (Leopold-Wolman violation!)"
        );
    }
}

/// 5. Slope-dependent sinuosity bounds (anti-straight CAD AND anti-spaghetti), lowland and upland
/// judged reach by reach.
fn check_sinuosity(label: &str, s: &Samples, x: &Summary) {
    let Summary { med_all_sinu, max_all_sinu, med_low_sinu, med_up_sinu, .. } = *x;
    let (lowland_sinu, upland_sinu) = (&s.lowland_sinu, &s.upland_sinu);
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

pub fn audit_meander_geometry(label: &str, state: &WorldState) {
    let tg = TerrainGround::new();
    let metrics: Vec<RiverMeanderMetrics> = state
        .rivers
        .iter()
        .filter_map(|r| analyze_river(state, &tg, r))
        .collect();
    assert!(!metrics.is_empty(), "{label}: expected >= 1 river >= 12 km");
    let s = samples_of(&metrics);
    let x = summary_of(&metrics, &s);
    print_summary(label, &metrics, &s, &x);
    check_smoothness(label, &x);
    check_reversals(label, &metrics, &x);
    check_wavelengths(label, &s, &x);
    check_periodicity(label, state, &metrics, (s.all_hw_m.len(), x.hw_cv, x.exc_cv));
    check_sinuosity(label, &s, &x);
}
