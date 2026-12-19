//! Civic Spring Sanctuary Precinct detection during `build_city_site_context` (AFTER rail
//! deflection and BEFORE wards, streets, walls, or landmarks are laid) so in-city springs never
//! collide with outer walls or deflected rail corridors and are never overwritten by highways.

use super::build_city_site_context_args::SiteBuild;
use crate::core::{AdministrativeTier, ArchitecturalStyle, ArchitectureLayeringMode, SettlementScaleBand, WallTopology};
use crate::gen::city::geom_helpers::{dist_point_to_segment_sq, Pt};
use crate::gen::city::station_layout::on_station_footprint;
use crate::gen::city::walls_and_water::build_wall_circuit_ring::always_unwalled_styles_has;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SpringSanctuary {
    pub river_id: u32,
    pub center: Pt,
    pub pool_radius_m: f64,
    pub apron_radius_m: f64,
    pub exclusion_radius_m: f64,
}

impl SiteBuild<'_> {
    fn is_spring_spot_clear(
        &self,
        px: f64,
        py: f64,
        pool_r: f64,
        apron_r: f64,
        wall_r: Option<f64>,
    ) -> bool {
        if self.q.is_in_ocean_or_lake(px, py) || !self.q.is_on_allowed_bank(px, py) {
            return false;
        }
        if let Some(wr) = wall_r {
            let r = crate::math::len2(px - self.q.center[0], py - self.q.center[1]);
            // Keep strictly outside the wall + moat band (±35 m clearance beyond pool radius).
            if (r - wr).abs() < pool_r + 35.0 {
                return false;
            }
        }
        let rail_clear = apron_r + 35.0;
        let rail_clear_sq = rail_clear * rail_clear;
        for corr in &self.deflected_rail_corridors {
            for w in corr.windows(2) {
                if dist_point_to_segment_sq(px, py, w[0][0], w[0][1], w[1][0], w[1][1]) < rail_clear_sq {
                    return false;
                }
            }
        }
        if on_station_footprint(self.station_layout.as_ref(), px, py, apron_r + 35.0, false) {
            return false;
        }
        true
    }

    /// The radius of the wall ring about the centre, when the settlement is walled.
    fn wall_ring_radius(&self) -> Option<f64> {
        let settlement = self.settlement;
        let base_r = self.base_radius_m;

        let wall_style = self.palimpsest.wall_style();
        let wall_topo = settlement.physical_form.wall_topology;
        let nomadic_can_wall = wall_style != ArchitecturalStyle::Nomadic
            || (settlement.administrative_tier == AdministrativeTier::Capital
                && matches!(self.scale_band, SettlementScaleBand::City | SettlementScaleBand::Metropolis));
        let is_ruin = self.palimpsest.layering_mode == ArchitectureLayeringMode::ReoccupiedRuin
            && self.palimpsest.substrate_style.is_some();
        let has_walls = (self.scale_band != SettlementScaleBand::Village
            && !always_unwalled_styles_has(wall_style)
            && wall_topo != WallTopology::Unwalled
            && nomadic_can_wall)
            || is_ruin;
        if has_walls {
            let scale = if wall_topo == WallTopology::ConcentricRings { 0.80 } else { 0.78 };
            Some(base_r * scale)
        } else {
            None
        }
    }

    /// Shift cleanly outside the wall & clear of rail corridors if near the wall/rail.
    fn shifted_spring_spot(&self, [sx, sy]: Pt, pool_radius_m: f64, apron_radius_m: f64, wall_r: Option<f64>) -> Option<Pt> {
        let [cx, cy] = self.q.center;
        let src_ang = f64::atan2(sy - cy, sx - cx);
        let mut best: Option<(f64, Pt)> = None;
        let mut target_radii: Vec<f64> = Vec::new();
        if let Some(wr) = wall_r {
            target_radii.push(wr + apron_radius_m + 48.0);
            target_radii.push(wr + apron_radius_m + 90.0);
            let src_r = crate::math::len2(sx - cx, sy - cy);
            if src_r < wr - 15.0 && wr > apron_radius_m + 115.0 {
                target_radii.push(wr - apron_radius_m - 52.0);
            }
        } else {
            let src_r = crate::math::len2(sx - cx, sy - cy);
            target_radii.push(src_r + 55.0);
            target_radii.push((src_r - 55.0).max(75.0));
        }
        for &tr in &target_radii {
            for &da in &[0.0_f64, 0.14, -0.14, 0.28, -0.28, 0.45, -0.45] {
                let a = src_ang + da;
                let px = cx + a.cos() * tr;
                let py = cy + a.sin() * tr;
                let shift = crate::math::len2(px - sx, py - sy);
                if shift <= 200.0
                    && self.is_spring_spot_clear(px, py, pool_radius_m, apron_radius_m, wall_r)
                    && best.is_none_or(|(bd, _)| shift < bd)
                {
                    best = Some((shift, [px, py]));
                }
            }
        }
        best.map(|(_, pt)| pt)
    }

    /// Detects any in-city river spring (`rv.coordinates[0..2]` inside `base_radius_m * 1.05` on
    /// allowed dry ground) and registers its reserved Civic Spring Precinct strictly clear of city
    /// walls and deflected railway corridors (shifting outside the wall/rail if needed).
    pub(crate) fn detect_spring_sanctuary(&mut self) {
        let settlement = self.settlement;
        let [cx, cy] = self.q.center;
        let base_r = self.base_radius_m;

        let wall_r = self.wall_ring_radius();

        for rv in &self.state.rivers {
            if rv.coordinates.len() < 4 || rv.source_lake_waterbody_id.is_some() {
                continue;
            }
            let sx = (rv.coordinates[0] as f64 - settlement.lon) * self.m_per_deg_lon;
            let sy = (rv.coordinates[1] as f64 - settlement.lat) * self.m_per_deg_lat;
            if crate::math::len2(sx - cx, sy - cy) > base_r * 1.05
                || self.q.is_in_ocean_or_lake(sx, sy)
                || !self.q.is_on_allowed_bank(sx, sy)
            {
                continue;
            }
            let pool_radius_m = f64::min(30.0, f64::max(18.0, base_r * 0.048));
            let apron_radius_m = pool_radius_m + 14.0;
            let exclusion_radius_m = apron_radius_m + 12.0;

            let chosen = if self.is_spring_spot_clear(sx, sy, pool_radius_m, apron_radius_m, wall_r) {
                Some([sx, sy])
            } else {
                self.shifted_spring_spot([sx, sy], pool_radius_m, apron_radius_m, wall_r)
            };

            if let Some(center) = chosen {
                self.spring_sanctuary = Some(SpringSanctuary {
                    river_id: rv.id,
                    center,
                    pool_radius_m,
                    apron_radius_m,
                    exclusion_radius_m,
                });
                break;
            }
        }
    }
}
