//! Siting the rail station clear of roads, water, and the central plaza, plus fallback layout
//! finalization when no fully clear site exists within reach.

use super::rail_approach_reach::approaches_reachable;
use super::rail_approach_solver::{rail_deflect_radius, ApproachSite};
pub(crate) use super::road_conflict_helpers::box_of;
use super::road_conflict_search::SiteSearch;
use super::site_build::SiteBuild;
use super::site_hub::max_hub_from_center;
use super::station_layout_eval::{SitingRoadSeg, StationSitingState};
use crate::core::LandRouteSurface;
use crate::gen::city::geom_helpers::Pt;
use crate::gen::city::station_layout::{
    footprint_outline_samples, on_station_footprint, on_station_street_block, segment_near_station, FootprintSeg,
    StationLayout,
};
use std::f64::consts::PI;

/// The site the search keeps (`stationLayout.now`): the first layout itself, or one laid out elsewhere.
pub(crate) enum FoundSite {
    First,
    At(Box<StationLayout>),
}

impl StationSitingState<'_, '_> {
    /// `wetAt(0, 0, footprintOutlineSamples(segs, 8))`.
    pub(crate) fn wet_footprint(&self, segs: &[FootprintSeg]) -> bool {
        let pts = footprint_outline_samples(segs, 8.0);
        let bx = box_of(&pts);
        self.wet_at(0.0, 0.0, &pts, bx)
    }

    /// The whole footprint plus both throat lead-ins on dry land and off the plaza.
    pub(crate) fn fully_clear(&self, lay: &StationLayout) -> bool {
        if lay.building.is_none() || self.plaza_hit(lay, 0.0, 0.0) {
            return false;
        }
        !self.wet_footprint(&self.not_bridged(lay))
            && self.throat_leads_dry(lay)
            && self.approaches_turn_clear(lay)
            && (!self.need_reachable_approaches || self.approaches_reachable(lay))
    }

    /// Whether every line into a station laid out as `lay` has a way round on to it clear of what
    /// its approach must keep off (`approaches_reachable`).
    fn approaches_reachable(&self, lay: &StationLayout) -> bool {
        let site = ApproachSite { lay, hub: lay.hub, deflect_r: rail_deflect_radius(self.b.base_radius_m, lay.hub) };
        approaches_reachable(self.b, site)
    }

    /// The station sited clear of roads and water from its first layout. If some line into it has
    /// no way round on to it there, the nearest site where every line has, if any.
    pub(crate) fn site_station(&mut self, first: StationLayout) -> StationLayout {
        let found = self.search_clear_station_site(&first);
        let lay = self.layout_for_found_site(first.clone(), found);
        if self.approaches_reachable(&lay) {
            return lay;
        }
        self.need_reachable_approaches = true;
        match self.search_clear_station_site(&first) {
            Some(found) => self.layout_for_found_site(first, Some(found)),
            None => lay,
        }
    }

    /// `roadConflictAt(lay, ox, oy, includeTrails)`: a siting road, shifted by `-(ox, oy)`, runs
    /// onto the station's street block or turntable, along it at a shallow angle, ends on it, or
    /// crosses it over a longer span than a road may.
    pub(super) fn road_conflict_at(&self, lay: &StationLayout, ox: f64, oy: f64, include_trails: bool) -> bool {
        for seg in &self.siting_road_segs {
            if seg.is_trail && !include_trails {
                continue;
            }
            let pad = seg.pad;
            let a = [seg.a[0] - ox, seg.a[1] - oy];
            let b = [seg.b[0] - ox, seg.b[1] - oy];
            let d = [b[0] - a[0], b[1] - a[1]];
            if !segment_near_station(lay, a[0], a[1], b[0], b[1], pad) {
                continue;
            }
            if crate::math::len2(d[0], d[1]) < 1e-6 {
                if on_station_footprint(Some(lay), a[0], a[1], pad, true) {
                    return true;
                }
                continue;
            }
            // Clip [0, 1] to padded station bbox so long corridors only sample near the station
            let Some(t) = clip_to_box(lay.bbox, pad, a, d) else { continue };
            if road_run_conflicts(lay, pad, a, d, t) {
                return true;
            }
        }
        false
    }

