//! Where a line may end and must call (seats, ports, exporters), the gap corridors between
//! stations, and the small place tests and orders the planner stages share.

use std::cmp::Ordering;
use std::collections::BTreeMap;
use std::rc::Rc;

use rustc_hash::{FxHashMap, FxHashSet};

use crate::core::geo::haversine_meters;
use crate::core::{AdministrativeTier, Settlement};
use crate::gen::bulk_exporters::bulk_exporter_ids;
use crate::gen::rail::dry_land::is_dry_land_cell;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_memo::Mask;
use crate::gen::rail::plan_route_line::{RouteLineOpts, RouteLineResult};
use crate::gen::rail::plan_world::pair_key_of;
use crate::gen::rail::rules::{DEG_TO_RAD, RAIL_NETWORK_RULES, RAIL_PLAN_RULES};

/// A place a line passes without calling: `at` is the index of the line's nearest cell.
#[derive(Clone, Copy, Debug)]
pub struct CallNeed<'a> {
    pub s: &'a Settlement,
    pub at: usize,
}

/// What the call stage works out once per plan.
#[derive(Default)]
pub struct PlanCalls<'a> {
    pub bulk_ids: FxHashSet<u32>,
    /// Mean length of a step between neighbouring land cells, km.
    pub cell_km: f64,
    /// Kilometres in a degree of latitude.
    pub km_per_deg: f64,
    /// Paved road km by landmass.
    pub paved_on_land: BTreeMap<i32, f64>,
    /// Settlements by cell for each landmass.
    pub settlements_on_land: FxHashMap<i32, Vec<&'a Settlement>>,
    /// Why the last corridor search failed, for the plan report.
    pub corridor_why: String,
}

/// A capital or provincial seat.
#[inline]
pub fn is_seat(s: &Settlement) -> bool {
    s.administrative_tier == AdministrativeTier::Capital || s.administrative_tier == AdministrativeTier::Provincial
}

/// A seat, or a town large enough that a line within callKm of it calls there.
#[inline]
pub fn is_calling_place(s: &Settlement) -> bool {
    is_seat(s) || s.population >= RAIL_PLAN_RULES.call_population
}

/// A major place, where lines meet and passengers change: a capital, or a large provincial seat or port.
pub fn is_major_place(s: &Settlement, water_port_ids: &FxHashSet<u32>) -> bool {
    s.administrative_tier == AdministrativeTier::Capital
        || (s.population >= RAIL_PLAN_RULES.major_population
            && (s.administrative_tier == AdministrativeTier::Provincial || water_port_ids.contains(&s.id)))
}

/// Larger population first, then lower id.
pub fn larger_first(a: &&Settlement, b: &&Settlement) -> Ordering {
    b.population.total_cmp(&a.population).then(a.id.cmp(&b.id))
}

/// Nearer first by `km`, then lower id.
pub fn nearer_first(a: &(f64, &Settlement), b: &(f64, &Settlement)) -> Ordering {
    a.0.total_cmp(&b.0).then(a.1.id.cmp(&b.1.id))
}

impl<'a> Plan<'a> {
    /// Works out the call stage's state.
    pub fn plan_calls(&mut self) {
        let state = self.args.state;
        let memo = &mut self.args.memo;
        memo.kept_corridors.get_or_insert_with(FxHashSet::default);
        memo.bands_within.get_or_insert_with(FxHashMap::default);
        let w = &self.world;
        let bulk_ids = memo.bulk_ids.get_or_insert_with(|| bulk_exporter_ids(state, &w.land_comp)).clone();
        let mut paved_on_land: BTreeMap<i32, f64> = BTreeMap::new();
        for (key, &km) in &self.economy.paved_km {
            *paved_on_land.entry(key.1).or_insert(0.0) += km;
        }
        let km_per_deg = (std::f64::consts::PI / 180.0) * (w.r / 1000.0);
        let mut settlements_on_land: FxHashMap<i32, Vec<&'a Settlement>> = FxHashMap::default();
        for &s in &w.stationable {
            let land = w.land_comp[s.cell_id as usize];
            if land >= 0 {
                settlements_on_land.entry(land).or_default().push(s);
            }
        }
        let cell_km = match self.args.memo.cell_km {
            Some(km) => km,
            None => {
                let km = self.mean_land_step_km();
                self.args.memo.cell_km = Some(km);
                km
            }
        };
        self.calls = PlanCalls { bulk_ids, cell_km, km_per_deg, paved_on_land, settlements_on_land, corridor_why: String::new() };
    }

