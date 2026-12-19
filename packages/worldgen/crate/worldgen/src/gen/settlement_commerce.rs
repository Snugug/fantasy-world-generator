//! What a settlement's surface (land, sea, river) routes say about its trade; transit is ignored.

use crate::core::{AdministrativeTier, RouteMedium, Settlement, WorldState, MANUFACTURED_TRADE_GOODS};
use crate::gen::road_economy::{prosperity_from_income, GoodLookup};
use crate::gen::routes::polyline_length_meters;
use rustc_hash::{FxHashMap, FxHashSet};
use std::collections::BTreeMap;

pub const CAPITAL_PROSPERITY_BONUS: f64 = 0.25;
pub const SETTLEMENT_PROSPERITY_MIN: f64 = 0.18;
pub const SETTLEMENT_PROSPERITY_MAX: f64 = 0.98;
pub const TRADE_FLUX_PER_THROUGHPUT_PER_HEAD: f64 = 4.5;
pub const MARKET_MIN_THROUGHPUT_PER_HEAD: f64 = 0.1;
pub const WAREHOUSE_MIN_THROUGHPUT: f64 = 10_000.0;
pub const CUSTOMS_HOUSE_MIN_THROUGHPUT: f64 = 6_000.0;
pub const CARAVANSERAI_MIN_THROUGHPUT: f64 = 4_000.0;
pub const MANUFACTORY_MIN_OUTPUT: f64 = 1_500.0;
pub const MANUFACTORY_MAJOR_OUTPUT: f64 = 5_000.0;
pub const GUILDHALL_MIN_GOODS: f64 = 3.0;
pub const GUILDHALL_GOOD_MIN_TONNES: f64 = 400.0;

/// What a settlement's surface (land, sea, river) routes say about its trade; transit is ignored.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SettlementTradeContext {
    pub has_land_route: bool,
    pub has_water_route: bool,
    pub crosses_polity_border: bool,
    pub land_share: f64,
}

#[derive(Default)]
struct Acc {
    land: bool,
    water: bool,
    border: bool,
    land_w: f64,
    water_w: f64,
    land_len: f64,
    water_len: f64,
}

fn accumulate_settlement_routes(state: &WorldState) -> FxHashMap<i64, Acc> {
    // `polityOf.get(id)` of a missing id is undefined; ids are settlement ids or -1.
    let polity_of: FxHashMap<i64, u32> = state.settlements.iter().map(|s| (s.id as i64, s.polity_id)).collect();
    let mut acc: FxHashMap<i64, Acc> = FxHashMap::default();
    for r in &state.routes {
        if r.to_rural_site_id.is_some() {
            continue;
        }
        let is_land = r.medium == RouteMedium::Land;
        if !is_land && r.medium != RouteMedium::Sea && r.medium != RouteMedium::River {
            continue;
        }
        let len = r.length_meters.unwrap_or_else(|| polyline_length_meters(&r.coordinates, state.meta.planet_radius_meters));
        let weight = f64::max(0.0, r.traffic.trade) * len;
        let crosses = is_land
            && polity_of.get(&(r.from_settlement_id as i64)) != polity_of.get(&(r.to_settlement_id as i64));
        for id in [r.from_settlement_id as i64, r.to_settlement_id as i64] {
            let e = acc.entry(id).or_default();
            if is_land {
                e.land = true;
                e.land_w += weight;
                e.land_len += len;
                if crosses {
                    e.border = true;
                }
            } else {
                e.water = true;
                e.water_w += weight;
                e.water_len += len;
            }
        }
    }
    acc
}

fn trade_context_from_acc(e: Option<&Acc>) -> SettlementTradeContext {
    let Some(e) = e else {
        return SettlementTradeContext {
            has_land_route: false,
            has_water_route: false,
            crosses_polity_border: false,
            land_share: 1.0,
        };
    };
    let land_share = if !e.water {
        1.0
    } else if !e.land {
        0.0
    } else if e.land_w + e.water_w > 0.0 {
        e.land_w / (e.land_w + e.water_w)
    } else if e.land_len + e.water_len > 0.0 {
        e.land_len / (e.land_len + e.water_len)
    } else {
        1.0
    };
    SettlementTradeContext {
        has_land_route: e.land,
        has_water_route: e.water,
        crosses_polity_border: e.border,
        land_share,
    }
}