    /// Finalizes the station layout for the chosen site (or falls back to the nearest off-plaza
    /// offset when no clear site was found), setting `on_dry_land`.
    pub(crate) fn layout_for_found_site(&self, first: StationLayout, found: Option<FoundSite>) -> StationLayout {
        match found {
            Some(site) => {
                let mut lay = match site {
                    FoundSite::First => first,
                    FoundSite::At(lay) => *lay,
                };
                lay.on_dry_land = Some(true);
                lay
            }
            None => {
                // Nothing clear within reach: keep the first layout, moved off the plaza if it can be.
                let mut lay: Option<StationLayout> = None;
                for &[along, across_m, _] in &self.offsets {
                    let ox = self.rux2 * along - self.ruy2 * across_m;
                    let oy = self.ruy2 * along + self.rux2 * across_m;
                    if self.plaza_hit(&first, ox, oy) {
                        continue;
                    }
                    if along != 0.0 || across_m != 0.0 {
                        lay = Some(self.layout_at([self.hub0[0] + ox, self.hub0[1] + oy], false));
                    }
                    break;
                }
                let mut lay = lay.unwrap_or(first);
                lay.on_dry_land = Some(!self.wet_footprint(&self.not_bridged(&lay)));
                lay
            }
        }
    }

    /// Prepares the station's core footprint outline, road-clearance segments, and candidate slide
    /// offsets, then runs the tiered site search.
    pub(crate) fn search_clear_station_site(&mut self, first: &StationLayout) -> Option<FoundSite> {
        let b = self.b;
        let center = b.q.center;
        // The station proper as the first site lays it, less its exchange sidings and engine turntable,
        // and without an end moved out for them (each site lays its own where it has room, so they are
        // tested at each site, below). (The TS filters by segment identity; exchange segments are
        // compared by value.)
        let first_plain = self.layout_at(self.hub0, true);
        let first_core: Vec<FootprintSeg> =
            first_plain.core_segs.iter().filter(|sg| !first_plain.exchange_segs.contains(sg)).copied().collect();
        self.outline = footprint_outline_samples(&first_core, 8.0);
        self.outline_box = box_of(&self.outline);
        self.last_wet.set(0);
        self.siting_road_segs = siting_road_segs(b);
        self.rux2 = f64::cos(b.rail_hub_angle_rad);
        self.ruy2 = f64::sin(b.rail_hub_angle_rad);
        self.offsets = site_offsets();
        // Sliding the station clear of roads takes it no further from the centre than siting may put
        // a hub, or than its first site already stands. A first site that is not clear may go a
        // little further out.
        let base_core_r = max_hub_from_center(b.base_radius_m, b.rail_is_through)
            .max(crate::math::len2(self.hub0[0] - center[0], self.hub0[1] - center[1]));
        let max_hub_core_r = if self.fully_clear(first) {
            base_core_r
        } else {
            base_core_r.max(f64::min(b.base_radius_m * 0.74, 880.0))
        };
        SiteSearch::new(self, first, max_hub_core_r).run()
    }
}

/// The city's roads a station keeps clear of: radial spokes from the centre to each gate, the
/// harbour avenue, and incoming routes near the city, each padded to its carriageway plus a
/// clearance.
fn siting_road_segs(b: &SiteBuild<'_>) -> Vec<SitingRoadSeg> {
    let center = b.q.center;
    let mut segs: Vec<SitingRoadSeg> = Vec::new();
    // Add a 10 m frontage/curvature clearance beyond the carriageway half-width so stations never
    // graze slightly curved city radials (e.g. adaptive Greco-Roman or organic avenues).
    let road_clear_margin_m = 10.0;
    for g in &b.road_gate_entries {
        segs.push(SitingRoadSeg {
            a: center,
            b: g.pos,
            pad: f64::max(g.width_m, 9.0) * 0.5 + 1.5 + road_clear_margin_m,
            is_trail: g.surface == LandRouteSurface::Trail,
        });
    }
    if let Some(hw) = &b.harbor_waterfront {
        segs.push(SitingRoadSeg { a: center, b: hw.anchor_point, pad: 6.5 + road_clear_margin_m, is_trail: false });
    }
    let outer_road_max_r = f64::max(b.base_radius_m * 1.45, 1600.0);
    for road in &b.incoming_roads {
        let pad = road.width_m * 0.5 + 1.5 + road_clear_margin_m;
        let is_trail = road.surface == LandRouteSurface::Trail;
        for w in road.pts.windows(2) {
            if f64::min(crate::math::len2(w[0][0], w[0][1]), crate::math::len2(w[1][0], w[1][1])) > outer_road_max_r {
                continue;
            }
            segs.push(SitingRoadSeg { a: w[0], b: w[1], pad, is_trail });
        }
    }
    segs
}

