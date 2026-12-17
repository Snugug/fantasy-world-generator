//! Port of packages/generator/src/city/site-context/layout-at.ts (station layout evaluation).

use super::build_city_site_context_args::SiteBuild;
use super::city_site_context_road_conflict_at_args::RoadConflictAtState;
use crate::core::RouteMedium;
use crate::gen::city::geom_helpers::{dist_point_to_segment_sq, Pt};
use crate::gen::city::station_layout::{
    layout_station, DepotTargets, StationApproach, StationLayout, StationLayoutInput, STATION_BANK_CLEARANCE_M,
};
use rustc_hash::FxHashMap;
use std::cell::{Cell, OnceCell};

impl<'s, 'a> RoadConflictAtState<'s, 'a> {
    /// Part of `citySiteContextRoadConflictAt`: `settlement`, `state`, `baseRadiusM`, `boxNearRiver`,
    /// `fullBoxDryLand`, `isDry` and what goes with them (the second half: what `layoutAt` takes).
    pub(crate) fn city_site_context_road_conflict_at_layout_at(b: &'s SiteBuild<'a>) -> Self {
        let state = b.state;
        let hub_now = b.rail_hub_meters.unwrap();
        let hub0: Pt = [hub_now[0], hub_now[1]];
        let (approaches, approach_outer) = station_approaches(b, hub0);
        let mut rail_route_ends: FxHashMap<u32, [u32; 2]> = FxHashMap::default();
        for r in &state.routes {
            if r.medium == RouteMedium::Rail {
                rail_route_ends.insert(r.id, [r.from_settlement_id as u32, r.to_settlement_id as u32]);
            }
        }
        let plaza_keep_r = f64::max(16.0, f64::min(84.0, b.base_radius_m * 0.16)) * 1.3 + 20.0;
        RoadConflictAtState {
            b,
            approaches,
            approach_outer,
            rail_route_ends,
            plaza_keep_r,
            quay_targets: OnceCell::new(),
            hub0,
            outline: Vec::new(),
            outline_box: [0.0; 4],
            last_wet: Cell::new(0),
            siting_road_segs: Vec::new(),
            rux2: 0.0,
            ruy2: 0.0,
            offsets: Vec::new(),
            need_reachable_approaches: false,
        }
    }

    #[inline]
    pub(crate) fn is_sea(&self, x: f64, y: f64) -> bool {
        self.b.q.is_in_ocean_or_lake(x, y)
    }

    fn is_water_near(&self, x: f64, y: f64, m: f64) -> bool {
        self.b.q.is_in_river(x, y, m + STATION_BANK_CLEARANCE_M)
            || self.is_sea(x, y)
            || !self.b.q.is_on_allowed_bank(x, y)
    }

    fn is_water_around(&self, x: f64, y: f64, m: f64) -> bool {
        self.is_water_near(x, y, m)
            || self.is_sea(x + m, y)
            || self.is_sea(x - m, y)
            || self.is_sea(x, y + m)
            || self.is_sea(x, y - m)
    }

    fn depot_targets_at_quays(&self) -> &Vec<Pt> {
        self.quay_targets.get_or_init(|| {
            let mut depot_targets: Vec<Pt> = Vec::new();
            let Some(hw) = &self.b.harbor_waterfront else { return depot_targets };
            let [ax, ay] = hw.anchor_point;
            let [wnx, wny] = hw.water_normal;
            let qx = ax - wnx * 12.0;
            let qy = ay - wny * 12.0;
            let on_quay_side = |px: f64, py: f64| -> bool {
                let n = f64::max(1.0, (crate::math::len2(px - qx, py - qy) / 10.0).ceil());
                let mut k = 0.0;
                while k < n {
                    let x = px + ((qx - px) * k) / n;
                    let y = py + ((qy - py) * k) / n;
                    if self.b.q.is_in_river(x, y, 0.0) || self.is_sea(x, y) || !self.b.q.is_on_allowed_bank(x, y) {
                        return false;
                    }
                    k += 1.0;
                }
                true
            };
            let mut keep = |px: f64, py: f64| {
                if !self.is_water_around(px, py, 12.0) && on_quay_side(px, py) {
                    depot_targets.push([px, py]);
                }
            };
            for back in [50.0, 95.0, 150.0] {
                for off in [130.0, -130.0, 230.0, -230.0, 330.0, -330.0, 0.0] {
                    keep(ax - wnx * back - wny * off, ay - wny * back + wnx * off);
                }
            }
            let arc = &hw.shore_arc;
            let step = std::cmp::max(1, arc.len() / 6);
            let mut i = 0;
            while i < arc.len() {
                keep(arc[i][0] - wnx * 60.0, arc[i][1] - wny * 60.0);
                i += step;
            }
            depot_targets
        })
    }

