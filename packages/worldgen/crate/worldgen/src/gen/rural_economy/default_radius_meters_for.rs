//! Port of packages/generator/src/rural-economy/default-radius-meters-for.ts.

use crate::core::RuralSiteKind;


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
    let mixed = ((seed as i64 as i32) ^ ((0x9e37_79b9_u32 as f64) as i64 as i32)) as f64;
    let mut h = (gx * 374761393.0 + gy * 668265263.0 + mixed) as i64 as i32;
    h = (((h ^ ((h as u32 >> 13) as i32)) as f64) as i64 as i32).wrapping_mul(1274126177.0 as i64 as i32);
    h ^= (h as u32 >> 16) as i32;
    (h as u32) as f64 / 4294967296.0
}

pub fn spur_priority(k: RuralSiteKind) -> f64 {
    match k {
        RuralSiteKind::Mine | RuralSiteKind::Quarry | RuralSiteKind::Saltworks => 0.0,
        RuralSiteKind::Smelter | RuralSiteKind::KilnWorks | RuralSiteKind::BreweryWinery => 1.0,
        _ => 2.0,
    }
}

pub fn or_num(a: f64, b: f64) -> f64 {
    if crate::truthy(a) { a } else { b }
}
