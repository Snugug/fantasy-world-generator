//! Settlement audits about river banks: two-bank bridges, bridge ends, same-bank rail approaches,
//! single-bank recentering and far-bank bridges.

use super::{CityAudit, Wave4bStats};
use crate::transport_common::decode_meter_pts;
use fmg_worldgen::core::CityStreetTier;
use fmg_worldgen::gen::city::site_context::bank_topology::BankMaskGrid;
use fmg_worldgen::gen::city::site_context::get_world_water_index::CitySiteContext;
use std::f64::consts::PI;

impl CityAudit<'_> {
    /// 3a. ANY river city with >= 10 blds on BOTH banks MUST have >= 1 bridge!
    pub(super) fn audit_two_bank_bridges(&self, st: &mut Wave4bStats) {
        let (ctx, geom, sett) = (self.ctx, self.geom, self.sett);
        if !ctx.has_rivers() {
            return;
        }
        let Some(bg) = ctx.bank_grid() else { return };
        let mut primary_blds = 0usize;
        let mut secondary_blds = 0usize;
        for b in &geom.buildings {
            let pts = decode_meter_pts(&b.ring);
            if pts.is_empty() {
                continue;
            }
            let (cx, cy) =
                (pts.iter().map(|p| p[0]).sum::<f64>() / pts.len() as f64, pts.iter().map(|p| p[1]).sum::<f64>() / pts.len() as f64);
            let cid = bg.component_at(cx, cy);
            if cid == 1 {
                primary_blds += 1;
            } else if cid >= 2 {
                secondary_blds += 1;
            }
        }
        let bridge_count = geom.streets.iter().filter(|s| s.tier == CityStreetTier::Bridge).count();
        if primary_blds >= 10 && secondary_blds >= 10 && bridge_count == 0 {
            st.two_bank_zero_bridge_cities.push(format!(
                "{}#{} ({primary_blds}/{secondary_blds} blds, w={:.0}m)",
                sett.name, sett.id, bg.max_urban_channel_width_m
            ));
        }
    }

    /// 3e. Wave 5A: 100% of urban road bridges must connect within <= 18 m to non-bridge street vertices on BOTH banks!
    pub(super) fn audit_bridge_ends(&self, st: &mut Wave4bStats) {
        let (geom, sett) = (self.geom, self.sett);
        let non_bridge_verts: Vec<[f64; 2]> = geom
            .streets
            .iter()
            .filter(|s| !matches!(s.tier, CityStreetTier::Bridge | CityStreetTier::RailSpur | CityStreetTier::Subterranean))
            .flat_map(|s| decode_meter_pts(&s.coords))
            .collect();
        for s in &geom.streets {
            if s.tier != CityStreetTier::Bridge || s.rail_bridge == Some(true) {
                continue;
            }
            let pts = decode_meter_pts(&s.coords);
            if pts.len() < 2 {
                continue;
            }
            for (end_lbl, end_pt) in [("start", pts[0]), ("end", pts[pts.len() - 1])] {
                let min_d = non_bridge_verts
                    .iter()
                    .map(|v| fmg_worldgen::math::len2(v[0] - end_pt[0], v[1] - end_pt[1]))
                    .fold(f64::INFINITY, f64::min);
                if min_d > 18.0 {
                    st.disconnected_urban_bridges.push(format!("{}#{} br#{} ({end_lbl} d={min_d:.1}m)", sett.name, sett.id, s.id));
                }
            }
        }
    }

    /// 3f. Wave 5A: 0 same-bank city rail approaches dipping into river water (`Ancon` class)!
    pub(super) fn audit_same_bank_rail_approaches(&self, st: &mut Wave4bStats) {
        let ctx = self.ctx;
        if !(ctx.has_rivers() && !ctx.deflected_rail_corridors.is_empty()) {
            return;
        }
        let Some(bg) = ctx.bank_grid() else { return };
        for (ci, corr) in ctx.deflected_rail_corridors.iter().enumerate() {
            if corr.len() >= 3 {
                self.audit_rail_corridor(bg, ci, corr, st);
            }
        }
    }

    /// The span of corridor `corr` within the rail hub's reach: from its hub end out to the first
    /// dry point past `reach`.
    fn corridor_span_in_reach(&self, corr: &[[f64; 2]], hub: [f64; 2], reach: f64, (d0, d1): (f64, f64)) -> (usize, usize) {
        let ctx = self.ctx;
        let past_reach = |p: [f64; 2]| fmg_worldgen::math::len2(p[0] - hub[0], p[1] - hub[1]) >= reach && !ctx.is_in_river(p[0], p[1], 5.0);
        if d0 <= d1 {
            let mut f = corr.len() - 1;
            for (k, p) in corr.iter().enumerate().skip(1) {
                if past_reach(*p) {
                    f = k;
                    break;
                }
            }
            (0, f)
        } else {
            let mut f = 0;
            for k in (0..corr.len() - 1).rev() {
                if past_reach(corr[k]) {
                    f = k;
                    break;
                }
            }
            (f, corr.len() - 1)
        }
    }

    fn audit_rail_corridor(&self, bg: &BankMaskGrid, ci: usize, corr: &[[f64; 2]], st: &mut Wave4bStats) {
        let (ctx, sett) = (self.ctx, self.sett);
        let hub = ctx.transit_hubs.rail_hub_meters.unwrap_or(ctx.center);
        let reach = ctx.transit_hubs.rail_deflect_radius_m.max(ctx.base_radius_m);
        let d0 = fmg_worldgen::math::len2(corr[0][0] - hub[0], corr[0][1] - hub[1]);
        let d1 = fmg_worldgen::math::len2(corr[corr.len() - 1][0] - hub[0], corr[corr.len() - 1][1] - hub[1]);
        let (lo, hi) = self.corridor_span_in_reach(corr, hub, reach, (d0, d1));
        let c0 = bg.component_at(corr[lo][0], corr[lo][1]);
        let c1 = bg.component_at(corr[hi][0], corr[hi][1]);
        if !(c0 > 0 && c0 == c1 && !ctx.is_in_river(corr[lo][0], corr[lo][1], 5.0) && !ctx.is_in_river(corr[hi][0], corr[hi][1], 5.0)) {
            return;
        }
        let wet = |p: &[f64; 2]| ctx.is_in_river(p[0], p[1], 5.0) || ctx.is_in_ocean_or_lake(p[0], p[1]);
        let mut k = lo + 1;
        while k < hi {
            if !wet(&corr[k]) {
                k += 1;
                continue;
            }
            let run_start = k;
            while k < hi && wet(&corr[k]) {
                k += 1;
            }
            let p = corr[(run_start + k - 1) / 2];
            let dp = fmg_worldgen::math::len2(p[0] - hub[0], p[1] - hub[1]);
            let (wr, wol) = (ctx.is_in_river(p[0], p[1], 5.0), ctx.is_in_ocean_or_lake(p[0], p[1]));
            // A river crossed is bridged, not dipped into: only a wet run along the river counts.
            if dp <= reach + 120.0 && (wol || runs_along_river(ctx, corr[run_start - 1], corr[k], p)) {
                st.same_bank_wet_rail_approaches.push(format!(
                    "{}#{} corr#{ci}(len={} lo={lo} hi={hi} k={run_start} d0={d0:.0} d1={d1:.0} dp={dp:.0} reach={reach:.0} wr={wr} wol={wol} st={})",
                    sett.name,
                    sett.id,
                    corr.len(),
                    ctx.station.is_some()
                ));
                break;
            }
        }
    }

    /// 3i. Wave 5A: Genuine `SingleBank` estuary cities recentered >= 0.25 * base_radius_m from forbidden bank (when dry inland room exists)!
    pub(super) fn audit_single_bank_recentering(&self, st: &mut Wave4bStats) {
        let (ctx, sett) = (self.ctx, self.sett);
        let Some(bg) = ctx.bank_grid() else { return };
        if !bg.single_bank_estuary {
            return;
        }
        let min_req = ctx.base_radius_m * 0.25;
        let mut near_forbidden = false;
        for k in 0..16 {
            let a = (k as f64) * 2.0 * PI / 16.0;
            for &frac in &[0.5, 1.0] {
                let px = ctx.center[0] + a.cos() * min_req * frac;
                let py = ctx.center[1] + a.sin() * min_req * frac;
                if bg.component_at(px, py) >= 2 {
                    near_forbidden = true;
                }
            }
        }
        if near_forbidden && self.had_inland_room(bg) {
            st.single_bank_unrecentered.push(format!("{}#{}", sett.name, sett.id));
        }
    }

    /// Whether dry inland room on the centre's bank existed 0.45 base radii out.
    fn had_inland_room(&self, bg: &BankMaskGrid) -> bool {
        let ctx = self.ctx;
        for k in 0..16 {
            let a = (k as f64) * 2.0 * PI / 16.0;
            let px = ctx.center[0] + a.cos() * ctx.base_radius_m * 0.45;
            let py = ctx.center[1] + a.sin() * ctx.base_radius_m * 0.45;
            if bg.same_component_as_center(px, py)
                && !ctx.is_in_ocean_or_lake(px, py)
                && !ctx.is_in_river(px, py, 24.0)
                && (0..8).all(|j| {
                    let ja = (j as f64) * 2.0 * PI / 8.0;
                    let rx = px + ja.cos() * 110.0;
                    let ry = py + ja.sin() * 110.0;
                    bg.same_component_as_center(rx, ry) && !ctx.is_in_ocean_or_lake(rx, ry) && !ctx.is_in_river(rx, ry, 8.0)
                })
            {
                return true;
            }
        }
        false
    }

    /// 3l. Wave 6C Invariant 5: Every urban road `Bridge` connects to non-bridge street networks of
    ///     `>= 30 m` (or a regional road) on BOTH banks!
    pub(super) fn audit_far_bank_bridges(&self, st: &mut Wave4bStats) {
        let (ctx, geom, sett) = (self.ctx, self.geom, self.sett);
        let Some(bg) = ctx.bank_grid() else { return };
        let non_bridge_segs: Vec<([f64; 2], [f64; 2], u16, f64)> = geom
            .streets
            .iter()
            .filter(|s| !matches!(s.tier, CityStreetTier::Bridge | CityStreetTier::RailSpur | CityStreetTier::Subterranean))
            .flat_map(|s| {
                let pts = decode_meter_pts(&s.coords);
                pts.windows(2)
                    .map(|w| {
                        let mid = [(w[0][0] + w[1][0]) * 0.5, (w[0][1] + w[1][1]) * 0.5];
                        let len = fmg_worldgen::math::len2(w[1][0] - w[0][0], w[1][1] - w[0][1]);
                        (w[0], w[1], bg.component_at(mid[0], mid[1]), len)
                    })
                    .collect::<Vec<_>>()
            })
            .collect();
        for s in &geom.streets {
            if s.tier != CityStreetTier::Bridge || s.rail_bridge == Some(true) {
                continue;
            }
            let pts = decode_meter_pts(&s.coords);
            if pts.len() < 2 {
                continue;
            }
            for (lbl, end_pt) in [("start", pts[0]), ("end", pts[pts.len() - 1])] {
                let comp = bg.component_at(end_pt[0], end_pt[1]);
                if comp == 0 {
                    continue;
                }
                let bank_len: f64 = non_bridge_segs.iter().filter(|x| x.2 == comp).map(|x| x.3).sum();
                let has_reg = ctx.incoming_roads.iter().any(|rd| {
                    rd.pts.iter().any(|p| {
                        fmg_worldgen::math::len2(p[0] - ctx.center[0], p[1] - ctx.center[1]) <= ctx.base_radius_m * 1.25
                            && bg.component_at(p[0], p[1]) == comp
                    })
                });
                if bank_len < 30.0 && !has_reg {
                    st.dead_end_far_bank_bridges.push(format!("{}#{} br#{} ({lbl} comp={comp} len={bank_len:.1}m)", sett.name, sett.id, s.id));
                }
            }
        }
    }
}

