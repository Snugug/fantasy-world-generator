//! Port of packages/generator/src/city/site-context/deflect-local-rail-polyline.ts.

use super::build_city_site_context_args::SiteBuild;
use super::push_gate_entry::avg_angle;
use crate::core::InstitutionKind;
use crate::gen::city::geom_helpers::{dist_point_to_segment_sq, Pt};
use crate::gen::city::station_layout::on_station_footprint;
use fmg_js::math;
use std::f64::consts::PI;

/// `stationThroat`: the line bent about the rail node onto the hub and swung onto the station axis.
struct StationThroat {
    cx: f64,
    cy: f64,
    sx: f64,
    sy: f64,
    bell_r: f64,
    hx: f64,
    hy: f64,
    ux: f64,
    uy: f64,
    la: f64,
    lb: f64,
    lead: f64,
    bend: f64,
    reach: f64,
}

impl StationThroat {
    fn throat_side(&self, dx: f64, dy: f64) -> f64 {
        if self.la > 0.0 && self.lb > 0.0 {
            return if dx * self.ux + dy * self.uy >= 0.0 { 1.0 } else { -1.0 };
        }
        if self.la > 0.0 {
            1.0
        } else {
            -1.0
        }
    }

    fn onto_axis(&self, x: f64, y: f64) -> Pt {
        let dx = x - self.hx;
        let dy = y - self.hy;
        let r = math::hypot2(dx, dy);
        if r >= self.reach || r == 0.0 {
            return [x, y];
        }
        let side = self.throat_side(dx, dy);
        let ex = self.ux * side;
        let ey = self.uy * side;
        let inner = (if side > 0.0 { self.la } else { self.lb }) + self.lead;
        if r <= inner {
            return [self.hx + ex * r, self.hy + ey * r];
        }
        if r >= inner + self.bend {
            return [x, y];
        }
        let g = 0.5 * (1.0 + math::cos((PI * (r - inner)) / self.bend));
        let phi = math::atan2(ex * dy - ey * dx, ex * dx + ey * dy) * (1.0 - g);
        let c = math::cos(phi);
        let sn = math::sin(phi);
        [self.hx + r * (c * ex - sn * ey), self.hy + r * (c * ey + sn * ex)]
    }

    fn inside_throat(&self, p: Pt) -> bool {
        let dx = p[0] - self.hx;
        let dy = p[1] - self.hy;
        let len = if self.throat_side(dx, dy) > 0.0 { self.la } else { self.lb };
        dx * dx + dy * dy < len * len
    }

    fn deflect_through_throat(&self, raw_pts: &[Pt], base_radius_m: f64) -> Vec<Vec<Pt>> {
        // Finely only where the city is (as the old bend did); far segments keep their ends.
        let step = 24.0;
        let keep = base_radius_m * 1.25;
        let mut sub: Vec<Pt> = vec![[raw_pts[0][0], raw_pts[0][1]]];
        for w in raw_pts.windows(2) {
            let a = w[0];
            let b = w[1];
            if fmg_js::max(a[0], b[0]) < -keep
                || fmg_js::min(a[0], b[0]) > keep
                || fmg_js::max(a[1], b[1]) < -keep
                || fmg_js::min(a[1], b[1]) > keep
            {
                sub.push([b[0], b[1]]);
                continue;
            }
            let len = math::hypot2(b[0] - a[0], b[1] - a[1]);
            let n = fmg_js::max(1.0, fmg_js::min(48.0, (len / step).ceil()));
            let mut k = 1.0;
            while k <= n {
                sub.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
                k += 1.0;
            }
        }
        let mut out: Vec<Vec<Pt>> = Vec::new();
        let mut cur: Vec<Pt> = Vec::new();
        for p in sub {
            let r = math::hypot2(p[0] - self.cx, p[1] - self.cy);
            let mut x = p[0];
            let mut y = p[1];
            if r < self.bell_r {
                let w = 0.5 * (1.0 + math::cos((PI * r) / self.bell_r));
                x += w * self.sx;
                y += w * self.sy;
            }
            let q = self.onto_axis(x, y);
            if self.inside_throat(q) {
                if cur.len() >= 2 {
                    out.push(std::mem::take(&mut cur));
                } else {
                    cur.clear();
                }
            } else {
                cur.push(q);
            }
        }
        if cur.len() >= 2 {
            out.push(cur);
        }
        out
    }
}

