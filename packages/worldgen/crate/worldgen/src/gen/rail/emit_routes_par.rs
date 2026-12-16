//! Parallel pre-laying of independent rail stretches for [`Emit::emit_routes`].
//!
//! A stretch with no trunk at either end depends only on read-only world geometry, station points
//! and the lay rules, so the uncached ones are laid in parallel and put in `memo.laid` (and their
//! chords and gate steps in the shared caches) in chain order before the emitting pass.

use super::emit::Emit;
use super::emit_chains::Chain;

/// Pre-lays the uncached independent stretches of `chains` across Rayon threads (nothing without the
/// `parallel` feature).
#[cfg(not(feature = "parallel"))]
pub(super) fn prelay_independent_chains(_: &mut Emit<'_, '_>, _: &[Chain]) {}

#[cfg(feature = "parallel")]
pub(super) use par::prelay_independent_chains;

#[cfg(feature = "parallel")]
mod par {
    use super::super::dry_land::edge_key;
    use super::super::emit_routes::{laid_extent, new_stretch};
    use super::super::lay_layers::{GateSteps, GateStepsKey, JunctionEnds};
    use super::super::lay_rules::{ChordCache, LaidStretch, LayRules};
    use super::super::lay_stretch::lay_stretch_core;
    use super::super::plan_memo::LaidKey;
    use super::{Chain, Emit};
    use rayon::prelude::*;
    use rustc_hash::{FxHashMap, FxHashSet};
    use std::cell::RefCell;

    struct ParLayJob<'a> {
        key: LaidKey,
        cells: &'a [u32],
        start: [f64; 2],
        end: [f64; 2],
        start_out: Option<[f64; 2]>,
        end_out: Option<[f64; 2]>,
    }

    /// One worker's laid stretches (by job index), and the chords and gate steps it worked out.
    type Batch = (Vec<(usize, LaidStretch)>, ChordCache, FxHashMap<GateStepsKey, GateSteps>);

    /// See [`super::prelay_independent_chains`].
    pub fn prelay_independent_chains(emit: &mut Emit<'_, '_>, chains: &[Chain]) {
        if chains.len() < 4 {
            return;
        }
        let jobs = independent_jobs(emit, chains);
        if jobs.len() < 4 {
            return;
        }
        let batches = lay_jobs(emit, &jobs);
        let mut keys: Vec<Option<LaidKey>> = jobs.into_iter().map(|j| Some(j.key)).collect();
        let mut dst_gate_steps = emit.args.lay_rules.gate_steps.borrow_mut();
        for (batch, local_chords, local_gates) in batches {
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

    /// The stretches the emitting pass will lay with no trunk at either end, not in the memo yet.
    fn independent_jobs<'c>(emit: &Emit<'_, '_>, chains: &'c [Chain]) -> Vec<ParLayJob<'c>> {
        let mut seen_pairs = emit.trunks.emitted_pairs.clone();
        let mut claimed_edges: FxHashSet<u64> = emit.trunks.edge_route.keys().copied().collect();
        let mut queued_keys: FxHashSet<LaidKey> = FxHashSet::default();
        let mut jobs: Vec<ParLayJob<'_>> = Vec::new();
        for ch in chains {
            let Some((s_u, s_v)) = new_stretch(emit.args.settlement_by_cell, emit.args.pinned_edges, &mut seen_pairs, ch) else {
                continue;
            };
            let len = ch.cells.len();
            let (pre, suf) = laid_extent(&ch.cells, |k| claimed_edges.contains(&k));
            claimed_edges.extend(ch.cells.windows(2).map(|w| edge_key(w[0], w[1])));
            if (pre > 0 && pre < len - 1) || (suf < len - 1 && suf > pre) {
                continue;
            }
            let (start, start_out) = emit.station_end(ch.u, s_u, emit.tangent_at(ch.u, ch.cells[1]));
            let (end, end_out) = emit.station_end(ch.v, s_v, emit.tangent_at(ch.v, ch.cells[len - 2]));
            let key = LaidKey::new(&ch.cells, start, end, start_out, end_out, false, false, 0.0, true);
            if !emit.args.memo.laid.contains_key(&key) && queued_keys.insert(key.clone()) {
                jobs.push(ParLayJob { key, cells: &ch.cells, start, end, start_out, end_out });
            }
        }
        jobs
    }

    /// The jobs laid in at most 8 contiguous batches, so each worker reuses its own chord and gate
    /// step caches instead of splitting into dozens of cold maps.
    fn lay_jobs(emit: &mut Emit<'_, '_>, jobs: &[ParLayJob<'_>]) -> Vec<Batch> {
        let (state, tg) = (emit.args.state, emit.args.ground);
        let _ = tg.get(state);
        emit.args.laid_ground.ensure_dry(state);
        let laid = &*emit.args.laid_ground;
        let dry: &[u8] = &laid.dry;
        let river_idx = laid.river_idx.as_deref().expect("ensure_dry initializes river_idx");
        let lake_idx = laid.lake_idx.as_deref().expect("ensure_dry initializes lake_idx");
        let dry_idx = laid.dry_idx.as_deref().expect("ensure_dry initializes dry_idx");
        let rules: &LayRules = emit.args.lay_rules;
        let ends = JunctionEnds::default();
        let n_chunks = rayon::current_num_threads().clamp(1, 8).min(jobs.len());
        let chunk_size = jobs.len().div_ceil(n_chunks);
        // Each batch's own copy of the rules, with its own gate steps.
        let local: Vec<LayRules> = (0..jobs.len().div_ceil(chunk_size))
            .map(|_| LayRules { tunneller_polities: rules.tunneller_polities.clone(), gate_steps: RefCell::default(), ..*rules })
            .collect();
        jobs.par_chunks(chunk_size)
            .enumerate()
            .zip(local)
            .map(|((chunk_idx, chunk), local_rules)| {
                let mut local_chords = ChordCache::default();
                let (mut key_bufs, mut samples) = ((String::new(), String::new()), Vec::new());
                let out = chunk
                    .iter()
                    .enumerate()
                    .map(|(offset, job)| {
                        let stretch = lay_stretch_core(
                            state, tg, dry, Some(&laid.chords), &mut local_chords, &mut key_bufs, &mut samples, river_idx, lake_idx,
                            dry_idx, &local_rules, job.cells, job.start, job.end, job.start_out, job.end_out, &ends, true,
                        );
                        (chunk_idx * chunk_size + offset, stretch)
                    })
                    .collect();
                (out, local_chords, local_rules.gate_steps.into_inner())
            })
            .collect()
    }
}
