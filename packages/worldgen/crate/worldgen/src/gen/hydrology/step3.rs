//! Main-stem river evolution stage: drainage-order sorting, pure tributary discharge,
//! deterministic wave-parallel two-scale non-periodic HK meandering with uniform resampling,
//! acute tangential confluences, and handoff to `step3_finalize`.

use super::cell_runoff::HydrologyCellRunoff;
use super::fractal_displace_chain::{SYLLABLES_A, SYLLABLES_B};
use super::hydro_static::HydroStaticData;
use super::major_basins::HydrologyMajorBasins;
use super::river_grid::RiverSpatialGrid;
use super::step3_evolve::{
    compute_chain_bbox, run_evolution_wave, try_prepare_task, EvolvedRiverOutput, PaddedBbox, RiverTask,
};
use super::step3_finalize::{finalize_evolved_rivers, EvolvedMainStem};
use super::step3_trace::rank_river_sources;
use super::terrain_surface::HydroSurface;
use crate::core::{River, RiverMouthKind, WorldState};
use crate::gen::terrain_ground::TerrainGround;
use fmg_js::jsb::Float32Array;
use rustc_hash::FxHashSet;

/// Synthesizes realistic meandering, branching, deltaic, estuarine, and waterfall rivers.
/// Assumes `state.waterbodies` and initial `state.landmass_polygons` are already extracted.
pub fn hydrology_step3(state: &mut WorldState, mb: &mut HydrologyMajorBasins, cr: &mut HydrologyCellRunoff) {
    let n = mb.n;
    let mut tg = TerrainGround::new();

    let source_ranks = rank_river_sources(state, mb, cr);

    let mut grid = RiverSpatialGrid::new(&state.meta.bounds, 256, 192);
    let mut pending_deltas: Vec<(usize, i32)> = Vec::new();
    let river_nav_threshold = 22.0;
    let mut evolved: Vec<EvolvedMainStem> = Vec::new();

    let hydro_static = HydroStaticData::new(state, &cr.downhill, mb.hydro_seed);
    {
        let surf = HydroSurface::from_static(state, &tg, &mb.filled, &cr.downhill, &hydro_static);
        let pad_m = surf.avg_cell_spacing_m * 1.65 + 1500.0;
        let total_ranks = source_ranks.len();
        let mut ready: Vec<Option<(Option<EvolvedRiverOutput>, Vec<usize>, PaddedBbox)>> =
            (0..total_ranks).map(|_| None).collect();
        let mut task_cache: Vec<Option<(RiverTask, PaddedBbox)>> = (0..total_ranks).map(|_| None).collect();
        let mut barrier_cells: FxHashSet<usize> = FxHashSet::default();
        let mut barrier_bboxes: Vec<PaddedBbox> = Vec::new();
        let mut cursor = 0usize;

        while cursor < total_ranks {
            // 1. Commit any contiguous already-evolved prefix in exact `source_ranks` order.
            while cursor < total_ranks {
                let Some((out_opt, _, _)) = ready[cursor].take() else { break };
                cursor += 1;
                if let Some(out) = out_opt {
                    commit_evolved_river(
                        out,
                        &mut mb.rng,
                        &mut cr.next_river_id,
                        &mut cr.cell_owner_river_id,
                        &mut cr.rivers,
                        &mut grid,
                        &mut pending_deltas,
                        &mut evolved,
                    );
                }
            }
            if cursor >= total_ranks {
                break;
            }

            // Helper: get cached task for `k` if none of its raw_chain cells were newly claimed, else trace once.
            let get_or_trace = |k: usize,
                                cache: &mut [Option<(RiverTask, PaddedBbox)>],
                                cr_ref: &HydrologyCellRunoff|
             -> Option<(RiverTask, PaddedBbox)> {
                if let Some((t, b)) = cache[k].take() {
                    let src = source_ranks[k].0;
                    let src_ok = cr_ref.cell_owner_river_id[src] == 0 || cr_ref.lake_outlet_wid.contains_key(&src);
                    let chain_clean = src_ok && t.traced.raw_chain.iter().all(|&c| cr_ref.cell_owner_river_id[c] == 0);
                    if chain_clean {
                        return Some((t, b));
                    }
                }
                let t = try_prepare_task(state, cr_ref, k, source_ranks[k].0, n)?;
                let b = compute_chain_bbox(
                    &surf,
                    &t.traced.raw_chain,
                    t.traced.terminal_pt,
                    t.traced.confluence_approx_target,
                    pad_m,
                );
                Some((t, b))
            };

            // 2. Skip any immediate `cursor` sources that fail pre-checks before forming a wave.
            let mut first_pair: Option<(RiverTask, PaddedBbox)> = None;
            while cursor < total_ranks {
                if ready[cursor].is_some() {
                    break;
                }
                if let Some(pair) = get_or_trace(cursor, &mut task_cache, cr) {
                    first_pair = Some(pair);
                    break;
                }
                cursor += 1;
            }
            let Some((first, first_bbox)) = first_pair else { continue };

            // 3. Collect a wave of spatially- and cell-disjoint river tasks for parallel evolution.
            barrier_cells.clear();
            barrier_bboxes.clear();
            for &c in &first.traced.raw_chain {
                barrier_cells.insert(c);
            }
            barrier_bboxes.push(first_bbox);

            let mut wave: Vec<RiverTask> = Vec::with_capacity(16);
            let mut wave_meta: Vec<(usize, Vec<usize>, PaddedBbox)> = Vec::with_capacity(16);
            wave_meta.push((first.rank_idx, first.traced.raw_chain.clone(), first_bbox));
            wave.push(first);

            let mut blocked_valid = 0usize;
            for k in (cursor + 1)..total_ranks {
                if wave.len() >= 16 || blocked_valid >= 96 {
                    break;
                }
                if let Some((_, ref r_chain, r_bbox)) = ready[k] {
                    for &c in r_chain {
                        barrier_cells.insert(c);
                    }
                    barrier_bboxes.push(r_bbox);
                    blocked_valid += 1;
                    continue;
                }
                let Some((task, bbox)) = get_or_trace(k, &mut task_cache, cr) else { continue };
                let cell_hit = task.traced.raw_chain.iter().any(|c| barrier_cells.contains(c));
                let bbox_hit = !cell_hit && barrier_bboxes.iter().any(|b| b.overlaps(&bbox));
                for &c in &task.traced.raw_chain {
                    barrier_cells.insert(c);
                }
                barrier_bboxes.push(bbox);
                if !cell_hit && !bbox_hit {
                    wave_meta.push((task.rank_idx, task.traced.raw_chain.clone(), bbox));
                    wave.push(task);
                } else {
                    task_cache[k] = Some((task, bbox));
                    blocked_valid += 1;
                }
            }

            // 4. Evolve all disjoint tasks in the wave concurrently against read-only `grid`/`cr.rivers`.
            let results = run_evolution_wave(state, &surf, &grid, &cr.rivers, &cr.lake_outlet_start_pt, wave);
            for ((idx, out_opt), (m_idx, raw_chain, bbox)) in results.into_iter().zip(wave_meta) {
                debug_assert_eq!(idx, m_idx);
                ready[idx] = Some((out_opt, raw_chain, bbox));
            }
        }
    }

    finalize_evolved_rivers(state, &mut tg, &hydro_static, mb, cr, evolved, &pending_deltas, river_nav_threshold);
}

#[allow(clippy::too_many_arguments)]
fn commit_evolved_river(
    out: EvolvedRiverOutput,
    rng: &mut crate::core::Prng,
    next_river_id: &mut u32,
    cell_owner_river_id: &mut [u32],
    rivers: &mut Vec<River>,
    grid: &mut RiverSpatialGrid,
    pending_deltas: &mut Vec<(usize, i32)>,
    evolved: &mut Vec<EvolvedMainStem>,
) {
    let id = *next_river_id;
    *next_river_id += 1;
    let a = *rng.pick(SYLLABLES_A);
    let b = *rng.pick(SYLLABLES_B);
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
