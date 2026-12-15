//! Cached per-world settlement cell lookup (`mask` + `FxHashSet`) and `RoadEconomyResult`.

use super::reroute_onto_existing_road::PostRoadPair;
use crate::core::{AdministrativeTier, Settlement, WorldState};
use crate::gen::economy_trade::{SettlementGoods, TrafficByClass, UpgradeCandidate, UpgradeDecision, UpgradeTier};
use crate::gen::land_network::{LandNetwork, RoadSurface};
use crate::gen::road_graph::RoadEdgeKey;
use fmg_js::collections::js_map;
use fmg_js::JsMap;
use rustc_hash::{FxHashMap, FxHashSet};
use std::cell::RefCell;
use std::rc::Rc;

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
}

pub(crate) struct SettlementCellsCache {
    stamp: (usize, usize, usize),
    pub(crate) mask: Vec<u8>,
    pub(crate) set: FxHashSet<usize>,
}

pub(crate) fn settlement_cells_for(state: &WorldState) -> Rc<SettlementCellsCache> {
    thread_local! {
        static CACHE: RefCell<Option<Rc<SettlementCellsCache>>> = const { RefCell::new(None) };
    }
    let stamp = (state.settlements.as_ptr() as usize, state.settlements.len(), state.mesh.cell_count as usize);
    CACHE.with(|c| {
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
    pub lane_traffic: JsMap<(bool, i32, i32), TrafficByClass>,
    pub decisions: Vec<UpgradeDecision>,
    pub post_roads: Vec<PostRoadPair>,
    pub searches_per_pass: Vec<u32>,
}

pub fn bordering_capital_pairs(state: &WorldState) -> Vec<[u32; 2]> {
    let mesh = &state.mesh;
    let cells = &state.cells;
    // `borders`: a Set of `${pu}:${pv}` strings, iterated in insertion order.
    let mut borders: fmg_js::JsSet<(u32, u32)> = fmg_js::collections::js_set();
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
    fmg_js::sort::sort_by(&mut sorted, |a, b| a.id as f64 - b.id as f64);
    for s in sorted {
        if s.administrative_tier == AdministrativeTier::Capital && !capital.contains_key(&s.polity_id) {
            capital.insert(s.polity_id, s.id);
        }
    }
    let mut pairs: JsMap<(u32, u32), [u32; 2]> = js_map();
    for &(pa, pb) in &borders {
        let (Some(&ca), Some(&cb)) = (capital.get(&pa), capital.get(&pb)) else { continue };
        if ca == cb {
            continue;
        }
        let pair = if ca < cb { [ca, cb] } else { [cb, ca] };
        pairs.insert((pair[0], pair[1]), pair);
    }
    let mut out: Vec<[u32; 2]> = pairs.into_values().collect();
    fmg_js::sort::v8_sort_copy(&mut out, |a, b| {
        let d = a[0] as f64 - b[0] as f64;
        if d != 0.0 {
            d
        } else {
            a[1] as f64 - b[1] as f64
        }
    });
    out
}
