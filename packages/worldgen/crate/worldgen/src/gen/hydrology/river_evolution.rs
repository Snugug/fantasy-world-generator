//! Main-stem river evolution stage: drainage-order sorting, pure tributary discharge,
//! deterministic wave-parallel (by rank and overlap) two-scale non-periodic HK meandering with uniform resampling,
//! acute tangential confluences, and handoff to `finalize_rivers`.

use super::cell_runoff::HydrologyCellRunoff;
use super::fractal_displace_chain::{SYLLABLES_A, SYLLABLES_B};
use super::hydro_static::HydroStaticData;
use super::major_basins::HydrologyMajorBasins;
use super::river_grid::RiverSpatialGrid;
use super::evolution_waves::{
    compute_chain_bbox, run_evolution_wave, try_prepare_task, EvolvedRiverOutput, PaddedBbox, RiverTask,
};
use super::finalize_rivers::{finalize_evolved_rivers, EvolvedMainStem};
use super::river_chain_trace::rank_river_sources;
use super::terrain_surface::HydroSurface;
use crate::core::{create_prng, derive_seed, River, RiverMouthKind, WorldState};
use crate::gen::terrain_ground::TerrainGround;
use fmg_js::jsb::Float32Array;
use rustc_hash::FxHashSet;

/// Synthesizes realistic meandering, branching, deltaic, estuarine, and waterfall rivers.
/// Assumes `state.waterbodies` and initial `state.landmass_polygons` are already extracted.
pub fn evolve_main_stems(state: &mut WorldState, mb: &HydrologyMajorBasins, cr: &mut HydrologyCellRunoff) {
    let mut tg = TerrainGround::new();

    let source_ranks = rank_river_sources(state, mb, cr);

    let mut grid = RiverSpatialGrid::new(&state.meta.bounds, 256, 192);
    let mut pending_deltas: Vec<(usize, i32)> = Vec::new();
    let river_nav_threshold = 22.0;
    let mut evolved: Vec<EvolvedMainStem> = Vec::new();

    let hydro_static = HydroStaticData::new(state, &cr.downhill, mb.hydro_seed);
    let mut sink = CommitSink { grid: &mut grid, pending_deltas: &mut pending_deltas, evolved: &mut evolved };
    evolve_in_waves(state, (&tg, &hydro_static), mb, cr, &source_ranks, &mut sink);

    // Finalization registers every river afresh, in the evolution grid's storage.
    grid.clear();
    let pending = (&pending_deltas[..], grid);
    finalize_evolved_rivers(state, &mut tg, &hydro_static, mb, cr, evolved, pending, river_nav_threshold);
}

/// Where committed rivers go, besides the cell runoff.
struct CommitSink<'a> {
    grid: &'a mut RiverSpatialGrid,
    pending_deltas: &'a mut Vec<(usize, i32)>,
    evolved: &'a mut Vec<EvolvedMainStem>,
}

/// The task of rank `k` (source cell `src`): the cached one while none of its cells has been
/// claimed since it was traced, else traced afresh.
fn task_for(
    state: &WorldState,
    surf: &HydroSurface<'_>,
    cr: &HydrologyCellRunoff,
    (k, src, n, pad_m): (usize, usize, usize, f64),
    cache: &mut [Option<(RiverTask, PaddedBbox)>],
) -> Option<(RiverTask, PaddedBbox)> {
    if let Some((t, b)) = cache[k].take() {
        let src_ok = cr.cell_owner_river_id[src] == 0 || cr.lake_outlet_wid.contains_key(&src);
        if src_ok && t.traced.raw_chain.iter().all(|&c| cr.cell_owner_river_id[c] == 0) {
            return Some((t, b));
        }
    }
    let t = try_prepare_task(state, cr, k, src, n)?;
    let b = compute_chain_bbox(surf, &t.traced.raw_chain, t.traced.terminal_pt, t.traced.confluence_approx_target, pad_m);
    Some((t, b))
}

