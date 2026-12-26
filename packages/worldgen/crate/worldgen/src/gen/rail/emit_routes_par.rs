//! Parallel pre-laying of independent rail stretches for [`Emit::emit_routes`].
//!
//! A stretch with no trunk at either end depends only on read-only world geometry, station points
//! and the lay rules, so the uncached ones are laid in parallel and put in `memo.laid` (and their
//! chords and gate steps in the shared caches) in chain order before the emitting pass.

use super::dry_land::edge_key;
use super::emit::Emit;
use super::emit_chains::Chain;
use super::emit_routes::{laid_extent, new_stretch};
use super::lay_layers::{GateSteps, GateStepsKey, JunctionEnds, LayScratch};
use super::lay_pricer::Pricer;
use super::lay_rules::{ChordCache, LaidStretch, LayRules};
use super::lay_stretch::{lay_stretch_both, lay_stretch_core, StretchSpec};
use super::plan_memo::LaidKey;
use super::plan_memo_keys::LaidEnds;
use rayon::prelude::*;
use rustc_hash::{FxHashMap, FxHashSet};
use std::cell::RefCell;

thread_local! {
    static LAY_SCRATCH_TLS: RefCell<LayScratch> = RefCell::new(LayScratch::default());
}

pub(crate) fn clear_lay_scratch_tls() {
    LAY_SCRATCH_TLS.with(|s| *s.borrow_mut() = LayScratch::default());
}

struct ParLayJob<'a> {
    key: LaidKey,
    uns_key: Option<LaidKey>,
    cells: &'a [u32],
    start: [f64; 2],
    end: [f64; 2],
    start_out: Option<[f64; 2]>,
    end_out: Option<[f64; 2]>,
    junction_ends: JunctionEnds,
    smooth: bool,
}

/// One worker's laid stretches (by job index, with optional unsmoothed variant), chords, and gates.
type Batch = (Vec<(usize, LaidStretch, Option<LaidStretch>)>, ChordCache, FxHashMap<GateStepsKey, GateSteps>);

/// Pre-lays the uncached independent stretches of `chains` across Rayon threads.
pub(super) fn prelay_independent_chains(emit: &mut Emit<'_, '_>, chains: &[Chain]) {
    if chains.len() < 4 {
        return;
    }
    let jobs = independent_jobs(emit, chains);
    if jobs.len() < 4 {
        return;
    }
    commit_lay_jobs(emit, jobs);
}

/// Pre-lays a batch of `(throat_meters, choice)` candidates for one trunk-branch chain in parallel.
/// When `also_unsmoothed` is true, computes both `smooth=true` and `smooth=false` in a single DP pass.
pub(super) fn prelay_choice_batch(
    emit: &mut Emit<'_, '_>,
    ch: &Chain,
    ends: &super::emit_routes::StretchEnds<'_>,
    (head_plan, tail_plan): (Option<&super::emit_trunks::TrunkJunction>, Option<&super::emit_trunks::TrunkJunction>),
    throat_meters: f64,
    range: std::ops::Range<usize>,
    also_unsmoothed: bool,
) {
    let super::emit_routes::StretchEnds { s_u, s_v, pre, suf, head_trunk, tail_trunk, at_u, at_v } = *ends;
    let mut specs = Vec::with_capacity(range.len());
    for choice in range {
        let h = head_trunk.and_then(|ht| head_plan.and_then(|p| emit.on_trunk_choice(ht, p, choice)));
        let t = tail_trunk.and_then(|tt| tail_plan.and_then(|p| emit.on_trunk_choice(tt, p, choice)));
        if h.is_none() && t.is_none() {
            break;
        }
        let cells_in = &ch.cells[if h.is_some() { pre } else { 0 }..if t.is_some() { suf + 1 } else { ch.cells.len() }];
        let (start, start_out) = match &h {
            Some(h) => (h.at, Some(h.dir)),
            None => emit.station_end(ch.u, s_u, at_u),
        };
        let (end, end_out) = match &t {
            Some(t) => (t.at, Some(t.dir)),
            None => emit.station_end(ch.v, s_v, at_v),
        };
        let je = JunctionEnds { start: h.is_some(), end: t.is_some(), throat_meters: (throat_meters > 0.0).then_some(throat_meters) };
        specs.push(PrelaySpec { cells: cells_in, ends: (start, end, start_out, end_out), junction_ends: je, smooth: true, also_unsmoothed });
    }
    prelay_stretch_specs(emit, specs);
}

