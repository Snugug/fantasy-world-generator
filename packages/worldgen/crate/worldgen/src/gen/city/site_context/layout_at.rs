//! Port of packages/generator/src/city/site-context/layout-at.ts.

use super::build_city_site_context_args::SiteBuild;
use super::city_site_context_road_conflict_at_args::RoadConflictAtState;
use crate::core::RouteMedium;
use crate::gen::city::geom_helpers::{dist_point_to_segment_sq, Pt};
use crate::gen::city::station_layout::{
    layout_station, DepotTargets, StationApproach, StationLayout, StationLayoutInput, STATION_BANK_CLEARANCE_M,
};
use fmg_js::math;
use rustc_hash::FxHashMap;
use std::cell::{Cell, OnceCell};
use std::f64::consts::PI;

impl SiteBuild<'_> {
    /// Part of `citySiteContextRoadConflictAt` (first half): the hub and axis of the station, before it
    /// is laid out (`railHubMeters`, `railHubAngleRad`, `railSideNormal`).
    pub(crate) fn city_site_context_road_conflict_at_site_hub(&mut self) {
        let base_r = self.base_radius_m;
        let center = self.q.center;
        let corridor = self.rail_corridors.first();
        let distinct_rail_branches = &self.distinct_rail_branches;
        let is_central_station = self.is_central_station;
        let rail_hub_meters: Pt;
        let rail_hub_angle_rad: f64;
        if self.rail_is_through && (corridor.is_some() || distinct_rail_branches.len() >= 2) {
            // Align through/central station axis with the straightest pair of opposing branches
            let mut tang = corridor.map_or(self.rail_hub_angle_rad, |c| c.tangent_angle_rad);
            if distinct_rail_branches.len() >= 2 {
                let mut max_pair_diff = -1.0;
                let mut best_a = distinct_rail_branches[0];
                let mut best_b = distinct_rail_branches[1];
                for i in 0..distinct_rail_branches.len() {
                    for j in i + 1..distinct_rail_branches.len() {
                        let diff = math::atan2(
                            math::sin(distinct_rail_branches[i] - distinct_rail_branches[j]),
                            math::cos(distinct_rail_branches[i] - distinct_rail_branches[j]),
                        )
                        .abs();
                        if diff > max_pair_diff {
                            max_pair_diff = diff;
                            best_a = distinct_rail_branches[i];
                            best_b = distinct_rail_branches[j];
                        }
                    }
                }
                let cx_diff = math::cos(best_a) - math::cos(best_b);
                let cy_diff = math::sin(best_a) - math::sin(best_b);
                if math::hypot2(cx_diff, cy_diff) > 1e-4 {
                    tang = math::atan2(cy_diff, cx_diff);
                }
            }
            let ux = math::cos(tang);
            let uy = math::sin(tang);
            let nx = -uy;
            let ny = ux;
            let bypass_d = if is_central_station {
                fmg_js::max(fmg_js::min(135.0, base_r * 0.42), fmg_js::min(base_r * 0.34, 680.0))
            } else {
                fmg_js::max(fmg_js::min(120.0, base_r * 0.40), fmg_js::min(base_r * 0.36, 720.0))
            };
            let dry_clear_primary = if is_central_station { 36.0 } else { 24.0 };
            let mut best_cand: Option<Pt> = None;
            let mut best_score = f64::NEG_INFINITY;
            if let Some(rail_node) = self.rail_node {
                // Nearest dry spot to the rail node, across or along the axis, off the town's centre.
                let min_from_center = fmg_js::min(base_r * 0.3, 220.0);
                let mut best_d = f64::INFINITY;
                for across in [0.0, 30.0, -30.0, 60.0, -60.0, 100.0, -100.0, 150.0, -150.0, 220.0, -220.0, 300.0, -300.0, 420.0, -420.0] {
                    for along in [0.0, 60.0, -60.0, 120.0, -120.0] {
                        let px = rail_node[0] + nx * across + ux * along;
                        let py = rail_node[1] + ny * across + uy * along;
                        let dd = math::hypot2(across, along);
                        if dd >= best_d {
                            continue;
                        }
                        if math::hypot2(px - center[0], py - center[1]) < min_from_center {
                            continue;
                        }
                        if !self.q.is_dry(px, py, dry_clear_primary) || !self.is_inside_dry(px, py) {
                            continue;
                        }
                        best_d = dd;
                        best_cand = Some([px, py]);
                    }
                }
            }
            let dry_clears: &[f64] = if best_cand.is_some() {
                &[]
            } else if is_central_station {
                &[dry_clear_primary, 24.0]
            } else {
                &[dry_clear_primary]
            };
            for &dry_clear in dry_clears {
                for mult in [1.0, 0.78, 1.22, 0.56] {
                    for side in [1.0, -1.0] {
                        for along in [0.0, 75.0, -75.0] {
                            let px = center[0] + nx * bypass_d * mult * side + ux * along;
                            let py = center[1] + ny * bypass_d * mult * side + uy * along;
                            if !self.q.is_dry(px, py, dry_clear) || !self.is_inside_dry(px, py) {
                                continue;
                            }
                            // Prefer dry open quarter well-separated from harbor & center
                            let d_harbor = match &self.harbor_waterfront {
                                Some(hw) => math::hypot2(px - hw.anchor_point[0], py - hw.anchor_point[1]),
                                None => 500.0,
                            };
                            let score = fmg_js::min(d_harbor, 900.0) - (mult - 1.0f64).abs() * 400.0 - (along as f64).abs() * 0.4;
                            if score > best_score {
                                best_score = score;
                                best_cand = Some([px, py]);
                            }
                        }
                    }
                    if best_cand.is_some() {
                        break;
                    }
                }
                if best_cand.is_some() {
                    break;
                }
            }
            if best_cand.is_none() {
                for side in [1.0, -1.0] {
                    let px = center[0] + nx * bypass_d * 0.5 * side;
                    let py = center[1] + ny * bypass_d * 0.5 * side;
                    if self.q.is_dry(px, py, 10.0) {
                        best_cand = Some([px, py]);
                        break;
                    }
                }
            }
            rail_hub_meters = best_cand.unwrap_or([
                center[0] + nx * fmg_js::min(140.0, base_r * 0.28),
                center[1] + ny * fmg_js::min(140.0, base_r * 0.28),
            ]);
            rail_hub_angle_rad = tang;
        } else {
            // Terminus station: sit cleanly along the arriving rail quarter (~0.46 R), never piercing to (0, 0)
            let term_d = fmg_js::max(130.0, fmg_js::min(base_r * 0.46, 920.0));
            let mut best_pt: Option<Pt> = None;
            let mut best_score = f64::INFINITY;
            let mut best_ang = self.rail_bearings.first().copied().unwrap_or(self.primary_axis_rad + PI * 0.25);
            // The track's own direction where the station sits (the terminus axis runs along the line).
            let mut best_tangent: Option<f64> = None;
            if let Some(corridor) = corridor.filter(|c| c.pts.len() >= 2) {
                for w in corridor.pts.windows(2) {
                    let a = w[0];
                    let b = w[1];
                    let seg_len = math::hypot2(b[0] - a[0], b[1] - a[1]);
                    let steps = fmg_js::max(1.0, (seg_len / 24.0).ceil());
                    let mut s = 0.0;
                    while s <= steps {
                        let t = s / steps;
                        s += 1.0;
                        let px = a[0] + (b[0] - a[0]) * t;
                        let py = a[1] + (b[1] - a[1]) * t;
                        if !self.q.is_dry(px, py, 18.0) || !self.is_inside_dry(px, py) {
                            continue;
                        }
                        let d_c = math::hypot2(px - center[0], py - center[1]);
                        if d_c < fmg_js::min(85.0, base_r * 0.20) || d_c > base_r * 0.78 {
                            continue;
                        }
                        // Buffers near the rail node where the line ends, else at the usual distance out.
                        let sc = match self.rail_node {
                            Some(rn) => (math::hypot2(px - rn[0], py - rn[1]) - 45.0).abs(),
                            None => (d_c - term_d).abs(),
                        };
                        if sc < best_score {
                            best_score = sc;
                            best_pt = Some([px, py]);
                            best_ang = math::atan2(py - center[1], px - center[0]);
                            best_tangent = Some(math::atan2(b[1] - a[1], b[0] - a[0]));
                        }
                    }
                }
            }
            if best_pt.is_none() {
                let base_a = self.rail_bearings.first().copied().unwrap_or(self.primary_axis_rad + PI * 0.25);
                for d_ang in [0.0, 0.35, -0.35, 0.7, -0.7, 1.2, -1.2] {
                    let a = base_a + d_ang;
                    let px = center[0] + math::cos(a) * term_d;
                    let py = center[1] + math::sin(a) * term_d;
                    if self.q.is_dry(px, py, 16.0) && self.is_inside_dry(px, py) {
                        best_pt = Some([px, py]);
                        best_ang = a;
                        break;
                    }
                }
            }
            rail_hub_meters = best_pt.unwrap_or([
                center[0] + math::cos(best_ang) * fmg_js::min(term_d, base_r * 0.42),
                center[1] + math::sin(best_ang) * fmg_js::min(term_d, base_r * 0.42),
            ]);
            // Axis along the line, pointing from where the line comes in (the a end, the throat) towards
            // the buffer stops.
            let in_bearing = self.rail_bearings.first().copied().unwrap_or(best_ang);
            let mut axis = best_tangent.unwrap_or(in_bearing + PI);
            if math::cos(axis - in_bearing) > 0.0 {
                axis += PI;
            }
            rail_hub_angle_rad = math::atan2(math::sin(axis), math::cos(axis));
        }
        self.rail_hub_meters = Some(rail_hub_meters);
        self.rail_hub_angle_rad = rail_hub_angle_rad;
        // Orient station headhouse side normal toward the city center (flip if water blocks that side)
        let rux = math::cos(rail_hub_angle_rad);
        let ruy = math::sin(rail_hub_angle_rad);
        let mut snx = -ruy;
        let mut sny = rux;
        let to_center_dot = (center[0] - rail_hub_meters[0]) * snx + (center[1] - rail_hub_meters[1]) * sny;
        if to_center_dot < 0.0 {
            snx = -snx;
            sny = -sny;
        }
        let side_probe_dist = if is_central_station { 44.0 } else { 26.0 };
        if self.q.is_in_water(rail_hub_meters[0] + snx * side_probe_dist, rail_hub_meters[1] + sny * side_probe_dist, 0.0) {
            snx = -snx;
            sny = -sny;
        }
        self.rail_side_normal = [snx, sny];
    }
}

