//! Port of packages/generator/src/rail-service-patterns.ts.
//!
//! Victorian stopping patterns: short workings folded into their line (rule 1), expresses (rule 2),
//! through carriages onto branches (rule 3). See the TS file for the rules and their sources.

use crate::core::ontology::resolve_style_default_wall_topology::resolve_settlement_scale_band;
use crate::core::rail_stations::rail_era_params::RailEraParams;
use crate::core::{
    AdministrativeTier, RailService, RailServiceKind, RailServicePattern, RailShortWorking, RailThroughPortion, Route, RouteMedium,
    Settlement, SettlementScaleBand,
};
use crate::gen::rail_service_levels::{busiest_section_passengers, express_trains_per_day, gravity_trips_per_day, is_main_line, km_along, ServiceLevelContext};
use rustc_hash::{FxHashMap, FxHashSet};
use std::cmp::Reverse;

/// A town an express calls at: a city or metropolis, or a capital or provincial seat.
pub fn is_express_town(s: Option<&Settlement>) -> bool {
    let Some(s) = s else { return false };
    if s.administrative_tier == AdministrativeTier::Capital || s.administrative_tier == AdministrativeTier::Provincial {
        return true;
    }
    let band = resolve_settlement_scale_band(s.population, s.administrative_tier);
    band == SettlementScaleBand::City || band == SettlementScaleBand::Metropolis
}

/// A seat of government: a capital or provincial seat (the mails run between them: rule 2).
pub fn is_seat(s: Option<&Settlement>) -> bool {
    s.is_some_and(|s| s.administrative_tier == AdministrativeTier::Capital || s.administrative_tier == AdministrativeTier::Provincial)
}

/// Whether an express carries the mails (rule 2): both its ends are seats of government.
pub fn carries_mails(station_ids: &[u32], ctx: &ServiceLevelContext) -> bool {
    station_ids.len() >= 2 && is_seat(ctx.settlement(station_ids[0])) && is_seat(ctx.settlement(station_ids[station_ids.len() - 1]))
}

/// Minutes an express saves over the all-stations train by passing `skipped` stations (rule 2).
pub fn express_minutes_saved(skipped: f64, params: &RailEraParams) -> f64 {
    skipped * (params.dwell_minutes + params.stop_penalty_minutes)
}

/// Passengers one carriage carries over the day (rules 2 and 3): seats x load factor.
pub fn carriage_load(params: &RailEraParams) -> f64 {
    params.seats_per_carriage * params.load_factor
}

/// Whether `run` is a run of `of`'s items, forwards or backwards.
fn is_run_of(run: &[u32], of: &[u32]) -> bool {
    if run.is_empty() || run.len() > of.len() {
        return false;
    }
    for dir in [1, -1] {
        let mut s = 0;
        while s + run.len() <= of.len() {
            let mut ok = true;
            let mut k = 0;
            while k < run.len() && ok {
                ok = of[s + k] == run[if dir == 1 { k } else { run.len() - 1 - k }];
                k += 1;
            }
            if ok {
                return true;
            }
            s += 1;
        }
    }
    false
}

/// Whether service `s` folds into `p` (rule 1): its stretches are a run of `p`'s, or that and one stretch beyond.
pub fn folds_into(s_route_ids: &[u32], p_route_ids: &[u32]) -> bool {
    if is_run_of(s_route_ids, p_route_ids) {
        return true;
    }
    if s_route_ids.len() < 2 {
        return false;
    }
    is_run_of(&s_route_ids[1..], p_route_ids) || is_run_of(&s_route_ids[..s_route_ids.len() - 1], p_route_ids)
}

fn pattern_or_stopping(p: Option<RailServicePattern>) -> RailServicePattern {
    p.unwrap_or(RailServicePattern::Stopping)
}

/// Rule 1: services folded into the longer ones they are short workings of. Keeps the input order.
pub fn fold_short_workings(mut services: Vec<RailService>) -> Vec<RailService> {
    // Longest first, then by id.
    let mut order: Vec<usize> = (0..services.len()).collect();
    order.sort_unstable_by_key(|&i| (Reverse(services[i].route_ids.len()), services[i].id, i));
    let mut drawn: Vec<usize> = Vec::new();
    let mut is_drawn = vec![false; services.len()];
    for i in order {
        let parent = drawn.iter().copied().find(|&k| {
            let (p, s) = (&services[k], &services[i]);
            p.kind == s.kind && pattern_or_stopping(p.pattern) == pattern_or_stopping(s.pattern) && folds_into(&s.route_ids, &p.route_ids)
        });
        if let Some(k) = parent {
            let s = &services[i];
            let mut add = vec![RailShortWorking { station_ids: s.station_ids.clone(), route_ids: s.route_ids.clone(), trains_per_day: s.trains_per_day }];
            // `s` is dropped from the output, so its short workings move with it.
            add.extend(s.short_workings.iter().flatten().cloned());
            services[k].short_workings.get_or_insert_with(Vec::new).extend(add);
        } else {
            drawn.push(i);
            is_drawn[i] = true;
        }
    }
    // `drawn.sort((a, b) => a - b).map(...)`: the drawn services in input order.
    services.into_iter().enumerate().filter(|(i, _)| is_drawn[*i]).map(|(_, s)| s).collect()
}