/// A stretch to pre-lay: its cells and ends, the trunks it leaves, and whether it is smoothed
/// (and laid unsmoothed as well).
pub(super) struct PrelaySpec<'a> {
    cells: &'a [u32],
    ends: LaidEnds,
    junction_ends: JunctionEnds,
    smooth: bool,
    also_unsmoothed: bool,
}

/// Pre-lays a batch of stretches in parallel and inserts the laid stretches into `emit.args.memo.laid`.
pub(super) fn prelay_stretch_specs<'a>(emit: &mut Emit<'_, '_>, specs: Vec<PrelaySpec<'a>>) {
    let mut queued: FxHashSet<LaidKey> = FxHashSet::default();
    let mut jobs: Vec<ParLayJob<'a>> = Vec::with_capacity(specs.len());
    for PrelaySpec { cells, ends, junction_ends, smooth, also_unsmoothed } in specs {
        let (start, end, start_out, end_out) = ends;
        let throat = junction_ends.throat_meters.unwrap_or(0.0);
        let key = LaidKey::new(cells, ends, (junction_ends.start, junction_ends.end), throat, smooth);
        let uns_key = (also_unsmoothed && smooth).then(|| {
            LaidKey::new(cells, ends, (junction_ends.start, junction_ends.end), throat, false)
        });
        let need_main = !emit.args.memo.laid.contains_key(&key);
        let need_uns = uns_key.as_ref().is_some_and(|k| !emit.args.memo.laid.contains_key(k));
        if (need_main || need_uns) && queued.insert(key.clone()) {
            jobs.push(ParLayJob { key, uns_key: need_uns.then_some(uns_key).flatten(), cells, start, end, start_out, end_out, junction_ends, smooth });
        }
    }
    if jobs.len() >= 2 {
        commit_lay_jobs(emit, jobs);
    }
}

