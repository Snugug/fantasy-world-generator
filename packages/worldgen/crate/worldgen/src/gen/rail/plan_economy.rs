//! Port of packages/generator/src/rail/plan-economy.ts.
//!
//! What a line is worth: metres by rail between stations, the trade it would win, and the traffic
//! over each link.

use fmg_js::sort::v8_sort_copy;
use fmg_js::{JsMap, JsSet};

use crate::gen::economy_trade::TrafficByClass;
use crate::gen::min_heap::MinHeap;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_paths::cell_meters;
use crate::gen::rail::plan_world::pair_key_of;
use crate::gen::rail_economics::{build_rail_economy, paved_km_by_polity_land, rail_journey_cost, share_by_rail, RailEconomy};

/// `Assessment`: what a line is worth.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Assessment {
    /// Kilometres of new track.
    pub km: f64,
    /// Cost in kilometres of level line.
    pub cost_km: f64,
    /// Tonnes a year the line would carry that do not go by rail today.
    pub tonnes: f64,
    pub score: f64,
}

/// Station id → [station id, metres of track] (`Map<number, Array<[number, number]>>`).
pub type RailLinks = JsMap<u32, Vec<(u32, f64)>>;

/// `railMetersOver`'s result: metres by rail from the station to every station it reaches, and the station before each.
#[derive(Clone, Debug, Default)]
pub struct RailMeters {
    pub meters: JsMap<u32, f64>,
    pub via: JsMap<u32, u32>,
}

/// `planEconomy`'s part. `economy` is `memo.economy` (read it with `Plan::economy()`).
#[derive(Default)]
pub struct PlanEconomy {
    /// `pavedKm`: by `(polityId, land)`.
    pub paved_km: JsMap<(u32, i32), f64>,
}

impl<'a> Plan<'a> {
    /// `planEconomy(args, reportPart, worldPart, pathsPart)`.
    pub fn plan_economy(&mut self) {
        let state = self.args.state;
        let base_routes = self.args.base_routes;
        if self.args.memo.economy.is_none() {
            self.args.memo.economy = Some(build_rail_economy(state, base_routes));
        }
        let (world, paths) = (&self.world, &self.paths);
        let paved_km = paved_km_by_polity_land(state, base_routes, &world.land_comp, |u, v| cell_meters(world, paths, u, v));
        self.economy = PlanEconomy { paved_km };
    }

    /// `economy` (= `memo.economy`).
    #[inline]
    pub fn economy(&self) -> &RailEconomy {
        self.args.memo.economy.as_ref().unwrap()
    }

    /// `pathMeters(path)`.
    pub fn path_meters(&self, path: &[u32]) -> f64 {
        let mut m = 0.0;
        for i in 0..path.len().saturating_sub(1) {
            m += self.cell_meters(path[i], path[i + 1]);
        }
        m
    }

    /// `railLinks(extra)`: every stretch laid, plus `extra` stretches.
    pub fn rail_links(&self, extra: &[Vec<u32>]) -> RailLinks {
        let mut links: RailLinks = JsMap::default();
        fn add(links: &mut RailLinks, a: u32, b: u32, m: f64) {
            links.entry(a).or_default().push((b, m));
            links.entry(b).or_default().push((a, m));
        }
        let w = &self.world;
        for c in &w.chain_list {
            if c.meters.get().is_nan() {
                c.meters.set(self.path_meters(&c.chain));
            }
            add(&mut links, c.lo, c.hi, c.meters.get());
        }
        for seg in extra {
            let a = w.settlement_by_cell[&seg[0]];
            let b = w.settlement_by_cell[&seg[seg.len() - 1]];
            if a.id != b.id && !w.chain_by_pair.contains_key(&pair_key_of(a.id, b.id)) {
                add(&mut links, a.id, b.id, self.path_meters(seg));
            }
        }
        links
    }

    /// `railMetersOver(links, from)`.
    pub fn rail_meters_over(&self, links: &RailLinks, from: u32) -> RailMeters {
        rail_meters_over(links, from)
    }

    /// `trafficOver(links)`: what each stretch of `links` carries, by `pairKeyOf`.
    pub fn traffic_over(&self, links: &RailLinks) -> JsMap<(u32, u32), TrafficByClass> {
        let economy = self.economy();
        let mut out: JsMap<(u32, u32), TrafficByClass> = JsMap::default();
        let mut froms: Vec<u32> = links.keys().copied().collect();
        v8_sort_copy(&mut froms, |x, y| x as f64 - y as f64);
        for from in froms {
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

/// `railMetersOver(links, from)`: Dijkstra over the links, the lower id first among equals.
pub fn rail_meters_over(links: &RailLinks, from: u32) -> RailMeters {
    let mut meters: JsMap<u32, f64> = JsMap::default();
    meters.insert(from, 0.0);
    let mut via: JsMap<u32, u32> = JsMap::default();
    let mut done: JsSet<u32> = JsSet::default();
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
    RailMeters { meters, via }
}
