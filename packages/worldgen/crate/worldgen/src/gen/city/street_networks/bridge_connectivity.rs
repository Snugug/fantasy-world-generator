//! Guarantees 100% street-graph connectivity (`dist <= 18 m` to non-bridge street vertices on BOTH
//! banks) for every emitted urban bridge (`Siermonne` floating-bridge invariant).

use super::bridgehead_links::{bridgehead_link, BridgeheadLink};
use super::generate_street_network::StreetNetworkState;
use super::street_line_emitter::raw_line;
use crate::core::CityStreetTier;
use crate::gen::city::geom_helpers::{polyline_length, Pt};
use crate::gen::city::site_context::CitySiteContext;

#[inline]
pub(super) fn is_connectable_street(tier: CityStreetTier) -> bool {
    !matches!(tier, CityStreetTier::Bridge | CityStreetTier::RailSpur | CityStreetTier::Subterranean)
}

pub(super) fn segment_stays_dry(ctx: &CitySiteContext, a: Pt, b: Pt) -> bool {
    let d = crate::math::len2(b[0] - a[0], b[1] - a[1]);
    let steps = ((d / 10.0).ceil() as usize).clamp(2, 40);
    for s in 1..steps {
        let t = s as f64 / steps as f64;
        let x = a[0] + (b[0] - a[0]) * t;
        let y = a[1] + (b[1] - a[1]) * t;
        if ctx.is_in_ocean_or_lake(x, y) || ctx.is_in_river(x, y, 0.0) {
            return false;
        }
    }
    true
}

/// Closest distance from `pt` to any non-bridge street vertex on the same dry bank.
pub(crate) fn nearest_same_bank_street_dist(
    ctx: &CitySiteContext,
    raw_lines: &[super::raw_street_line::RawStreetLine],
    pt: Pt,
) -> f64 {
    let comp = ctx.bank_grid().map_or(0, |bg| bg.component_at(pt[0], pt[1]));
    let mut best = f64::INFINITY;
    for line in raw_lines {
        if !is_connectable_street(line.tier) || line.pts.len() < 2 || polyline_length(&line.pts) < 4.0 {
            continue;
        }
        for &v in &line.pts {
            if comp > 0 && ctx.bank_grid().is_some_and(|bg| bg.component_at(v[0], v[1]) != comp) {
                continue;
            }
            let d = crate::math::len2(v[0] - pt[0], v[1] - pt[1]);
            if d < best {
                best = d;
            }
        }
    }
    best
}

/// True if an incoming regional road enters dry land on `pt`'s bank inside the urban reach.
pub(crate) fn bank_has_regional_road(ctx: &CitySiteContext, pt: Pt) -> bool {
    let comp = ctx.bank_grid().map_or(0, |bg| bg.component_at(pt[0], pt[1]));
    let reach = ctx.base_radius_m * 1.25;
    let [cx, cy] = ctx.center;
    for road in &ctx.incoming_roads {
        for &p in &road.pts {
            if crate::math::len2(p[0] - cx, p[1] - cy) > reach {
                continue;
            }
            if ctx.is_in_ocean_or_lake(p[0], p[1]) || ctx.is_in_river(p[0], p[1], 0.0) {
                continue;
            }
            if comp > 0 {
                if ctx.bank_grid().is_some_and(|bg| bg.component_at(p[0], p[1]) == comp) {
                    return true;
                }
            } else if crate::math::len2(p[0] - pt[0], p[1] - pt[1]) <= 180.0 {
                return true;
            }
        }
    }
    false
}

/// True if `pt`'s bank has either `>= 30 m` of realized non-bridge city streets OR an incoming
/// regional road inside the urban reach (preventing bridges into empty far-bank fields).
pub(crate) fn bank_has_realized_network(
    ctx: &CitySiteContext,
    raw_lines: &[super::raw_street_line::RawStreetLine],
    pt: Pt,
) -> bool {
    if bank_has_regional_road(ctx, pt) {
        return true;
    }
    let comp = ctx.bank_grid().map_or(0, |bg| bg.component_at(pt[0], pt[1]));
    let mut total_len = 0.0;
    for line in raw_lines {
        if !is_connectable_street(line.tier) || line.pts.len() < 2 {
            continue;
        }
        let line_len = polyline_length(&line.pts);
        if line_len < 4.0 {
            continue;
        }
        for w in line.pts.windows(2) {
            let mid = [(w[0][0] + w[1][0]) * 0.5, (w[0][1] + w[1][1]) * 0.5];
            let on_bank = if comp > 0 {
                ctx.bank_grid().is_some_and(|bg| bg.component_at(mid[0], mid[1]) == comp)
            } else {
                crate::math::len2(mid[0] - pt[0], mid[1] - pt[1]) <= 260.0
            };
            if on_bank {
                total_len += crate::math::len2(w[1][0] - w[0][0], w[1][1] - w[0][1]);
                if total_len >= 30.0 {
                    return true;
                }
            }
        }
    }
    false
}

impl StreetNetworkState {
    /// Links BOTH bridgeheads (`pts[0]` and `pts[last]`) of every emitted urban bridge directly
    /// into the nearest dry non-bridge city street on that bank, and prunes any bridge whose far
    /// bank has no realized street network (`< 30 m`) and no incoming regional road (zero dead-end stubs!).
    pub(crate) fn connect_all_bridgeheads_to_streets(&mut self, ctx: &CitySiteContext) {
        self.flush_new_bridges();
        let bridges: Vec<(usize, Pt, Pt, f64)> = self
            .raw_lines
            .iter()
            .enumerate()
            .filter(|(_, l)| l.tier == CityStreetTier::Bridge && l.pts.len() >= 2)
            .map(|(idx, l)| (idx, l.pts[0], l.pts[l.pts.len() - 1], l.width_m))
            .collect();
        if bridges.is_empty() {
            return;
        }

        let mut new_connectors: Vec<(Vec<Pt>, f64)> = Vec::new();
        let mut prune_indices: Vec<usize> = Vec::new();
        for (line_idx, b0, b1, bw) in bridges {
            let dx = b1[0] - b0[0];
            let dy = b1[1] - b0[1];
            let len = crate::math::len2(dx, dy).max(1.0);
            let ux = dx / len;
            let uy = dy / len;
            let conn_w = f64::max(self.profile.secondary_width_m, f64::min(self.profile.arterial_width_m, bw * 0.85));

            let mut bridge_conns: Vec<(Vec<Pt>, f64)> = Vec::new();
            let mut both_ends_ok = true;

            for (end_pt, out_dir) in [(b0, [-ux, -uy]), (b1, [ux, uy])] {
                match bridgehead_link(ctx, &self.raw_lines, end_pt, out_dir) {
                    BridgeheadLink::Joined => {}
                    BridgeheadLink::Connector(path) => bridge_conns.push((path, conn_w)),
                    BridgeheadLink::Unreachable => {
                        both_ends_ok = false;
                        break;
                    }
                }
            }

            if both_ends_ok {
                new_connectors.extend(bridge_conns);
            } else {
                prune_indices.push(line_idx);
            }
        }

        if !prune_indices.is_empty() {
            prune_indices.sort_unstable();
            for idx in prune_indices.into_iter().rev() {
                self.raw_lines.remove(idx);
            }
        }
        for (pts, w) in new_connectors {
            self.raw_lines.push(raw_line(CityStreetTier::Arterial, pts, w));
        }
    }
}