impl<'s, 'a> RoadConflictAtState<'s, 'a> {
    /// Part of `citySiteContextRoadConflictAt`: `settlement`, `state`, `baseRadiusM`, `boxNearRiver`,
    /// `fullBoxDryLand`, `isDry` and what goes with them (the second half: what `layoutAt` takes).
    pub(crate) fn city_site_context_road_conflict_at_layout_at(b: &'s SiteBuild<'a>) -> Self {
        let state = b.state;
        let mut approaches: Vec<StationApproach> = Vec::new();
        for corr in &b.rail_corridors {
            for &a in &corr.entry_angles {
                approaches.push(StationApproach { route_id: corr.route_id, bearing_rad: a });
            }
        }
        let mut rail_route_ends: FxHashMap<u32, [u32; 2]> = FxHashMap::default();
        for r in &state.routes {
            if r.medium == RouteMedium::Rail {
                rail_route_ends.insert(r.id, [r.from_settlement_id as u32, r.to_settlement_id as u32]);
            }
        }
        // Keep the station (throats, yard, building, branch) off the town's central plaza.
        let plaza_keep_r = fmg_js::max(16.0, fmg_js::min(84.0, b.base_radius_m * 0.16)) * 1.3 + 20.0;
        // Site the station on dry land (owner 2026-11-25: no station track, platform, yard, branch,
        // building or forecourt in a river, lake or the sea; the line may bridge water on the open line
        // beyond the throats, never inside them) and off the plaza. Moving the hub moves the layout
        // rigidly, so positions are tested by moving the first layout's outline: along the line first
        // (the overworld line is bent onto the axis there), then across it, nearest first. The station is
        // laid out again at the first clear position and checked whole (a new hub can move the yard or
        // the branch); a few such tries, then the original position is kept and the station reported.
        let hub_now = b.rail_hub_meters.unwrap();
        let hub0: Pt = [hub_now[0], hub_now[1]];
        RoadConflictAtState {
            b,
            approaches,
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
        }
    }

