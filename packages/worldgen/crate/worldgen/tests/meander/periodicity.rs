//! The anti-periodic-sine-wave meander check: bends must be irregular world-wide and on every long
//! river.

use super::analyze::RiverMeanderMetrics;
use super::coeff_of_variation;

/// 4. Anti-periodic-sine-wave check: bends must be non-periodic & organically irregular,
///    BOTH world-wide AND on every individual river.
pub(super) fn check_periodicity(label: &str, metrics: &[RiverMeanderMetrics], (bend_count, hw_cv, exc_cv): (usize, f64, f64)) {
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
    }
}
