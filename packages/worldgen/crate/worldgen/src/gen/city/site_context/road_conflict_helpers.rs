//! Wet-footprint and bounding-box helpers extracted from `road_conflict_at_2.rs`.

use super::city_site_context_road_conflict_at_args::RoadConflictAtState;
use crate::gen::city::station_layout::{
    on_station_footprint, FootprintSeg, StationLayout, STATION_BANK_CLEARANCE_M,
};
use super::rail_approach_helpers::ACCEPTABLE_RADIUS_M;
use super::rail_approach_solver::THROAT_LEAD_M;
use crate::gen::city::geom_helpers::Pt;
use crate::gen::city::station_layout::StationEnd;
use std::borrow::Cow;

pub(crate) fn box_of(pts: &[f64]) -> [f64; 4] {
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    let mut i = 0;
    while i < pts.len() {
        let x = pts[i];
        let y = pts[i + 1];
        if x < min_x { min_x = x; }
        if y < min_y { min_y = y; }
        if x > max_x { max_x = x; }
        if y > max_y { max_y = y; }
        i += 2;
    }
    [min_x, min_y, max_x, max_y]
}

impl RoadConflictAtState<'_, '_> {
    /// Unified station water check routed through `SiteQueries::is_in_river`.
    pub(crate) fn wet_at(&self, ox: f64, oy: f64, pts: &[f64], bx: [f64; 4]) -> bool {
        let n = pts.len() >> 1;
        if n == 0 {
            return false;
        }
        let q = &self.b.q;
        let [min_x, min_y, max_x, max_y] = bx;
        let river_near = q.box_near_river(min_x + ox, min_y + oy, max_x + ox, max_y + oy, STATION_BANK_CLEARANCE_M);
        if q.full_box_dry_land && !river_near {
            return false;
        }
        let last_wet = self.last_wet.get();
        let k0 = if last_wet < n { last_wet } else { 0 };
        for k in 0..n {
            let i = (k0 + k) % n;
            let x = pts[i * 2] + ox;
            let y = pts[i * 2 + 1] + oy;
            if (river_near && q.is_in_river(x, y, STATION_BANK_CLEARANCE_M))
                || self.is_sea(x, y)
                || !q.is_on_allowed_bank(x, y)
            {
                self.last_wet.set(i);
                return true;
            }
        }
        false
    }

    pub(crate) fn plaza_hit(&self, lay: &StationLayout, ox: f64, oy: f64) -> bool {
        let center = self.b.q.center;
        on_station_footprint(Some(lay), center[0] - ox, center[1] - oy, self.plaza_keep_r, false)
    }

    pub(crate) fn not_bridged<'l>(&self, lay: &'l StationLayout) -> Cow<'l, [FootprintSeg]> {
        if lay.bridge_segs.is_empty() {
            return Cow::Borrowed(&lay.footprint_segs);
        }
        Cow::Owned(lay.footprint_segs.iter().filter(|sg| !lay.bridge_segs.contains(sg)).copied().collect())
    }

    /// Verifies that every active throat end plus its straight approach lead (`0..=55 m`) sits
    /// strictly on dry allowed land (so stations are never wedged against riverbanks or shores).
    pub(crate) fn throat_leads_dry(&self, lay: &StationLayout) -> bool {
        let q = &self.b.q;
        let [hx, hy] = lay.hub;
        // `lay.u` points a -> b, so end `a` lies along `-lay.u` and end `b` lies along `+lay.u`.
        for (dir, len) in [([-lay.u[0], -lay.u[1]], lay.throat_ends_m.a), (lay.u, lay.throat_ends_m.b)] {
            if len <= 0.0 {
                continue;
            }
            for &extra in &[0.0_f64, 18.0, 38.0, 58.0] {
                let r = len + extra;
                let px = hx + dir[0] * r;
                let py = hy + dir[1] * r;
                if self.is_sea(px, py) || q.is_in_river(px, py, 2.0) || !q.is_on_allowed_bank(px, py) {
                    return false;
                }
            }
        }
        true
    }

    /// Whether every approach can turn off the axis on to its own way out at the tightest radius an
    /// approach curve may have without running into the sea or a lake. A wider curve runs further
    /// out along the axis before it turns, so where the tightest one is blocked, every one is.
    pub(crate) fn approaches_turn_clear(&self, lay: &StationLayout) -> bool {
        self.approaches.iter().zip(&self.approach_outer).all(|(ap, outer)| {
            let end = lay.route_ends.get_num(ap.route_id as f64).copied().unwrap_or(StationEnd::A);
            let (ex, len) = match end {
                StationEnd::A => ([-lay.u[0], -lay.u[1]], lay.throat_ends_m.a),
                StationEnd::B => (lay.u, lay.throat_ends_m.b),
            };
            if len <= 0.0 {
                return true;
            }
            let lead = [lay.hub[0] + ex[0] * (len + THROAT_LEAD_M), lay.hub[1] + ex[1] * (len + THROAT_LEAD_M)];
            let way: Pt = outer.map_or([f64::cos(ap.bearing_rad), f64::sin(ap.bearing_rad)], |o| [o[0] - lead[0], o[1] - lead[1]]);
            self.turn_clear(lead, ex, way)
        })
    }

    /// Whether the arc of the tightest approach radius from `lead` (heading `ex`) round to heading
    /// along `way` stays off the sea and lakes.
    fn turn_clear(&self, lead: Pt, ex: Pt, way: Pt) -> bool {
        let turn = f64::atan2(ex[0] * way[1] - ex[1] * way[0], ex[0] * way[0] + ex[1] * way[1]);
        let r = ACCEPTABLE_RADIUS_M;
        let n = if turn >= 0.0 { [-ex[1], ex[0]] } else { [ex[1], -ex[0]] };
        let steps = ((turn.abs() * r) / 14.0).ceil() as usize;
        (1..=steps).all(|k| {
            let phi = turn.abs() * k as f64 / steps as f64;
            let (c, s) = (r * (1.0 - f64::cos(phi)), r * f64::sin(phi));
            !self.is_sea(lead[0] + n[0] * c + ex[0] * s, lead[1] + n[1] * c + ex[1] * s)
        })
    }
}