    /// Mean length of a step between neighbouring land cells, km, from every seventh half-edge.
    fn mean_land_step_km(&self) -> f64 {
        let state = self.args.state;
        let mesh = &state.mesh;
        let w = &self.world;
        let mut step_sum = 0.0;
        let mut step_count = 0u32;
        for he in (0..w.he_metrics.dist_meters.len()).step_by(7) {
            let (u, v) = (w.he_metrics.origin[he] as usize, mesh.cell_neighbor_ids[he] as usize);
            if is_dry_land_cell(state, u as u32) && is_dry_land_cell(state, v as u32) {
                let (lon_u, lat_u) = (mesh.cell_lon[u] as f64, mesh.cell_lat[u] as f64);
                step_sum += haversine_meters(lon_u, lat_u, mesh.cell_lon[v] as f64, mesh.cell_lat[v] as f64, w.r);
                step_count += 1;
            }
        }
        if step_count > 0 { step_sum / step_count as f64 / 1000.0 } else { 15.0 }
    }

    /// The corridor between `a` and `b` (kept in `memo.corridor`).
    pub fn gap_corridor(&mut self, a: &Settlement, b: &Settlement) -> Mask {
        let key = (a.id, b.id);
        if let Some(kept) = self.args.memo.corridor.get(&key) {
            return kept.clone();
        }
        let kept: Mask = Rc::new(self.gap_corridor_of(a, b));
        self.args.memo.corridor.insert(key, kept.clone());
        self.args.memo.kept_corridors.get_or_insert_with(FxHashSet::default).insert(Rc::as_ptr(&kept) as usize);
        kept
    }

    /// Cells no farther from `a` and `b` together than a line of the longest allowed detour could reach.
    pub fn gap_corridor_of(&self, a: &Settlement, b: &Settlement) -> Vec<u8> {
        let mesh = &self.args.state.mesh;
        let r = self.world.r;
        let mut mask = vec![0u8; mesh.cell_count as usize];
        let reach = RAIL_NETWORK_RULES.max_stretch_detour * self.world.dist(a, b) + 2.0 * self.calls.cell_km * 1000.0;
        let mut queue: Vec<u32> = vec![a.cell_id];
        mask[a.cell_id as usize] = 1;
        let mut i = 0;
        while i < queue.len() {
            let c = queue[i] as usize;
            for k in mesh.cell_neighbor_offsets[c] as usize..mesh.cell_neighbor_offsets[c + 1] as usize {
                let nb = mesh.cell_neighbor_ids[k];
                if mask[nb as usize] == 1 {
                    continue;
                }
                let lon = mesh.cell_lon[nb as usize] as f64;
                let lat = mesh.cell_lat[nb as usize] as f64;
                if haversine_meters(a.lon, a.lat, lon, lat, r) + haversine_meters(lon, lat, b.lon, b.lat, r) > reach {
                    continue;
                }
                mask[nb as usize] = 1;
                queue.push(nb);
            }
            i += 1;
        }
        mask[b.cell_id as usize] = 1;
        mask
    }

