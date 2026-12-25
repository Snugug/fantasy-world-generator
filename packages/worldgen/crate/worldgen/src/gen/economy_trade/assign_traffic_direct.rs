//! Streaming parallel `assign_traffic_direct` reusing per-thread `ShortestPaths` buffers and
//! fixed-size origin chunks instead of materializing all origin path trees simultaneously.

use super::build_demand::AssignmentResult;
use super::compute_production_and_demand::{
    build_adjacency, class_change_cost_table, is_water, Adjacency, DemandPair, ShortestPaths, TrafficByClass,
    TrafficClass, TransportGraph, CLASSES, MODE_CHANGE_THROUGHPUT_WEIGHT, PASS_THROUGH_THROUGHPUT_SHARE,
};
use super::settlement_cost_matrices::{best_end, shortest_paths_indexed, shortest_paths_lazy, BestEnd};
use super::GoodTonnes;
use crate::core::TRADE_GOODS;
use crate::indexed_heap::IndexedHeap;
use rayon::prelude::*;
use rustc_hash::FxHashMap;

/// Fixed origin-chunk size so parallel reduction is deterministic across any thread count.
const CHUNK_ORIGINS: usize = 32;

struct WorkerScratch {
    heap: IndexedHeap,
    all: ShortestPaths,
    land: ShortestPaths,
    edges_back: Vec<usize>,
}

impl WorkerScratch {
    fn new(n_states: usize) -> Self {
        let blank = || ShortestPaths {
            dist: vec![f64::INFINITY; n_states],
            prev_state: vec![-1i32; n_states],
            prev_edge: vec![-1i32; n_states],
            used_water: vec![0u8; n_states],
        };
        Self { heap: IndexedHeap::new(), all: blank(), land: blank(), edges_back: Vec::with_capacity(64) }
    }

    fn run_into(
        adj: &Adjacency,
        source: usize,
        land_only: bool,
        non_negative: bool,
        change: &[f64; CLASSES * CLASSES],
        heap: &mut IndexedHeap,
        sp: &mut ShortestPaths,
    ) {
        sp.dist.fill(f64::INFINITY);
        sp.prev_state.fill(-1);
        sp.prev_edge.fill(-1);
        sp.used_water.fill(0);
        if non_negative {
            shortest_paths_indexed(adj, source, land_only, change, heap, sp);
        } else {
            shortest_paths_lazy(adj, source, land_only, change, sp);
        }
    }
}

struct SettlementIndex {
    ids: Vec<u32>,
    slot_of_id: FxHashMap<u32, u32>,
    slot_at_node: Vec<u32>,
}

fn build_settlement_index(graph: &TransportGraph) -> SettlementIndex {
    let mut ids: Vec<u32> = graph.node_of_settlement.keys().copied().collect();
    ids.sort_unstable();
    let mut slot_of_id = FxHashMap::with_capacity_and_hasher(ids.len(), Default::default());
    let mut slot_at_node = vec![u32::MAX; graph.node_count];
    for (slot, &id) in ids.iter().enumerate() {
        slot_of_id.insert(id, slot as u32);
        let node = graph.node_of_settlement[&id];
        if slot_at_node[node] == u32::MAX {
            slot_at_node[node] = slot as u32;
        }
    }
    SettlementIndex { ids, slot_of_id, slot_at_node }
}

/// A demand pair as its origin's searches read it: the pair's index, the destination node, and
/// the origin and destination settlement slots.
type PairSlots = (u32, u32, u32, u32);

