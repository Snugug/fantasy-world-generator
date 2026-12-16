//! Port of packages/generator/src/transport-networks/compute-city-metrics.ts.
//!
//! `TransportNetwork`, `CityMetrics`, `TransportContext`, `pairKey`, `pairsOf`, `endpointsOf` and what goes with them.

use super::upgrade_station_feeders::{pave_for_rail, upgrade_station_feeders};
use crate::core::{
    AdministrativeTier, GeoBounds, PolityRegime, Route, RouteMedium, Settlement, TransportTechParams, WorldState,
};
use crate::core::geo::{lon_lat_to_mercator_normalized, mercator_normalized_to_lon_lat};
use crate::gen::rail::commodities::compute_settlement_commodity_profiles;
use crate::gen::rail::generate::generate_engineered_rail_routes;
use crate::gen::rail::generate_args::GenerateRailArgs;
use crate::gen::rail::plan::RailReports;
use crate::gen::rail::traffic::refresh_rail_traffic;
use crate::gen::road_graph::river_threshold_for;
use crate::gen::terrain_ground::TerrainGround;
use fmg_js::collections::js_set;
use fmg_js::jsb::Float32Array;
use fmg_js::{JsMap, JsSet};
use rustc_hash::{FxHashMap, FxHashSet};

/// The networks above the roads, in dependency order (design §6.9).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TransportNetwork {
    Rail,
    Airship,
    Teleportation,
}

pub const TRANSPORT_NETWORK_ORDER: [TransportNetwork; 3] =
    [TransportNetwork::Rail, TransportNetwork::Airship, TransportNetwork::Teleportation];

#[derive(Clone, Copy, Debug)]
pub struct CityMetrics {
    pub est_pop: f64,
    pub est_wealth: f64,
    pub mass: f64,
}

/// Everything the three network stages read, derived from the state and the land/water routes.
pub struct TransportContext<'a> {
    pub tech: TransportTechParams,
    pub ordered_settlements: Vec<&'a Settlement>,
    pub land_comp: Vec<i32>,
    /// Settlement id → road component over unpaved-or-better land routes (rail-off skyport rule only).
    pub road_component_of: JsMap<u32, u32>,
    pub diag_meters: f64,
    /// Lookups only.
    pub city_metrics: FxHashMap<u32, CityMetrics>,
    pub next_route_id: u32,
    /// Stands in for the TS per-world WeakMaps the rail stage reads and writes (`railPlanReports`,
    /// `railFeederTonnes`): fresh per transport stage.
    pub rail_reports: RailReports,
    /// The per-world terrain ground cache (`getGround`'s WeakMap), shared by the whole stage.
    pub ground: TerrainGround,
}

/// `pairKey(a, b)` = `${min}-${max}`: as a tuple (Sets of it are only added to and read).
#[inline]
pub fn pair_key(id_a: i32, id_b: i32) -> (i32, i32) {
    (id_a.min(id_b), id_a.max(id_b))
}

/// `pairsOf(routes, medium)` (add/has only).
pub fn pairs_of(routes: &[Route], medium: RouteMedium) -> FxHashSet<(i32, i32)> {
    let mut out = FxHashSet::default();
    for r in routes {
        if r.medium == medium {
            out.insert(pair_key(r.from_settlement_id, r.to_settlement_id));
        }
    }
    out
}

/// `endpointsOf(routes, medium)`, in the TS Set's insertion order.
pub fn endpoints_of<'r>(routes: impl IntoIterator<Item = &'r Route>, medium: RouteMedium) -> JsSet<i32> {
    let mut out = js_set();
    for r in routes {
        if r.medium != medium {
            continue;
        }
        out.insert(r.from_settlement_id);
        out.insert(r.to_settlement_id);
    }
    out
}

/// Metropolitan size used in skyport and teleportation ranking: the settlement's real population
/// times this. 0.75 maps the median final capital population (about 70,000) onto the 52,000 the
/// ranking used per capital when population was a placeholder, so the size term and the 15,000
/// threshold for provincial skyports keep their old range.
pub const SKYPORT_POPULATION_SCALE: f64 = 0.75;

