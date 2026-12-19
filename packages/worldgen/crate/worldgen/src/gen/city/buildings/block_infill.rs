//! Phase B & C of packages/generator/src/city/buildings/shed.ts: dense interior block infill
//! focused in the urban core (0.08..0.72R) tapering naturally to the margins.

use super::build_footprint_geometry::find_ward_id_at;
use super::try_place_building::CityBuildingsTryPlaceBuilding;
use crate::core::{Prng, SettlementScaleBand};
use crate::gen::city::geom_helpers::CircleOccupancyGrid;
use crate::gen::city::style_profiles::{BuildingArchetype, CityStyleProfile};
use std::f64::consts::PI;

/// One of the two infill passes and the extents it scatters candidates over.
struct InfillPass<'p> {
    profile: &'p CityStyleProfile,
    pass: u32,
    spacing_mult: f64,
    gap: f64,
    pass_attempts: f64,
    avg_footprint: f64,
    envelope_r: f64,
    core_span: f64,
}

impl CityBuildingsTryPlaceBuilding<'_, '_> {
    /// Scatters candidates on a golden-angle spiral or a jittered grid: a first pass up to the
    /// ideal count, then a tighter second pass if the minimum was not reached.
    pub(super) fn infill_blocks(&mut self, rng: &mut Prng, occupancy: &mut CircleOccupancyGrid, profile: &CityStyleProfile) {
        let (base_radius_m, band_size_mult) = (self.base_radius_m, self.band_size_mult);
        let avg_footprint = (profile.bldg_min_w + profile.bldg_max_w + profile.bldg_min_d + profile.bldg_max_d) * 0.25 * band_size_mult;
        let max_attempts = f64::min(1800.0, f64::max((self.ideal_target - self.building_count()) * 3.0, 280.0));
        let envelope_r = f64::max(base_radius_m * 0.86, avg_footprint * 5.0);
        let core_span = f64::min(envelope_r * 0.88, f64::max(220.0, base_radius_m * 0.72));
        let mut pass = 0;
        while pass < 2 && self.building_count() < self.ideal_target {
            if pass == 1 && self.building_count() >= self.min_target {
                break;
            }
            let spacing_mult = if pass == 0 { 1.0 } else { 0.72 };
            let gap = (match self.scale_band {
                SettlementScaleBand::Village => 3.2,
                SettlementScaleBand::Town => 2.0,
                _ => 1.3,
            }) * spacing_mult;
            let pass_attempts = if pass == 0 { max_attempts } else { f64::min(3600.0, self.max_target * 3.0) };
            let infill =
                InfillPass { profile, pass, spacing_mult, gap, pass_attempts, avg_footprint, envelope_r, core_span };

            let mut k: u32 = 0;
            while (k as f64) < pass_attempts && self.building_count() < self.max_target {
                if pass == 0 && self.building_count() >= self.ideal_target {
                    break;
                }
                if pass == 1 && self.building_count() >= self.min_target + 25.0 {
                    break;
                }
                self.try_infill_candidate(rng, occupancy, &infill, k);
                k += 1;
            }
            pass += 1;
        }
    }

    /// Draws candidate `k` of the pass (its place, turn and size) and tries to build there.
    fn try_infill_candidate(&mut self, rng: &mut Prng, occupancy: &mut CircleOccupancyGrid, infill: &InfillPass, k: u32) {
        let (pass, kf) = (infill.pass, k as f64);
        let in_inner_core = pass == 0 && kf < infill.pass_attempts * 0.78;
        let active_r = if in_inner_core { infill.core_span } else { infill.envelope_r };

        let (px, py, angle_rad) = if self.is_radial_pattern || pass == 1 || k % 3 == 0 {
            self.spiral_candidate(rng, infill, kf, in_inner_core, active_r)
        } else {
            self.grid_candidate(rng, infill, active_r)
        };

        let size_mult = (if pass == 0 {
            if in_inner_core {
                1.04
            } else {
                0.88
            }
        } else {
            0.78
        }) * self.band_size_mult;
        let cand_ward_id = find_ward_id_at(px, py, &self.ward_entries).to_string();
        let cand_style = self.resolve_plot_style(&cand_ward_id, px, py, self.bldg_id as f64);
        let w = f64::min(self.max_clamped_w, rng.range(cand_style.profile.bldg_min_w, cand_style.profile.bldg_max_w) * size_mult);
        let d = f64::min(self.max_clamped_d, rng.range(cand_style.profile.bldg_min_d, cand_style.profile.bldg_max_d) * size_mult);
        self.try_place_building(
            rng,
            occupancy,
            px,
            py,
            w,
            d,
            angle_rad,
            infill.gap,
            if pass == 0 { 0.62 } else { 0.42 },
            Some(cand_style),
            Some(cand_ward_id),
        );
    }

    /// A candidate on the golden-angle spiral: `(px, py, angle)`.
    fn spiral_candidate(&self, rng: &mut Prng, infill: &InfillPass, kf: f64, in_inner_core: bool, active_r: f64) -> (f64, f64, f64) {
        let profile = infill.profile;
        let golden_angle = 2.399963229728653;
        // ~137.508 deg
        let min_r = f64::min(active_r * 0.18, f64::max(24.0, self.base_radius_m * 0.08));
        let raw_t = (kf + 0.5) / infill.pass_attempts;
        let frac = if in_inner_core { f64::powf(raw_t, 0.66) } else { raw_t.sqrt() };
        let r = min_r + frac * (active_r - min_r);
        let theta = kf * golden_angle + rng.range(-0.18, 0.18) * profile.jitter;
        let px = self.cx + f64::cos(theta) * r;
        let py = self.cy + f64::sin(theta) * r;
        let angle_rad = if profile.archetype == BuildingArchetype::FloraPod || profile.archetype == BuildingArchetype::ClockworkGear {
            theta
        } else {
            self.primary_axis_rad + rng.range(-0.35, 0.35) * profile.jitter
        };
        (px, py, angle_rad)
    }

    /// A candidate on the jittered grid along the town's axis (or the contour, for terraced styles):
    /// `(px, py, angle)`.
    fn grid_candidate(&self, rng: &mut Prng, infill: &InfillPass, active_r: f64) -> (f64, f64, f64) {
        let profile = infill.profile;
        let step = f64::max(12.0, infill.avg_footprint * (1.12 * infill.spacing_mult));
        let grid_half = f64::max(2.0, (active_r / step).floor());
        let gx = rng.int(-grid_half, grid_half);
        let gy = rng.int(-grid_half, grid_half);
        let base_ang = if profile.archetype == BuildingArchetype::TerracedRoomblock
            || profile.archetype == BuildingArchetype::TurfSmial
        {
            self.contour_angle_rad
        } else {
            self.primary_axis_rad
        };
        let jx = rng.range(-step * 0.22, step * 0.22) * profile.jitter;
        let jy = rng.range(-step * 0.22, step * 0.22) * profile.jitter;
        let lx = gx * step + jx;
        let ly = gy * step + jy;
        let cos_a = f64::cos(base_ang);
        let sin_a = f64::sin(base_ang);
        let px = self.cx + lx * cos_a - ly * sin_a;
        let py = self.cy + lx * sin_a + ly * cos_a;
        let angle_rad = base_ang + (if rng.next() < 0.5 { 0.0 } else { PI * 0.5 }) + rng.range(-0.2, 0.2) * profile.jitter;
        (px, py, angle_rad)
    }
}
