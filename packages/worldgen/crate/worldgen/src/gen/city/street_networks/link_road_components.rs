//! Links isolated main-road components to the primary component via straight roads, verified bridges, or station throat bypasses.

use super::street_line_emitter::LineLimits;
use super::generate_street_network::{EmittedBridge, StreetNetworkState};
use super::river_crossing_plan::{bridge_budget_for_scale, conflicts_with_any_bridge_or_rail, max_bridge_span_for};
use crate::core::CityStreetTier;
use crate::gen::city::geom_helpers::Pt;
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::station_layout::{on_station_footprint, StationLayout};

pub(super) struct BestPair {
    a: Pt,
    b: Pt,
    pub(super) dist: f64,
    crosses_riv: bool,
}

struct BestBypass {
    a: Pt,
    wp: Pt,
    b: Pt,
    score: f64,
}

/// The abutments, middle and perpendicular span of a strictly verified river crossing for a link, if there is one.
fn verified_link_bridge(ctx: &CitySiteContext, bp: &BestPair, max_span: f64) -> Option<(Pt, Pt, Pt, f64)> {
    let (p_a, p_b, perp_span) = ctx.queries.resolve_verified_river_crossing(bp.a, bp.b, max_span)?;
    let bdx = p_b[0] - p_a[0];
    let bdy = p_b[1] - p_a[1];
    let span = crate::math::len2(bdx, bdy);
    if span < 8.0 || span > max_span {
        return None;
    }
    let ux = bdx / span;
    let uy = bdy / span;
    let abut = 4.5;
    let b0: Pt = [p_a[0] - ux * abut, p_a[1] - uy * abut];
    let b1: Pt = [p_b[0] + ux * abut, p_b[1] + uy * abut];
    let mid: Pt = [(p_a[0] + p_b[0]) * 0.5, (p_a[1] + p_b[1]) * 0.5];
    if !ctx.is_dry(b0[0], b0[1], 0.0) || !ctx.is_dry(b1[0], b1[1], 0.0) {
        return None;
    }
    Some((b0, b1, mid, perp_span))
}

/// Where a bypass round the station may turn: dry points beyond each throat end, clear of the station.
fn throat_bypass_waypoints(ctx: &CitySiteContext, station: &StationLayout, half_pad: f64) -> Vec<Pt> {
    let mut throat_waypoints: Vec<Pt> = Vec::new();
    for (sign, end_m) in [(-1.0, station.throat_ends_m.a), (1.0, station.throat_ends_m.b)] {
        let reach = f64::max(40.0, end_m) + 28.0;
        for lat_off in [0.0, 26.0, -26.0, 48.0, -48.0] {
            let wx = station.hub[0] + station.u[0] * sign * reach + station.l[0] * lat_off;
            let wy = station.hub[1] + station.u[1] * sign * reach + station.l[1] * lat_off;
            if !ctx.is_dry(wx, wy, 2.0) {
                continue;
            }
            if on_station_footprint(Some(station), wx, wy, half_pad, false) {
                continue;
            }
            throat_waypoints.push([wx, wy]);
        }
    }
    throat_waypoints
}

impl StreetNetworkState {
    /// Scores a link from `ps` to the nearest point of main segment m0–m1, keeping the best.
    fn consider_link(&self, ctx: &CitySiteContext, ps: Pt, m0: Pt, m1: Pt, best_pair: &mut Option<BestPair>) {
        let profile = self.profile;
        let base_radius_m = self.base_radius_m;
        let sdx = m1[0] - m0[0];
        let sdy = m1[1] - m0[1];
        let l2 = sdx * sdx + sdy * sdy;
        if l2 < 1e-4 {
            return;
        }
        let u = crate::math::clamp_nan_hi(((ps[0] - m0[0]) * sdx + (ps[1] - m0[1]) * sdy) / l2, 0.0, 1.0);
        let jx = m0[0] + u * sdx;
        let jy = m0[1] + u * sdy;
        let d = crate::math::len2(jx - ps[0], jy - ps[1]);
        if d > base_radius_m * 0.95 {
            return;
        }
        let prev_score = match best_pair.as_ref() {
            Some(bp) => bp.dist + if bp.crosses_riv { 160.0 } else { 0.0 },
            None => f64::INFINITY,
        };
        if d >= prev_score {
            return;
        }
        if Self::segment_crosses_ocean_or_lake(ctx, ps, [jx, jy]) {
            return;
        }
        // Not over the station.
        if Self::segment_hits_station(ctx, ps, [jx, jy], profile.arterial_width_m * 0.46 + 2.0) {
            return;
        }
        let crosses_riv = Self::segment_crosses_river(ctx, ps, [jx, jy]);
        let eff_score = d + if crosses_riv { 160.0 } else { 0.0 };
        if eff_score < prev_score {
            *best_pair = Some(BestPair { a: ps, b: [jx, jy], dist: d, crosses_riv });
        }
    }

