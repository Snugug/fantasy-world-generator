//! Continuous urban riverbank stone embankments (`CityWaterKind::Quay`).

use super::is_near_road_or_rail_corridor::WallsAndWaterIsNearRoadOrRailCorridor;
use crate::core::{encode_meter_polyline, CityWaterKind, CityWaterLine, SettlementScaleBand};
use crate::gen::city::geom_helpers::{ensure_closed_unique_ring, ensure_winding, Pt};
use crate::gen::city::site_context::get_world_water_index::LocalRiverRun;
use crate::gen::city::site_context::CitySiteContext;

/// Sweeps a dry stone quay apron ribbon inland along a bank polyline.
fn sweep_bank_quay_ribbon(pts: &[Pt], width_m: f64, inland_sign: f64) -> Option<Vec<Pt>> {
    let n = pts.len();
    if n < 2 {
        return None;
    }
    let mut edge_a = Vec::with_capacity(n);
    let mut edge_b = Vec::with_capacity(n);
    for i in 0..n {
        let prev = pts[i.saturating_sub(1)];
        let cur = pts[i];
        let next = pts[(i + 1).min(n - 1)];
        let dx = next[0] - prev[0];
        let dy = next[1] - prev[1];
        let l = crate::math::len2(dx, dy).max(1.0);
        let nx = (-dy / l) * inland_sign;
        let ny = (dx / l) * inland_sign;
        edge_a.push(cur);
        edge_b.push([cur[0] + nx * width_m, cur[1] + ny * width_m]);
    }
    edge_b.reverse();
    edge_a.extend(edge_b);
    ensure_closed_unique_ring(&ensure_winding(&edge_a, true), 6.0)
}

/// One bank of a river run being embanked: which side, how wide the quay and how far out.
#[derive(Clone, Copy)]
struct BankSide {
    sgn: f64,
    quay_w: f64,
    reach_r: f64,
}

/// Emits the quay line and ribbon gathered so far (if it has two points) and starts afresh.
fn flush_bank_quay(cur: &mut Vec<Pt>, part: &mut WallsAndWaterIsNearRoadOrRailCorridor<'_, '_>, side: BankSide) {
    let BankSide { sgn, quay_w, .. } = side;
    if cur.len() >= 2 {
        part.water_lines.push(CityWaterLine {
            id: part.water_line_id,
            kind: CityWaterKind::Quay,
            coords: encode_meter_polyline(cur),
            width_meters: quay_w,
            min_zoom: 10,
        });
        part.water_line_id += 1;
        if let Some(ribbon) = sweep_bank_quay_ribbon(cur, quay_w, sgn) {
            part.push_water_area(CityWaterKind::Quay, &ribbon, 11, None);
        }
    }
    cur.clear();
}

/// Whether the way from `a` to `b` keeps `clear_m` off every road and rail corridor.
fn bank_step_clear(part: &WallsAndWaterIsNearRoadOrRailCorridor<'_, '_>, a: Pt, b: Pt, clear_m: f64) -> bool {
    let d = crate::math::len2(b[0] - a[0], b[1] - a[1]);
    let steps = ((d / 12.0).ceil() as usize).clamp(1, 16);
    for s in 1..=steps {
        let t = s as f64 / steps as f64;
        let sx = a[0] + (b[0] - a[0]) * t;
        let sy = a[1] + (b[1] - a[1]) * t;
        if part.is_near_road_or_rail_corridor(sx, sy, clear_m) {
            return false;
        }
    }
    true
}

/// The quay point on this bank beside vertex `i` of the run, when the channel is wide enough
/// there, within reach of the centre and short of the mouth.
fn bank_quay_point(part: &WallsAndWaterIsNearRoadOrRailCorridor<'_, '_>, run: &LocalRiverRun, i: usize, side: BankSide) -> Option<Pt> {
    let (cx, cy) = (part.cx, part.cy);
    let BankSide { sgn, reach_r, .. } = side;
    let p = run.pts[i];
    let d_center = crate::math::len2(p[0] - cx, p[1] - cy);
    let mb = run.mouth_blends.get(i).copied().unwrap_or(0.0);
    let raw_hw = run.half_widths_m.get(i).copied().unwrap_or(run.half_width_m);
    // Gate stone river quays/embankments on real channel width (`>= 24 m`) so narrow
    // headwater creeks flow naturally through town without over-engineered quay strips.
    if raw_hw * 2.0 < 24.0 || d_center > reach_r || mb >= 0.45 {
        return None;
    }
    let prev = run.pts[i.saturating_sub(1)];
    let next = run.pts[(i + 1).min(run.pts.len() - 1)];
    let dx = next[0] - prev[0];
    let dy = next[1] - prev[1];
    let l = crate::math::len2(dx, dy).max(1.0);
    let nx = (-dy / l) * sgn;
    let ny = (dx / l) * sgn;
    let hw = raw_hw;
    let cand = [p[0] + nx * (hw + 2.5), p[1] + ny * (hw + 2.5)];
    Some(cand)
}

/// Embanks one side of a river run, breaking the quay wherever a point fails.
fn embank_side(part: &mut WallsAndWaterIsNearRoadOrRailCorridor<'_, '_>, ctx: &CitySiteContext, run: &LocalRiverRun, side: BankSide) {
    let quay_w = side.quay_w;
    let mut cur: Vec<Pt> = Vec::new();
    for i in 0..run.pts.len() {
        let Some(cand) = bank_quay_point(part, run, i, side) else {
            flush_bank_quay(&mut cur, part, side);
            continue;
        };
        let clear_m = 12.0 + quay_w;
        let prev_ok = cur.last().is_none_or(|&prev_pt| bank_step_clear(part, prev_pt, cand, clear_m));
        if ctx.is_dry(cand[0], cand[1], 0.0)
            && !ctx.queries.near_ocean_coast(cand[0], cand[1], 60.0)
            && !part.is_near_road_or_rail_corridor(cand[0], cand[1], clear_m)
            && prev_ok
        {
            cur.push(cand);
        } else {
            flush_bank_quay(&mut cur, part, side);
        }
    }
    flush_bank_quay(&mut cur, part, side);
}

/// Emits continuous stone `Quay` riverbank embankments along built-up urban river reaches inside
/// `base_radius_m * 0.90` on allowed dry banks (clear of ocean mouths).
pub(crate) fn emit_urban_river_embankments(
    part: &mut WallsAndWaterIsNearRoadOrRailCorridor<'_, '_>,
    ctx: &CitySiteContext,
) {
    if !ctx.has_rivers() || part.scale_band == SettlementScaleBand::Village {
        return;
    }
    let reach_r = part.base_radius_m * 0.88;
    let quay_w = match part.scale_band {
        SettlementScaleBand::Metropolis => 9.0,
        SettlementScaleBand::City => 7.5,
        _ => 6.0,
    };

    for run in &ctx.local_river_runs {
        if run.pts.len() < 2 {
            continue;
        }
        for sgn in [-1.0f64, 1.0] {
            embank_side(part, ctx, run, BankSide { sgn, quay_w, reach_r });
        }
    }
}
