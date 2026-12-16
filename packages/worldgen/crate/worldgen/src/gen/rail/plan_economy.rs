//! What a line is worth: metres by rail between stations, the trade it would win, and the traffic
//! over each link.

use rustc_hash::{FxHashMap, FxHashSet};
use std::collections::BTreeMap;

use crate::gen::economy_trade::TrafficByClass;
use crate::gen::min_heap::MinHeap;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_world::pair_key_of;
use crate::gen::rail_economics::{build_rail_economy, paved_km_by_polity_land, rail_journey_cost, share_by_rail, RailEconomy};

/// Station id → the stations it is joined to and the metres of track to each.
pub type RailLinks = BTreeMap<u32, Vec<(u32, f64)>>;

/// Metres by rail from the station to every station it reaches, and the station before each.
#[derive(Clone, Debug, Default)]
pub struct RailMeters {
    pub meters: FxHashMap<u32, f64>,
    pub via: FxHashMap<u32, u32>,
    /// The stations reached, nearest first.
    pub order: Vec<u32>,
}

/// The economy part (the economy itself is kept in the memo: read it with `Plan::economy()`).
#[derive(Default)]
pub struct PlanEconomy {
    /// Paved road km by `(polity id, land)`.
    pub paved_km: BTreeMap<(u32, i32), f64>,
}

impl<'a> Plan<'a> {
    /// The economy part: the memo's economy (built once) and the paved road by polity and land.
    pub fn plan_economy(&mut self) {
        let state = self.args.state;
        let base_routes = self.args.base_routes;
        if self.args.memo.economy.is_none() {
            self.args.memo.economy = Some(build_rail_economy(state, base_routes));
        }
        let world = &self.world;
        let paved_km = paved_km_by_polity_land(state, base_routes, &world.land_comp, |u, v| world.cell_meters(u, v));
        self.economy = PlanEconomy { paved_km };
    }

    /// The world's rail economy.
    #[inline]
    pub fn economy(&self) -> &RailEconomy {
        self.args.memo.economy.as_ref().unwrap()
    }

    /// Every stretch laid, plus `extra` stretches.
    pub fn rail_links(&self, extra: &[Vec<u32>]) -> RailLinks {
        let mut links: RailLinks = BTreeMap::new();
        fn add(links: &mut RailLinks, a: u32, b: u32, m: f64) {
            links.entry(a).or_default().push((b, m));
            links.entry(b).or_default().push((a, m));
        }
        let w = &self.world;
        for c in &w.chain_list {
            if c.meters.get().is_nan() {
                c.meters.set(self.world.path_meters(&c.chain));
            }
            add(&mut links, c.lo, c.hi, c.meters.get());
        }
        for seg in extra {
            let a = w.settlement_by_cell[&seg[0]];
            let b = w.settlement_by_cell[&seg[seg.len() - 1]];
            if a.id != b.id && !w.chain_by_pair.contains_key(&pair_key_of(a.id, b.id)) {
                add(&mut links, a.id, b.id, self.world.path_meters(seg));
            }
        }
        links
    }

    /// What each stretch of `links` carries, by `pair_key_of`.
    pub fn traffic_over(&self, links: &RailLinks) -> FxHashMap<(u32, u32), TrafficByClass> {
        let economy = self.economy();
        let mut out: FxHashMap<(u32, u32), TrafficByClass> = FxHashMap::default();
        for &from in links.keys() {
            let mut search: Option<RailMeters> = None;
            let Some(list) = economy.pairs_of.get(&from) else { continue };
            for &i in list {
                let p = &economy.pairs[i];
                if p.a != from || !links.contains_key(&p.b) {
                    continue;
                }
                let s = search.get_or_insert_with(|| rail_meters_over(links, from));
                let Some(&meters) = s.meters.get(&p.b) else { continue };
                let by_rail = p.tonnes * share_by_rail(rail_journey_cost(meters / 1000.0), p.present_cost);
                let mut at = p.b;
                while at != from {
                    let before = s.via[&at];
                    let key = pair_key_of(before, at);
                    let t = out.entry(key).or_insert(TrafficByClass { market: 0.0, goods: 0.0, state: 0.0 });
                    *t.get_mut(p.cls) += by_rail;
                    at = before;
                }
            }
        }
        out
    }
}

/// Dijkstra over the links, the lower id first among equals.
pub fn rail_meters_over(links: &RailLinks, from: u32) -> RailMeters {
    let mut meters: FxHashMap<u32, f64> = FxHashMap::default();
    meters.insert(from, 0.0);
    let mut via: FxHashMap<u32, u32> = FxHashMap::default();
    let mut done: FxHashSet<u32> = FxHashSet::default();
    let mut order: Vec<u32> = Vec::new();
    let mut heap = MinHeap::new();
    heap.push(from, 0.0);
    loop {
        let u = heap.pop_id();
        if u < 0 {
            break;
        }
        let u = u as u32;
        if !done.insert(u) {
            continue;
        }
        order.push(u);
        let d = meters[&u];
        let Some(list) = links.get(&u) else { continue };
        for &(v, m) in list {
            let nm = d + m;
            if meters.get(&v).copied().unwrap_or(f64::INFINITY) > nm {
                meters.insert(v, nm);
                via.insert(v, u);
                heap.push(v, nm);
            }
        }
    }
    RailMeters { meters, via, order }
}