    /// A line through `stops`, searched in the corridor between its ends, else anywhere.
    pub fn route_line_banded(&mut self, stops: &[&'a Settlement], opts: &RouteLineOpts<'_>) -> RouteLineResult {
        let band = self.gap_corridor(stops[0], stops[stops.len() - 1]);
        let r = self.route_line(stops, Some(band), opts);
        if r.path.is_some() {
            return r;
        }
        self.route_line(stops, None, opts)
    }

    /// Whether the line `path` would lay runs between ends barred as a crowding line.
    pub fn ends_crowding(&self, path: &[u32]) -> bool {
        let stops = self.stops_on(path);
        stops.len() >= 2 && self.args.crowding_lines.contains(&pair_key_of(stops[0].id, stops[stops.len() - 1].id))
    }

    /// The station cells of `path`, in order.
    pub fn stations_of_path(&self, path: &[u32]) -> Vec<u32> {
        path.iter().copied().filter(|c| self.world.settlement_cells.contains(c)).collect()
    }

    /// Whether polity `polity_id` has paved road on `land`.
    #[inline]
    pub fn has_paved(&self, polity_id: u32, land: i32) -> bool {
        self.economy.paved_km.get(&(polity_id, land)).copied().unwrap_or(0.0) > 0.0
    }

    /// A capital, a provincial seat, a bulk exporter, or a port town.
    pub fn is_line_end(&self, s: &Settlement) -> bool {
        is_seat(s)
            || self.calls.bulk_ids.contains(&s.id)
            || (self.args.water_port_ids.contains(&s.id) && s.administrative_tier != AdministrativeTier::None)
    }

    /// Whether the settlement in station cell `u` is a major place.
    pub fn is_interchange_cell(&self, u: u32) -> bool {
        is_major_place(self.world.settlement_by_cell[&u], self.args.water_port_ids)
    }

    /// A cell's position: its settlement's, or the cell centre's.
    #[inline]
    pub fn lon_lat_of(&self, c: u32) -> [f64; 2] {
        match self.world.settlement_by_cell.get(&c) {
            Some(s) => [s.lon, s.lat],
            None => {
                let mesh = &self.args.state.mesh;
                [mesh.cell_lon[c as usize] as f64, mesh.cell_lat[c as usize] as f64]
            }
        }
    }

    /// Least distance, km, from the point to the polyline through `path`'s cells.
    pub fn km_to_path(&self, lon: f64, lat: f64, path: &[u32]) -> f64 {
        let cos = f64::cos(lat * DEG_TO_RAD);
        let kpd = self.calls.km_per_deg;
        let mut best = f64::INFINITY;
        let mut px = 0.0;
        let mut py = 0.0;
        for i in 0..path.len() {
            let [clon, clat] = self.lon_lat_of(path[i]);
            let x = (clon - lon) * cos * kpd;
            let y = (clat - lat) * kpd;
            if i == 0 {
                best = crate::math::len2(x, y);
            } else {
                let dx = x - px;
                let dy = y - py;
                let q = dx * dx + dy * dy;
                let t = if q < 1e-12 { 0.0 } else { f64::max(0.0, f64::min(1.0, -(px * dx + py * dy) / q)) };
                best = f64::min(best, crate::math::len2(px + t * dx, py + t * dy));
            }
            px = x;
            py = y;
        }
        best
    }

    /// Every place `path` passes without calling, in order along it (kept in `memo.passed`).
    pub fn places_passed(&self, path: &[u32]) -> Vec<CallNeed<'a>> {
        if let Some(found) = self.args.memo.passed.borrow().get(path) {
            return found.clone();
        }
        let found = self.places_passed_anew(path);
        self.args.memo.passed.borrow_mut().insert(path.to_vec(), found.clone());
        found
    }