/// Groups active pair indices by `from_node` in CSR form, ascending `from_node`.
fn group_pairs_by_origin(
    graph: &TransportGraph,
    sidx: &SettlementIndex,
    pairs: &[DemandPair],
) -> (Vec<usize>, Vec<usize>, Vec<PairSlots>) {
    let mut counts = vec![0usize; graph.node_count];
    for p in pairs {
        if p.from_id == p.to_id || p.tonnes <= 0.0 || p.tonnes.is_nan() {
            continue;
        }
        if let (Some(&from), Some(_)) =
            (graph.node_of_settlement.get(&p.from_id), graph.node_of_settlement.get(&p.to_id))
        {
            counts[from] += 1;
        }
    }
    let mut origins: Vec<usize> = Vec::new();
    let mut offsets: Vec<usize> = vec![0];
    let mut node_to_slot = vec![usize::MAX; graph.node_count];
    for (node, &cnt) in counts.iter().enumerate() {
        if cnt > 0 {
            node_to_slot[node] = origins.len();
            origins.push(node);
            offsets.push(offsets.last().unwrap() + cnt);
        }
    }
    let total = *offsets.last().unwrap();
    let mut cursor = offsets[..origins.len()].to_vec();
    let mut items = vec![(0u32, 0u32, 0u32, 0u32); total];
    for (pi, p) in pairs.iter().enumerate() {
        if p.from_id == p.to_id || p.tonnes <= 0.0 || p.tonnes.is_nan() {
            continue;
        }
        if let (Some(&from), Some(&to)) =
            (graph.node_of_settlement.get(&p.from_id), graph.node_of_settlement.get(&p.to_id))
        {
            let oslot = node_to_slot[from];
            items[cursor[oslot]] = (pi as u32, to as u32, sidx.slot_of_id[&p.from_id], sidx.slot_of_id[&p.to_id]);
            cursor[oslot] += 1;
        }
    }
    (origins, offsets, items)
}

struct ChunkAcc {
    edge_traffic: Vec<TrafficByClass>,
    throughput: Vec<f64>,
    arrivals: Vec<GoodTonnes>,
}

impl ChunkAcc {
    fn new(n_edges: usize, n_settlements: usize) -> Self {
        Self {
            edge_traffic: vec![TrafficByClass::default(); n_edges],
            throughput: vec![0.0; n_settlements],
            arrivals: vec![GoodTonnes::new(); n_settlements],
        }
    }
}

/// A demand pair leaving its origin node: the graph it travels, each node's settlement slot,
/// and the slots of the settlements at its two ends.
struct PairJourney<'a> {
    graph: &'a TransportGraph,
    slot_at_node: &'a [u32],
    pair: &'a DemandPair,
    from: usize,
    from_slot: usize,
    to_slot: usize,
}

fn trace_pair(journey: &PairJourney<'_>, sp: &ShortestPaths, end: BestEnd, edges_back: &mut Vec<usize>, acc: &mut ChunkAcc) {
    let PairJourney { graph, slot_at_node, pair, from, from_slot, to_slot } = *journey;
    if !end.cost.is_finite() {
        return;
    }
    let mut state = end.state;
    edges_back.clear();
    while sp.prev_state[state] >= 0 {
        edges_back.push(sp.prev_edge[state] as usize);
        state = sp.prev_state[state] as usize;
    }
    edges_back.reverse();
    for &eid in edges_back.iter() {
        *acc.edge_traffic[eid].get_mut(pair.cls) += pair.tonnes;
    }
    acc.throughput[from_slot] += pair.tonnes;
    acc.throughput[to_slot] += pair.tonnes;
    let mut node = from;
    for i in 0..edges_back.len().saturating_sub(1) {
        let e = &graph.edges[edges_back[i]];
        node = if e.a == node { e.b } else { e.a };
        let changes = is_water(e.mode) != is_water(graph.edges[edges_back[i + 1]].mode);
        let slot = slot_at_node[node];
        if slot != u32::MAX {
            let w = if changes { MODE_CHANGE_THROUGHPUT_WEIGHT } else { PASS_THROUGH_THROUGHPUT_SHARE };
            acc.throughput[slot as usize] += pair.tonnes * w;
        }
    }
    if let Some(good) = pair.good {
        let got = &mut acc.arrivals[to_slot];
        got.set(good, got.get_or0(good) + pair.tonnes);
    }
}

