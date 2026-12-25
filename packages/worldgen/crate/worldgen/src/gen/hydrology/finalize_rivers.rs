//! Finalization stage of `evolve_main_stems`: strict topological ordering (parents before tributaries)
//! with an emptied `finalized_grid` (zero stale segments, zero self-collision), world-grid-aware sinuous
//! deltas, rendered-shoreline alignment & coastal lasso unwinding, post-Phase-3 crossing guards,
//! global post-finalization oxbow sweeping, freshwater-lake reconciliation, valley incision, and waterfalls.

use super::cell_runoff::HydrologyCellRunoff;
use super::confluence_hydraulics::{reconcile_freshwater_lakes, topological_order_stems};
use super::finalize_ahead::FinalizedRivers;
use super::finalize_stem::ConfluenceHints;
use super::hydro_static::HydroStaticData;
use super::major_basins::HydrologyMajorBasins;
use super::river_grid::{ExcisedOxbow, RiverSpatialGrid};
use super::crossing_guard::{sweep_all_pending_oxbows, unpack_river_pts};
use super::terrain_surface::HydroSurface;
use super::valley_incision::incise_all_river_valleys;
use super::waterfalls::detect_waterfalls;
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

impl EvolvedMainStem {
    /// A copy of the stem's course to finalize ahead of its turn, without the name and excised
    /// oxbows, which finalization only carries along.
    pub(super) fn course_copy(&self) -> EvolvedMainStem {
        EvolvedMainStem {
            id: self.id,
            name: String::new(),
            pts: self.pts.clone(),
            flux: self.flux.clone(),
            widths: self.widths.clone(),
            slopes: self.slopes.clone(),
            source_lake_wid: self.source_lake_wid,
            mouth_wid: self.mouth_wid,
            mouth_kind: self.mouth_kind,
            parent_river_id: self.parent_river_id,
            confluence_vertex_index: self.confluence_vertex_index,
            confluence_approx_target: self.confluence_approx_target,
            excised_oxbows: Vec::new(),
        }
    }
}

/// The evolved main stems, and the emptied grid they are registered in afresh as they are finalized.
pub struct EvolvedStems {
    pub stems: Vec<EvolvedMainStem>,
    pub grid: RiverSpatialGrid,
}

/// Finalizes all evolved rivers in strict topological order (parents before tributaries) using a
/// emptied `finalized_grid`, sweeps globally-disjoint oxbows, reconciles freshwater lakes,
/// incises valleys, and detects 4-regime waterfalls.
pub fn finalize_evolved_rivers(
    state: &mut WorldState,
    tg: &mut TerrainGround,
    hydro_static: &HydroStaticData,
    mb: &HydrologyMajorBasins,
    cr: &mut HydrologyCellRunoff,
    evolved: EvolvedStems,
    river_nav_threshold: f64,
) {
    let EvolvedStems { stems: evolved, grid: mut finalized_grid } = evolved;
    let order = topological_order_stems(&evolved);
    let pinned_offset = cr.rivers.len() - evolved.len();
    let mut finalized_slot_by_id: FxHashMap<u32, usize> = FxHashMap::default();

    // An empty spatial grid: ONLY finalized stems & channels are inserted after finalization!
    for (pi, pinned) in cr.rivers.iter().enumerate().take(pinned_offset) {
        let ppts = unpack_river_pts(pinned);
        finalized_grid.insert_polyline(pi, &ppts);
        finalized_slot_by_id.insert(pinned.id, pi);
    }

    let dropped_slots = {
        let surf = HydroSurface::from_static(state, tg, &mb.filled, &cr.downhill, hydro_static);
        let mut finalized = FinalizedRivers {
            surf: &surf,
            rivers: &mut cr.rivers,
            hydro_seed: mb.hydro_seed,
            finalized_grid: &mut finalized_grid,
            river_nav_threshold,
            conf: ConfluenceHints::collect(&surf, &evolved),
            finalized_slot_by_id,
            delta_apex_by_id: FxHashMap::default(),
            dropped_slots: FxHashSet::default(),
            pending_oxbows: Vec::new(),
        };
        finalized.finalize_all(evolved, &order, pinned_offset);
        let FinalizedRivers { dropped_slots, pending_oxbows, .. } = finalized;

        // Phase 6b: Global post-finalization oxbow sweep against COMPLETE `finalized_grid` & ALL water polygons!
        sweep_all_pending_oxbows(&surf, &finalized_grid, &mut cr.rivers, &dropped_slots, pending_oxbows);
        dropped_slots
    };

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
    state.waterfalls = Some(waterfalls);
}
