//! Port of packages/generator/src/city/site-context/road-conflict-at-2.ts.

use super::city_site_context_road_conflict_at_args::RoadConflictAtState;
use super::road_conflict_at::SitingRoadSeg;
pub(crate) use super::road_conflict_helpers::box_of;
use super::site_hub::max_hub_from_center;
use crate::core::LandRouteSurface;
use crate::gen::city::station_layout::{
    footprint_outline_samples, on_station_footprint, on_station_street_block, segment_near_station, FootprintSeg,
    StationLayout,
};
use std::f64::consts::PI;

/// The site the search keeps (`stationLayout.now`): the first layout itself, or one laid out elsewhere.
pub(crate) enum FoundSite {
    First,
    At(StationLayout),
}

/// A candidate of the search: the first layout, or `laid[i]`.
#[derive(Clone, Copy, PartialEq)]
enum Site {
    First,
    At(usize),
}

impl RoadConflictAtState<'_, '_> {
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
        !self.wet_footprint(&self.not_bridged(lay)) && self.throat_leads_dry(lay) && self.approaches_turn_clear(lay)
    }

    /// `roadConflictAt(lay, ox, oy, includeTrails)`.
    fn road_conflict_at(&self, lay: &StationLayout, ox: f64, oy: f64, include_trails: bool) -> bool {
        let cos_min_road_crossing = f64::cos(PI / 6.0);
        // 30°, matching street-networks.ts
        let max_road_span_m = 58.0;
        // margin under street-networks.ts maxStationCrossingM (65 m)
        let bb = lay.bbox;
        let tt = lay.turntable.as_ref();
        let tt_r = tt.map_or(0.0, |t| t.diameter_m * 0.5);
        for seg in &self.siting_road_segs {
            if seg.is_trail && !include_trails {
                continue;
            }
            let pad = seg.pad;
            let ax = seg.a[0] - ox;
            let ay = seg.a[1] - oy;
            let bx = seg.b[0] - ox;
            let by = seg.b[1] - oy;
            if !segment_near_station(lay, ax, ay, bx, by, pad) {
                continue;
            }
            let dx = bx - ax;
            let dy = by - ay;
            let len = crate::math::len2(dx, dy);
            if len < 1e-6 {
                if on_station_footprint(Some(lay), ax, ay, pad, true) {
                    return true;
                }
                continue;
            }
            // Clip [0, 1] to padded station bbox so long corridors only sample near the station
            let mut t0 = 0.0;
            let mut t1 = 1.0;
            let mut ok = true;
            let x_min = bb[0] - pad;
            let x_max = bb[2] + pad;
            let y_min = bb[1] - pad;
            let y_max = bb[3] + pad;
            for [p, q] in [[-dx, ax - x_min], [dx, x_max - ax], [-dy, ay - y_min], [dy, y_max - ay]] {
                if p.abs() < 1e-12 {
                    if q < 0.0 {
                        ok = false;
                        break;
                    }
                } else {
                    let r = q / p;
                    if p < 0.0 {
                        t0 = f64::max(t0, r);
                    } else {
                        t1 = f64::min(t1, r);
                    }
                }
            }
            if !ok || t0 > t1 {
                continue;
            }
            let cos_ang = ((dx * lay.u[0] + dy * lay.u[1]) / len).abs();
            let is_shallow = cos_ang > cos_min_road_crossing;
            let sub_len = (t1 - t0) * len;
            let steps = f64::max(1.0, (sub_len / 5.0).ceil());
            let step_m = sub_len / steps;
            let mut in_footprint_m = 0.0;
            let mut k = 0.0;
            while k <= steps {
                let t = t0 + ((t1 - t0) * k) / steps;
                k += 1.0;
                let x = ax + dx * t;
                let y = ay + dy * t;
                if on_station_street_block(lay, x, y, pad) {
                    return true;
                }
                if let Some(tt) = tt {
                    if crate::math::len2(x - tt.center[0], y - tt.center[1]) < tt_r + pad {
                        return true;
                    }
                }
                if on_station_footprint(Some(lay), x, y, pad, true) {
                    if is_shallow {
                        return true;
                    }
                    if t <= 1e-4 || t >= 1.0 - 1e-4 {
                        return true;
                    }
                    in_footprint_m += step_m;
                    if in_footprint_m > max_road_span_m {
                        return true;
                    }
                } else {
                    in_footprint_m = 0.0;
                }
            }
        }
        false
    }

    /// Part of `citySiteContextRoadConflictAt`: `firstPlain`, `firstExchange`, `firstCore`, `outline`, `lastWet`, `sampleBoxes` and what goes with them.
    pub(crate) fn city_site_context_road_conflict_at_road_conflict_at(&mut self, first: &StationLayout) -> Option<FoundSite> {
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
        let mut siting_road_segs: Vec<SitingRoadSeg> = Vec::new();
        // Add a 10 m frontage/curvature clearance beyond the carriageway half-width so stations never
        // graze slightly curved city radials (e.g. adaptive Greco-Roman or organic avenues).
        let road_clear_margin_m = 10.0;
        for g in &b.road_gate_entries {
            siting_road_segs.push(SitingRoadSeg {
                a: center,
                b: g.pos,
                pad: f64::max(g.width_m, 9.0) * 0.5 + 1.5 + road_clear_margin_m,
                is_trail: g.surface == LandRouteSurface::Trail,
            });
        }
        if let Some(hw) = &b.harbor_waterfront {
            siting_road_segs.push(SitingRoadSeg { a: center, b: hw.anchor_point, pad: 6.5 + road_clear_margin_m, is_trail: false });
        }
        let outer_road_max_r = f64::max(b.base_radius_m * 1.45, 1600.0);
        for road in &b.incoming_roads {
            let pad = road.width_m * 0.5 + 1.5 + road_clear_margin_m;
            let is_trail = road.surface == LandRouteSurface::Trail;
            for w in road.pts.windows(2) {
                let a = w[0];
                let bp = w[1];
                if f64::min(crate::math::len2(a[0], a[1]), crate::math::len2(bp[0], bp[1])) > outer_road_max_r {
                    continue;
                }
                siting_road_segs.push(SitingRoadSeg { a, b: bp, pad, is_trail });
            }
        }
        self.siting_road_segs = siting_road_segs;
        self.rux2 = f64::cos(b.rail_hub_angle_rad);
        self.ruy2 = f64::sin(b.rail_hub_angle_rad);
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
        self.offsets = offsets;
        let st = &*self;
        // A clear site whose plan's goods depot fell back to a yard (no dry branch reaches the quays from
        // there) is kept only if no other clear site within a few more tries lays the depot: the plan asks
        // for the dock branch, so a site that can carry it is preferred over the nearer one.
        let mut laid: Vec<StationLayout> = Vec::new();
        let mut best_tier0: Option<Site> = None;
        let mut best_tier1: Option<Site> = None;
        let mut best_tier2: Option<Site> = None;
        let mut fallback_site: Option<Site> = None;
        let mut tries = 0;
        let mut depot_tries = 0;
        let mut road_tries = 0;
        let max_road_shift_m = f64::max(260.0, b.base_radius_m * 0.65);
        let max_road_tries = 4;
        let base_core_r = max_hub_from_center(b.base_radius_m, b.rail_is_through)
            .max(crate::math::len2(st.hub0[0] - center[0], st.hub0[1] - center[1]) + 40.0);
        let max_hub_core_r = if st.fully_clear(first) {
            base_core_r
        } else {
            base_core_r.max(f64::min(b.base_radius_m * 0.74, 880.0))
        };
        let site_complete = |lay: &StationLayout| -> bool {
            lay.goods_fallback.is_none() && lay.turntable_fallback.is_none() && lay.exchange_fallback.is_none()
        };
        for &[along, across_m, dist] in &st.offsets {
            let ox = st.rux2 * along - st.ruy2 * across_m;
            let oy = st.ruy2 * along + st.rux2 * across_m;
            if crate::math::len2(st.hub0[0] + ox - center[0], st.hub0[1] + oy - center[1]) > max_hub_core_r {
                continue;
            }
            if st.plaza_hit(first, ox, oy) || st.wet_at(ox, oy, &st.outline, st.outline_box) {
                continue;
            }
            if best_tier1.is_some() || best_tier2.is_some() {
                if dist > max_road_shift_m || road_tries >= max_road_tries {
                    break;
                }
                if best_tier1.is_some() {
                    if st.road_conflict_at(first, ox, oy, true) {
                        continue;
                    }
                } else if st.road_conflict_at(first, ox, oy, false) {
                    continue;
                }
            }
            let site = if along == 0.0 && across_m == 0.0 {
                Site::First
            } else {
                laid.push(st.layout_at([st.hub0[0] + ox, st.hub0[1] + oy], false));
                Site::At(laid.len() - 1)
            };
            let at = |s: Site| -> &StationLayout {
                match s {
                    Site::First => first,
                    Site::At(i) => &laid[i],
                }
            };
            let lay = at(site);
            if st.fully_clear(lay) {
                if site_complete(lay) {
                    let clear_paved = !st.road_conflict_at(lay, 0.0, 0.0, false);
                    let clear_all = clear_paved && !st.road_conflict_at(lay, 0.0, 0.0, true);
                    if clear_all {
                        best_tier0 = Some(site);
                        break;
                    }
                    if clear_paved && best_tier1.is_none() {
                        best_tier1 = Some(site);
                    }
                    if best_tier2.is_none() {
                        best_tier2 = Some(site);
                    }
                    road_tries += 1;
                    continue;
                }
                if best_tier1.is_some() || best_tier2.is_some() {
                    road_tries += 1;
                    if road_tries >= max_road_tries {
                        break;
                    }
                    continue;
                }
                let replace = match fallback_site {
                    None => true,
                    Some(fs) => {
                        let fb = at(fs);
                        (lay.turntable_fallback.is_none() && fb.turntable_fallback.is_some())
                            || (!st.road_conflict_at(lay, 0.0, 0.0, true)
                                && st.road_conflict_at(fb, 0.0, 0.0, true)
                                && lay.turntable_fallback == fb.turntable_fallback)
                    }
                };
                if replace {
                    fallback_site = Some(site);
                }
                let max_fallback_tries = if at(fallback_site.unwrap()).turntable_fallback.is_some() { 16 } else { 6 };
                depot_tries += 1;
                if depot_tries >= max_fallback_tries {
                    break;
                }
                continue;
            }
            if best_tier1.is_some() || best_tier2.is_some() {
                road_tries += 1;
                if road_tries >= max_road_tries {
                    break;
                }
            } else if let Some(fs) = fallback_site {
                let max_fallback_tries = if at(fs).turntable_fallback.is_some() { 16 } else { 6 };
                depot_tries += 1;
                if depot_tries >= max_fallback_tries {
                    break;
                }
            } else {
                tries += 1;
                if tries >= 64 {
                    break;
                }
            }
        }
        let chosen = best_tier0.or(best_tier1).or(best_tier2).or(fallback_site)?;
        Some(match chosen {
            Site::First => FoundSite::First,
            Site::At(i) => FoundSite::At(laid.swap_remove(i)),
        })
    }
}
