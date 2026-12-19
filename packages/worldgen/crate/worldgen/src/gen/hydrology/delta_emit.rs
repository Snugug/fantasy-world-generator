//! Coastal mouth spacing enforcement, dead-end distributary pruning, and polygon/channel emission
//! for planar river deltas.

use super::bank_polygons::sweep_river_ribbon;
use super::delta_clearance::{arm_retouches_existing, ExistingDeltaArm};
use super::delta_network::DeltaResult;
use super::delta_profile::{build_delta_mouth_bars, weld_delta_arm_to_parent};
use super::terrain_surface::HydroSurface;
use super::water_boundary_index::mouth_target_for_waterbody;
use crate::core::{Prng, RiverChannel, RiverChannelKind};
use crate::gen::spline::Point2D;
use fmg_js::jsb::Float32Array;

pub(super) struct BuiltDeltaArm {
    pub(super) pts: Vec<Point2D>,
    pub(super) flux: f64,
    pub(super) widths: Vec<f64>,
    pub(super) blends: Vec<f64>,
    pub(super) parent_collar: Vec<(Point2D, f64)>,
    pub(super) shore_pt: Option<Point2D>,
    pub(super) opening_span: Option<[[f64; 2]; 2]>,
    pub(super) is_primary: bool,
    pub(super) is_dominant: bool,
    pub(super) reaches_water: bool,
    pub(super) parent_idx: Option<usize>,
    pub(super) alive: bool,
}

#[allow(clippy::too_many_arguments)]
pub(super) fn finalize_and_emit_delta(
    surf: &HydroSurface<'_>,
    _pts: &[Point2D],
    apex_idx: usize,
    mouth_wid: i32,
    nav_threshold: f64,
    mut built_arms: Vec<BuiltDeltaArm>,
    rng: &mut Prng,
) -> Option<DeltaResult> {
    enforce_coastal_mouth_spacing(surf, &mut built_arms);
    enforce_sibling_arm_clearance(surf, &mut built_arms);
    prune_dead_end_arms(&mut built_arms);
    built_arms.retain(|a| a.alive);

    let coastal_count = built_arms.iter().filter(|a| a.reaches_water).count();
    if coastal_count < 2 || !built_arms.iter().any(|a| a.is_primary && a.reaches_water) {
        return None;
    }

    let mut delta = DeltaResult {
        apex_idx,
        main_tail_pts: Vec::new(),
        main_tail_flux: Vec::new(),
        main_tail_widths: Vec::new(),
        main_tail_blends: Vec::new(),
        main_opening_span: None,
        channels: Vec::new(),
        water_polygons: Vec::new(),
    };
    let mouth_target = mouth_target_for_waterbody(&surf.state.waterbodies, mouth_wid);

    for arm in &built_arms {
        let (sweep_pts, lhw, sweep_blends) = weld_delta_arm_to_parent(
            surf,
            &arm.pts,
            &arm.widths,
            &arm.blends,
            &arm.parent_collar,
            arm.is_dominant,
        );
        let islands = build_delta_mouth_bars(surf, &sweep_pts, &arm.widths, arm.reaches_water, rng);
        if let Some(poly) = sweep_river_ribbon(surf, &sweep_pts, &lhw, &lhw, &sweep_blends, mouth_target, islands) {
            delta.water_polygons.push(poly);
        }

        if arm.is_primary {
            append_primary_arm_to_main_tail(&mut delta, arm);
        } else {
            delta.channels.push(pack_delta_arm_channel(arm, mouth_wid, nav_threshold));
        }
    }

    if delta.main_tail_pts.len() < 3 {
        return None;
    }
    let main_len: f64 = delta.main_tail_pts.windows(2).map(|w| surf.dist_m(w[0], w[1])).sum();
    let main_str = surf.dist_m(delta.main_tail_pts[0], *delta.main_tail_pts.last().unwrap()).max(1.0);
    if main_len >= 4_500.0 && main_len / main_str < 1.038 {
        return None;
    }
    // Guarantee smooth <= 9% per-vertex width transition across the assembled primary tail
    // (even after `prune_local_self_crossings` or multi-depth concatenation!).
    for k in 1..delta.main_tail_widths.len() {
        let prev = delta.main_tail_widths[k - 1].max(24.0);
        delta.main_tail_widths[k] = delta.main_tail_widths[k].clamp(prev * 0.91, prev * 1.09);
    }
    Some(delta)
}