/// The stations with three tracks or more, and the lines calling at each (a line's short workings
/// are the line).
struct Junctions {
    tracks: FxHashMap<u32, u32>,
    lines_at: FxHashMap<u32, FxHashSet<u32>>,
}

impl Junctions {
    fn new(stopping: &[RailService], rail_routes: &[&Route]) -> Self {
        let mut tracks: FxHashMap<u32, u32> = FxHashMap::default();
        for r in rail_routes {
            if r.medium != RouteMedium::Rail || r.from_settlement_id == r.to_settlement_id {
                continue;
            }
            for v in [r.from_settlement_id, r.to_settlement_id] {
                *tracks.entry(v as u32).or_insert(0) += 1;
            }
        }
        let mut lines_at: FxHashMap<u32, FxHashSet<u32>> = FxHashMap::default();
        for sv in stopping {
            let sws = sv.short_workings.iter().flatten().map(|w| &w.station_ids);
            for list in std::iter::once(&sv.station_ids).chain(sws) {
                for &v in list {
                    lines_at.entry(v).or_default().insert(sv.id);
                }
            }
        }
        Junctions { tracks, lines_at }
    }

    /// Whether `v` is a junction of three tracks or more that a line other than `line` calls at.
    fn is_junction(&self, v: u32, line: u32) -> bool {
        self.tracks.get(&v).copied().unwrap_or(0) >= 3 && self.lines_at.get(&v).is_some_and(|ls| ls.iter().any(|&l| l != line))
    }
}

/// The express over line `sv`, from its first town to its last, calling at the towns and junctions
/// between (trains a day not yet set); None where it would skip too little.
fn express_over(sv: &RailService, junctions: &Junctions, params: &RailEraParams, ctx: &ServiceLevelContext) -> Option<RailService> {
    let town = |v: u32| -> bool { is_express_town(ctx.settlement(v)) };
    let st = &sv.station_ids;
    let a = st.iter().position(|&v| town(v))?;
    let b = st.iter().rposition(|&v| town(v))?;
    if b <= a {
        return None;
    }
    let calls: Vec<u32> = (a..=b).filter(|&i| i == a || i == b || town(st[i]) || junctions.is_junction(st[i], sv.id)).map(|i| st[i]).collect();
    let skipped = (b - a + 1 - calls.len()) as f64;
    if skipped < params.express_min_skipped_stations || express_minutes_saved(skipped, params) < params.express_min_minutes_saved {
        return None;
    }
    Some(RailService {
        id: 0, // -1 in the TS: a placeholder, set by the caller before anything reads it
        station_ids: calls,
        route_ids: sv.route_ids[a..b].to_vec(),
        kind: RailServiceKind::Passenger,
        trains_per_day: 0.0,
        pattern: Some(RailServicePattern::Express),
        short_workings: None,
        through_portions: None,
    })
}

/// Rule 2: the expresses over the all-stations lines, ids after theirs.
pub fn derive_expresses(stopping: &[RailService], rail_routes: &[&Route], params: &RailEraParams, ctx: &ServiceLevelContext) -> Vec<RailService> {
    let junctions = Junctions::new(stopping, rail_routes);
    let mut next_id = stopping.iter().fold(-1.0f64, |m, s| f64::max(m, s.id as f64)) + 1.0;
    let mut out: Vec<RailService> = Vec::new();
    // Longest lines first, so an express over part of another's track folds into the longer.
    let mut order: Vec<usize> = (0..stopping.len()).collect();
    order.sort_unstable_by_key(|&i| (Reverse(stopping[i].route_ids.len()), stopping[i].id, i));
    for oi in order {
        let Some(mut x) = express_over(&stopping[oi], &junctions, params, ctx) else { continue };
        if out.iter().any(|o| is_run_of(&x.route_ids, &o.route_ids)) {
            continue;
        }
        if !carries_mails(&x.station_ids, ctx)
            && params.express_demand_share * busiest_section_passengers(&x.station_ids, &x.route_ids, params, ctx, None) < carriage_load(params)
        {
            continue;
        }
        x.trains_per_day = express_trains_per_day(&x.station_ids, &x.route_ids, params, ctx);
        out.push(x);
    }
    // Ids in the order of the lines they run over (no two run over the same track: `is_run_of` above).
    out.sort_unstable_by(|p, q| (p.route_ids[0], p.station_ids[0], &p.route_ids).cmp(&(q.route_ids[0], q.station_ids[0], &q.route_ids)));
    for x in out.iter_mut() {
        x.id = next_id as u32;
        next_id += 1.0;
    }
    out
}