    fn places_passed_anew(&self, path: &[u32]) -> Vec<CallNeed<'a>> {
        let w = &self.world;
        let cell_km = self.calls.cell_km;
        let on_path: FxHashSet<u32> = path.iter().copied().collect();
        let near = self.world.corridor_around(path, f64::max(2.0, ((RAIL_PLAN_RULES.major_call_km + cell_km) / cell_km).ceil()));
        let mut ring_of_path: FxHashMap<u32, usize> = FxHashMap::default();
        for (i, &c) in path.iter().enumerate() {
            for &rc in self.world.rail_graph.ring_of(c).iter() {
                ring_of_path.entry(rc).or_insert(i);
            }
        }
        let on_land = self.calls.settlements_on_land.get(&w.land_comp[path[0] as usize]);
        let mut found: Vec<CallNeed<'a>> = on_land
            .into_iter()
            .flatten()
            .copied()
            .filter(|s| !on_path.contains(&s.cell_id) && near[s.cell_id as usize] == 1)
            .filter_map(|s| self.passed_at(s, path, &ring_of_path).map(|at| CallNeed { s, at }))
            .collect();
        found.sort_unstable_by_key(|p| (p.at, p.s.id));
        found
    }

    /// Where along `path` it passes `s` so near that it must call: next to it, a seat within two
    /// cells, or a calling place within reach.
    fn passed_at(&self, s: &Settlement, path: &[u32], ring_of_path: &FxHashMap<u32, usize>) -> Option<usize> {
        if let Some(i) = path.iter().position(|&c| self.world.is_neighbour(c, s.cell_id)) {
            return Some(i);
        }
        if is_seat(s) {
            if let Some(&at) = ring_of_path.get(&s.cell_id) {
                return Some(at);
            }
        }
        let rules = &RAIL_PLAN_RULES;
        let reach = if is_major_place(s, self.args.water_port_ids) { rules.major_call_km } else { rules.call_plan_km };
        if is_calling_place(s) && self.km_to_path(s.lon, s.lat, path) < reach {
            return Some(self.nearest_at(path, s));
        }
        None
    }

    /// The index of `path`'s cell nearest `s` (the first of equals).
    fn nearest_at(&self, path: &[u32], s: &Settlement) -> usize {
        let mut at = 0;
        let mut d = f64::INFINITY;
        for (i, &c) in path.iter().enumerate() {
            let [lon, lat] = self.lon_lat_of(c);
            let dd = haversine_meters(lon, lat, s.lon, s.lat, self.world.r);
            if dd < d {
                d = dd;
                at = i;
            }
        }
        at
    }

    /// Cells a line kept clear of `s` may not use (kept in `memo.clearance`).
    pub fn clearance_of(&mut self, s: &Settlement) -> &[u32] {
        if !self.args.memo.clearance.contains_key(&s.id) {
            let cells_out = self.clearance_cells_of(s);
            self.args.memo.clearance.insert(s.id, cells_out);
        }
        &self.args.memo.clearance[&s.id]
    }

    fn clearance_cells_of(&self, s: &Settlement) -> Vec<u32> {
        let mesh = &self.args.state.mesh;
        let r = self.world.r;
        let rules = &RAIL_PLAN_RULES;
        let cell_km = self.calls.cell_km;
        let mut out: FxHashSet<u32> = FxHashSet::default();
        out.insert(s.cell_id);
        for &c in self.world.rail_graph.ring_of(s.cell_id).iter() {
            let [lon, lat] = self.lon_lat_of(c);
            let km = haversine_meters(lon, lat, s.lon, s.lat, r) / 1000.0;
            if self.world.is_neighbour(c, s.cell_id) || is_seat(s) || (is_calling_place(s) && km < rules.call_plan_km + cell_km / 2.0) {
                out.insert(c);
            }
        }
        if is_calling_place(s) {
            let wide = self.world.corridor_around(&[s.cell_id], ((rules.call_plan_km + cell_km) / cell_km).ceil() + 1.0);
            for c in 0..mesh.cell_count {
                if wide[c as usize] != 1 || out.contains(&c) {
                    continue;
                }
                if haversine_meters(mesh.cell_lon[c as usize] as f64, mesh.cell_lat[c as usize] as f64, s.lon, s.lat, r) / 1000.0
                    < rules.call_plan_km + cell_km / 2.0
                {
                    out.insert(c);
                }
            }
        }
        let mut cells_out: Vec<u32> = out.into_iter().collect();
        cells_out.sort_unstable();
        cells_out
    }
}
