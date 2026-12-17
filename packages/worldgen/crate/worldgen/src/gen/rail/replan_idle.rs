//! The idle-stretch check: a line with a stretch that, on the drawn network, is on no faster journey
//! of two places that trade (owner ruling 2026-11-19: rail is judged by travel time) is barred.

use super::drawn_readings::{DrawnFault, DrawnFaults};
use super::replan_checks::stretches;
use super::replan_main_lines::MainLineCheck;
use super::replan_state::{LateBan, Replan, ReplanState};
use super::report::{RailLineKind, ReportLine};
use crate::core::{LandRouteSurface, Route, RouteMedium};
use crate::gen::rail_drawn_journeys::drawn_idle_rail_stretches;
use crate::gen::rail_economics::{build_rail_economy, build_rail_economy_kept};
use crate::gen::transport_networks::compute_city_metrics::simulate_post_rail_base;

const IDLE: &str = "a stretch on no faster journey of two places that trade";

/// What the late lines' idle stretches bar: `(seat, station)` runs, and seats that get no line.
#[derive(Default)]
struct LateBars {
    keys: Vec<(u32, u32)>,
    no_home: Vec<u32>,
}

impl LateBars {
    /// Adds `seat>x` unless it is barred already; whether it was added.
    fn add(&mut self, st: &ReplanState<'_>, seat: u32, x: u32) -> bool {
        let fresh = !st.late_banned.contains(&LateBan::To(seat, x)) && !self.keys.contains(&(seat, x));
        if fresh {
            self.keys.push((seat, x));
        }
        fresh
    }

    /// Late line `l` of seat `seat_id`: each idle stretch's station farther from the seat is barred;
    /// where all those were barred already (the line passed through on the way farther), every
    /// station left on it, else the seat gets no line.
    fn read(&mut self, st: &ReplanState<'_>, l: &ReportLine, seat_id: u32, idle: &DrawnFaults) {
        let ids = &l.station_ids;
        let from = ids.iter().position(|&x| x == seat_id);
        let mut hit = false;
        for k in 1..ids.len() {
            let (a, b) = super::plan_world::pair_key_of(ids[k - 1], ids[k]);
            if !idle.contains(&DrawnFault::Stretch(a, b)) {
                continue;
            }
            hit = true;
            let far = if from.is_some_and(|f| f >= k) { ids[k - 1] } else { ids[k] };
            self.add(st, seat_id, far);
        }
        if !hit || !self.keys.is_empty() {
            return;
        }
        let mut added = false;
        for &x in ids.iter().filter(|&&x| x != seat_id) {
            added |= self.add(st, seat_id, x);
        }
        if !added && !st.no_home_seats.contains(&seat_id) && !self.no_home.contains(&seat_id) {
            self.no_home.push(seat_id);
        }
    }
}

/// The routes the idle reading runs over: land routes (unpaved roads where not paved) then the rail.
fn idle_routes<'r>(base_routes: &'r [Route], modified: &'r [Option<Route>], rail: impl Iterator<Item = &'r Route>) -> Vec<&'r Route> {
    let land = base_routes.iter().filter(|r| r.medium != RouteMedium::Rail);
    let mut rs: Vec<&Route> = land.zip(modified.iter()).map(|(r, m)| m.as_ref().unwrap_or(r)).collect();
    rs.extend(rail);
    rs
}

