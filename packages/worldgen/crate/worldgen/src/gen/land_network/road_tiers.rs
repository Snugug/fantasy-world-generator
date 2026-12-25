//! Road surface tiers: their grade limits, yearly cost per km and the cost factors of trails and
//! road building.

use crate::core::LandRouteSurface;

/// `'trail' | 'unpaved-road' | 'paved-road'`.
pub type RoadSurface = LandRouteSurface;

/// Absolute grade limit per buildable tier (`MAX_GRADE[tier]`).
pub fn max_grade(tier: RoadSurface) -> f64 {
    match tier {
        RoadSurface::PavedRoad => 0.03,
        _ => 0.05,
    }
}

/// Switchback grade per tier (`SWITCHBACK_GRADE[tier]`).
pub fn switchback_grade(tier: RoadSurface) -> f64 {
    match tier {
        RoadSurface::PavedRoad => 0.005,
        _ => 0.012,
    }
}

pub const RISE_AND_FALL_KM_PER_METER: f64 = 0.08;

/// Yearly build + upkeep cost per km (`BUILD_COST_PER_KM[tier]`).
pub fn build_cost_per_km(tier: RoadSurface) -> f64 {
    match tier {
        RoadSurface::PavedRoad => 1300.0,
        _ => 550.0,
    }
}

pub const GRADE_MIN_RUN_METERS: f64 = 120.0;
pub const GRADE_MAX_RUN_METERS: f64 = 38_000.0;
pub const TRAIL_GRADE_FACTOR: f64 = 180.0;
pub const TRAIL_ALTITUDE_FREE_METERS: f64 = 300.0;
pub const TRAIL_ALTITUDE_SCALE_METERS: f64 = 1500.0;
/// `TRAIL_BIOME_FACTOR` = `{ ice: 60, alpine: 3, wetland: 1.6 }`.
pub const TRAIL_BIOME_FACTOR_ICE: f64 = 60.0;
pub const TRAIL_BIOME_FACTOR_ALPINE: f64 = 3.0;
pub const TRAIL_BIOME_FACTOR_WETLAND: f64 = 1.6;
pub const TRAIL_SUMMIT_FACTOR: f64 = 20.0;
pub const TRAIL_SUB_SUMMIT_FACTOR: f64 = 6.0;
pub const TRAIL_FORD_FACTOR: f64 = 1.8;
pub const TRAIL_REUSE_FACTOR: f64 = 0.5;
pub const BUILD_WETLAND_FACTOR: f64 = 1.3;
pub const BUILD_FOREST_FACTOR: f64 = 1.1;
pub const RIVER_CROSSING_BASE_COST: f64 = 20.0;
pub const RIVER_CROSSING_REFERENCE_PER_KM: f64 = 400.0;
pub const RIVER_CROSSING_MAX_FLUX_RATIO: f64 = 5.0;
pub const DELAUNAY_DETOUR_RATIO: f64 = 2.0;
