//! Parallel pre-laying of independent rail stretches in `Emit::emit_routes`.
//!
//! Stretches that have no shared head/tail trunk (`head_trunk == None && tail_trunk == None`)
//! depend only on read-only world geometry, station points, and `LayRules` constants, so we lay
//! all uncached independent stretches in parallel via Rayon and populate `memo.laid` and
//! `laid_ground.chords` in deterministic chain order before the sequential emission pass.

#[cfg(feature = "parallel")]
use std::cell::RefCell;

#[cfg(feature = "parallel")]
use rayon::prelude::*;
#[cfg(feature = "parallel")]
use rustc_hash::{FxHashMap, FxHashSet};

#[cfg(feature = "parallel")]
use super::dry_land::edge_key;
use super::emit::Emit;
use super::emit_chains::Chain;
#[cfg(feature = "parallel")]
use super::emit_routes::lay_key;
#[cfg(feature = "parallel")]
use super::lay_layers::JunctionEnds;
#[cfg(feature = "parallel")]
use super::lay_rules::{ChordCache, LayRules, LaidStretch};
#[cfg(feature = "parallel")]
use super::lay_stretch::lay_stretch_core;
#[cfg(feature = "parallel")]
use super::plan_memo::LaidKey;

#[cfg(feature = "parallel")]
struct ParLayJob<'a> {
    key: LaidKey,
    cells: &'a [u32],
    start: [f64; 2],
    end: [f64; 2],
    start_out: Option<[f64; 2]>,
    end_out: Option<[f64; 2]>,
}