/// Furthest river water reaches from `p` along `dir` and back (m, capped at 600 m).
fn water_extent(ctx: &CitySiteContext<'_>, p: [f64; 2], dir: [f64; 2]) -> f64 {
    let mut total = 0.0;
    for sign in [1.0, -1.0] {
        let mut t = 2.0;
        while t <= 300.0 && ctx.is_in_river(p[0] + sign * dir[0] * t, p[1] + sign * dir[1] * t, 5.0) {
            t += 2.0;
        }
        total += t;
    }
    total
}

/// Whether the corridor from `before` to `after` runs along the river at `p` rather than across
/// it: the river's axis is the direction its water reaches furthest, and the corridor runs along
/// it when nearly parallel (the land-route audit's 0.85).
fn runs_along_river(ctx: &CitySiteContext<'_>, before: [f64; 2], after: [f64; 2], p: [f64; 2]) -> bool {
    let axis = (0..12)
        .map(|i| {
            let a = i as f64 * PI / 12.0;
            [a.cos(), a.sin()]
        })
        .max_by(|a, b| water_extent(ctx, p, *a).total_cmp(&water_extent(ctx, p, *b)))
        .unwrap_or([1.0, 0.0]);
    let (dx, dy) = (after[0] - before[0], after[1] - before[1]);
    let len = fmg_worldgen::math::len2(dx, dy).max(1e-6);
    ((dx / len) * axis[0] + (dy / len) * axis[1]).abs() > 0.85
}