impl SiteBuild<'_> {
    /// `deflectLocalRailPolyline(rawPts)`.
    fn deflect_local_rail_polyline(&self, raw_pts: &[Pt]) -> Vec<Pt> {
        if raw_pts.len() < 2 {
            return raw_pts.to_vec();
        }
        let mut min_d2 = f64::INFINITY;
        for w in raw_pts.windows(2) {
            let d2 = dist_point_to_segment_sq(0.0, 0.0, w[0][0], w[0][1], w[1][0], w[1][1]);
            if d2 < min_d2 {
                min_d2 = d2;
            }
        }
        let rail_deflect_radius_m = self.rail_deflect_radius_m;
        let visit_thresh = if self.rail_hub_meters.is_some() && rail_deflect_radius_m > 0.0 {
            fmg_js::min(260.0, rail_deflect_radius_m * 0.28)
        } else {
            0.0
        };
        let should_deflect = self.rail_hub_meters.is_some() && rail_deflect_radius_m > 0.0 && min_d2 <= visit_thresh * visit_thresh;

        let max_step = if should_deflect { fmg_js::max(24.0, fmg_js::min(38.0, rail_deflect_radius_m / 24.0)) } else { 42.0 };
        let city_keep_bound = self.base_radius_m * 1.25;
        let mut sub: Vec<Pt> = vec![[raw_pts[0][0], raw_pts[0][1]]];
        for w in raw_pts.windows(2) {
            let a = w[0];
            let b = w[1];
            let s_min_x = if a[0] < b[0] { a[0] } else { b[0] };
            let s_max_x = if a[0] > b[0] { a[0] } else { b[0] };
            let s_min_y = if a[1] < b[1] { a[1] } else { b[1] };
            let s_max_y = if a[1] > b[1] { a[1] } else { b[1] };
            if s_max_x < -city_keep_bound || s_min_x > city_keep_bound || s_max_y < -city_keep_bound || s_min_y > city_keep_bound {
                sub.push([b[0], b[1]]);
                continue;
            }
            let len = math::hypot2(b[0] - a[0], b[1] - a[1]);
            let steps = fmg_js::max(1.0, fmg_js::min(36.0, (len / max_step).ceil()));
            let mut s = 1.0;
            while s <= steps {
                let t = s / steps;
                sub.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
                s += 1.0;
            }
        }
        if should_deflect {
            if let Some([hx, hy]) = self.rail_hub_meters {
                let deflect_r = rail_deflect_radius_m;
                for p in sub.iter_mut() {
                    let r = math::hypot2(p[0], p[1]);
                    if r < deflect_r {
                        let w = 0.5 * (1.0 + math::cos((PI * r) / deflect_r));
                        p[0] += w * hx;
                        p[1] += w * hy;
                    }
                }
            }
        }
        sub
    }

    /// `isClearOfMajorCorridors(px, py, roadClearM)`.
    fn is_clear_of_major_corridors(&self, px: f64, py: f64, road_clear_m: f64) -> bool {
        let center = self.q.center;
        let road_clear_sq = road_clear_m * road_clear_m;
        for g in &self.road_gate_entries {
            let ux = math::cos(g.angle_rad);
            let uy = math::sin(g.angle_rad);
            let inner_r = fmg_js::max(60.0, fmg_js::min(self.base_radius_m * 0.23, 260.0));
            let ax = center[0] + ux * inner_r;
            let ay = center[1] + uy * inner_r;
            if dist_point_to_segment_sq(px, py, ax, ay, g.pos[0], g.pos[1]) < road_clear_sq {
                return false;
            }
        }
        let rail_clear_sq = (road_clear_m + 10.0) * (road_clear_m + 10.0);
        for pts in &self.deflected_rail_corridors {
            for w in pts.windows(2) {
                let a = w[0];
                let b = w[1];
                if dist_point_to_segment_sq(px, py, a[0], a[1], b[0], b[1]) < rail_clear_sq {
                    return false;
                }
            }
        }
        true
    }

    /// `pickDistinctDryHub(preferredAngle, radiiFrac, maxRadiusM, minClearanceM, marginM)`.
    pub(crate) fn pick_distinct_dry_hub(
        &self,
        preferred_angle: f64,
        radii_frac: &[f64],
        max_radius_m: f64,
        min_clearance_m: f64,
        margin_m: f64,
    ) -> Pt {
        let center = self.q.center;
        let base_r = self.base_radius_m;
        let angle_offsets = [
            0.0, 0.28, -0.28, 0.56, -0.56, 0.88, -0.88, 1.25, -1.25, 1.65, -1.65, 2.1, -2.1, 2.6, -2.6, PI,
        ];
        // Primary pass: strictly off-road (outside the 68m arcane sigil + road width), clear of rail corridors,
        // clear of concentric ring radii, clear of rivers, and well-separated from other hubs
        for &frac in radii_frac {
            let dist = fmg_js::max(95.0, fmg_js::min(base_r * frac, max_radius_m));
            for off in angle_offsets {
                let a = preferred_angle + off;
                let px = center[0] + math::cos(a) * dist;
                let py = center[1] + math::sin(a) * dist;
                if !self.q.is_dry(px, py, margin_m) || !self.is_inside_dry(px, py) {
                    continue;
                }
                if self.used_hub_positions.iter().any(|u| math::hypot2(u[0] - px, u[1] - py) < min_clearance_m) {
                    continue;
                }
                if !self.is_clear_of_major_corridors(px, py, 88.0) {
                    continue;
                }
                if on_station_footprint(self.station_layout.as_ref(), px, py, 60.0, false) {
                    continue;
                }
                return [px, py];
            }
        }
        // Secondary pass: relax road-corridor clearance slightly while keeping dry land & hub separation
        for &frac in radii_frac {
            let dist = fmg_js::max(95.0, fmg_js::min(base_r * frac, max_radius_m));
            for off in angle_offsets {
                let a = preferred_angle + off;
                let px = center[0] + math::cos(a) * dist;
                let py = center[1] + math::sin(a) * dist;
                if !self.q.is_dry(px, py, fmg_js::max(14.0, margin_m * 0.65)) || !self.is_inside_dry(px, py) {
                    continue;
                }
                if self.used_hub_positions.iter().any(|u| math::hypot2(u[0] - px, u[1] - py) < min_clearance_m * 0.8) {
                    continue;
                }
                return [px, py];
            }
        }
        // Relaxed separation pass
        for &frac in radii_frac {
            let dist = fmg_js::max(80.0, fmg_js::min(base_r * frac, max_radius_m));
            for off in angle_offsets {
                let a = preferred_angle + off;
                let px = center[0] + math::cos(a) * dist;
                let py = center[1] + math::sin(a) * dist;
                if !self.q.is_dry(px, py, 10.0) || !self.is_inside_dry(px, py) {
                    continue;
                }
                return [px, py];
            }
        }
        let fallback_r = fmg_js::min(base_r * 0.35, max_radius_m);
        [center[0] + math::cos(preferred_angle) * fallback_r, center[1] + math::sin(preferred_angle) * fallback_r]
    }

    /// Part of `buildCitySiteContext`: `deflectedRailCorridors`, `deflectLocalRailPolyline`, `throatEnds`, `stationThroat`, `throatSide`, `ontoAxis` and what goes with them.
    pub(crate) fn city_site_context_deflect_local_rail_polyline(&mut self) {
        let settlement = self.settlement;
        // Compute deflected rail track centerlines in local city meters matching `city-tile.ts` bit-for-bit
        // so eminent-domain building/landmark clearance, wall viaduct openings, and trackside vegetation
        // align directly with the rendered railway curves.
        //
        // Where the station has a throat the drawn line (tiles/src/city-tile.ts) is bent about the rail node
        // onto the hub, then swung onto the station axis out to each throat end (and a 60 m lead), curving
        // back to its own heading over max(320 m, 1.5 × the longer throat end), and left out between the
        // throat ends where the station's own tracks are drawn. Mirrored here so clearances follow it.
        let station_throat: Option<StationThroat> = match (&self.station_layout, self.rail_node, self.rail_hub_meters) {
            (Some(lay), Some(rail_node), Some(rail_hub))
                if self.rail_deflect_radius_m > 0.0 && (lay.throat_ends_m.a > 0.0 || lay.throat_ends_m.b > 0.0) =>
            {
                let throat_ends = lay.throat_ends_m;
                let sx = rail_hub[0] - rail_node[0];
                let sy = rail_hub[1] - rail_node[1];
                let axis_to_a = lay.axis_rad + PI;
                let lead = 60.0;
                let bend = fmg_js::max(320.0, 1.5 * fmg_js::max(throat_ends.a, throat_ends.b));
                Some(StationThroat {
                    cx: rail_node[0],
                    cy: rail_node[1],
                    sx,
                    sy,
                    bell_r: fmg_js::max(self.rail_deflect_radius_m, 2.5 * math::hypot2(sx, sy)),
                    hx: rail_hub[0],
                    hy: rail_hub[1],
                    ux: math::cos(axis_to_a),
                    uy: math::sin(axis_to_a),
                    la: throat_ends.a,
                    lb: throat_ends.b,
                    lead,
                    bend,
                    reach: fmg_js::max(throat_ends.a, throat_ends.b) + lead + bend,
                })
            }
            _ => None,
        };
        let mut deflected_rail_corridors: Vec<Vec<Pt>> = Vec::new();
        for corr in &self.rail_corridors {
            if corr.pts.len() < 2 {
                continue;
            }
            if let Some(st) = &station_throat {
                deflected_rail_corridors.extend(st.deflect_through_throat(&corr.pts, self.base_radius_m));
            } else {
                deflected_rail_corridors.push(self.deflect_local_rail_polyline(&corr.pts));
            }
        }
        self.deflected_rail_corridors = deflected_rail_corridors;
        self.skyport_hub_meters = None;
        self.skyport_deflect_radius_m = 0.0;
        let has_airship_hub =
            !self.airship_bearings.is_empty() || settlement.institutions.iter().any(|inst| inst.kind == InstitutionKind::Skyport);
        if has_airship_hub {
            let pref = avg_angle(&self.airship_bearings, self.uphill_angle_rad);
            let hub = self.pick_distinct_dry_hub(
                pref,
                &[0.50, 0.34, 0.65, 0.48],
                1_080.0,
                fmg_js::max(160.0, fmg_js::min(520.0, self.base_radius_m * 0.26)),
                34.0,
            );
            self.skyport_hub_meters = Some(hub);
            self.skyport_deflect_radius_m =
                fmg_js::min(9_200.0, fmg_js::max(self.base_radius_m * 1.25, math::hypot2(hub[0], hub[1]) * 2.45));
            self.used_hub_positions.push(hub);
        }
    }
}
