//! Cached per-world settlement cell lookup (`mask` + `FxHashSet`) and `RoadEconomyResult`.

use super::reroute_onto_existing_road::PostRoadPair;
use crate::core::{AdministrativeTier, Settlement, WorldState};
use crate::gen::economy_trade::{SettlementGoods, TrafficByClass, UpgradeCandidate, UpgradeDecision, UpgradeTier};
use crate::gen::land_network::{LandLink, LandNetwork, RoadSurface};
use crate::gen::road_graph::RoadEdgeKey;
use rustc_hash::{FxHashMap, FxHashSet};
use std::cell::RefCell;
use std::rc::Rc;
use std::collections::{BTreeMap, BTreeSet};

/// An `UpgradeTier` as the land surface of the same name.
pub fn tier_surface(t: UpgradeTier) -> RoadSurface {
    match t {
        UpgradeTier::UnpavedRoad => RoadSurface::UnpavedRoad,
        UpgradeTier::PavedRoad => RoadSurface::PavedRoad,
    }
}

/// `UpgradeLine`: `{ cells, builtEdges, candidate }` (`builtEdges` is also `candidate.built_edges`).
#[derive(Clone, Debug)]
pub struct UpgradeLine {
    pub cells: Vec<usize>,
    pub candidate: UpgradeCandidate,
    pub(crate) valid_box: [f64; 4],
}

pub(crate) struct SettlementCellsCache {
    stamp: (usize, usize, usize, u64, u32, u32),
    pub(crate) mask: Vec<u8>,
    pub(crate) set: FxHashSet<usize>,
}

thread_local! {
    static SETTLEMENT_CELLS_TLS: RefCell<Option<Rc<SettlementCellsCache>>> = const { RefCell::new(None) };
}

pub(crate) fn clear_settlement_cells_cache_tls() {
    SETTLEMENT_CELLS_TLS.with(|c| *c.borrow_mut() = None);
}

pub(crate) fn settlement_cells_for(state: &WorldState) -> Rc<SettlementCellsCache> {
    let first_cell = state.settlements.first().map_or(u32::MAX, |s| s.cell_id);
    let last_cell = state.settlements.last().map_or(u32::MAX, |s| s.cell_id);
    let stamp = (
        state.settlements.as_ptr() as usize,
        state.settlements.len(),
        state.mesh.cell_count as usize,
        state.meta.world_seed as u64,
        first_cell,
        last_cell,
    );
    SETTLEMENT_CELLS_TLS.with(|c| {
        if let Some(hit) = c.borrow().as_ref().filter(|x| x.stamp == stamp) {
            return hit.clone();
        }
        let mut mask = vec![0u8; stamp.2];
        let mut set = FxHashSet::with_capacity_and_hasher(stamp.1, Default::default());
        for s in &state.settlements {
            let cid = s.cell_id as usize;
            if cid < mask.len() {
                mask[cid] = 1;
            }
            set.insert(cid);
        }
        let rc = Rc::new(SettlementCellsCache { stamp, mask, set });
        *c.borrow_mut() = Some(rc.clone());
        rc
    })
}

/// `RoadEconomyResult` (see the TS). `edge_traffic` and `lane_traffic` are read by key only.
pub struct RoadEconomyResult {
    pub net: LandNetwork,
    pub population: FxHashMap<u32, f64>,
    pub prosperity: FxHashMap<u32, f64>,
    pub goods: FxHashMap<u32, SettlementGoods>,
    pub throughput: FxHashMap<u32, f64>,
    pub edge_traffic: FxHashMap<RoadEdgeKey, TrafficByClass>,
    /// key = `${mode}:${low}-${high}`: (is sea, low, high). Insertion-ordered (its values are scanned).
    pub lane_traffic: BTreeMap<(bool, i32, i32), TrafficByClass>,
    pub decisions: Vec<UpgradeDecision>,
    pub post_roads: Vec<PostRoadPair>,
    pub searches_per_pass: Vec<u32>,
}

/// Settlement polity ids at the two ends of a link (0 when a settlement is missing or unclaimed).
pub fn end_polities(state: &WorldState, link: &LandLink) -> [u32; 2] {
    let mut a = 0;
    let mut b = 0;
    for s in &state.settlements {
        if s.id == link.from_settlement_id {
            a = s.polity_id;
        }
        if s.id == link.to_settlement_id {
            b = s.polity_id;
        }
    }
    [a, b]
}

/// Who pays for building edge u→v of a link whose end settlements belong to `ends`.
pub fn charge_build_cost(by_polity: &mut BTreeMap<u32, f64>, holder: u32, ends: [u32; 2], cost: f64) {
    let mut add = |id: u32, v: f64| {
        let prev = by_polity.get(&id).copied().unwrap_or(0.0);
        by_polity.insert(id, prev + v);
    };
    if holder != 0 {
        add(holder, cost);
        return;
    }
    let mut payers: Vec<u32> = Vec::with_capacity(2);
    for p in ends {
        if p != 0 && !payers.contains(&p) {
            payers.push(p);
        }
    }
    payers.sort_unstable();
    if payers.is_empty() {
        add(0, cost);
    } else {
        let n = payers.len() as f64;
        for p in payers {
            add(p, cost / n);
        }
    }
}

pub fn bordering_capital_pairs(state: &WorldState) -> Vec<[u32; 2]> {
    let mesh = &state.mesh;
    let cells = &state.cells;
    // `borders`: a Set of `${pu}:${pv}` strings, iterated in insertion order.
    let mut borders: BTreeSet<(u32, u32)> = BTreeSet::new();
    for u in 0..mesh.cell_count as usize {
        let pu = cells.polity_id[u] as u32;
        if pu == 0 {
            continue;
        }
        for i in mesh.cell_neighbor_offsets[u] as usize..mesh.cell_neighbor_offsets[u + 1] as usize {
            let pv = cells.polity_id[mesh.cell_neighbor_ids[i] as usize] as u32;
            if pv != 0 && pv > pu {
                borders.insert((pu, pv));
            }
        }
    }
    let mut capital: FxHashMap<u32, u32> = FxHashMap::default();
    let mut sorted: Vec<&Settlement> = state.settlements.iter().collect();
    sorted.sort_by_key(|a| a.id);
    for s in sorted {
        if s.administrative_tier == AdministrativeTier::Capital && !capital.contains_key(&s.polity_id) {
            capital.insert(s.polity_id, s.id);
        }
    }
    let mut pairs: BTreeMap<(u32, u32), [u32; 2]> = BTreeMap::new();
    for &(pa, pb) in &borders {
        let (Some(&ca), Some(&cb)) = (capital.get(&pa), capital.get(&pb)) else { continue };
        if ca == cb {
            continue;
        }
        let pair = if ca < cb { [ca, cb] } else { [cb, ca] };
        pairs.insert((pair[0], pair[1]), pair);
    }
    let mut out: Vec<[u32; 2]> = pairs.into_values().collect();
    out.sort_unstable();
    out
}
