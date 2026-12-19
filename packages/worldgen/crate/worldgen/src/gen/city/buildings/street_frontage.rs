//! Phase A of packages/generator/src/city/buildings/shed.ts: buildings fronting the streets, walked
//! segment by segment from the center outward.

use super::build_footprint_geometry::find_ward_id_at;
use super::try_place_building::CityBuildingsTryPlaceBuilding;
use crate::core::{Prng, SettlementScaleBand};
use crate::gen::city::geom_helpers::CircleOccupancyGrid;
use crate::gen::city::style_profiles::BuildingArchetype;

/// One of the two frontage passes: how many buildings a segment may take and how far out it reaches.
struct FrontagePass {
    fp: u32,
    cap: f64,
    rad_limit: f64,
}

/// A pair of facing plots at one point along a street: the point, the street's normal, direction
/// and half width, and the footprint and setback drawn for it.
struct FrontagePlot {
    base_x: f64,
    base_y: f64,
    nx: f64,
    ny: f64,
    seg_ang: f64,
    seg_half_line_w: f64,
    ward_setback: f64,
    w: f64,
    d: f64,
}

impl CityBuildingsTryPlaceBuilding<'_, '_> {
    /// `buildings.length`, as the targets are compared against it.
    pub(super) fn building_count(&self) -> f64 {
        self.buildings.len() as f64
    }

    /// Two balanced passes so no single long highway eats the entire frontage budget
    pub(super) fn place_street_frontage(&mut self, rng: &mut Prng, occupancy: &mut CircleOccupancyGrid) {
        let per_seg_cap_pass1 = match self.scale_band {
            SettlementScaleBand::Village => 4.0,
            SettlementScaleBand::Town => 6.0,
            _ => 10.0,
        };
        let mut fp = 0;
        while fp < 2 && self.building_count() < self.frontage_target {
            let pass = FrontagePass {
                fp,
                cap: if fp == 0 { per_seg_cap_pass1 } else { 40.0 },
                rad_limit: if fp == 0 { self.max_core_frontage_r } else { self.base_radius_m * 0.90 },
            };
            let mut si = 0;
            while si < self.street_segs.len() && self.building_count() < self.frontage_target {
                if self.street_segs[si].mid_dist > pass.rad_limit {
                    break;
                }
                self.front_street_segment(rng, occupancy, si, &pass);
                si += 1;
            }
            fp += 1;
        }
    }

    /// Walks street segment `si`, placing plots on alternating sides until the segment's cap or the
    /// frontage target is reached.
    fn front_street_segment(&mut self, rng: &mut Prng, occupancy: &mut CircleOccupancyGrid, si: usize, pass: &FrontagePass) {
        let FrontagePass { fp, cap, rad_limit } = *pass;
        let (frontage_target, base_radius_m, band_size_mult) = (self.frontage_target, self.base_radius_m, self.band_size_mult);
        let seg_ax = self.street_segs[si].ax;
        let seg_ay = self.street_segs[si].ay;
        let seg_ux = self.street_segs[si].ux;
        let seg_uy = self.street_segs[si].uy;
        let seg_len = self.street_segs[si].seg_len;
        let seg_ang = self.street_segs[si].seg_ang;
        let seg_half_line_w = self.street_segs[si].half_line_w;
        let nx = -seg_uy;
        let ny = seg_ux;
        let mut dist = if fp == 0 { 10.0 } else { 18.0 };
        let mut placed_here = 0.0;
        let mut side_toggle = si;
        let stride_mult = if fp == 0 && seg_len > 180.0 { f64::max(1.0, seg_len / (cap * 26.0)) } else { 1.0 };
        while dist < seg_len - 8.0 && self.building_count() < frontage_target && placed_here < cap {
            let base_x = seg_ax + seg_ux * dist;
            let base_y = seg_ay + seg_uy * dist;
            let dist_c = crate::math::len2(base_x - self.cx, base_y - self.cy);
            if dist_c > rad_limit {
                dist += 28.0 * stride_mult;
                continue;
            }
            let core_size_boost = if dist_c < base_radius_m * 0.48 { 1.12 } else { 0.94 };
            let probe_ward_id = find_ward_id_at(base_x, base_y, &self.ward_entries);
            let probe_style = self.resolve_plot_style(probe_ward_id, base_x, base_y, self.bldg_id as f64);
            let ward_setback = if probe_style.profile.archetype == BuildingArchetype::CanopyDeck { 4.5 } else { self.setback };
            let w = f64::min(
                self.max_clamped_w,
                rng.range(probe_style.profile.bldg_min_w, probe_style.profile.bldg_max_w) * band_size_mult * core_size_boost,
            );
            let d = f64::min(
                self.max_clamped_d,
                rng.range(probe_style.profile.bldg_min_d, probe_style.profile.bldg_max_d) * band_size_mult * core_size_boost,
            );
            let side = if side_toggle % 2 == 0 { 1.0 } else { -1.0 };
            side_toggle += 1;
            let plot = FrontagePlot { base_x, base_y, nx, ny, seg_ang, seg_half_line_w, ward_setback, w, d };
            self.front_both_sides(rng, occupancy, &plot, side, cap, &mut placed_here);
            dist += (w * self.frontage_step_mult + rng.range(2.0, 6.0)) * stride_mult;
        }
    }

    /// Tries the plot on `side` of the street, then on the other, counting what it places.
    fn front_both_sides(
        &mut self,
        rng: &mut Prng,
        occupancy: &mut CircleOccupancyGrid,
        plot: &FrontagePlot,
        side: f64,
        cap: f64,
        placed_here: &mut f64,
    ) {
        let FrontagePlot { base_x, base_y, nx, ny, seg_ang, seg_half_line_w, ward_setback, w, d } = *plot;
        for sgn in [side, -side] {
            if self.building_count() >= self.frontage_target || *placed_here >= cap {
                break;
            }
            let off = seg_half_line_w + d * 0.5 + ward_setback + rng.range(0.0, 2.2);
            let px = base_x + nx * off * sgn;
            let py = base_y + ny * off * sgn;
            let final_ward_id = find_ward_id_at(px, py, &self.ward_entries).to_string();
            let final_style = self.resolve_plot_style(&final_ward_id, px, py, self.bldg_id as f64);
            let ang = seg_ang + rng.range(-0.14, 0.14) * final_style.profile.jitter;
            if self.try_place_building(
                rng,
                occupancy,
                px,
                py,
                w,
                d,
                ang,
                self.frontage_gap,
                0.55,
                Some(final_style),
                Some(final_ward_id),
            ) {
                *placed_here += 1.0;
            }
        }
    }
}
