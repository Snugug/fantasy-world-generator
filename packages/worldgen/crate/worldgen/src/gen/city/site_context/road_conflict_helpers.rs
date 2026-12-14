//! Wet-footprint and bounding-box helpers extracted from `road_conflict_at_2.rs`.

use super::city_site_context_road_conflict_at_args::RoadConflictAtState;
use crate::gen::city::station_layout::{
    on_station_footprint, FootprintSeg, StationLayout, STATION_BANK_CLEARANCE_M,
};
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
}