/// Builds the trade context of every settlement from its land, sea and river routes. Keyed by
/// settlement id, in settlement order (a JS Map).
pub fn compute_settlement_trade_contexts(state: &WorldState) -> BTreeMap<u32, SettlementTradeContext> {
    let acc = accumulate_settlement_routes(state);
    let mut out = BTreeMap::new();
    for s in &state.settlements {
        out.insert(s.id, trade_context_from_acc(acc.get(&(s.id as i64))));
    }
    out
}

pub fn throughput_per_head(s: &Settlement) -> f64 {
    if s.population > 0.0 {
        s.economy.trade_throughput / s.population
    } else {
        0.0
    }
}

/// Final prosperity: the road economy's income-per-head prosperity plus the capital bonus, clamped.
pub fn settlement_prosperity(s: &Settlement) -> f64 {
    let base = prosperity_from_income(&s.economy.production, s.economy.trade_throughput, s.population);
    let bonus = if s.administrative_tier == AdministrativeTier::Capital { CAPITAL_PROSPERITY_BONUS } else { 0.0 };
    f64::min(SETTLEMENT_PROSPERITY_MAX, f64::max(SETTLEMENT_PROSPERITY_MIN, base + bonus))
}

/// `{ landTrade, seaTrade }`.
pub fn settlement_trade_flux(s: &Settlement, ctx: &SettlementTradeContext) -> (f64, f64) {
    let total = throughput_per_head(s) * TRADE_FLUX_PER_THROUGHPUT_PER_HEAD;
    (total * ctx.land_share, total * (1.0 - ctx.land_share))
}

pub fn manufactured_output(s: &Settlement) -> f64 {
    let mut t = 0.0;
    for &g in MANUFACTURED_TRADE_GOODS {
        t += s.economy.production.good_or0(g);
    }
    t
}

/// Ids of the world's top producer of each manufactured good (positive output; ties to the lowest id).
pub fn top_manufacturer_ids(state: &WorldState) -> FxHashSet<u32> {
    let mut top = FxHashSet::default();
    for &g in MANUFACTURED_TRADE_GOODS {
        let mut best: Option<&Settlement> = None;
        let mut best_t = 0.0;
        for s in &state.settlements {
            let t = s.economy.production.good_or0(g);
            if t > best_t || (t == best_t && t > 0.0 && best.is_some_and(|b| s.id < b.id)) {
                best = Some(s);
                best_t = t;
            }
        }
        if let Some(b) = best {
            top.insert(b.id);
        }
    }
    top
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CommercialGrants {
    pub market: bool,
    pub warehouse: bool,
    pub customs_house: bool,
    pub caravanserai: bool,
    pub manufactory: bool,
    pub guildhall: bool,
}

/// Which throughput-driven commercial institutions a settlement is granted (design §6.10).
pub fn commercial_grants(
    s: &Settlement,
    ctx: &SettlementTradeContext,
    top_manufacturers: &FxHashSet<u32>,
) -> CommercialGrants {
    let thr = s.economy.trade_throughput;
    let mode_change = ctx.has_land_route && ctx.has_water_route;
    let mut goods_above = 0.0;
    for &g in MANUFACTURED_TRADE_GOODS {
        if s.economy.production.good_or0(g) > GUILDHALL_GOOD_MIN_TONNES {
            goods_above += 1.0;
        }
    }
    CommercialGrants {
        market: throughput_per_head(s) >= MARKET_MIN_THROUGHPUT_PER_HEAD,
        warehouse: thr >= WAREHOUSE_MIN_THROUGHPUT,
        customs_house: (mode_change || ctx.crosses_polity_border) && thr >= CUSTOMS_HOUSE_MIN_THROUGHPUT,
        caravanserai: thr >= CARAVANSERAI_MIN_THROUGHPUT && !ctx.has_water_route,
        manufactory: manufactured_output(s) >= MANUFACTORY_MIN_OUTPUT,
        guildhall: top_manufacturers.contains(&s.id) || goods_above >= GUILDHALL_MIN_GOODS,
    }
}