    // Water within a margin: rivers by distance (plus the bank clearance), sea and lakes at the point
    // (callers sample densely; the station's whole outline is checked once laid out, below) ...
    #[inline]
    pub(crate) fn is_sea(&self, x: f64, y: f64) -> bool {
        self.b.q.is_in_ocean_or_lake(x, y)
    }

    fn is_water_near(&self, x: f64, y: f64, m: f64) -> bool {
        self.b.q.is_in_river(x, y, m + STATION_BANK_CLEARANCE_M) || self.is_sea(x, y)
    }

    // ... or at four points round it too, for single points standing for an area.
    fn is_water_around(&self, x: f64, y: f64, m: f64) -> bool {
        self.is_water_near(x, y, m) || self.is_sea(x + m, y) || self.is_sea(x - m, y) || self.is_sea(x, y + m) || self.is_sea(x, y - m)
    }

    /// `depotTargetsAtQuays()`: where a dock branch's depot may stand (plan rule 9d): at the quays, on
    /// their side of any water (owner 2026-11-26: a dock branch goes to the quays; a depot across a river
    /// from them would have its goods carted over a bridge). Back from the quays, beside the harbour
    /// building first, then along the rest of the quays; each kept only where it is dry and the straight
    /// line from it to the quays' edge crosses no water (river, sea or lake). Found only when a plan asks
    /// for a dock branch (memoised).
    fn depot_targets_at_quays(&self) -> &Vec<Pt> {
        self.quay_targets.get_or_init(|| {
            let mut depot_targets: Vec<Pt> = Vec::new();
            let Some(hw) = &self.b.harbor_waterfront else { return depot_targets };
            let [ax, ay] = hw.anchor_point;
            let [wnx, wny] = hw.water_normal;
            // The quays' edge: just inland of the harbour anchor.
            let qx = ax - wnx * 12.0;
            let qy = ay - wny * 12.0;
            let on_quay_side = |px: f64, py: f64| -> bool {
                let n = fmg_js::max(1.0, (math::hypot2(px - qx, py - qy) / 10.0).ceil());
                let mut k = 0.0;
                while k < n {
                    let x = px + ((qx - px) * k) / n;
                    let y = py + ((qy - py) * k) / n;
                    if self.b.q.is_in_river(x, y, 0.0) || self.is_sea(x, y) {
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
            // Then along the rest of the quays (the shore the harbour faces): six points spread along it.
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
            if b.q.is_in_water(x, y, m) {
                return true;
            }
            // Keep the yard off the regional roads coming into town.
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
        let keep_clear = |x: f64, y: f64, m: f64| math::hypot2(x - center[0], y - center[1]) < plaza_keep_r + m;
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
            // The commercial side: towards the town centre from the station.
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