/// Pre-lays all uncached independent stretches in `chains` in parallel across Rayon threads,
/// inserting results into `emit.args.memo.laid` and newly computed chords into `laid_ground.chords`
/// in deterministic chain order.
pub(super) fn prelay_independent_chains(emit: &mut Emit<'_, '_>, chains: &[Chain]) {
    #[cfg(not(feature = "parallel"))]
    {
        let _ = (emit, chains);
        return;
    }

    #[cfg(feature = "parallel")]
    {
        if chains.len() < 4 {
            return;
        }
        let sbc = emit.args.settlement_by_cell;
        let mut seen_pairs: FxHashSet<(i32, i32)> = emit.trunks.emitted_pairs.clone();
        let mut claimed_edges: FxHashSet<u64> = emit.trunks.edge_route.keys().copied().collect();
        let mut queued_keys: FxHashSet<LaidKey> = FxHashSet::default();
        let mut jobs: Vec<ParLayJob<'_>> = Vec::new();

        for ch in chains {
            let (Some(s_u), Some(s_v)) = (sbc(ch.u), sbc(ch.v)) else { continue };
            if s_u.id == s_v.id {
                continue;
            }
            let len = ch.cells.len();
            if len < 2 {
                continue;
            }
            let mut all_pinned = true;
            for i in 0..len - 1 {
                if !emit.args.pinned_edges.contains(&edge_key(ch.cells[i], ch.cells[i + 1])) {
                    all_pinned = false;
                    break;
                }
            }
            if all_pinned {
                continue;
            }
            let (id_u, id_v) = (s_u.id as i32, s_v.id as i32);
            let pkey = (id_u.min(id_v), id_u.max(id_v));
            if !seen_pairs.insert(pkey) {
                continue;
            }
            let mut pre = 0;
            while pre + 1 < len && claimed_edges.contains(&edge_key(ch.cells[pre], ch.cells[pre + 1])) {
                pre += 1;
            }
            let mut suf = len - 1;
            while suf > pre && claimed_edges.contains(&edge_key(ch.cells[suf - 1], ch.cells[suf])) {
                suf -= 1;
            }
            let has_head = pre > 0 && pre < len - 1;
            let has_tail = suf < len - 1 && suf > pre;
            for i in 0..len - 1 {
                claimed_edges.insert(edge_key(ch.cells[i], ch.cells[i + 1]));
            }
            if has_head || has_tail {
                continue;
            }
            let at_u = emit.tangent_at(ch.u, ch.cells[1]);
            let at_v = emit.tangent_at(ch.v, ch.cells[len - 2]);
            let start = emit.trunks.station_point.get(&ch.u).copied().unwrap_or([s_u.lon, s_u.lat]);
            let end = emit.trunks.station_point.get(&ch.v).copied().unwrap_or([s_v.lon, s_v.lat]);
            let start_out = at_u.map(|d| emit.lon_lat_dir_of(ch.u, d));
            let end_out = at_v.map(|d| emit.lon_lat_dir_of(ch.v, d));
            let key = lay_key(&ch.cells, start, end, start_out, end_out, false, false, 0.0, true);
            if !emit.args.memo.laid.contains_key(&key) && queued_keys.insert(key.clone()) {
                jobs.push(ParLayJob { key, cells: &ch.cells, start, end, start_out, end_out });
            }
        }

        if jobs.len() < 4 {
            return;
        }

        let state = emit.args.state;
        let tg = emit.args.ground;
        let _ = tg.get(state);
        emit.args.laid_ground.ensure_dry(state);
        let dry: &[u8] = &emit.args.laid_ground.dry;
        let parent_chords: &ChordCache = &emit.args.laid_ground.chords;
        let river_idx = emit.args.laid_ground.river_idx.as_deref().expect("ensure_dry initializes river_idx");
        let lake_idx = emit.args.laid_ground.lake_idx.as_deref().expect("ensure_dry initializes lake_idx");
        let dry_idx = emit.args.laid_ground.dry_idx.as_deref().expect("ensure_dry initializes dry_idx");
        let base_rules = emit.args.lay_rules;
        let ends = JunctionEnds::default();

        // Snapshot scalar rules; chunk jobs into <= num_threads contiguous batches so each worker
        // reuses its local chord & gate_steps caches instead of splitting into dozens of cold maps.
        let r_ruling = base_rules.ruling_gradient;
        let r_onset = base_rules.steep_grade_onset;
        let r_climb = base_rules.climb_cost_meters_per_meter;
        let r_curve = base_rules.curve_grade_compensation_factor;
        let r_height = base_rules.height_cutoff_meters;
        let r_bridge = base_rules.bridge_cost_factor;
        let r_earth = base_rules.earthworks_meters;
        let r_tunnel = base_rules.tunnel_grade;
        let r_river_th = base_rules.river_threshold;
        let r_mat = base_rules.rail_maturity;
        let r_tunnellers = &base_rules.tunneller_polities;

        let n_chunks = rayon::current_num_threads().clamp(1, 8).min(jobs.len());
        let chunk_size = jobs.len().div_ceil(n_chunks);
        let worker_batches: Vec<(Vec<(usize, LaidStretch)>, ChordCache, FxHashMap<super::lay_layers::GateStepsKey, super::lay_layers::GateSteps>)> =
            jobs.par_chunks(chunk_size)
                .enumerate()
                .map(|(chunk_idx, chunk)| {
                    let base = chunk_idx * chunk_size;
                    let local_rules = LayRules {
                        ruling_gradient: r_ruling,
                        steep_grade_onset: r_onset,
                        climb_cost_meters_per_meter: r_climb,
                        curve_grade_compensation_factor: r_curve,
                        height_cutoff_meters: r_height,
                        bridge_cost_factor: r_bridge,
                        earthworks_meters: r_earth,
                        tunnel_grade: r_tunnel,
                        river_threshold: r_river_th,
                        rail_maturity: r_mat,
                        tunneller_polities: r_tunnellers.clone(),
                        gate_steps: RefCell::new(FxHashMap::default()),
                    };
                    let mut local_chords = ChordCache::default();
                    let mut key_bufs = (String::new(), String::new());
                    let mut samples = Vec::new();
                    let mut out = Vec::with_capacity(chunk.len());
                    for (offset, job) in chunk.iter().enumerate() {
                        let stretch = lay_stretch_core(
                            state,
                            tg,
                            dry,
                            Some(parent_chords),
                            &mut local_chords,
                            &mut key_bufs,
                            &mut samples,
                            river_idx,
                            lake_idx,
                            dry_idx,
                            &local_rules,
                            job.cells,
                            job.start,
                            job.end,
                            job.start_out,
                            job.end_out,
                            &ends,
                            true,
                        );
                        out.push((base + offset, stretch));
                    }
                    (out, local_chords, local_rules.gate_steps.into_inner())
                })
                .collect();

        let mut keys: Vec<Option<LaidKey>> = jobs.into_iter().map(|j| Some(j.key)).collect();
        let mut dst_gate_steps = emit.args.lay_rules.gate_steps.borrow_mut();
        for (batch, local_chords, local_gates) in worker_batches {
            for (idx, stretch) in batch {
                if let Some(key) = keys[idx].take() {
                    emit.args.memo.laid.insert(key, stretch);
                }
            }
            for (ck, cv) in local_chords {
                emit.args.laid_ground.chords.entry(ck).or_insert(cv);
            }
            for (gk, gv) in local_gates {
                dst_gate_steps.entry(gk).or_insert(gv);
            }
        }
    }
}