/// The offsets `[along, across, weighted length]` a station may slide to from its first site,
/// nearest first.
fn site_offsets() -> Vec<[f64; 3]> {
    let mut offsets: Vec<[f64; 3]> = Vec::new();
    for along in [
        0.0, 30.0, -30.0, 60.0, -60.0, 100.0, -100.0, 150.0, -150.0, 220.0, -220.0, 300.0, -300.0, 400.0, -400.0, 520.0, -520.0,
        680.0, -680.0, 850.0, -850.0,
    ] {
        for across_m in [0.0, 20.0, -20.0, 45.0, -45.0, 80.0, -80.0, 130.0, -130.0, 200.0, -200.0, 290.0, -290.0] {
            // Strongly prefer sliding along the arriving track over bending sideways across it
            offsets.push([along, across_m, crate::math::len2(along, across_m * 2.2)]);
        }
    }
    offsets.sort_by(|&p, &q| p[2].total_cmp(&q[2]));
    offsets
}

/// The part `[t0, t1]` of the segment `a + t·d` (`t` in `[0, 1]`) inside the box `bb` grown by `pad`.
fn clip_to_box(bb: [f64; 4], pad: f64, a: Pt, d: Pt) -> Option<(f64, f64)> {
    let (mut t0, mut t1) = (0.0f64, 1.0f64);
    let [x_min, y_min, x_max, y_max] = [bb[0] - pad, bb[1] - pad, bb[2] + pad, bb[3] + pad];
    for [p, q] in [[-d[0], a[0] - x_min], [d[0], x_max - a[0]], [-d[1], a[1] - y_min], [d[1], y_max - a[1]]] {
        if p.abs() < 1e-12 {
            if q < 0.0 {
                return None;
            }
        } else if p < 0.0 {
            t0 = t0.max(q / p);
        } else {
            t1 = t1.min(q / p);
        }
    }
    (t0 <= t1).then_some((t0, t1))
}

/// Walking the road `a + t·d` over `[t0, t1]` every 5 m or so: it runs onto the street block or
/// turntable, or onto the footprint at a shallow angle, at its own end, or for longer than a road
/// may cross a station.
fn road_run_conflicts(lay: &StationLayout, pad: f64, a: Pt, d: Pt, (t0, t1): (f64, f64)) -> bool {
    // 30°, matching street-networks.ts
    let cos_min_road_crossing = f64::cos(PI / 6.0);
    // margin under street-networks.ts maxStationCrossingM (65 m)
    let max_road_span_m = 58.0;
    let tt = lay.turntable.as_ref();
    let tt_r = tt.map_or(0.0, |t| t.diameter_m * 0.5);
    let len = crate::math::len2(d[0], d[1]);
    let is_shallow = ((d[0] * lay.u[0] + d[1] * lay.u[1]) / len).abs() > cos_min_road_crossing;
    let sub_len = (t1 - t0) * len;
    let steps = f64::max(1.0, (sub_len / 5.0).ceil());
    let step_m = sub_len / steps;
    let mut in_footprint_m = 0.0;
    let mut k = 0.0;
    while k <= steps {
        let t = t0 + ((t1 - t0) * k) / steps;
        k += 1.0;
        let (x, y) = (a[0] + d[0] * t, a[1] + d[1] * t);
        if on_station_street_block(lay, x, y, pad) || tt.is_some_and(|tt| crate::math::len2(x - tt.center[0], y - tt.center[1]) < tt_r + pad) {
            return true;
        }
        if !on_station_footprint(Some(lay), x, y, pad, true) {
            in_footprint_m = 0.0;
            continue;
        }
        if is_shallow || t <= 1e-4 || t >= 1.0 - 1e-4 {
            return true;
        }
        in_footprint_m += step_m;
        if in_footprint_m > max_road_span_m {
            return true;
        }
    }
    false
}
