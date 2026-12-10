//! Port of packages/generator/src/rural-economy/default-radius-meters-for.ts.

use crate::core::{RuralSiteKind, WorldState};
use fmg_js::{imul, to_int32};

/// `defaultRadiusMetersFor`.
pub fn default_radius_meters_for(kind: RuralSiteKind) -> f64 {
    match kind {
        RuralSiteKind::Farmstead => 340.0,
        RuralSiteKind::OrchardEstate => 300.0,
        RuralSiteKind::PastoralRanch => 360.0,
        RuralSiteKind::Mine => 240.0,
        RuralSiteKind::Quarry => 230.0,
        RuralSiteKind::Saltworks => 290.0,
        RuralSiteKind::LoggingCamp => 250.0,
        RuralSiteKind::Watermill => 190.0,
        RuralSiteKind::Windmill => 200.0,
        RuralSiteKind::Smelter => 210.0,
        RuralSiteKind::KilnWorks => 210.0,
        RuralSiteKind::BreweryWinery => 230.0,
        RuralSiteKind::TanneryDyeworks => 195.0,
    }
}

/// Deterministic spatial noise in [0, 1) from cell coordinates for cohesive estate/orchard clusters.
pub fn coarse_cluster_hash(lon: f64, lat: f64, seed: f64, freq: f64) -> f64 {
    let gx = (lon * freq).floor();
    let gy = (lat * freq).floor();
    let mixed = (to_int32(seed) ^ to_int32(0x9e37_79b9_u32 as f64)) as f64;
    let mut h = to_int32(gx * 374761393.0 + gy * 668265263.0 + mixed);
    h = imul((h ^ ((h as u32 >> 13) as i32)) as f64, 1274126177.0);
    h ^= (h as u32 >> 16) as i32;
    (h as u32) as f64 / 4294967296.0
}

/// Finds a flowing downstream river bank (`vi >= 6`, never on a headwater spring source!) within
/// `max_dist_m` of `(lon, lat)` for rural `Watermill` placement. Returns `(bank_lon, bank_lat, flow_rad)`.
pub fn snap_watermill_to_flowing_bank(state: &WorldState, lon: f64, lat: f64, max_dist_m: f64) -> Option<(f64, f64, f64)> {
    let m_per_deg_lat = state.meta.planet_radius_meters * std::f64::consts::PI / 180.0;
    let m_per_deg_lon = m_per_deg_lat * (lat * std::f64::consts::PI / 180.0).cos().max(0.15);
    let mut best: Option<(f64, f64, f64, f64)> = None;
    for rv in &state.rivers {
        let vc = rv.coordinates.len() >> 1;
        if vc < 10 {
            continue;
        }
        // Skip the headwater spring reach (`0..6`) so watermills ALWAYS sit on genuine running water!
        let start_vi = (vc / 12).clamp(6, 18).min(vc.saturating_sub(2));
        for vi in start_vi..vc.saturating_sub(1) {
            let rx = rv.coordinates[vi * 2] as f64;
            let ry = rv.coordinates[vi * 2 + 1] as f64;
            let dx = (rx - lon) * m_per_deg_lon;
            let dy = (ry - lat) * m_per_deg_lat;
            let d = dx.hypot(dy);
            if d > max_dist_m || best.is_some_and(|(bd, _, _, _)| d >= bd) {
                continue;
            }
            let q = rv.discharge_at_vertex.get(vi).copied().unwrap_or(0.0) as f64;
            if q < 12.0 {
                continue;
            }
            let nx_p = rv.coordinates[(vi + 1) * 2] as f64;
            let ny_p = rv.coordinates[(vi + 1) * 2 + 1] as f64;
            let px_p = rv.coordinates[(vi - 1) * 2] as f64;
            let py_p = rv.coordinates[(vi - 1) * 2 + 1] as f64;
            let tx = (nx_p - px_p) * m_per_deg_lon;
            let ty = (ny_p - py_p) * m_per_deg_lat;
            let tl = tx.hypot(ty).max(1.0);
            let ux = tx / tl;
            let uy = ty / tl;
            // Offset cleanly onto the dry bank facing the cell center (width/2 + 45 m).
            let w_m = rv.width_meters_at_vertex.as_ref().and_then(|w| w.get(vi).copied()).unwrap_or(28.0) as f64;
            let side = if -uy * (-dx) + ux * (-dy) >= 0.0 { 1.0 } else { -1.0 };
            let off_m = (w_m * 0.5 + 48.0).clamp(55.0, 260.0);
            let bx = rx + (-uy * side * off_m) / m_per_deg_lon;
            let by = ry + (ux * side * off_m) / m_per_deg_lat;
            best = Some((d, bx, by, uy.atan2(ux)));
        }
    }
    best.map(|(_, bx, by, ang)| (bx, by, ang))
}

pub fn spur_priority(k: RuralSiteKind) -> f64 {
    match k {
        RuralSiteKind::Mine | RuralSiteKind::Quarry | RuralSiteKind::Saltworks => 0.0,
        RuralSiteKind::Smelter | RuralSiteKind::KilnWorks | RuralSiteKind::BreweryWinery => 1.0,
        _ => 2.0,
    }
}

pub fn or_num(a: f64, b: f64) -> f64 {
    if fmg_js::truthy(a) { a } else { b }
}