fn merge_chunks(n_edges: usize, sidx: &SettlementIndex, mut chunks: Vec<ChunkAcc>) -> AssignmentResult {
    let n_settlements = sidx.ids.len();
    let Some(mut total) = chunks.drain(..1).next() else {
        return AssignmentResult {
            edge_traffic: vec![TrafficByClass::default(); n_edges],
            throughput: FxHashMap::default(),
            arrivals: FxHashMap::default(),
        };
    };
    for c in chunks {
        for (dst, src) in total.edge_traffic.iter_mut().zip(c.edge_traffic) {
            dst.market += src.market;
            dst.goods += src.goods;
            dst.state += src.state;
        }
        for i in 0..n_settlements {
            total.throughput[i] += c.throughput[i];
            for &g in TRADE_GOODS {
                let t = c.arrivals[i].get_or0(g);
                if t > 0.0 {
                    let prev = total.arrivals[i].get_or0(g);
                    total.arrivals[i].set(g, prev + t);
                }
            }
        }
    }
    let mut throughput = FxHashMap::with_capacity_and_hasher(n_settlements, Default::default());
    let mut arrivals = FxHashMap::with_capacity_and_hasher(n_settlements, Default::default());
    for (slot, &sid) in sidx.ids.iter().enumerate() {
        if total.throughput[slot] > 0.0 {
            throughput.insert(sid, total.throughput[slot]);
        }
        if TRADE_GOODS.iter().any(|&g| total.arrivals[slot].get_or0(g) > 0.0) {
            arrivals.insert(sid, total.arrivals[slot]);
        }
    }
    AssignmentResult { edge_traffic: total.edge_traffic, throughput, arrivals }
}

/// All-or-nothing assignment reusing per-thread `ShortestPaths` buffers and deterministic origin chunks.
pub fn assign_traffic_direct(graph: &TransportGraph, pairs: &[DemandPair]) -> AssignmentResult {
    let adj = build_adjacency(graph);
    let change = class_change_cost_table();
    let non_negative = adj.cost.iter().all(|&c| c >= 0.0) && change.iter().all(|&c| c >= 0.0);
    let sidx = build_settlement_index(graph);
    let (origins, offsets, items) = group_pairs_by_origin(graph, &sidx, pairs);
    let n_states = graph.node_count * CLASSES;
    let n_chunks = origins.len().div_ceil(CHUNK_ORIGINS);

    let chunks: Vec<ChunkAcc> = (0..n_chunks)
        .into_par_iter()
        .map_init(
            || WorkerScratch::new(n_states),
            |sc, chunk_idx| {
                let start = chunk_idx * CHUNK_ORIGINS;
                let end_idx = (start + CHUNK_ORIGINS).min(origins.len());
                let mut acc = ChunkAcc::new(graph.edges.len(), sidx.ids.len());
                for slot in start..end_idx {
                    let from = origins[slot];
                    let slice = &items[offsets[slot]..offsets[slot + 1]];
                    WorkerScratch::run_into(&adj, from, false, non_negative, &change, &mut sc.heap, &mut sc.all);
                    let mut ran_land = false;
                    for &(pi, to, from_slot, to_slot) in slice {
                        let pair = &pairs[pi as usize];
                        let journey = PairJourney {
                            graph,
                            slot_at_node: &sidx.slot_at_node,
                            pair,
                            from,
                            from_slot: from_slot as usize,
                            to_slot: to_slot as usize,
                        };
                        let end = best_end(&sc.all, to as usize);
                        let use_land =
                            pair.cls == TrafficClass::Market && end.cost.is_finite() && sc.all.used_water[end.state] != 0;
                        if use_land {
                            if !ran_land {
                                WorkerScratch::run_into(&adj, from, true, non_negative, &change, &mut sc.heap, &mut sc.land);
                                ran_land = true;
                            }
                            let by_land = best_end(&sc.land, to as usize);
                            if by_land.cost.is_finite() {
                                trace_pair(&journey, &sc.land, by_land, &mut sc.edges_back, &mut acc);
                                continue;
                            }
                        }
                        trace_pair(&journey, &sc.all, end, &mut sc.edges_back, &mut acc);
                    }
                }
                acc
            },
        )
        .collect();
    merge_chunks(graph.edges.len(), &sidx, chunks)
}
