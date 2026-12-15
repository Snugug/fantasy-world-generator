//! Finalization stage of `hydrology_step3`: strict topological ordering (parents before tributaries)
//! with a fresh `finalized_grid` (zero stale segments, zero self-collision), world-grid-aware sinuous
//! deltas, rendered-shoreline alignment & coastal lasso unwinding, post-Phase-3 crossing guards,
//! global post-finalization oxbow sweeping, freshwater-lake reconciliation, valley incision, and waterfalls.

use super::branching::generate_river_branching;
use super::cell_runoff::HydrologyCellRunoff;
use super::confluence_hydraulics::{
    collect_parent_confluence_verts, enforce_parent_confluence_continuity, enforce_tributary_confluence_widths,
    project_confluence_targets, reconcile_freshwater_lakes, topological_order_stems,
};
use super::confluence_join::attach_acute_confluence_to_parent;
use super::hydro_static::HydroStaticData;
use super::major_basins::HydrologyMajorBasins;
use super::meander_resample::compute_slopes_and_widths_capped;
use super::outlets_and_banks::build_outlets_and_trunk_polygons;
use super::river_grid::{prune_local_self_crossings, relax_sharp_bends, ExcisedOxbow, RiverSpatialGrid};
use super::shoreline_entry::align_river_endpoints;
use super::step3_delta::apply_or_fallback_delta;
use super::step3_guard::{
    enforce_post_phase3_crossing_guard, register_and_pack_river, smooth_post_branching_seams,
    sweep_all_pending_oxbows, unpack_river_pts, PendingOxbows,
};
use super::terrain_surface::HydroSurface;
use super::valley_incision::incise_all_river_valleys;
use super::waterfalls::{detect_waterfalls, predetect_knickpoint_verts};
use crate::core::{RiverMouthKind, WorldState};
use crate::gen::spline::Point2D;
use crate::gen::terrain_ground::TerrainGround;
use rustc_hash::{FxHashMap, FxHashSet};

pub struct EvolvedMainStem {
    pub id: u32,
    pub name: String,
    pub pts: Vec<Point2D>,
    pub flux: Vec<f64>,
    pub widths: Vec<f64>,
    pub slopes: Vec<f64>,
    pub source_lake_wid: Option<i32>,
    pub mouth_wid: i32,
    pub mouth_kind: RiverMouthKind,
    pub parent_river_id: Option<u32>,
    pub confluence_vertex_index: Option<u32>,
    pub confluence_approx_target: Option<Point2D>,
    pub excised_oxbows: Vec<ExcisedOxbow>,
}

