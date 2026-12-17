//! The anti-periodic-sine-wave meander check: bends must be irregular world-wide, on every long
//! river, and in every 8- and 10-bend reach window.

use super::analyze::RiverMeanderMetrics;
use super::{coeff_of_variation, dist_m};
use fmg_worldgen::core::WorldState;

struct SineWaveWindowHit {
    river_id: u32,
    start_bend: usize,
    mean_hw_m: f64,
    mean_exc_deg: f64,
    hw_cv: f64,
    exc_cv: f64,
    axis_ratio: f64,
}

/// 4. Anti-periodic-sine-wave check: bends must be non-periodic & organically irregular,
///    BOTH world-wide AND on every individual river and every 8-bend sliding reach window!
pub(super) fn check_periodicity(label: &str, state: &WorldState, metrics: &[RiverMeanderMetrics], (bend_count, hw_cv, exc_cv): (usize, f64, f64)) {
    if bend_count >= 8 {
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
    for m in metrics {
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
        if let Some(hit) = worst_sine_window(state, m) {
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
}

/// The most regular flagged 8- or 10-bend window of river `m`, if any.
fn worst_sine_window(state: &WorldState, m: &RiverMeanderMetrics) -> Option<SineWaveWindowHit> {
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
                (axis_ratio < 1.035 && w_hw_cv < 0.26 && w_exc_cv < 0.22) || (w_hw_cv < 0.22 && w_exc_cv < 0.20)
            };
            if flagged {
                let cand = SineWaveWindowHit { river_id: m.river_id, start_bend: k, mean_hw_m, mean_exc_deg, hw_cv: w_hw_cv, exc_cv: w_exc_cv, axis_ratio };
                if worst.as_ref().is_none_or(|w| cand.exc_cv + cand.hw_cv < w.exc_cv + w.hw_cv) {
                    worst = Some(cand);
                }
            }
        }
    }
    worst
}
