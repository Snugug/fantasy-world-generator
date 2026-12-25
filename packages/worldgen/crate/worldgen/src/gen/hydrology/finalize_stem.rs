//! Finalization of one evolved main stem against the rivers finalized before it: confluence
//! re-routing, shoreline alignment, crossing guards, delta and branching, and trunk sweeping.
//! Nothing here changes the finalized rivers: the finished stem is handed back to be registered.

use super::branching::{generate_river_branching, ChainMarks};
use super::confluence_hydraulics::{
    collect_parent_confluence_verts, enforce_parent_confluence_continuity, enforce_tributary_confluence_widths,
    project_confluence_targets,
};
use super::confluence_join::{attach_acute_confluence_to_parent, ParentJoinHint};
use super::meander_resample::compute_slopes_and_widths_capped;
use super::outlets_and_banks::{build_outlets_and_trunk_polygons, TrunkCover, StemEnds};
use super::river_grid::{prune_local_self_crossings, relax_sharp_bends, RiverSpatialGrid};
use super::shoreline_entry::{align_river_endpoints, EndpointAlignResult, StemArrays};
use super::stem_delta::{apply_or_fallback_delta, ConfluenceSpan, DeltaWorld};
use super::finalize_rivers::EvolvedMainStem;
use super::crossing_guard::{smooth_post_branching_seams, CrossingGuard};
use super::terrain_surface::HydroSurface;
use super::waterfalls::predetect_knickpoint_verts;
use crate::core::{create_prng, derive_seed, Prng, River, RiverChannel, RiverIslandKind, RiverWaterPolygon};
use crate::gen::spline::Point2D;
use rustc_hash::FxHashMap;

/// Where tributaries join each evolved stem, gathered before any stem is finalized and keyed by
/// the parent's river id.
pub(super) struct ConfluenceHints {
    hints_by_parent: FxHashMap<u32, Vec<usize>>,
    targets_by_parent: FxHashMap<u32, Vec<Point2D>>,
    first_by_parent: FxHashMap<u32, usize>,
}

impl ConfluenceHints {
    /// Collects every evolved stem's confluence vertices and its tributaries' join targets.
    pub(super) fn collect(surf: &HydroSurface<'_>, evolved: &[EvolvedMainStem]) -> Self {
        let mut conf_hints_by_parent: FxHashMap<u32, Vec<usize>> = FxHashMap::default();
        let mut conf_targets_by_parent: FxHashMap<u32, Vec<Point2D>> = FxHashMap::default();
        let mut first_conf_by_parent: FxHashMap<u32, usize> = FxHashMap::default();
        for ev in evolved {
            let (first_c, all_c) = collect_parent_confluence_verts(surf, ev, evolved);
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
        ConfluenceHints {
            hints_by_parent: conf_hints_by_parent,
            targets_by_parent: conf_targets_by_parent,
            first_by_parent: first_conf_by_parent,
        }
    }
}

/// A stem routed onto its parent and shoreline (Phases 1–3c), ready for its water to be built.
struct RoutedStem {
    mouth_blends: Vec<f64>,
    align: EndpointAlignResult,
    conf_verts: Vec<usize>,
    first_conf: Option<usize>,
}

/// The side channels and water polygons of a stem's delta and branches (Phase 4), with what the
/// trunk sweep needs to fit around them.
struct StemWater {
    used_delta: bool,
    delta_apex_idx: Option<usize>,
    mouth_opening_span: Option<[[f64; 2]; 2]>,
    channels: Vec<RiverChannel>,
    polys: Vec<RiverWaterPolygon>,
    covered: Vec<bool>,
    bank_overrides: Vec<Option<(f64, f64)>>,
    trunk_islands: Vec<(Vec<Point2D>, RiverIslandKind)>,
}

/// A finalized stem, ready to be registered among the finalized rivers and packed into its
/// `River`.
pub(super) struct FinalizedStem {
    pub(super) ev: EvolvedMainStem,
    pub(super) mouth_blends: Vec<f64>,
    pub(super) mouth_opening_span: Option<[[f64; 2]; 2]>,
    pub(super) source_opening_span: Option<[[f64; 2]; 2]>,
    pub(super) channels: Vec<RiverChannel>,
    pub(super) polys: Vec<RiverWaterPolygon>,
    /// The trunk vertex its delta starts at, if it built one.
    pub(super) delta_apex_idx: Option<usize>,
}

/// Finalizes one evolved stem against the rivers finalized before it, which it only reads:
/// `rivers` at their slots, `finalized_grid` holding their segments, and the two maps by river id.
pub(super) struct StemFinalizer<'a> {
    pub(super) surf: &'a HydroSurface<'a>,
    pub(super) rivers: &'a [River],
    pub(super) hydro_seed: u32,
    pub(super) finalized_grid: &'a RiverSpatialGrid,
    pub(super) river_nav_threshold: f64,
    pub(super) conf: &'a ConfluenceHints,
    pub(super) finalized_slot_by_id: &'a FxHashMap<u32, usize>,
    pub(super) delta_apex_by_id: &'a FxHashMap<u32, usize>,
}