/// Pre-lays upcoming trunk-branch chains (whose trunks are already laid and mutually disjoint
/// from one another in this wave) at their initial `(throat=2500m, choice=0, smooth=true)` spec.
/// Returns `true` if a parallel wave actually ran.
pub(super) fn prelay_ready_branch_wave(emit: &mut Emit<'_, '_>, chains: &[Chain]) -> bool {
    let mut seen_pairs = emit.trunks.emitted_pairs.clone();
    let mut used_trunks: FxHashSet<usize> = FxHashSet::default();
    let mut queued: FxHashSet<LaidKey> = FxHashSet::default();
    let mut jobs: Vec<ParLayJob<'_>> = Vec::new();
    for ch in chains {
        let Some((s_u, s_v)) = new_stretch(emit.args.settlement_by_cell, emit.args.pinned_edges, &mut seen_pairs, ch) else {
            continue;
        };
        let len = ch.cells.len();
        let (pre, suf) = laid_extent(&ch.cells, |k| emit.trunks.edge_route.contains_key(&k));
        let head_trunk = (pre > 0 && pre < len - 1).then(|| emit.trunks.edge_route[&edge_key(ch.cells[pre - 1], ch.cells[pre])]);
        let tail_trunk = (suf < len - 1 && suf > pre).then(|| emit.trunks.edge_route[&edge_key(ch.cells[suf], ch.cells[suf + 1])]);
        if head_trunk.is_none() && tail_trunk.is_none() {
            continue;
        }
        if head_trunk.is_some_and(|t| used_trunks.contains(&t)) || tail_trunk.is_some_and(|t| used_trunks.contains(&t)) {
            continue;
        }
        let h = head_trunk.and_then(|ht| emit.on_trunk(ht, s_u, ch.cells[pre], ch.cells[pre + 1], 0));
        let t = tail_trunk.and_then(|tt| emit.on_trunk(tt, s_v, ch.cells[suf], ch.cells[suf - 1], 0));
        let cells_in = &ch.cells[if h.is_some() { pre } else { 0 }..if t.is_some() { suf + 1 } else { len }];
        let (start, start_out) = match &h {
            Some(h) => (h.at, Some(h.dir)),
            None => emit.station_end(ch.u, s_u, emit.tangent_at(ch.u, ch.cells[1])),
        };
        let (end, end_out) = match &t {
            Some(t) => (t.at, Some(t.dir)),
            None => emit.station_end(ch.v, s_v, emit.tangent_at(ch.v, ch.cells[len - 2])),
        };
        let throat = super::emit_trunks::JUNCTION_THROATS_M[0];
        let junction_ends = JunctionEnds { start: h.is_some(), end: t.is_some(), throat_meters: Some(throat) };
        let key = LaidKey::new(cells_in, (start, end, start_out, end_out), (h.is_some(), t.is_some()), throat, true);
        if let Some(ht) = head_trunk {
            used_trunks.insert(ht);
        }
        if let Some(tt) = tail_trunk {
            used_trunks.insert(tt);
        }
        if !emit.args.memo.laid.contains_key(&key) && queued.insert(key.clone()) {
            jobs.push(ParLayJob { key, uns_key: None, cells: cells_in, start, end, start_out, end_out, junction_ends, smooth: true });
        }
    }
    if jobs.len() >= 4 {
        commit_lay_jobs(emit, jobs);
        true
    } else {
        false
    }
}

fn commit_lay_jobs(emit: &mut Emit<'_, '_>, jobs: Vec<ParLayJob<'_>>) {
    let batches = lay_jobs(emit, &jobs);
    let mut keys: Vec<(Option<LaidKey>, Option<LaidKey>)> = jobs.into_iter().map(|j| (Some(j.key), j.uns_key)).collect();
    let mut dst_gate_steps = emit.args.lay_rules.gate_steps.borrow_mut();
    for (batch, local_chords, local_gates) in batches {
        for (idx, stretch, uns) in batch {
            if let Some(key) = keys[idx].0.take() {
                emit.args.memo.laid.insert(key, stretch);
            }
            if let (Some(uk), Some(us)) = (keys[idx].1.take(), uns) {
                emit.args.memo.laid.insert(uk, us);
            }
        }
        emit.args.laid_ground.chords.reserve(local_chords.len());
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
        let key = LaidKey::new(&ch.cells, (start, end, start_out, end_out), (false, false), 0.0, true);
        if !emit.args.memo.laid.contains_key(&key) && queued_keys.insert(key.clone()) {
            jobs.push(ParLayJob {
                key,
                uns_key: None,
                cells: &ch.cells,
                start,
                end,
                start_out,
                end_out,
                junction_ends: JunctionEnds::default(),
                smooth: true,
            });
        }
    }
    jobs
}

struct RulesTemplate<'a> {
    ruling_gradient: f64,
    steep_grade_onset: f64,
    climb_cost_meters_per_meter: f64,
    curve_grade_compensation_factor: f64,
    height_cutoff_meters: f64,
    bridge_cost_factor: f64,
    earthworks_meters: f64,
    tunnel_grade: Option<f64>,
    river_threshold: f64,
    rail_maturity: f64,
    tunneller_polities: &'a FxHashSet<u32>,
}