    /// The shortest clear link from an isolated component onto the primary one.
    pub(super) fn nearest_link_to_primary(&self, ctx: &CitySiteContext, comp: &[usize], primary: &[usize]) -> Option<BestPair> {
        let mut best_pair: Option<BestPair> = None;
        for &small_idx in comp {
            let pts_s = &self.raw_lines[small_idx].pts;
            // Sample endpoints and midpoint of each piece in the isolated component
            let sample_s: Vec<Pt> = if pts_s.len() >= 3 {
                vec![pts_s[0], pts_s[pts_s.len() >> 1], pts_s[pts_s.len() - 1]]
            } else {
                vec![pts_s[0], pts_s[pts_s.len() - 1]]
            };
            for ps in sample_s {
                for &main_idx in primary {
                    let pts_m = &self.raw_lines[main_idx].pts;
                    for j in 0..pts_m.len().saturating_sub(1) {
                        self.consider_link(ctx, ps, pts_m[j], pts_m[j + 1], &mut best_pair);
                    }
                }
            }
        }
        best_pair
    }

    /// Lays the link over a strictly verified perpendicular river crossing (or onto the bridge already there).
    fn link_by_bridge(&mut self, ctx: &CitySiteContext, bp: &BestPair) -> bool {
        let profile = self.profile;
        // Strictly verified perpendicular river crossing (`<= 280-300 m`); NEVER
        // emit a raw chord fallback when `resolve_verified_river_crossing` returns `None`!
        let max_span = max_bridge_span_for(ctx.scale_band, CityStreetTier::Arterial);
        let Some((b0, b1, mid, perp_span)) = verified_link_bridge(ctx, bp, max_span) else {
            return false;
        };
        let bw = profile.arterial_width_m * 0.92;
        let budget = bridge_budget_for_scale(ctx.scale_band);
        let conflict = conflicts_with_any_bridge_or_rail(ctx, &self.emitted_bridges, b0, b1, bw, perp_span, true);
        if conflict.is_none() && self.emitted_bridges.len() < budget {
            self.emitted_bridges.push(EmittedBridge { pts: vec![b0, b1], width_m: bw, mid });
            if crate::math::len2(bp.a[0] - b0[0], bp.a[1] - b0[1]) > 3.0 {
                self.add_line(ctx, CityStreetTier::Arterial, vec![bp.a, b0], bw, LineLimits {
                    check_dry: true, clip_to_city: false, allow_station: true,
                });
            }
            if crate::math::len2(bp.b[0] - b1[0], bp.b[1] - b1[1]) > 3.0 {
                self.add_line(ctx, CityStreetTier::Arterial, vec![b1, bp.b], bw, LineLimits {
                    check_dry: true, clip_to_city: false, allow_station: true,
                });
            }
            return true;
        } else if let Some(ci) = conflict.filter(|&c| c < self.emitted_bridges.len()) {
            let e0 = self.emitted_bridges[ci].pts[0];
            let e1 = self.emitted_bridges[ci].pts[1];
            let (na, nb) = if crate::math::len2(bp.a[0] - e0[0], bp.a[1] - e0[1])
                <= crate::math::len2(bp.a[0] - e1[0], bp.a[1] - e1[1])
            {
                (e0, e1)
            } else {
                (e1, e0)
            };
            if crate::math::len2(bp.a[0] - na[0], bp.a[1] - na[1]) > 3.0 {
                self.add_line(ctx, CityStreetTier::Arterial, vec![bp.a, na], bw, LineLimits {
                    check_dry: true, clip_to_city: false, allow_station: true,
                });
            }
            if crate::math::len2(bp.b[0] - nb[0], bp.b[1] - nb[1]) > 3.0 {
                self.add_line(ctx, CityStreetTier::Arterial, vec![nb, bp.b], bw, LineLimits {
                    check_dry: true, clip_to_city: false, allow_station: true,
                });
            }
            return true;
        }
        false
    }

    /// Links an isolated component to the primary one along the pair found; whether a link was laid.
    pub(super) fn link_pair(&mut self, ctx: &CitySiteContext, bp: &BestPair) -> bool {
        let profile = self.profile;
        let before = self.raw_lines.len();
        let before_br = self.emitted_bridges.len();
        // End cleanly at both receiving road centerlines
        self.add_line(ctx, CityStreetTier::Arterial, vec![bp.a, bp.b], profile.arterial_width_m * 0.92, LineLimits {
            check_dry: true, clip_to_city: false, allow_station: true,
        });
        let linked_directly = if bp.crosses_riv {
            self.emitted_bridges.len() > before_br
        } else {
            self.raw_lines.len() > before
        };
        if linked_directly {
            return true;
        }
        if bp.crosses_riv && !ctx.is_single_bank_estuary() && bp.dist >= 8.0 && bp.dist <= 420.0 {
            return self.link_by_bridge(ctx, bp);
        }
        false
    }