/// Finalizes all evolved rivers in strict topological order (parents before tributaries) using a
/// brand-new `finalized_grid`, sweeps globally-disjoint oxbows, reconciles freshwater lakes,
/// incises valleys, and detects 4-regime waterfalls.
#[allow(clippy::too_many_arguments)]
pub fn finalize_evolved_rivers(
    state: &mut WorldState,
    tg: &mut TerrainGround,
    hydro_static: &HydroStaticData,
    mb: &mut HydrologyMajorBasins,
    cr: &mut HydrologyCellRunoff,
    evolved: Vec<EvolvedMainStem>,
    _pending_deltas: &[(usize, i32)],
    river_nav_threshold: f64,
) {
    let order = topological_order_stems(&evolved);
    let mut conf_hints_by_parent: FxHashMap<u32, Vec<usize>> = FxHashMap::default();
    let mut conf_targets_by_parent: FxHashMap<u32, Vec<Point2D>> = FxHashMap::default();
    let mut first_conf_by_parent: FxHashMap<u32, usize> = FxHashMap::default();
    let pinned_offset = cr.rivers.len() - evolved.len();
    let mut finalized_slot_by_id: FxHashMap<u32, usize> = FxHashMap::default();
    let mut delta_apex_by_id: FxHashMap<u32, usize> = FxHashMap::default();
    let mut dropped_slots: FxHashSet<usize> = FxHashSet::default();
    let mut pending_oxbows: Vec<PendingOxbows> = Vec::new();

    // Brand-new empty spatial grid: ONLY finalized stems & channels are inserted after finalization!
    let mut finalized_grid = RiverSpatialGrid::new(&state.meta.bounds, 256, 192);
    for pi in 0..pinned_offset {
        let ppts = unpack_river_pts(&cr.rivers[pi]);
        finalized_grid.insert_polyline(pi, &ppts);
        finalized_slot_by_id.insert(cr.rivers[pi].id, pi);
    }

    {
        let surf = HydroSurface::from_static(state, tg, &mb.filled, &cr.downhill, hydro_static);
        for ev in &evolved {
            let (first_c, all_c) = collect_parent_confluence_verts(&surf, ev, &evolved);
            if let Some(fc) = first_c {
                first_conf_by_parent.insert(ev.id, fc);
            }
            if !all_c.is_empty() {
                conf_hints_by_parent.insert(ev.id, all_c);
            }
            if let Some(pid) = ev.parent_river_id {
                if let Some(tp) = ev.confluence_approx_target.or_else(|| ev.pts.last().copied()) {
                    conf_targets_by_parent.entry(pid).or_default().push(tp);
                }
            }
        }
        let mut evolved_opt: Vec<Option<EvolvedMainStem>> = evolved.into_iter().map(Some).collect();

        for ei in order {
            let Some(mut ev) = evolved_opt[ei].take() else { continue };
            let r_slot = pinned_offset + ei;

            // Phase 1: Full finalized-parent acute confluence re-routing against clean `finalized_grid`.
            let mut parent_slot_opt = None;
            if let Some(pid) = ev.parent_river_id {
                let Some(&p_slot) = finalized_slot_by_id.get(&pid) else {
                    dropped_slots.insert(r_slot);
                    continue;
                };
                let hint_v = ev.confluence_vertex_index.unwrap_or(1) as usize;
                let max_pv = delta_apex_by_id.get(&pid).map(|a| a.saturating_sub(2));
                let Some(res) = attach_acute_confluence_to_parent(
                    &surf,
                    &finalized_grid,
                    &cr.rivers,
                    p_slot,
                    hint_v,
                    max_pv,
                    &mut ev.pts,
                    &mut ev.flux,
                ) else {
                    dropped_slots.insert(r_slot);
                    continue;
                };
                ev.parent_river_id = Some(res.parent_river_id);
                ev.confluence_vertex_index = Some(res.confluence_vertex_index);
                parent_slot_opt = Some(res.parent_slot);
            }

            let first_conf = first_conf_by_parent.get(&ev.id).copied();
            let mut conf_verts = conf_hints_by_parent.get(&ev.id).cloned().unwrap_or_default();
            let (_, slopes, mut widths) = compute_slopes_and_widths_capped(
                &surf,
                &ev.pts,
                &ev.flux,
                ev.source_lake_wid.is_some(),
                first_conf,
            );
            enforce_parent_confluence_continuity(&mut widths, &conf_verts);
            if let (Some(p_slot), Some(cvi)) = (parent_slot_opt, ev.confluence_vertex_index) {
                enforce_tributary_confluence_widths(&cr.rivers[p_slot], cvi as usize, &mut widths, surf.map_width_km);
            }
            ev.slopes = slopes;
            ev.widths = widths;

            // Phase 2: Align rendered-shoreline lake source & ocean/lake mouth + unwind coastal lassos.
            let mut mouth_blends = vec![0.0_f64; ev.pts.len()];
            let pre_last_conf = conf_verts.iter().copied().max();
            let align = align_river_endpoints(
                &surf,
                &finalized_grid,
                &mut ev.pts,
                &mut ev.flux,
                &mut ev.widths,
                &mut ev.slopes,
                &mut mouth_blends,
                ev.source_lake_wid,
                ev.mouth_wid,
                ev.mouth_kind,
                pre_last_conf,
            );

            // Phase 3: Full-range self-crossing removal & sharp-bend relaxation (`> 66°`) BEFORE sweeping!
            prune_local_self_crossings(&mut ev.pts, &mut ev.flux, &mut ev.widths, &mut mouth_blends);
            relax_sharp_bends(&surf, &mut ev.pts, &mut ev.flux, &mut ev.widths, &mut mouth_blends, 66.0);
            ev.slopes.resize(ev.pts.len(), 0.0005);

            // Phase 3b: Global post-Phase-3 crossing guard & exact parent endpoint lock.
            if !enforce_post_phase3_crossing_guard(
                &surf,
                &finalized_grid,
                &cr.rivers,
                &delta_apex_by_id,
                &mut ev,
                &mut mouth_blends,
                parent_slot_opt,
                first_conf,
            ) {
                dropped_slots.insert(r_slot);
                continue;
            }

            // Phase 3c: Recompute `conf_verts` & `last_conf` on POST-Phase-3 `ev.pts` before deltas & branching!
            if let Some(targets) = conf_targets_by_parent.get(&ev.id) {
                conf_verts = project_confluence_targets(&surf, &ev.pts, targets);
            }
            let last_conf = conf_verts.iter().copied().max();

            // Phase 4: Pre-detect knickpoints, build world-grid-aware delta, and build branching!
            let wf_verts = predetect_knickpoint_verts(&surf, &ev.pts, &ev.flux);
            let delta_out = apply_or_fallback_delta(
                &surf,
                &finalized_grid,
                &cr.rivers,
                &mut delta_apex_by_id,
                r_slot,
                &mut ev,
                &mut mouth_blends,
                first_conf,
                last_conf,
                river_nav_threshold,
                &mut mb.rng,
            );
            if !delta_out.keep_river {
                dropped_slots.insert(r_slot);
                continue;
            }
            let used_delta = delta_out.used_delta;
            let delta_apex_idx = delta_out.delta_apex_idx;
            let mut mouth_opening_span = delta_out.mouth_opening_span;
            let mut all_channels = delta_out.channels;
            let mut all_polys = delta_out.water_polygons;

            let branch_out = generate_river_branching(
                &surf,
                &mut ev.pts,
                &ev.flux,
                &mut ev.widths,
                &ev.slopes,
                &wf_verts,
                &conf_verts,
                river_nav_threshold,
                &mut mb.rng,
            );
            all_channels.extend(branch_out.channels);
            all_polys.extend(branch_out.water_polygons);

            smooth_post_branching_seams(&surf, &finalized_grid, &mut ev.pts);

            let mut covered = branch_out.poly_covered;
            if let Some(apex) = delta_apex_idx {
                let tail_start = apex.min(covered.len());
                for c_flag in &mut covered[tail_start..] {
                    *c_flag = true;
                }
            }

            // Phase 5: Sweep continuous trunk + outlet polygons (NEVER mutates `pts`!).
            let out = build_outlets_and_trunk_polygons(
                &surf,
                &ev.pts,
                &ev.flux,
                &mut ev.widths,
                &covered,
                &branch_out.bank_overrides,
                branch_out.trunk_islands,
                align.prepended_lake_start,
                ev.source_lake_wid,
                ev.mouth_wid,
                ev.mouth_kind,
                align.shore_outward_normal,
                &mut mb.rng,
            );
            if !used_delta {
                mouth_blends = out.mouth_blends;
                mouth_opening_span = out.mouth_opening_span;
            } else {
                mouth_blends.resize(ev.pts.len(), 1.0);
                if let Some(last) = mouth_blends.last_mut() {
                    *last = (*last).max(0.98);
                }
            }
            all_polys.extend(out.water_polygons);

            // Phase 6: Register finalized stem & channels into clean `finalized_grid` and pack `River`.
            let ev_id = ev.id;
            cr.rivers[r_slot] = register_and_pack_river(
                ev,
                r_slot,
                mouth_blends,
                mouth_opening_span,
                align.source_opening_span,
                all_channels,
                all_polys,
                &mut finalized_grid,
                &mut pending_oxbows,
            );
            finalized_slot_by_id.insert(ev_id, r_slot);
        }

        // Phase 6b: Global post-finalization oxbow sweep against COMPLETE `finalized_grid` & ALL water polygons!
        sweep_all_pending_oxbows(&surf, &finalized_grid, &mut cr.rivers, &dropped_slots, pending_oxbows);
    }

    if !dropped_slots.is_empty() {
        let mut idx = 0usize;
        cr.rivers.retain(|_| {
            let keep = !dropped_slots.contains(&idx);
            idx += 1;
            keep
        });
    }

    // Phase 6c: Reconcile FreshwaterLake waterbodies (100% must have >= 1 finalized outlet river).
    reconcile_freshwater_lakes(&mut state.waterbodies, &cr.rivers);

    // Phase 7: Multi-pass topological valley incision across ALL stems + channels with incremental ground refresh!
    incise_all_river_valleys(state, tg, hydro_static, &cr.rivers);

    // Phase 8: Continuous incised-profile 4-regime waterfall detection on incrementally refreshed `TerrainGround`.
    let waterfalls = {
        let surf = HydroSurface::from_static(state, tg, &mb.filled, &cr.downhill, hydro_static);
        detect_waterfalls(&surf, &cr.rivers)
    };
    state.set_waterfalls(waterfalls);
}