impl<'a> RulesTemplate<'a> {
    fn from_rules(rules: &'a LayRules) -> Self {
        Self {
            ruling_gradient: rules.ruling_gradient,
            steep_grade_onset: rules.steep_grade_onset,
            climb_cost_meters_per_meter: rules.climb_cost_meters_per_meter,
            curve_grade_compensation_factor: rules.curve_grade_compensation_factor,
            height_cutoff_meters: rules.height_cutoff_meters,
            bridge_cost_factor: rules.bridge_cost_factor,
            earthworks_meters: rules.earthworks_meters,
            tunnel_grade: rules.tunnel_grade,
            river_threshold: rules.river_threshold,
            rail_maturity: rules.rail_maturity,
            tunneller_polities: &rules.tunneller_polities,
        }
    }

    fn to_worker_rules(&self) -> LayRules {
        LayRules {
            ruling_gradient: self.ruling_gradient,
            steep_grade_onset: self.steep_grade_onset,
            climb_cost_meters_per_meter: self.climb_cost_meters_per_meter,
            curve_grade_compensation_factor: self.curve_grade_compensation_factor,
            height_cutoff_meters: self.height_cutoff_meters,
            bridge_cost_factor: self.bridge_cost_factor,
            earthworks_meters: self.earthworks_meters,
            tunnel_grade: self.tunnel_grade,
            river_threshold: self.river_threshold,
            rail_maturity: self.rail_maturity,
            tunneller_polities: self.tunneller_polities.clone(),
            gate_steps: RefCell::default(),
        }
    }
}

/// Most hands the stretches of one batch are dealt into.
const LAY_HANDS_MOST: usize = 16;

/// The jobs dealt into hands of two or more, longest first and one to each hand in turn, so the
/// hands are about as much work as one another. A hand shares the chords its stretches read.
fn deal_jobs(jobs: &[ParLayJob<'_>]) -> Vec<Vec<usize>> {
    let mut order: Vec<usize> = (0..jobs.len()).collect();
    order.sort_by_key(|&i| std::cmp::Reverse(jobs[i].cells.len()));
    let mut hands: Vec<Vec<usize>> = vec![Vec::new(); (jobs.len() / 2).clamp(1, LAY_HANDS_MOST)];
    let count = hands.len();
    for (k, idx) in order.into_iter().enumerate() {
        hands[k % count].push(idx);
    }
    hands
}

/// Lays all independent stretches in parallel with Rayon work-stealing.
fn lay_jobs(emit: &mut Emit<'_, '_>, jobs: &[ParLayJob<'_>]) -> Vec<Batch> {
    let (state, tg) = (emit.args.state, emit.args.ground);
    let _ = tg.get(state);
    emit.args.laid_ground.ensure_world(state);
    let laid = &*emit.args.laid_ground;
    let world = laid.world();
    let base_rules = RulesTemplate::from_rules(emit.args.lay_rules);
    let parent_gates = emit.args.lay_rules.gate_steps.borrow();
    let parent_gates_ref: &FxHashMap<GateStepsKey, GateSteps> = &parent_gates;
    deal_jobs(jobs)
        .par_iter()
        .map(|chunk| {
            let mut out = Vec::with_capacity(chunk.len());
            let mut local_chords = ChordCache::default();
            let local_rules = base_rules.to_worker_rules();
            LAY_SCRATCH_TLS.with_borrow_mut(|scratch| {
                for &idx in chunk {
                    let job = &jobs[idx];
                    let pr = Pricer::new(state, tg, &local_rules, world, Some(&laid.chords), &mut local_chords, scratch)
                        .with_parent_gates(Some(parent_gates_ref));
                    let spec = StretchSpec {
                        cells: job.cells,
                        start: job.start,
                        end: job.end,
                        start_out: job.start_out,
                        end_out: job.end_out,
                        junction_ends: job.junction_ends,
                        smooth: job.smooth,
                    };
                    let (stretch, uns) = if job.uns_key.is_some() {
                        let (sm, un) = lay_stretch_both(pr, &spec);
                        (sm, Some(un))
                    } else {
                        (lay_stretch_core(pr, &spec), None)
                    };
                    out.push((idx, stretch, uns));
                }
            });
            (out, local_chords, local_rules.gate_steps.into_inner())
        })
        .collect()
}
