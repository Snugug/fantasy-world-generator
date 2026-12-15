//! Single-source-of-truth city rail approach solver: produces both `CityTransitRailApproaches`
//! (for TS tile rendering) and `deflected_rail_corridors` (for Rust city clearance) from the exact
//! same dry-routed, minimum-curve-radius-respecting approach curves.

use super::build_city_site_context_args::SiteBuild;
use super::rail_approach_curve::{evaluate_curve_tiered_cost, solve_smooth_dry_approach, ApproachObstacles};
use super::rail_approach_grid::is_sharp_raw_neighborhood;
use super::rail_approach_helpers::{
    append_straight_lead, corridor_bank_info, cum_arc, points_same_bank, route_local_from_station,
    sample_at_arc, splice_wrong_bank,
};
use crate::core::{CityRailApproach, CityTransitRailApproaches, RailThroatEnd, RailThroatEnds};
use crate::gen::city::geom_helpers::Pt;
use crate::gen::city::station_layout::station_calls::end_of;
use crate::gen::city::station_layout::StationEnd;
use crate::gen::polities::rendered_dry_land_index::get_rendered_dry_land_index;
use rustc_hash::FxHashMap;
use std::cmp::Ordering;

const THROAT_LEAD_M: f64 = 40.0;

fn stitch_deflected(raw_pts: &[Pt], sp_seg: usize, app_pts: &[Pt]) -> Vec<Pt> {
    let mut full = raw_pts[sp_seg + 1..].to_vec();
    full.reverse();
    if let (Some(&last), Some(&first)) = (full.last(), app_pts.first()) {
        if (last[0] - first[0]).hypot(last[1] - first[1]) < 0.5 {
            full.pop();
        }
    }
    full.extend_from_slice(app_pts);
    full
}

struct RawEntry {
    route_id: u32,
    end: RailThroatEnd,
    pts: Vec<Pt>,
    cum: Vec<f64>,
    total_route_m: f64,
}