/// Journeys a day between the express towns of main line `at` and the stations of branch `br`
/// (`br_km` along it) that run through the junction at the branch's first (`side` 0) or last end.
fn through_trips(br: &RailService, br_km: &[f64], at: &RailService, side: usize, params: &RailEraParams, ctx: &ServiceLevelContext) -> f64 {
    let n = br.station_ids.len();
    let j = if side == 0 { br.station_ids[0] } else { br.station_ids[n - 1] };
    let m_km = km_along(&at.station_ids, &at.route_ids, ctx);
    let jm = at.station_ids.iter().position(|&x| x == j).unwrap();
    let on_main: FxHashSet<u32> = at.station_ids.iter().copied().collect();
    let mut trips = 0.0;
    for (i, &t) in at.station_ids.iter().enumerate() {
        if i == jm || br.station_ids.contains(&t) || !is_express_town(ctx.settlement(t)) {
            continue;
        }
        let pt = ctx.settlement(t).map_or(0.0, |s| s.population);
        for (k, &s) in br.station_ids.iter().enumerate() {
            if s == j || on_main.contains(&s) {
                continue;
            }
            let km = (m_km[i] - m_km[jm]).abs() + (br_km[k] - br_km[if side == 0 { 0 } else { n - 1 }]).abs();
            trips += gravity_trips_per_day(pt, ctx.settlement(s).map_or(0.0, |s| s.population), km, params);
        }
    }
    trips
}

/// Rule 3: through carriages recorded on the branches (all-stations lines' and expresses' trains a
/// day already set). Only `throughPortions` is written, so the portions are found first and set after.
pub fn add_through_portions(stopping: &mut [RailService], expresses: &[RailService], params: &RailEraParams, ctx: &ServiceLevelContext) {
    let mut found: Vec<Option<Vec<RailThroughPortion>>> = Vec::with_capacity(stopping.len());
    {
        let stopping: &[RailService] = stopping;
        let mains: Vec<&RailService> = expresses.iter().chain(stopping.iter().filter(|sv| is_main_line(&sv.station_ids, ctx))).collect();
        let load = carriage_load(params);
        for br in stopping {
            let mut portions: Vec<RailThroughPortion> = Vec::new();
            let n = br.station_ids.len();
            if n < 2 {
                found.push(None);
                continue;
            }
            let br_km = km_along(&br.station_ids, &br.route_ids, ctx);
            for side in [0, 1] {
                let j = if side == 0 { br.station_ids[0] } else { br.station_ids[n - 1] };
                let last = if side == 0 { br.route_ids[0] } else { br.route_ids[br.route_ids.len() - 1] };
                let is_x = |m: &RailService| m.pattern == Some(RailServicePattern::Express);
                // An express first, then the most trains a day, then the least id.
                let Some(at) = mains
                    .iter()
                    .copied()
                    .filter(|m| m.id != br.id && m.station_ids.contains(&j) && !m.route_ids.contains(&last))
                    .min_by(|p, q| is_x(q).cmp(&is_x(p)).then(q.trains_per_day.total_cmp(&p.trains_per_day)).then(p.id.cmp(&q.id)))
                else {
                    continue;
                };
                let trips = through_trips(br, &br_km, at, side, params, ctx);
                if trips < load {
                    continue;
                }
                portions.push(RailThroughPortion {
                    service_id: at.id,
                    junction_id: j,
                    trains_per_day: [at.trains_per_day, br.trains_per_day, (trips / load).ceil()].iter().copied().fold(f64::INFINITY, f64::min),
                });
            }
            found.push(if portions.is_empty() { None } else { Some(portions) });
        }
    }
    for (br, p) in stopping.iter_mut().zip(found) {
        if p.is_some() {
            br.through_portions = p;
        }
    }
}
