//! Rail station topology classification, radial shoreline scanning, aggregate water bearing,
//! and dry-land envelope trimming.

use super::get_world_water_index::RailStationMode;
use super::site_build::{RailTopology, SiteBuild};
use crate::core::{InstitutionKind, RailServiceKind};
use crate::gen::city::geom_helpers::Pt;
use std::f64::consts::PI;

impl SiteBuild<'_> {
    /// Collects regional route corridors, classifies the rail station mode, scans shoreline
    /// points and water bearing, and pulls the city envelope onto dry buildable land.
    pub(crate) fn classify_routes_and_shoreline(&mut self) {
        self.collect_route_corridors();
        self.classify_rail_station();
        self.scan_shoreline();
        // Keep `self.q.center` already resolved onto dry mainland by `resolve_dry_center_and_banks`.
        self.dry_envelope = self.build_dry_envelope();
    }

    /// Whether any two rail bearings are at least 0.85 rad apart (a line running through).
    fn has_through_angle_pair(&self) -> bool {
        let mut has_through_angle_pair = false;
        let rb = &self.bearings.rail;
        let mut i = 0;
        while i < rb.len() && !has_through_angle_pair {
            for j in i + 1..rb.len() {
                let diff = f64::atan2(f64::sin(rb[i] - rb[j]), f64::cos(rb[i] - rb[j])).abs();
                if diff >= 0.85 {
                    has_through_angle_pair = true;
                    break;
                }
            }
            i += 1;
        }
        has_through_angle_pair
    }

    /// Classifies rail station topology:
    /// - `Central`: multi-line junction (>= 3 angularly distinct rail branches OR >= 2 calling passenger services)
    /// - `Through`: single line passing through (2 angularly distinct exits >= 50 deg apart)
    /// - `Terminus`: single-branch stub terminus
    fn classify_rail_station(&mut self) {
        let state = self.state;
        let settlement = self.settlement;
        let mut distinct_rail_branches: Vec<f64> = Vec::new();
        for &b in &self.bearings.rail {
            let matched = distinct_rail_branches.iter().any(|&u| f64::atan2(f64::sin(b - u), f64::cos(b - u)).abs() < 0.45);
            if !matched {
                distinct_rail_branches.push(b);
            }
        }
        let rail_branch_count = distinct_rail_branches.len();
        // Passenger lines calling here (goods services run over the same track).
        let rail_service_count = state
            .rail_services
            .iter()
            .flatten()
            .filter(|sv| sv.kind != RailServiceKind::Goods && sv.station_ids.contains(&settlement.id))
            .count();
        let has_through_angle_pair = self.has_through_angle_pair();
        let mut rail_station_mode = RailStationMode::None;
        if self.has_rail_endpoint || settlement.institutions.iter().any(|inst| inst.kind == InstitutionKind::RailStation) {
            if rail_branch_count >= 3 || rail_service_count >= 2 {
                rail_station_mode = RailStationMode::Central;
            } else if has_through_angle_pair {
                rail_station_mode = RailStationMode::Through;
            } else {
                rail_station_mode = RailStationMode::Terminus;
            }
        }
        self.rail_topology = RailTopology {
            distinct_branches: distinct_rail_branches,
            branch_count: rail_branch_count,
            service_count: rail_service_count,
            station_mode: rail_station_mode,
        };
    }

    /// Scans ocean/lake shorelines and computes the aggregate water-facing bearing.
    fn scan_shoreline(&mut self) {
        let mut shoreline_points: Vec<Pt> = Vec::new();
        let mut wx_sum = 0.0;
        let mut wy_sum = 0.0;
        let mut w_count = 0.0;
        if let Some(hw) = &self.harbor_waterfront {
            for &pt in &hw.shore_arc {
                shoreline_points.push(pt);
            }
            wx_sum += hw.water_normal[0] * 3.0;
            wy_sum += hw.water_normal[1] * 3.0;
            w_count += 3.0;
        }
        let base_r = self.base_radius_m;
        if !self.q.full_box_dry_land {
            for k in 0..24 {
                let a = (k as f64 / 24.0) * PI * 2.0;
                let ux = f64::cos(a);
                let uy = f64::sin(a);
                let mut frac = 0.2;
                while frac <= 1.2 {
                    let px = ux * base_r * frac;
                    let py = uy * base_r * frac;
                    if self.q.is_in_ocean_or_lake(px, py) {
                        let sx = ux * base_r * f64::max(0.05, frac - 0.1);
                        let sy = uy * base_r * f64::max(0.05, frac - 0.1);
                        shoreline_points.push([sx, sy]);
                        wx_sum += ux;
                        wy_sum += uy;
                        w_count += 1.0;
                        break;
                    }
                    frac += 0.2;
                }
            }
        }
        let water_bearing_rad = if w_count > 0.0 && crate::math::len2(wx_sum, wy_sum) > 0.1 {
            Some(f64::atan2(wy_sum, wx_sum))
        } else {
            self.harbor_waterfront.as_ref().map(|hw| f64::atan2(hw.water_normal[1], hw.water_normal[0]))
        };
        self.shoreline_points = shoreline_points;
        self.water_bearing_rad = water_bearing_rad;
    }

    /// Builds `dry_envelope` by pulling ocean/lake water vertices — and unbridged opposite-bank
    /// vertices on single-bank wide-estuary cities — radially inward toward `q.center`.
    fn build_dry_envelope(&self) -> Vec<Pt> {
        let [cx0, cy0] = self.q.center;
        let single_bank = self.q.is_single_bank_estuary();
        if self.q.full_box_dry_land && !single_bank {
            self.envelope.clone()
        } else {
            self.envelope
                .iter()
                .map(|&[vx, vy]| {
                    let blocked = |x: f64, y: f64| -> bool {
                        self.q.is_in_ocean_or_lake(x, y)
                            || (single_bank && (self.q.is_in_river(x, y, 4.0) || !self.q.is_on_allowed_bank(x, y)))
                    };
                    if !blocked(vx, vy) {
                        return [vx, vy];
                    }
                    let mut lo = 0.05;
                    let mut hi = 1.0;
                    for _ in 0..10 {
                        let mid = (lo + hi) * 0.5;
                        let px = cx0 + (vx - cx0) * mid;
                        let py = cy0 + (vy - cy0) * mid;
                        if blocked(px, py) {
                            hi = mid;
                        } else {
                            lo = mid;
                        }
                    }
                    [cx0 + (vx - cx0) * lo, cy0 + (vy - cy0) * lo]
                })
                .collect()
        }
    }
}
