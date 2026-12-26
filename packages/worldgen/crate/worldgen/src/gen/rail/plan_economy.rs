//! What a line is worth: metres by rail between stations, the trade it would win, and the traffic
//! over each link.

use rustc_hash::FxHashMap;
use std::collections::BTreeMap;
use std::rc::Rc;

use crate::gen::economy_trade::TrafficByClass;
use crate::gen::min_heap::MinHeap;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_world::pair_key_of;
use crate::gen::rail_economics::{build_rail_economy, paved_km_by_polity_land, rail_journey_cost, share_by_rail, RailEconomy};

pub use crate::gen::rail::rail_links::RailLinks;

/// Metres by rail from the station to every station it reaches, and the station before each,
/// kept by station id.
#[derive(Clone, Debug, Default)]
pub struct RailMeters {
    meters: Vec<f64>,
    via: Vec<u32>,
    /// The search that last reached each station, and this search's number.
    reached: Vec<u32>,
    search: u32,
    /// The stations reached, nearest first.
    pub order: Vec<u32>,
}

impl RailMeters {
    /// Metres by rail to station `id`, where the search reached it.
    #[inline]
    pub fn to(&self, id: u32) -> Option<f64> {
        (self.reached.get(id as usize) == Some(&self.search)).then(|| self.meters[id as usize])
    }

    /// The station before `id` on the shortest way to it (`id` reached, and not the start).
    #[inline]
    pub fn via(&self, id: u32) -> u32 {
        self.via[id as usize]
    }

    /// Metres by rail to each station reached, by station id.
    pub fn by_station(&self) -> FxHashMap<u32, f64> {
        self.order.iter().map(|&id| (id, self.meters[id as usize])).collect()
    }

    /// Starts a search: no station reached yet.
    fn start(&mut self) {
        if self.search == u32::MAX {
            self.reached.fill(0);
            self.search = 0;
        }
        self.search += 1;
        self.order.clear();
    }

    /// Station `id` reached at `meters` from `via`.
    fn reach(&mut self, id: u32, meters: f64, via: u32) {
        let at = id as usize;
        if self.reached.len() <= at {
            self.meters.resize(at + 1, 0.0);
            self.via.resize(at + 1, 0);
            self.reached.resize(at + 1, 0);
        }
        self.meters[at] = meters;
        self.via[at] = via;
        self.reached[at] = self.search;
    }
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
            self.args.memo.economy = Some(Rc::new(build_rail_economy(state, base_routes)));
        }
        let world = &self.world;
        let paved_km = self
            .args
            .memo
            .paved_km
            .get_or_insert_with(|| paved_km_by_polity_land(state, base_routes, &world.land_comp, |u, v| world.cell_meters(u, v)))
            .clone();
        self.economy = PlanEconomy { paved_km };
    }

    /// The world's rail economy.
    #[inline]
    pub fn economy(&self) -> &RailEconomy {
        self.args.memo.economy.as_deref().unwrap()
    }

    /// Shared handle to the world's rail economy (zero-allocation clone).
    #[inline]
    pub fn economy_rc(&self) -> Rc<RailEconomy> {
        Rc::clone(self.args.memo.economy.as_ref().unwrap())
    }

    /// Every stretch laid, plus `extra` stretches.
    pub fn rail_links(&self, extra: &[Vec<u32>]) -> RailLinks {
        self.world.links_with(extra)
    }

    /// What each stretch of `links` carries, by `pair_key_of`.
    pub fn traffic_over(&self, links: &RailLinks) -> FxHashMap<(u32, u32), TrafficByClass> {
        let economy = self.economy();
        let mut out: FxHashMap<(u32, u32), TrafficByClass> = FxHashMap::default();
        let mut search = RailMetersSearch::default();
        for from in links.stations() {
            let mut searched = false;
            let Some(list) = economy.pairs_of.get(&from) else { continue };
            for &i in list {
                let p = &economy.pairs[i];
                if p.a != from || !links.contains_key(&p.b) {
                    continue;
                }
                if !searched {
                    search.run(links, from);
                    searched = true;
                }
                let s = &search.found;
                let Some(meters) = s.to(p.b) else { continue };
                let by_rail = p.tonnes * share_by_rail(rail_journey_cost(meters / 1000.0), p.present_cost);
                let mut at = p.b;
                while at != from {
                    let before = s.via(at);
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
    let mut search = RailMetersSearch::default();
    search.run(links, from);
    search.found
}

/// A search of metres by rail that keeps its room between searches.
#[derive(Default)]
pub struct RailMetersSearch {
    /// What the last search found.
    pub found: RailMeters,
    /// The search that last settled each station (by id).
    done: Vec<u32>,
    heap: MinHeap,
}

impl RailMetersSearch {
    /// Dijkstra over the links from `from`, the lower id first among equals, into `self.found`.
    pub fn run(&mut self, links: &RailLinks, from: u32) {
        let (found, done, heap) = (&mut self.found, &mut self.done, &mut self.heap);
        found.start();
        // The searches are numbered from 1 again once the numbers run out.
        if found.search == 1 {
            done.fill(0);
        }
        heap.clear();
        found.reach(from, 0.0, from);
        heap.push(from, 0.0);
        while let Some((u, _)) = heap.pop() {
            let at = u as usize;
            if done.len() <= at {
                done.resize(at + 1, 0);
            }
            if done[at] == found.search {
                continue;
            }
            done[at] = found.search;
            found.order.push(u);
            let d = found.meters[at];
            for (v, m) in links.of(u) {
                let nm = d + m;
                if found.to(v).unwrap_or(f64::INFINITY) > nm {
                    found.reach(v, nm, u);
                    heap.push(v, nm);
                }
            }
        }
    }
}