/// Deterministic metropolitan size, affluence and gravity mass for skyport and teleportation
/// ranking. Size is the real population (rescaled, see SKYPORT_POPULATION_SCALE). Trade flux is the
/// settlement's economy throughput divided by the world's largest (land routes are split into
/// single-surface pieces, so a per-route sum would double-count).
pub fn compute_city_metrics(
    state: &WorldState,
    ordered_settlements: &[&Settlement],
    land_comp: &[i32],
) -> FxHashMap<u32, CityMetrics> {
    let mut polity_map: FxHashMap<u32, usize> = FxHashMap::default();
    for (i, p) in state.polities.iter().enumerate() {
        polity_map.insert(p.id, i);
    }
    let commodity_profiles = compute_settlement_commodity_profiles(state, Some(land_comp));
    // Throughput is in tonnes; normalise by the world maximum so the flux terms keep a 0..1 range.
    let mut max_throughput = 0.0;
    for s in ordered_settlements {
        max_throughput = f64::max(max_throughput, s.economy.trade_throughput);
    }
    let mut out: FxHashMap<u32, CityMetrics> = FxHashMap::default();
    for s in ordered_settlements {
        let flux = if max_throughput > 0.0 { s.economy.trade_throughput / max_throughput } else { 0.0 };
        let prof = commodity_profiles.get(&s.id);
        let polity = polity_map.get(&s.polity_id).map(|&i| &state.polities[i]);
        // Real population already includes growth from trade, so throughput enters only the wealth term.
        let est_pop = s.population * SKYPORT_POPULATION_SCALE;
        let regime_commercial_bonus = match polity.map(|p| p.regime) {
            Some(PolityRegime::Oligarchy) | Some(PolityRegime::Republic) | Some(PolityRegime::Magocracy) => 0.12,
            _ => 0.0,
        };
        let commodity_wealth = prof.map_or(0.0, |p| p.mining_score) * 0.12
            + prof.map_or(0.0, |p| p.maritime_score) * 0.14
            + if prof.is_some_and(|p| p.is_strategic_commodity_town) { 0.08 } else { 0.0 };
        let tier_term = match s.administrative_tier {
            AdministrativeTier::Capital => 0.28,
            AdministrativeTier::Provincial => 0.12,
            _ => 0.0,
        };
        let est_wealth = f64::min(
            1.0,
            0.30 + tier_term + f64::min(0.32, flux * 0.09) + regime_commercial_bonus + commodity_wealth,
        );
        // Gravity mass heavily weights affluence (propensity of wealthy elites to fly) × metropolitan size
        let mass = f64::powf(est_pop / 20_000.0, 0.78) * f64::powf(est_wealth / 0.55, 1.65);
        out.insert(s.id, CityMetrics { est_pop, est_wealth, mass });
    }
    out
}

pub fn build_bowed_arc_coordinates(
    from_settlement: &Settlement,
    to_settlement: &Settlement,
    bow_fraction: f64,
    bounds: &GeoBounds,
    vertex_count: usize,
) -> Float32Array {
    let x0 = from_settlement.lon;
    let y0 = from_settlement.lat;
    let x1 = to_settlement.lon;
    let y1 = to_settlement.lat;

    // Canonicalize chord orientation by settlement ID so reverse direction traces identical arc
    let canon_dx = if from_settlement.id < to_settlement.id { x1 - x0 } else { x0 - x1 };
    let canon_dy = if from_settlement.id < to_settlement.id { y1 - y0 } else { y0 - y1 };

    let mx = (x0 + x1) * 0.5;
    let my = (y0 + y1) * 0.5;

    let mut off_x = 2.0 * bow_fraction * -canon_dy;
    let mut off_y = 2.0 * bow_fraction * canon_dx;

    // Keep quadratic Bezier midpoint (`mx + 0.5 * offX`, `my + 0.5 * offY`) strictly inside map bounds
    let margin_lon = (bounds.max_lon - bounds.min_lon) * 0.015;
    let margin_lat = (bounds.max_lat - bounds.min_lat) * 0.015;
    let apex_x = mx + off_x * 0.5;
    let apex_y = my + off_y * 0.5;
    if apex_x < bounds.min_lon + margin_lon
        || apex_x > bounds.max_lon - margin_lon
        || apex_y < bounds.min_lat + margin_lat
        || apex_y > bounds.max_lat - margin_lat
    {
        off_x = -off_x;
        off_y = -off_y;
    }

    let cx = mx + off_x;
    let cy = my + off_y;
    let count = vertex_count.max(4);
    let mut out = Float32Array::zeros(count * 2);

    for i in 0..count {
        if i == 0 {
            out[0] = x0 as f32;
            out[1] = y0 as f32;
        } else if i == count - 1 {
            out[i * 2] = x1 as f32;
            out[i * 2 + 1] = y1 as f32;
        } else {
            let t = i as f64 / (count - 1) as f64;
            let u = 1.0 - t;
            let px = u * u * x0 + 2.0 * u * t * cx + t * t * x1;
            let py = u * u * y0 + 2.0 * u * t * cy + t * t * y1;
            out[i * 2] = f64::max(bounds.min_lon, f64::min(bounds.max_lon, px)) as f32;
            out[i * 2 + 1] = f64::max(bounds.min_lat, f64::min(bounds.max_lat, py)) as f32;
        }
    }
    out
}