    /// `layoutAt(hub, plain = false)`.
    pub(crate) fn layout_at(&self, hub: Pt, plain: bool) -> StationLayout {
        let b = self.b;
        let state = b.state;
        let caches = b.caches;
        let center = b.q.center;
        let incoming_roads = &b.incoming_roads;
        let route_ends = |id: u32| self.rail_route_ends.get(&id).copied();
        let depot_targets = || self.depot_targets_at_quays().clone();
        let is_wet = |x: f64, y: f64, m: f64| -> bool {
            if b.q.is_in_water(x, y, m) || !b.q.is_on_allowed_bank(x, y) {
                return true;
            }
            for road in incoming_roads {
                let reach = road.width_m * 0.5 + m + 4.0;
                for w in road.pts.windows(2) {
                    let a = w[0];
                    let bb = w[1];
                    if dist_point_to_segment_sq(x, y, a[0], a[1], bb[0], bb[1]) < reach * reach {
                        return true;
                    }
                }
            }
            false
        };
        let is_water = |x: f64, y: f64, m: f64| self.is_water_near(x, y, m);
        let is_open_water = |x: f64, y: f64| self.is_sea(x, y);
        let plaza_keep_r = self.plaza_keep_r;
        let keep_clear = |x: f64, y: f64, m: f64| crate::math::len2(x - center[0], y - center[1]) < plaza_keep_r + m;
        let capacities = caches.rail_stretch_capacities(state);
        let stretch_capacity = |id: u32| capacities.get(&id);
        let main_line_service_ids = caches.rail_main_line_service_ids(state);
        layout_station(&StationLayoutInput {
            plain,
            settlement: b.settlement,
            rail_services: state.rail_services.as_deref().unwrap_or(&[]),
            route_ends: &route_ends,
            approaches: &self.approaches,
            hub,
            axis_rad: b.rail_hub_angle_rad,
            town_normal: b.rail_side_normal,
            terminus: !b.rail_is_through,
            goods_target: b.harbor_waterfront.as_ref().map(|hw| hw.anchor_point),
            depot_targets: Some(DepotTargets::Lazy(&depot_targets)),
            commercial_target: Some(Some([hub[0] + (center[0] - hub[0]) * 0.6, hub[1] + (center[1] - hub[1]) * 0.6])),
            is_wet: &is_wet,
            is_water: Some(&is_water),
            is_open_water: Some(&is_open_water),
            keep_clear: Some(&keep_clear),
            stretch_capacity: Some(&stretch_capacity),
            main_line_service_ids: Some(main_line_service_ids),
            turntable_ext_at: None,
            turntable_ext_m: None,
            tier: None,
            params: None,
        })
    }
}

/// The station's approaches as seen from hub `hub0`: each corridor's bearing out to where its line
/// lies well out from the station (with that point), else its entry angles.
fn station_approaches(b: &SiteBuild<'_>, hub0: Pt) -> (Vec<StationApproach>, Vec<Option<Pt>>) {
    let probe_outer = f64::max(b.base_radius_m * 0.85, 1_100.0);
    let mut approaches: Vec<StationApproach> = Vec::new();
    let mut approach_outer: Vec<Option<Pt>> = Vec::new();
    for corr in &b.rail_corridors {
        let mut from_hub_bearing: Option<(f64, Pt)> = None;
        if corr.pts.len() >= 2 && corr.entry_angles.len() == 1 {
            let first = corr.pts[0];
            let last = corr.pts[corr.pts.len() - 1];
            let outer = if crate::math::len2(first[0] - hub0[0], first[1] - hub0[1])
                >= crate::math::len2(last[0] - hub0[0], last[1] - hub0[1])
            {
                // Walk outward from the station end to `probe_outer`
                corr.pts
                    .iter()
                    .rev()
                    .copied()
                    .find(|p| crate::math::len2(p[0] - hub0[0], p[1] - hub0[1]) >= probe_outer)
                    .unwrap_or(first)
            } else {
                corr.pts
                    .iter()
                    .copied()
                    .find(|p| crate::math::len2(p[0] - hub0[0], p[1] - hub0[1]) >= probe_outer)
                    .unwrap_or(last)
            };
            if crate::math::len2(outer[0] - hub0[0], outer[1] - hub0[1]) > 150.0 {
                from_hub_bearing = Some((f64::atan2(outer[1] - hub0[1], outer[0] - hub0[0]), outer));
            }
        }
        if let Some((bearing_rad, outer)) = from_hub_bearing {
            approaches.push(StationApproach { route_id: corr.route_id, bearing_rad });
            approach_outer.push(Some(outer));
        } else {
            for &a in &corr.entry_angles {
                approaches.push(StationApproach { route_id: corr.route_id, bearing_rad: a });
                approach_outer.push(None);
            }
        }
    }
    (approaches, approach_outer)
}
