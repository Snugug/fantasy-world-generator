//! Port of packages/generator/src/settlement-commerce.ts.

use crate::core::{AdministrativeTier, RouteMedium, Settlement, WorldState, MANUFACTURED_TRADE_GOODS};
use crate::gen::road_economy::prosperity_from_income;
use crate::gen::routes::polyline_length_meters;
use fmg_js as js;
use fmg_js::{JsMap, JsSet};
use rustc_hash::FxHashMap;

// Constants (design §6.10)

/// Added to a capital's prosperity before the final clamp.
pub const CAPITAL_PROSPERITY_BONUS: f64 = 0.25;
pub const SETTLEMENT_PROSPERITY_MIN: f64 = 0.18;
pub const SETTLEMENT_PROSPERITY_MAX: f64 = 0.98;
/// Trade-flux units per tonne of throughput per head.
pub const TRADE_FLUX_PER_THROUGHPUT_PER_HEAD: f64 = 4.5;
/// `market` when throughput per head (t/person/year) reaches this.
pub const MARKET_MIN_THROUGHPUT_PER_HEAD: f64 = 0.1;
/// `warehouse` when throughput (t/year) reaches this.
pub const WAREHOUSE_MIN_THROUGHPUT: f64 = 10_000.0;
/// `customs-house` when a mode change or polity border is handled and throughput reaches this.
pub const CUSTOMS_HOUSE_MIN_THROUGHPUT: f64 = 6_000.0;
/// `caravanserai` when through traffic (throughput) reaches this and no water route is served.
pub const CARAVANSERAI_MIN_THROUGHPUT: f64 = 4_000.0;
/// `manufactory` when manufactured output (t/year, all manufactured goods) reaches this.
pub const MANUFACTORY_MIN_OUTPUT: f64 = 1_500.0;
/// A manufactory is `major` from this many tonnes of manufactured output a year.
pub const MANUFACTORY_MAJOR_OUTPUT: f64 = 5_000.0;
/// `guildhall` when at least GUILDHALL_MIN_GOODS manufactured goods each exceed GUILDHALL_GOOD_MIN_TONNES.
pub const GUILDHALL_MIN_GOODS: u32 = 3;
pub const GUILDHALL_GOOD_MIN_TONNES: f64 = 400.0;

/// What a settlement's surface (land, sea, river) routes say about its trade; transit is ignored.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SettlementTradeContext {
    pub has_land_route: bool,
    pub has_water_route: bool,
    /// Endpoint of a land route whose other endpoint belongs to a different polity.
    pub crosses_polity_border: bool,
    /// Share of the settlement's throughput carried by land, 0..1.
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

/// Builds the trade context of every settlement from its land, sea and river routes (keyed by
/// settlement id, in settlement order).
pub fn compute_settlement_trade_contexts(state: &WorldState) -> JsMap<u32, SettlementTradeContext> {
    // Pure lookups: iteration order of these maps is never observed.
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
        let len = match r.length_meters {
            Some(l) => l,
            None => polyline_length_meters(&r.coordinates, state.meta.planet_radius_meters),
        };
        let weight = js::max(0.0, r.traffic.trade) * len;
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
    let mut out: JsMap<u32, SettlementTradeContext> = fmg_js::collections::js_map();
    for s in &state.settlements {
        let Some(e) = acc.get(&(s.id as i64)) else {
            out.insert(
                s.id,
                SettlementTradeContext {
                    has_land_route: false,
                    has_water_route: false,
                    crosses_polity_border: false,
                    land_share: 1.0,
                },
            );
            continue;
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
        out.insert(
            s.id,
            SettlementTradeContext {
                has_land_route: e.land,
                has_water_route: e.water,
                crosses_polity_border: e.border,
                land_share,
            },
        );
    }
    out
}

// Prosperity, trade flux and commercial grants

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
    js::min(SETTLEMENT_PROSPERITY_MAX, js::max(SETTLEMENT_PROSPERITY_MIN, base + bonus))
}

/// `{ landTrade, seaTrade }` for the sector formulas.
#[derive(Clone, Copy, Debug)]
pub struct TradeFlux {
    pub land_trade: f64,
    pub sea_trade: f64,
}

/// `landTrade` / `seaTrade` for the sector formulas, from throughput per head split by mode.
pub fn settlement_trade_flux(s: &Settlement, ctx: &SettlementTradeContext) -> TradeFlux {
    let total = throughput_per_head(s) * TRADE_FLUX_PER_THROUGHPUT_PER_HEAD;
    TradeFlux { land_trade: total * ctx.land_share, sea_trade: total * (1.0 - ctx.land_share) }
}

pub fn manufactured_output(s: &Settlement) -> f64 {
    let mut t = 0.0;
    for &g in MANUFACTURED_TRADE_GOODS {
        t += s.economy.production.get(g.as_str()).copied().unwrap_or(0.0);
    }
    t
}

/// Ids of the world's top producer of each manufactured good (positive output; ties to the lowest id).
pub fn top_manufacturer_ids(state: &WorldState) -> JsSet<u32> {
    let mut top: JsSet<u32> = fmg_js::collections::js_set();
    for &g in MANUFACTURED_TRADE_GOODS {
        let mut best: Option<&Settlement> = None;
        let mut best_t = 0.0;
        for s in &state.settlements {
            let t = s.economy.production.get(g.as_str()).copied().unwrap_or(0.0);
            if t > best_t || (t == best_t && t > 0.0 && best.is_some() && s.id < best.unwrap().id) {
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

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct CommercialGrants {
    pub market: bool,
    pub warehouse: bool,
    pub customs_house: bool,
    pub caravanserai: bool,
    pub manufactory: bool,
    pub guildhall: bool,
}

/// Which throughput-driven commercial institutions a settlement is granted (design §6.10).
pub fn commercial_grants(s: &Settlement, ctx: &SettlementTradeContext, top_manufacturers: &JsSet<u32>) -> CommercialGrants {
    let thr = s.economy.trade_throughput;
    let mode_change = ctx.has_land_route && ctx.has_water_route;
    let mut goods_above = 0;
    for &g in MANUFACTURED_TRADE_GOODS {
        if s.economy.production.get(g.as_str()).copied().unwrap_or(0.0) > GUILDHALL_GOOD_MIN_TONNES {
            goods_above += 1;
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