/// Evolves every ranked source in waves. A wave holds every waiting river that shares no cell and
/// no padded box with a waiting river of lower rank, so each river is evolved after, and against,
/// every lower-ranked river it could touch. A wave's rivers evolve in parallel and commit in rank
/// order, so the result does not depend on the thread count.
fn evolve_in_waves(
    state: &WorldState,
    (tg, hydro_static): (&TerrainGround, &HydroStaticData),
    mb: &HydrologyMajorBasins,
    cr: &mut HydrologyCellRunoff,
    source_ranks: &[(usize, f64, usize, f64)],
    sink: &mut CommitSink<'_>,
) {
    let n = mb.n;
    let surf = &HydroSurface::from_static(state, tg, &mb.filled, &cr.downhill, hydro_static);
    let pad_m = surf.avg_cell_spacing_m * 1.65 + 1500.0;
    let total = source_ranks.len();
    let mut cache: Vec<Option<(RiverTask, PaddedBbox)>> = (0..total).map(|_| None).collect();
    let mut done = vec![false; total];
    let mut barrier_cells: FxHashSet<usize> = FxHashSet::default();
    let mut barrier_boxes: Vec<PaddedBbox> = Vec::new();
    let mut wave: Vec<RiverTask> = Vec::new();
    loop {
        barrier_cells.clear();
        barrier_boxes.clear();
        let mut all_lower_done = true;
        for k in 0..total {
            if done[k] {
                continue;
            }
            let Some((task, bbox)) = task_for(state, surf, cr, (k, source_ranks[k].0, n, pad_m), &mut cache) else {
                // A source that fails once every lower rank is settled never succeeds.
                done[k] = all_lower_done;
                continue;
            };
            all_lower_done = false;
            let blocked = task.traced.raw_chain.iter().any(|c| barrier_cells.contains(c))
                || barrier_boxes.iter().any(|b| b.overlaps(&bbox));
            barrier_cells.extend(task.traced.raw_chain.iter().copied());
            barrier_boxes.push(bbox);
            if blocked {
                cache[k] = Some((task, bbox));
            } else {
                wave.push(task);
            }
        }
        if wave.is_empty() {
            return;
        }
        let tasks = std::mem::take(&mut wave);
        for (idx, out) in run_evolution_wave(state, surf, sink.grid, &cr.rivers, &cr.lake_outlet_start_pt, tasks) {
            done[idx] = true;
            if let Some(out) = out {
                let owners = (&mut cr.next_river_id, &mut cr.cell_owner_river_id[..], &mut cr.rivers);
                commit_evolved_river(out, mb.hydro_seed, owners, sink);
            }
        }
    }
}

fn commit_evolved_river(
    out: EvolvedRiverOutput,
    hydro_seed: u32,
    (next_river_id, cell_owner_river_id, rivers): (&mut u32, &mut [u32], &mut Vec<River>),
    sink: &mut CommitSink<'_>,
) {
    let CommitSink { grid, pending_deltas, evolved } = sink;
    let id = *next_river_id;
    *next_river_id += 1;
    let mut name_rng = create_prng(derive_seed(hydro_seed as f64, &format!("river-name:{id}")));
    let a = *name_rng.pick(SYLLABLES_A);
    let b = *name_rng.pick(SYLLABLES_B);
    let name = format!("{a}{b} River");

    // Commit atomic cell ownership ONLY AFTER river passes ALL acceptance checks!
    for &cid in &out.chain {
        if cell_owner_river_id[cid] == 0 {
            cell_owner_river_id[cid] = id;
        }
    }
    let r_idx = rivers.len();
    grid.insert_polyline(r_idx, &out.clean_pts);

    rivers.push(River {
        id,
        name: name.clone(),
        coordinates: Float32Array::from(out.sanitized_coords.iter().map(|&v| v as f32).collect::<Vec<_>>()),
        discharge_at_vertex: Float32Array::from(out.clean_flux.iter().map(|&v| v as f32).collect::<Vec<_>>()),
        width_meters_at_vertex: Some(Float32Array::from(out.widths.iter().map(|&v| v as f32).collect::<Vec<_>>())),
        mouth_blend_at_vertex: None,
        mouth_waterbody_id: out.mouth_wid,
        mouth_kind: Some(out.mouth_kind),
        mouth_opening_span: None,
        source_lake_waterbody_id: out.source_lake_wid.map(|w| w as u32),
        source_opening_span: None,
        parent_river_id: out.parent_river_id,
        confluence_vertex_index: out.confluence_vertex_index,
        channels: None,
        water_polygons: None,
        pinned: false,
    });
    if out.mouth_kind == RiverMouthKind::Delta && out.mouth_wid == 0 {
        pending_deltas.push((evolved.len(), out.mouth_wid));
    }
    evolved.push(EvolvedMainStem {
        id,
        name,
        pts: out.clean_pts,
        flux: out.clean_flux,
        widths: out.widths,
        slopes: out.slopes,
        source_lake_wid: out.source_lake_wid,
        mouth_wid: out.mouth_wid,
        mouth_kind: out.mouth_kind,
        parent_river_id: out.parent_river_id,
        confluence_vertex_index: out.confluence_vertex_index,
        confluence_approx_target: out.confluence_approx_target,
        excised_oxbows: out.excised_oxbows,
    });
}