    /// Scores a bypass from `ps` by waypoint `wp` onto the nearest point of main segment m0–m1, keeping the best.
    fn consider_bypass(ctx: &CitySiteContext, half_pad: f64, leg: (Pt, Pt, f64, f64), m0: Pt, m1: Pt, best_bypass: &mut Option<BestBypass>) {
        let (ps, wp, d1, r1) = leg;
        let sdx = m1[0] - m0[0];
        let sdy = m1[1] - m0[1];
        let l2 = sdx * sdx + sdy * sdy;
        if l2 < 1e-4 {
            return;
        }
        let u = crate::math::clamp_nan_hi(((wp[0] - m0[0]) * sdx + (wp[1] - m0[1]) * sdy) / l2, 0.0, 1.0);
        let jx = m0[0] + u * sdx;
        let jy = m0[1] + u * sdy;
        let d2 = crate::math::len2(jx - wp[0], jy - wp[1]);
        let score = d1 + d2 + r1 + if Self::segment_crosses_river(ctx, wp, [jx, jy]) { 160.0 } else { 0.0 };
        if best_bypass.as_ref().is_some_and(|bb| score >= bb.score) {
            return;
        }
        if Self::segment_crosses_ocean_or_lake(ctx, wp, [jx, jy]) {
            return;
        }
        if Self::segment_hits_station(ctx, wp, [jx, jy], half_pad) {
            return;
        }
        *best_bypass = Some(BestBypass { a: ps, wp, b: [jx, jy], score });
    }

    /// The best two-segment bypass from an isolated component round a throat end onto the primary component.
    fn best_station_bypass(&self, ctx: &CitySiteContext, comp: &[usize], primary: &[usize], throat_waypoints: &[Pt], half_pad: f64) -> Option<BestBypass> {
        let base_radius_m = self.base_radius_m;
        let mut best_bypass: Option<BestBypass> = None;
        for &small_idx in comp {
            let pts_s = &self.raw_lines[small_idx].pts;
            let sample_s: [Pt; 2] = [pts_s[0], pts_s[pts_s.len() - 1]];
            for ps in sample_s {
                for &wp in throat_waypoints {
                    let d1 = crate::math::len2(wp[0] - ps[0], wp[1] - ps[1]);
                    if d1 > base_radius_m * 0.9 || best_bypass.as_ref().is_some_and(|bb| d1 >= bb.score) {
                        continue;
                    }
                    if Self::segment_crosses_ocean_or_lake(ctx, ps, wp) {
                        continue;
                    }
                    if Self::segment_hits_station(ctx, ps, wp, half_pad) {
                        continue;
                    }
                    let r1 = if Self::segment_crosses_river(ctx, ps, wp) { 160.0 } else { 0.0 };
                    for &main_idx in primary {
                        let pts_m = &self.raw_lines[main_idx].pts;
                        for j in 0..pts_m.len().saturating_sub(1) {
                            Self::consider_bypass(ctx, half_pad, (ps, wp, d1, r1), pts_m[j], pts_m[j + 1], &mut best_bypass);
                        }
                    }
                }
            }
        }
        best_bypass
    }

    /// If the rail station sits directly between an isolated external-gate component and the primary road
    /// network, routes a clean 2-segment bypass around the nearer clear throat end; whether one was laid.
    pub(super) fn bypass_station(&mut self, ctx: &CitySiteContext, comp: &[usize], primary: &[usize]) -> bool {
        let profile = self.profile;
        let station = ctx.station.as_ref().unwrap();
        let half_pad = profile.arterial_width_m * 0.46 + 4.0;
        let throat_waypoints = throat_bypass_waypoints(ctx, station, half_pad);
        let best_bypass = self.best_station_bypass(ctx, comp, primary, &throat_waypoints, half_pad);
        if let Some(bb) = best_bypass {
            let before = self.raw_lines.len();
            let before_br = self.emitted_bridges.len();
            self.add_line(
                ctx, CityStreetTier::Arterial, vec![bb.a, bb.wp, bb.b], profile.arterial_width_m * 0.92,
                LineLimits { check_dry: true, clip_to_city: false, allow_station: true },
            );
            if self.raw_lines.len() > before || self.emitted_bridges.len() > before_br {
                return true;
            }
        }
        false
    }
}