impl<'a> Replan<'a> {
    /// The idle stretches of the drawn network: on the base economy, else after the rail.
    fn idle_stretches(&mut self, out: &[Route]) -> DrawnFaults {
        let (state, base_routes, pinned) = (self.args.state, self.args.base_routes, self.args.existing_pinned_rail_routes);
        let economy = self.state.memo.economy.get_or_insert_with(|| build_rail_economy(state, base_routes));
        let modified: Vec<Option<Route>> = base_routes
            .iter()
            .filter(|r| r.medium != RouteMedium::Rail)
            .map(|r| {
                let unpaved = r.medium == RouteMedium::Land && r.surface != Some(LandRouteSurface::PavedRoad);
                unpaved.then(|| Route { surface: Some(LandRouteSurface::UnpavedRoad), ..r.clone() })
            })
            .collect();
        let rs = idle_routes(base_routes, &modified, pinned.iter().chain(out.iter()));
        let pairs = economy.pairs.iter().map(|p| (p.a as i64, p.b as i64));
        let mut idle = drawn_idle_rail_stretches(state, &rs, pairs, Some(&mut self.state.drawn));
        if idle.is_empty() && self.args.simulate_post_rail_base {
            let rail: Vec<&Route> = pinned.iter().chain(out.iter()).collect();
            let post_base = simulate_post_rail_base(state, &mut self.reports, base_routes, &rail);
            let post_economy = build_rail_economy_kept(state, &post_base, &mut self.reports.economies);
            let rs: Vec<&Route> = post_base.iter().chain(pinned.iter()).chain(out.iter()).collect();
            let pairs = post_economy.pairs.iter().map(|p| (p.a as i64, p.b as i64));
            idle.extend(drawn_idle_rail_stretches(state, &rs, pairs, Some(&mut self.state.drawn)));
        }
        idle
    }

    /// Bars what idle stretches of the drawn network break: a seat's late line from the station
    /// beyond the stretch (rescale: a run-on from Styub to Vyshl left Vyshl's line on to Puts
    /// carrying nothing), a home line's seat, else a main or bulk line. Whether any was.
    pub(crate) fn bar_idle(&mut self, out: &[Route]) -> bool {
        let idle = self.idle_stretches(out);
        self.bar_idle_late(&idle) || self.bar_idle_home(&idle) || self.bar_idle_main(out, &idle)
    }

    fn bar_idle_late(&mut self, idle: &DrawnFaults) -> bool {
        let st = &mut self.state;
        let mut bars = LateBars::default();
        let lines = self.reports.report.as_ref().map(|r| r.lines.as_slice()).unwrap_or(&[]);
        for l in lines.iter().filter(|l| l.kind == RailLineKind::Late) {
            if let Some(seat_id) = l.seat_id {
                bars.read(st, l, seat_id, idle);
            }
        }
        if bars.keys.is_empty() && bars.no_home.is_empty() {
            return false;
        }
        st.idle_rounds += 1;
        for (seat, x) in bars.keys {
            st.late_banned.insert(LateBan::To(seat, x));
            st.log("late line", vec![seat, x], IDLE, vec![DrawnFault::StopShort(seat, x)]);
        }
        for seat_id in bars.no_home {
            st.no_home_seats.insert(seat_id);
            st.log("late line (seat gets no line)", vec![seat_id], IDLE, idle.iter().copied().collect());
        }
        true
    }

    fn bar_idle_home(&mut self, idle: &DrawnFaults) -> bool {
        let st = &mut self.state;
        let mut seats: Vec<u32> = Vec::new();
        let lines = self.reports.report.as_ref().map(|r| r.lines.as_slice()).unwrap_or(&[]);
        for l in lines.iter().filter(|l| l.kind == RailLineKind::Home) {
            let Some(seat_id) = l.seat_id else { continue };
            if !st.no_home_seats.contains(&seat_id) && !seats.contains(&seat_id) && stretches(&l.station_ids).any(|(a, b)| idle.contains(&DrawnFault::Stretch(a, b))) {
                seats.push(seat_id);
            }
        }
        if seats.is_empty() {
            return false;
        }
        st.idle_rounds += 1;
        for seat_id in seats {
            st.no_home_seats.insert(seat_id);
            st.log("home line", vec![seat_id], IDLE, idle.iter().copied().collect());
        }
        true
    }

    fn bar_idle_main(&mut self, out: &[Route], idle: &DrawnFaults) -> bool {
        let mut left: Vec<&Route> = out.iter().collect();
        if !self.bar_main_lines(&mut left, MainLineCheck::Idle, Some(idle), IDLE) {
            return false;
        }
        self.state.idle_rounds += 1;
        true
    }
}
