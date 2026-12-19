//! Phase 4 delta construction, apex smoothing, and Estuary/Lake fallback guard for `finalize_rivers`.

use super::delta_network::build_organic_delta;
use super::river_grid::{prune_local_self_crossings, relax_sharp_bends, RiverSpatialGrid};
use super::shoreline_entry::align_river_endpoints;
use super::finalize_rivers::EvolvedMainStem;
use super::crossing_guard::CrossingGuard;
use super::terrain_surface::HydroSurface;
use crate::core::{Prng, River, RiverChannel, RiverMouthKind, RiverWaterPolygon};
use crate::gen::spline::Point2D;
use rustc_hash::FxHashMap;

pub(super) struct DeltaApplyOutcome {
    pub(super) keep_river: bool,
    pub(super) used_delta: bool,
    pub(super) delta_apex_idx: Option<usize>,
    pub(super) mouth_opening_span: Option<[[f64; 2]; 2]>,
    pub(super) channels: Vec<RiverChannel>,
    pub(super) water_polygons: Vec<RiverWaterPolygon>,
}

/// Attempts world-grid-aware organic delta construction on a `Delta` river; if unsuitable,
/// falls back cleanly to an aligned `Estuary`/`Lake` mouth with full crossing-guard validation.
#[allow(clippy::too_many_arguments)]
pub(super) fn apply_or_fallback_delta(
    surf: &HydroSurface<'_>,
    finalized_grid: &RiverSpatialGrid,
    rivers: &[River],
    delta_apex_by_id: &mut FxHashMap<u32, usize>,
    r_slot: usize,
    ev: &mut EvolvedMainStem,
    mouth_blends: &mut Vec<f64>,
    first_conf: Option<usize>,
    last_conf: Option<usize>,
    river_nav_threshold: f64,
    rng: &mut Prng,
) -> DeltaApplyOutcome {
    let mut out = DeltaApplyOutcome {
        keep_river: true,
        used_delta: false,
        delta_apex_idx: None,
        mouth_opening_span: None,
        channels: Vec::new(),
        water_polygons: Vec::new(),
    };
    if ev.mouth_kind != RiverMouthKind::Delta || ev.mouth_wid < 0 || ev.pts.len() < 12 {
        return out;
    }

    let p_in = ev.pts[ev.pts.len().saturating_sub(2)];
    let p_out = *ev.pts.last().unwrap();
    let shore_pt = surf
        .find_coastline_crossing(p_in, p_out, ev.mouth_wid)
        .map(|(p, _, _)| p)
        .unwrap_or(p_out);
    if let Some(delta) = build_organic_delta(
        surf,
        finalized_grid,
        r_slot,
        &ev.pts,
        &ev.flux,
        &ev.widths,
        ev.mouth_wid,
        shore_pt,
        last_conf,
        river_nav_threshold,
        rng,
    ) {
        out.delta_apex_idx = Some(delta.apex_idx);
        delta_apex_by_id.insert(ev.id, delta.apex_idx);
        ev.pts.truncate(delta.apex_idx);
        ev.flux.truncate(delta.apex_idx);
        ev.widths.truncate(delta.apex_idx);
        ev.slopes.truncate(delta.apex_idx);
        mouth_blends.truncate(delta.apex_idx);

        let mut run_flux = ev.flux.last().copied().unwrap_or(0.0);
        ev.pts.extend(delta.main_tail_pts);
        for f in delta.main_tail_flux {
            run_flux = run_flux.max(f);
            ev.flux.push(run_flux);
        }
        ev.widths.extend(delta.main_tail_widths);
        ev.slopes.resize(ev.pts.len(), 0.0005);
        mouth_blends.extend(delta.main_tail_blends);

        soften_delta_apex_kink(surf, &mut ev.pts, delta.apex_idx);

        out.mouth_opening_span = delta.main_opening_span;
        out.channels = delta.channels;
        out.water_polygons = delta.water_polygons;
        out.used_delta = true;
    } else {
        let guard = CrossingGuard { surf, finalized_grid, rivers, delta_apex_by_id };
        if !fall_back_to_plain_mouth(&guard, ev, mouth_blends, first_conf, last_conf) {
            out.keep_river = false;
        }
    }
    out
}

/// Eases the vertex where the delta's main arm was spliced onto the trunk if the stem turns
/// more than 70° there.
fn soften_delta_apex_kink(surf: &HydroSurface<'_>, pts: &mut [Point2D], apex_idx: usize) {
    if apex_idx > 0 && apex_idx + 1 < pts.len() {
        let a = pts[apex_idx - 1];
        let b = pts[apex_idx];
        let c = pts[apex_idx + 1];
        let m_lon = surf.m_per_deg_lon(b[1]);
        let (ax, ay) = ((b[0] - a[0]) * m_lon, (b[1] - a[1]) * surf.m_per_deg_lat);
        let (bx, by) = ((c[0] - b[0]) * m_lon, (c[1] - b[1]) * surf.m_per_deg_lat);
        let deg = ((ax * bx + ay * by) / (crate::math::len2(ax, ay).max(1.0) * crate::math::len2(bx, by).max(1.0)))
            .clamp(-1.0, 1.0)
            .acos()
            .to_degrees();
        if deg > 70.0 {
            pts[apex_idx] = [
                0.25 * a[0] + 0.50 * b[0] + 0.25 * c[0],
                0.25 * a[1] + 0.50 * b[1] + 0.25 * c[1],
            ];
        }
    }
}

/// Turns a would-be delta into an aligned `Estuary`/`Lake` mouth and re-runs the crossing guard.
/// Returns `false` if the river must be dropped.
fn fall_back_to_plain_mouth(
    guard: &CrossingGuard<'_>,
    ev: &mut EvolvedMainStem,
    mouth_blends: &mut Vec<f64>,
    first_conf: Option<usize>,
    last_conf: Option<usize>,
) -> bool {
    let surf = guard.surf;
    ev.mouth_kind = if ev.mouth_wid == 0 {
        RiverMouthKind::Estuary
    } else {
        RiverMouthKind::Lake
    };
    let _ = align_river_endpoints(
        surf,
        guard.finalized_grid,
        &mut ev.pts,
        &mut ev.flux,
        &mut ev.widths,
        &mut ev.slopes,
        mouth_blends,
        None,
        ev.mouth_wid,
        ev.mouth_kind,
        last_conf,
    );
    prune_local_self_crossings(&mut ev.pts, &mut ev.flux, &mut ev.widths, mouth_blends);
    relax_sharp_bends(surf, &mut ev.pts, &mut ev.flux, &mut ev.widths, mouth_blends, 66.0);
    ev.slopes.resize(ev.pts.len(), 0.0005);
    guard.enforce(ev, mouth_blends, None, first_conf)
}