pub fn build_straight_line_coordinates(
    from_settlement: &Settlement,
    to_settlement: &Settlement,
    vertex_count: usize,
) -> Float32Array {
    let x0 = from_settlement.lon as f32 as f64;
    let y0 = from_settlement.lat as f32 as f64;
    let x1 = to_settlement.lon as f32 as f64;
    let y1 = to_settlement.lat as f32 as f64;
    let [nx0, ny0] = lon_lat_to_mercator_normalized(x0, y0);
    let [nx1, ny1] = lon_lat_to_mercator_normalized(x1, y1);

    let count = vertex_count.max(2);
    let mut out = Float32Array::zeros(count * 2);
    for i in 0..count {
        if i == 0 {
            out[0] = x0 as f32;
            out[1] = y0 as f32;
        } else if i == count - 1 {
            out[i * 2] = x1 as f32;
            out[i * 2 + 1] = y1 as f32;
        } else {
            let t = i as f64 / (count - 1) as f64;
            let nx = nx0 + (nx1 - nx0) * t;
            let ny = ny0 + (ny1 - ny0) * t;
            let [lon, lat] = mercator_normalized_to_lon_lat(nx, ny);
            out[i * 2] = lon as f32;
            out[i * 2 + 1] = lat as f32;
        }
    }
    out
}

/// The `simulatePostRailBase` closure `generateRailNetwork` hands the rail planner: the base routes
/// as the roads would be once the railway `rail` made its feeders and paving. It captures only
/// `state`; `railFeederTonnesFor(state)` (read by `upgradeStationFeeders`) is the `reports` of the
/// planner calling it.
pub fn simulate_post_rail_base(
    state: &WorldState,
    reports: &mut RailReports,
    base: &[Route],
    rail: &[&Route],
) -> Vec<Route> {
    let mut sim: Vec<Route> = Vec::with_capacity(base.len() + rail.len());
    sim.extend(base.iter().cloned());
    sim.extend(rail.iter().map(|r| (*r).clone()));
    upgrade_station_feeders(state, &mut sim, reports);
    pave_for_rail(state, &mut sim);
    sim.retain(|r| r.medium != RouteMedium::Rail);
    sim
}

/// Civil-engineered mainland rail (`'rail'`, surface: null): lines through stations, independent of roads (§6.9).
///
/// Returns the train services the planner asked for (`state.railServices = memo.servicesAsked()`),
/// for the caller to set once it no longer borrows the state.
pub fn generate_rail_network(
    state: &WorldState,
    routes: &mut Vec<Route>,
    ctx: &mut TransportContext,
) -> Option<Vec<crate::core::RailService>> {
    let pinned_rail_routes: Vec<Route> = routes.iter().filter(|r| r.medium == RouteMedium::Rail).cloned().collect();
    let mut water_ports: JsSet<u32> = js_set();
    for id in endpoints_of(routes.iter(), RouteMedium::Sea).iter().chain(endpoints_of(routes.iter(), RouteMedium::River).iter()) {
        water_ports.insert(*id as u32);
    }
    let base_routes: Vec<Route> = routes
        .iter()
        .filter(|r| {
            r.to_rural_site_id.is_none()
                && (r.medium == RouteMedium::Land || r.medium == RouteMedium::Sea || r.medium == RouteMedium::River)
        })
        .cloned()
        .collect();
    let args = GenerateRailArgs {
        state,
        ordered_settlements: &ctx.ordered_settlements,
        river_threshold: river_threshold_for(state),
        start_route_id: ctx.next_route_id,
        existing_pinned_rail_routes: &pinned_rail_routes,
        water_port_ids: &water_ports,
        base_routes: &base_routes,
        tech: &ctx.tech,
        simulate_post_rail_base: true,
        ground: &ctx.ground,
    };
    let generated = generate_engineered_rail_routes(args, &mut ctx.rail_reports);
    for rail_route in generated.routes {
        ctx.next_route_id = ctx.next_route_id.max(rail_route.id + 1);
        routes.push(rail_route);
    }
    upgrade_station_feeders(state, routes, &mut ctx.rail_reports);
    pave_for_rail(state, routes);
    refresh_rail_traffic(state, routes, &mut ctx.rail_reports.economies);
    generated.rail_services
}

/// `isBaseMedium` (unused in the TS as well).
#[allow(dead_code)]
fn is_base_medium(r: &Route) -> bool {
    r.to_rural_site_id.is_none()
        && (r.medium == RouteMedium::Land || r.medium == RouteMedium::Sea || r.medium == RouteMedium::River)
}