/// Enforce minimum coastal mouth spacing `>= max(2.8 * (w1 + w2), 1650 m)` (keeping primary + widest mouths).
fn enforce_coastal_mouth_spacing(surf: &HydroSurface<'_>, built_arms: &mut [BuiltDeltaArm]) {
    let mut coastal_idxs: Vec<usize> = (0..built_arms.len())
        .filter(|&i| built_arms[i].reaches_water && built_arms[i].shore_pt.is_some())
        .collect();
    coastal_idxs.sort_by(|&a, &b| {
        built_arms[b]
            .is_primary
            .cmp(&built_arms[a].is_primary)
            .then_with(|| built_arms[b].flux.total_cmp(&built_arms[a].flux))
    });
    let mut accepted_mouths: Vec<(Point2D, f64)> = Vec::new();
    for idx in coastal_idxs {
        let sp = built_arms[idx].shore_pt.unwrap();
        let w = *built_arms[idx].widths.last().unwrap_or(&80.0);
        let too_close = accepted_mouths.iter().any(|&(mp, mw)| {
            let min_sep = (2.8 * (w + mw)).max(1650.0);
            surf.dist_m(sp, mp) < min_sep
        });
        if too_close && !built_arms[idx].is_primary {
            built_arms[idx].alive = false;
        } else {
            accepted_mouths.push((sp, w));
        }
    }
}

/// Enforce finite-width non-collar sibling arm clearance across all surviving arms (keeping primary & highest-flux).
fn enforce_sibling_arm_clearance(surf: &HydroSurface<'_>, built_arms: &mut [BuiltDeltaArm]) {
    let mut keep_order: Vec<usize> = (0..built_arms.len()).filter(|&i| built_arms[i].alive).collect();
    keep_order.sort_by(|&a, &b| {
        built_arms[b]
            .is_primary
            .cmp(&built_arms[a].is_primary)
            .then_with(|| built_arms[b].flux.total_cmp(&built_arms[a].flux))
    });
    let mut accepted_idxs: Vec<usize> = Vec::new();
    for idx in keep_order {
        if !built_arms[idx].is_primary && !accepted_idxs.is_empty() {
            let existing: Vec<ExistingDeltaArm<'_>> = accepted_idxs
                .iter()
                .map(|&ai| ExistingDeltaArm { pts: &built_arms[ai].pts, widths: &built_arms[ai].widths })
                .collect();
            let fork_start = built_arms[idx].pts[0];
            if arm_retouches_existing(surf, &built_arms[idx].pts, &built_arms[idx].widths, fork_start, &existing) {
                built_arms[idx].alive = false;
                continue;
            }
        }
        accepted_idxs.push(idx);
    }
}

/// Prune ANY dead-end inland leaf distributary that never reached open water.
fn prune_dead_end_arms(built_arms: &mut [BuiltDeltaArm]) {
    loop {
        let mut child_alive = vec![false; built_arms.len()];
        for arm in built_arms.iter() {
            if arm.alive {
                if let Some(p) = arm.parent_idx {
                    child_alive[p] = true;
                }
            }
        }
        let mut pruned = false;
        for i in 0..built_arms.len() {
            if built_arms[i].alive && !built_arms[i].reaches_water && !child_alive[i] {
                built_arms[i].alive = false;
                pruned = true;
            }
        }
        if !pruned {
            break;
        }
    }
}

/// Appends a primary arm to the delta's main tail (skipping its first vertex when the tail
/// already ends there) and takes over its mouth opening span.
fn append_primary_arm_to_main_tail(delta: &mut DeltaResult, arm: &BuiltDeltaArm) {
    let skip = if delta.main_tail_pts.is_empty() { 0 } else { 1 };
    for k in skip..arm.pts.len() {
        delta.main_tail_pts.push(arm.pts[k]);
        delta.main_tail_flux.push(arm.flux);
        delta.main_tail_widths.push(arm.widths[k]);
        delta.main_tail_blends.push(arm.blends[k]);
    }
    if arm.opening_span.is_some() {
        delta.main_opening_span = arm.opening_span;
    }
}

/// Packs a secondary distributary as a `Delta` river channel.
fn pack_delta_arm_channel(arm: &BuiltDeltaArm, mouth_wid: i32, nav_threshold: f64) -> RiverChannel {
    let mut coords = Vec::with_capacity(arm.pts.len() * 2);
    for p in &arm.pts {
        coords.push(p[0] as f32);
        coords.push(p[1] as f32);
    }
    RiverChannel {
        kind: RiverChannelKind::Delta,
        coordinates: Float32Array::from(coords),
        discharge_at_vertex: Float32Array::from(vec![arm.flux as f32; arm.pts.len()]),
        width_meters_at_vertex: Float32Array::from(arm.widths.iter().map(|&w| w as f32).collect::<Vec<_>>()),
        mouth_blend_at_vertex: Some(Float32Array::from(arm.blends.iter().map(|&b| b as f32).collect::<Vec<_>>())),
        mouth_waterbody_id: if arm.reaches_water { mouth_wid } else { -1 },
        mouth_opening_span: arm.opening_span,
        navigable: arm.reaches_water && arm.flux >= nav_threshold,
    }
}