/// Solves authoritative dry minimum-radius rail approach curves for every rail corridor entering
/// the station and returns `(CityTransitRailApproaches, deflected_rail_corridors)`.
pub(crate) fn solve_city_rail_approaches(
    b: &SiteBuild<'_>,
) -> Option<(CityTransitRailApproaches, Vec<Vec<Pt>>)> {
    let lay = b.station_layout.as_ref()?;
    let hub = b.rail_hub_meters?;
    let la = lay.throat_ends_m.a;
    let lb = lay.throat_ends_m.b;
    if la <= 0.0 && lb <= 0.0 {
        return None;
    }
    let ax_a: Pt = [-lay.u[0], -lay.u[1]];
    let ax_b: Pt = [lay.u[0], lay.u[1]];
    let plaza_r = fmg_js::max(16.0, fmg_js::min(84.0, b.base_radius_m * 0.16)) * 1.12 + 6.0;
    let check_plaza = (hub[0] - b.q.center[0]).hypot(hub[1] - b.q.center[1]) > plaza_r + 12.0;
    let dry_idx = get_rendered_dry_land_index(b.state);
    let make_obs = |same_bank_river: bool| ApproachObstacles {
        q: &b.q,
        dry_idx: &dry_idx,
        origin_lon: b.settlement.lon,
        origin_lat: b.settlement.lat,
        m_per_deg_lon: b.m_per_deg_lon,
        m_per_deg_lat: b.m_per_deg_lat,
        clip_bound_m: b.clip_bound_m,
        base_radius_m: b.base_radius_m,
        center: b.q.center,
        plaza_r,
        check_plaza,
        harbor: b.harbor_waterfront.as_ref(),
        quay_pad: 22.0,
        same_bank_river,
    };

    let min_keep_m = la.max(lb) + 2_400.0;
    let mut entries: Vec<RawEntry> = Vec::new();
    let mut seen_ids: Vec<u32> = Vec::new();
    for corr in &b.rail_corridors {
        if seen_ids.contains(&corr.route_id) {
            continue;
        }
        let Some((pts, total_route_m)) = route_local_from_station(b, corr.route_id, min_keep_m) else {
            continue;
        };
        if pts.len() < 2 {
            continue;
        }
        seen_ids.push(corr.route_id);
        let st_end = lay.route_ends.get_num(corr.route_id as f64).copied().unwrap_or_else(|| {
            let far = pts.last().copied().unwrap_or([0.0, 0.0]);
            let bearing = (far[1] - hub[1]).atan2(far[0] - hub[0]);
            if lay.terminus { StationEnd::A } else { end_of(bearing, lay.axis_rad) }
        });
        let end = match st_end {
            StationEnd::A => RailThroatEnd::A,
            StationEnd::B => RailThroatEnd::B,
        };
        let cum = cum_arc(&pts);
        entries.push(RawEntry { route_id: corr.route_id, end, pts, cum, total_route_m });
    }
    if entries.is_empty() {
        return None;
    }

    // Detect shared station-side stems (earlier route in `state.routes` is trunk).
    let mut shared_with: Vec<Option<(usize, usize)>> = vec![None; entries.len()];
    for i in 1..entries.len() {
        let mut best: Option<(usize, usize)> = None;
        for j in 0..i {
            let max_k = entries[i].pts.len().min(entries[j].pts.len());
            let mut k = 0usize;
            while k < max_k && (entries[i].pts[k][0] - entries[j].pts[k][0]).hypot(entries[i].pts[k][1] - entries[j].pts[k][1]) < 2.0 {
                k += 1;
            }
            if k >= 2 && best.is_none_or(|(_, bk)| k - 1 > bk) {
                best = Some((j, k - 1));
            }
        }
        shared_with[i] = best;
    }

    let mut solved_by_idx: FxHashMap<usize, (CityRailApproach, f64)> = FxHashMap::default();
    let mut deflected_corridors: Vec<Vec<Pt>> = Vec::with_capacity(entries.len());

    for idx in 0..entries.len() {
        let ent = &entries[idx];
        let (ex, throat_len) = match ent.end {
            RailThroatEnd::A if la > 0.0 => (ax_a, la),
            RailThroatEnd::B if lb > 0.0 => (ax_b, lb),
            _ => if la > 0.0 { (ax_a, la) } else { (ax_b, lb) },
        };
        let throat_pt = [hub[0] + ex[0] * throat_len, hub[1] + ex[1] * throat_len];
        let lead_pt = [hub[0] + ex[0] * (throat_len + THROAT_LEAD_M), hub[1] + ex[1] * (throat_len + THROAT_LEAD_M)];
        let max_s = (ent.total_route_m * 0.44)
            .min(*ent.cum.last().unwrap_or(&0.0))
            .min((b.clip_bound_m + 1_400.0).max(throat_len + THROAT_LEAD_M + 2_000.0));
        let obs_base = make_obs(false);
        let (sb_comp, min_dry_s) = corridor_bank_info(
            &obs_base, &ent.pts, &ent.cum, hub, throat_pt, b.rail_deflect_radius_m.max(b.base_radius_m),
        );
        let hub_shift = (hub[0] - ent.pts[0][0]).hypot(hub[1] - ent.pts[0][1]);
        let min_r_hub = (throat_len + THROAT_LEAD_M + 460.0).max(hub_shift * 1.65).max(b.base_radius_m * 0.85);

        if let Some((trunk_i, j_raw_idx)) = shared_with[idx] {
            if let Some((trunk_app, trunk_splice_s)) = solved_by_idx.get(&trunk_i).cloned() {
                let j_arc = ent.cum[j_raw_idx];
                if j_arc >= trunk_splice_s - 5.0 && min_dry_s.is_none_or(|ds| trunk_splice_s + 5.0 >= ds) {
                    let mut app = trunk_app.clone();
                    app.route_id = ent.route_id;
                    let (_, _, seg) = sample_at_arc(&ent.pts, &ent.cum, trunk_splice_s);
                    deflected_corridors.push(stitch_deflected(&ent.pts, seg, &app.pts));
                    solved_by_idx.insert(idx, (app, trunk_splice_s));
                    continue;
                }
                let t_cum = cum_arc(&trunk_app.pts);
                let t_tot = *t_cum.last().unwrap_or(&1.0);
                let base_frac = (1.0 - (j_arc / trunk_splice_s.max(1.0))).clamp(0.08, 0.82);
                let base_b_s = (j_arc + 460.0).max(min_r_hub).max(min_dry_s.unwrap_or(0.0)).min(max_s);
                let mut b_best: Option<(Vec<Pt>, Pt, f64, usize, usize, f64)> = None;
                for &frac in &[base_frac, (base_frac * 0.52).max(0.06)] {
                    let target_s = t_tot * frac;
                    let j_idx = t_cum
                        .iter()
                        .enumerate()
                        .min_by(|a, b| (a.1 - target_s).abs().partial_cmp(&(b.1 - target_s).abs()).unwrap_or(Ordering::Equal))
                        .map(|(i, _)| i.clamp(1, trunk_app.pts.len().saturating_sub(2)))
                        .unwrap_or(1);
                    let j_prime = trunk_app.pts[j_idx];
                    let jp_next = trunk_app.pts[(j_idx + 1).min(trunk_app.pts.len() - 1)];
                    let jdx = jp_next[0] - j_prime[0];
                    let jdy = jp_next[1] - j_prime[1];
                    let jl = jdx.hypot(jdy).max(1e-6);
                    let t_j = [jdx / jl, jdy / jl];
                    for &delta in &[0.0_f64, 280.0, 620.0, 1_040.0, 1_560.0] {
                        let b_s = (base_b_s + delta).clamp(j_arc + 220.0, max_s);
                        let (sp_pt, sp_t, sp_seg) = sample_at_arc(&ent.pts, &ent.cum, b_s);
                        let same_bank = sb_comp.is_some()
                            || points_same_bank(&b.q, sp_pt, j_prime, &ent.pts[j_raw_idx..=(sp_seg + 1).min(ent.pts.len() - 1)]);
                        let obs = make_obs(same_bank);
                        let (curve, _) = solve_smooth_dry_approach(sp_pt, sp_t, j_prime, t_j, &obs);
                        let mut chk = Vec::with_capacity(curve.len() + 2);
                        if sp_seg + 1 < ent.pts.len() {
                            chk.push(ent.pts[sp_seg + 1]);
                        }
                        chk.extend_from_slice(&curve);
                        if j_idx + 1 < trunk_app.pts.len() {
                            chk.push(trunk_app.pts[j_idx + 1]);
                        }
                        let (_, mut cost) = evaluate_curve_tiered_cost(&chk, &obs);
                        if splice_wrong_bank(&b.q, sp_pt, sb_comp) || min_dry_s.is_some_and(|ds| b_s + 5.0 < ds) {
                            cost += 15_000_000.0;
                        }
                        if is_sharp_raw_neighborhood(&ent.pts, sp_seg) {
                            cost += 2_500.0;
                        }
                        if b_best.as_ref().is_none_or(|(_, _, _, _, _, bc)| cost < *bc) {
                            b_best = Some((curve, sp_pt, b_s, sp_seg, j_idx, cost));
                        }
                    }
                    if b_best.as_ref().is_some_and(|(_, _, _, _, _, bc)| *bc < 45_000.0) {
                        break;
                    }
                }
                let (mut curve, sp_pt, b_splice_s, sp_seg, j_idx, _) = b_best.unwrap();
                let j_out_idx = curve.len().saturating_sub(1);
                curve.extend_from_slice(&trunk_app.pts[j_idx + 1..]);
                let app = CityRailApproach {
                    route_id: ent.route_id,
                    end: ent.end,
                    splice_meters: sp_pt,
                    station_end_meters: ent.pts[j_raw_idx],
                    pts: curve,
                    junction_idx: Some(j_out_idx as u32),
                };
                deflected_corridors.push(stitch_deflected(&ent.pts, sp_seg, &app.pts));
                solved_by_idx.insert(idx, (app, b_splice_s));
                continue;
            }
        }

        let base_s = ent
            .pts
            .iter()
            .zip(ent.cum.iter())
            .find(|&(p, &s)| {
                let fwd = (p[0] - lead_pt[0]) * ex[0] + (p[1] - lead_pt[1]) * ex[1];
                s <= max_s
                    && fwd >= 240.0
                    && (p[0] - hub[0]).hypot(p[1] - hub[1]) >= min_r_hub
                    && (p[0] - lead_pt[0]).hypot(p[1] - lead_pt[1]) >= 460.0
            })
            .or_else(|| {
                ent.pts.iter().zip(ent.cum.iter()).find(|&(p, &s)| {
                    s <= max_s
                        && (p[0] - hub[0]).hypot(p[1] - hub[1]) >= min_r_hub
                        && (p[0] - lead_pt[0]).hypot(p[1] - lead_pt[1]) >= 360.0
                })
            })
            .map(|(_, &s)| s)
            .unwrap_or(max_s.min((min_r_hub + 200.0).min(*ent.cum.last().unwrap_or(&0.0))));

        let mut cand_ss: Vec<f64> = Vec::new();
        for &delta in &[0.0_f64, 280.0, 620.0, 1_040.0, 1_560.0, -220.0] {
            let s = (base_s + delta).clamp(240.0_f64.min(max_s), max_s);
            if !cand_ss.iter().any(|&x| (x - s).abs() < 40.0) {
                cand_ss.push(s);
            }
        }
        if let Some(ds) = min_dry_s {
            for &extra in &[0.0_f64, 260.0, 540.0] {
                let s = (ds + extra).clamp(240.0_f64.min(max_s), max_s);
                if !cand_ss.iter().any(|&x| (x - s).abs() < 40.0) {
                    cand_ss.push(s);
                }
            }
        }
        let mut best_choice: Option<(Vec<Pt>, Pt, f64, usize, f64)> = None;
        for s in cand_ss {
            let (sp_pt, sp_t, sp_seg) = sample_at_arc(&ent.pts, &ent.cum, s);
            let same_bank =
                sb_comp.is_some() || points_same_bank(&b.q, sp_pt, lead_pt, &ent.pts[..=(sp_seg + 1).min(ent.pts.len() - 1)]);
            let obs = make_obs(same_bank);
            let sp_blocked = obs.point_blocked(sp_pt[0], sp_pt[1], 4.0)
                || splice_wrong_bank(&b.q, sp_pt, sb_comp)
                || min_dry_s.is_some_and(|ds| s + 5.0 < ds);
            if sp_blocked && best_choice.as_ref().is_some_and(|(_, _, _, _, bc)| *bc < 50_000.0) {
                continue;
            }
            let (mut curve, _) = solve_smooth_dry_approach(sp_pt, sp_t, lead_pt, [-ex[0], -ex[1]], &obs);
            append_straight_lead(&mut curve, lead_pt, throat_pt);
            let mut chk = Vec::with_capacity(curve.len() + 1);
            if sp_seg + 1 < ent.pts.len() {
                chk.push(ent.pts[sp_seg + 1]);
            }
            chk.extend_from_slice(&curve);
            let (_, mut cost) = evaluate_curve_tiered_cost(&chk, &obs);
            if sp_blocked {
                cost += 15_000_000.0;
            }
            if is_sharp_raw_neighborhood(&ent.pts, sp_seg) {
                cost += 2_500.0;
            }
            if best_choice.as_ref().is_none_or(|(_, _, _, _, bc)| cost < *bc) {
                best_choice = Some((curve, sp_pt, s, sp_seg, cost));
            }
        }
        if best_choice.as_ref().is_some_and(|(_, _, _, _, bc)| *bc > 55_000.0) {
            let best_s = best_choice.as_ref().unwrap().2;
            let short_lead = [hub[0] + ex[0] * (throat_len + 20.0), hub[1] + ex[1] * (throat_len + 20.0)];
            for &(s, lp, relax_plaza) in &[
                (best_s, lead_pt, true),
                ((best_s + 560.0).min(max_s), lead_pt, true),
                (best_s, short_lead, false),
                ((best_s + 560.0).min(max_s), short_lead, false),
                ((best_s + 560.0).min(max_s), short_lead, true),
            ] {
                if relax_plaza && !check_plaza {
                    continue;
                }
                let (sp_pt, sp_t, sp_seg) = sample_at_arc(&ent.pts, &ent.cum, s);
                let same_bank =
                    sb_comp.is_some() || points_same_bank(&b.q, sp_pt, lp, &ent.pts[..=(sp_seg + 1).min(ent.pts.len() - 1)]);
                let mut obs = make_obs(same_bank);
                if relax_plaza {
                    // Keep strictly outside the realized civic plaza ring (`radius * 1.12 + 2 m`).
                    obs.plaza_r = fmg_js::max(16.0, fmg_js::min(84.0, b.base_radius_m * 0.16)) * 1.12 + 2.0;
                }
                let (mut curve, _) = solve_smooth_dry_approach(sp_pt, sp_t, lp, [-ex[0], -ex[1]], &obs);
                append_straight_lead(&mut curve, lp, throat_pt);
                let mut chk = Vec::with_capacity(curve.len() + 1);
                if sp_seg + 1 < ent.pts.len() {
                    chk.push(ent.pts[sp_seg + 1]);
                }
                chk.extend_from_slice(&curve);
                let (m, cost) = evaluate_curve_tiered_cost(&chk, &obs);
                if m.min_radius_m >= 112.0 && cost < best_choice.as_ref().unwrap().4 {
                    best_choice = Some((curve, sp_pt, s, sp_seg, cost));
                }
            }
        }
        let (curve, sp_pt, sp_s, sp_seg, _) = best_choice.unwrap();
        let app = CityRailApproach {
            route_id: ent.route_id,
            end: ent.end,
            splice_meters: sp_pt,
            station_end_meters: ent.pts[0],
            pts: curve,
            junction_idx: None,
        };
        deflected_corridors.push(stitch_deflected(&ent.pts, sp_seg, &app.pts));
        solved_by_idx.insert(idx, (app, sp_s));
    }

    let mut approaches: Vec<CityRailApproach> = Vec::with_capacity(entries.len());
    for i in 0..entries.len() {
        if let Some((app, _)) = solved_by_idx.remove(&i) {
            approaches.push(app);
        }
    }
    Some((
        CityTransitRailApproaches {
            throat_ends_m: RailThroatEnds { a: la, b: lb },
            approaches,
        },
        deflected_corridors,
    ))
}