impl StemFinalizer<'_> {
    /// Finalizes `ev`, the river of slot `r_slot`. `None` if the stem has to be dropped because it
    /// has no finalized parent or no crossing-free course.
    pub(super) fn finalize_stem(&self, mut ev: EvolvedMainStem, r_slot: usize) -> Option<FinalizedStem> {
        let routed = self.route_stem(&mut ev)?;
        let RoutedStem { mut mouth_blends, align, conf_verts, first_conf } = routed;
        let mut river_rng = create_prng(derive_seed(self.hydro_seed as f64, &format!("river-finalize:{}", ev.id)));
        let water =
            self.build_delta_and_branches(&mut ev, r_slot, &mut mouth_blends, &conf_verts, first_conf, &mut river_rng)?;
        Some(self.sweep_trunk(ev, mouth_blends, align, water, &mut river_rng))
    }

    /// Phases 1–3c: joins the stem to its finalized parent, sizes it, aligns its ends on the
    /// rendered shorelines and clears it of crossings. `None` if the stem must be dropped.
    fn route_stem(&self, ev: &mut EvolvedMainStem) -> Option<RoutedStem> {
        let surf = self.surf;
        // Phase 1: Full finalized-parent acute confluence re-routing against clean `finalized_grid`.
        let parent_slot_opt = self.attach_to_finalized_parent(ev)?;

        let first_conf = self.conf.first_by_parent.get(&ev.id).copied();
        let mut conf_verts = self.conf.hints_by_parent.get(&ev.id).cloned().unwrap_or_default();
        self.size_channel(ev, &conf_verts, first_conf, parent_slot_opt);

        // Phase 2: Align rendered-shoreline lake source & ocean/lake mouth + unwind coastal lassos.
        let mut mouth_blends = vec![0.0_f64; ev.pts.len()];
        let pre_last_conf = conf_verts.iter().copied().max();
        let align = align_river_endpoints(
            surf,
            self.finalized_grid,
            StemArrays {
                pts: &mut ev.pts,
                flux: &mut ev.flux,
                widths: &mut ev.widths,
                slopes: &mut ev.slopes,
                mouth_blends: &mut mouth_blends,
            },
            ev.source_lake_wid,
            ev.mouth_wid,
            ev.mouth_kind,
            pre_last_conf,
        );

        // Phase 3: Full-range self-crossing removal & sharp-bend relaxation (`> 66°`) BEFORE sweeping!
        prune_local_self_crossings(&mut ev.pts, &mut ev.flux, &mut ev.widths, &mut mouth_blends);
        relax_sharp_bends(surf, &mut ev.pts, &mut ev.flux, &mut ev.widths, &mut mouth_blends, 66.0);
        ev.slopes.resize(ev.pts.len(), 0.0005);

        // Phase 3b: Global post-Phase-3 crossing guard & exact parent endpoint lock.
        let guard = CrossingGuard {
            surf,
            finalized_grid: self.finalized_grid,
            rivers: self.rivers,
            delta_apex_by_id: self.delta_apex_by_id,
        };
        if !guard.enforce(ev, &mut mouth_blends, parent_slot_opt, first_conf) {
            return None;
        }

        // Phase 3c: Recompute `conf_verts` & `last_conf` on POST-Phase-3 `ev.pts` before deltas & branching!
        if let Some(targets) = self.conf.targets_by_parent.get(&ev.id) {
            conf_verts = project_confluence_targets(surf, &ev.pts, targets);
        }
        Some(RoutedStem { mouth_blends, align, conf_verts, first_conf })
    }

    /// Re-routes a tributary into its finalized parent at an acute angle. Returns the parent's
    /// slot (`Some(None)` for a stem with no parent), or `None` if the stem must be dropped
    /// because its parent was never finalized or cannot be joined.
    fn attach_to_finalized_parent(&self, ev: &mut EvolvedMainStem) -> Option<Option<usize>> {
        let Some(pid) = ev.parent_river_id else { return Some(None) };
        let &p_slot = self.finalized_slot_by_id.get(&pid)?;
        let hint_v = ev.confluence_vertex_index.unwrap_or(1) as usize;
        let max_pv = self.delta_apex_by_id.get(&pid).map(|a| a.saturating_sub(2));
        let res = attach_acute_confluence_to_parent(
            self.surf,
            self.finalized_grid,
            self.rivers,
            ParentJoinHint { parent_slot: p_slot, raw_v_hint: hint_v, max_parent_v: max_pv },
            &mut ev.pts,
            &mut ev.flux,
        )?;
        ev.parent_river_id = Some(res.parent_river_id);
        ev.confluence_vertex_index = Some(res.confluence_vertex_index);
        Some(Some(res.parent_slot))
    }

    /// Computes the stem's slopes and widths, keeping widths continuous across its own
    /// confluences and no wider than its parent where it joins.
    fn size_channel(
        &self,
        ev: &mut EvolvedMainStem,
        conf_verts: &[usize],
        first_conf: Option<usize>,
        parent_slot_opt: Option<usize>,
    ) {
        let surf = self.surf;
        let (_, slopes, mut widths) = compute_slopes_and_widths_capped(
            surf,
            &ev.pts,
            &ev.flux,
            ev.source_lake_wid.is_some(),
            first_conf,
        );
        enforce_parent_confluence_continuity(&mut widths, conf_verts);
        if let (Some(p_slot), Some(cvi)) = (parent_slot_opt, ev.confluence_vertex_index) {
            enforce_tributary_confluence_widths(&self.rivers[p_slot], cvi as usize, &mut widths, surf.map_width_km);
        }
        ev.slopes = slopes;
        ev.widths = widths;
    }

    /// Phase 4: Pre-detect knickpoints, build world-grid-aware delta, and build branching!
    /// `None` if the delta fallback found no crossing-free mouth and the stem must be dropped.
    fn build_delta_and_branches(
        &self,
        ev: &mut EvolvedMainStem,
        r_slot: usize,
        mouth_blends: &mut Vec<f64>,
        conf_verts: &[usize],
        first_conf: Option<usize>,
        rng: &mut Prng,
    ) -> Option<StemWater> {
        let surf = self.surf;
        let last_conf = conf_verts.iter().copied().max();
        let wf_verts = predetect_knickpoint_verts(surf, &ev.pts, &ev.flux);
        let delta_out = apply_or_fallback_delta(
            DeltaWorld {
                surf,
                finalized_grid: self.finalized_grid,
                rivers: self.rivers,
                delta_apex_by_id: self.delta_apex_by_id,
            },
            r_slot,
            ev,
            mouth_blends,
            ConfluenceSpan { first_conf, last_conf },
            self.river_nav_threshold,
            rng,
        );
        if !delta_out.keep_river {
            return None;
        }
        let delta_apex_idx = delta_out.delta_apex_idx;
        let mut all_channels = delta_out.channels;
        let mut all_polys = delta_out.water_polygons;

        let branch_out = generate_river_branching(
            surf,
            &mut ev.pts,
            &ev.flux,
            &mut ev.widths,
            ChainMarks { slopes: &ev.slopes, waterfall_verts: &wf_verts, confluence_verts: conf_verts },
            self.river_nav_threshold,
            rng,
        );
        all_channels.extend(branch_out.channels);
        all_polys.extend(branch_out.water_polygons);

        smooth_post_branching_seams(surf, self.finalized_grid, &mut ev.pts);

        let mut covered = branch_out.poly_covered;
        if let Some(apex) = delta_apex_idx {
            let tail_start = apex.min(covered.len());
            for c_flag in &mut covered[tail_start..] {
                *c_flag = true;
            }
        }
        Some(StemWater {
            used_delta: delta_out.used_delta,
            delta_apex_idx,
            mouth_opening_span: delta_out.mouth_opening_span,
            channels: all_channels,
            polys: all_polys,
            covered,
            bank_overrides: branch_out.bank_overrides,
            trunk_islands: branch_out.trunk_islands,
        })
    }

    /// Phase 5: sweeps the trunk and outlet polygons around the stem's delta and branches.
    fn sweep_trunk(
        &self,
        mut ev: EvolvedMainStem,
        mut mouth_blends: Vec<f64>,
        align: EndpointAlignResult,
        water: StemWater,
        rng: &mut Prng,
    ) -> FinalizedStem {
        let mut mouth_opening_span = water.mouth_opening_span;
        let mut all_polys = water.polys;
        // Sweep continuous trunk + outlet polygons (NEVER mutates `pts`!).
        let out = build_outlets_and_trunk_polygons(
            self.surf,
            &ev.pts,
            &ev.flux,
            &mut ev.widths,
            TrunkCover {
                poly_covered: &water.covered,
                bank_overrides: &water.bank_overrides,
                trunk_islands: water.trunk_islands,
            },
            StemEnds {
                prepended_lake_start: align.prepended_lake_start,
                source_lake_wid: ev.source_lake_wid,
                mouth_wid: ev.mouth_wid,
                mouth_kind: ev.mouth_kind,
                shore_outward_normal: align.shore_outward_normal,
            },
            rng,
        );
        if !water.used_delta {
            mouth_blends = out.mouth_blends;
            mouth_opening_span = out.mouth_opening_span;
        } else {
            mouth_blends.resize(ev.pts.len(), 1.0);
            if let Some(last) = mouth_blends.last_mut() {
                *last = (*last).max(0.98);
            }
        }
        all_polys.extend(out.water_polygons);
        FinalizedStem {
            ev,
            mouth_blends,
            mouth_opening_span,
            source_opening_span: align.source_opening_span,
            channels: water.channels,
            polys: all_polys,
            delta_apex_idx: water.delta_apex_idx,
        }
    }
}
