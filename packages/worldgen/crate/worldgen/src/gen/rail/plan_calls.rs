//! Port of packages/generator/src/rail/plan-calls.ts.
//!
//! Where a line may end and must call: seats, ports, exporters, the places it passes, and the gap
//! corridors between stations.

use std::rc::Rc;

use rustc_hash::{FxHashMap, FxHashSet};

use crate::core::{AdministrativeTier, Settlement};
use crate::gen::bulk_exporters::bulk_exporter_ids;
use crate::gen::det_geo::haversine_meters;
use crate::gen::det_math::det_cos;
use crate::gen::rail::dry_land::is_dry_land_cell;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_memo::Mask;
use crate::gen::rail::rules::{DEG_TO_RAD, RAIL_NETWORK_RULES, RAIL_PLAN_RULES};
use fmg_js::math::hypot2;
use fmg_js::{JsMap, JsSet};

/// `CallNeed['how']`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CallHow {
    /// In a cell next to the line.
    Adjacent,
    /// A seat within two cells.
    Seat,
    /// A calling place within callKm.
    Near,
    Soft,
}

/// `CallNeed`.
#[derive(Clone, Copy, Debug)]
pub struct CallNeed<'a> {
    pub s: &'a Settlement,
    pub how: CallHow,
    /// Index of the nearest cell of the line.
    pub at: usize,
}

/// `soft` of `placesPassed` / `passedWithoutCall`.
pub struct SoftCalls<'s, 'a> {
    pub ends: &'s [&'a Settlement],
    pub skip: &'s JsSet<u32>,
}

/// `planCalls`'s part. `RULES` is `RAIL_PLAN_RULES`; `keptCorridors`/`bandsWithin` live in the memo
/// (`memo.kept_corridors`, `memo.bands_within`, made present by `plan_calls`).
#[derive(Default)]
pub struct PlanCalls<'a> {
    pub bulk_ids: JsSet<u32>,
    /// Mean length of a step between neighbouring land cells, km.
    pub cell_km: f64,
    /// `KM_PER_DEG`.
    pub km_per_deg: f64,
    pub paved_on_land: JsMap<i32, f64>,
    /// Settlements by cell for each landmass.
    pub settlements_on_land: FxHashMap<i32, Vec<&'a Settlement>>,
    /// `corridorWhy.now`: why the last corridor search failed, for the plan report.
    pub corridor_why: String,
}

/// `isSeat(s)`.
#[inline]
pub fn is_seat(s: &Settlement) -> bool {
    s.administrative_tier == AdministrativeTier::Capital || s.administrative_tier == AdministrativeTier::Provincial
}

/// `isCallingPlace(s)`: a seat or a town large enough that a line within callKm of it calls there.
#[inline]
pub fn is_calling_place(s: &Settlement) -> bool {
    is_seat(s) || s.population >= RAIL_PLAN_RULES.call_population
}

impl<'a> Plan<'a> {
    /// `planCalls(args, reportPart, worldPart, pathsPart, defectsPart, economyPart)`.
    pub fn plan_calls(&mut self) {
        let state = self.args.state;
        let mesh = &state.mesh;
        let memo = &mut self.args.memo;
        memo.kept_corridors.get_or_insert_with(FxHashSet::default);
        memo.bands_within.get_or_insert_with(FxHashMap::default);
        let w = &self.world;
        let bulk_ids = bulk_exporter_ids(state, &w.land_comp);
        let mut paved_on_land: JsMap<i32, f64> = JsMap::default();
        for (key, &km) in &self.economy.paved_km {
            let land = key.1;
            let prev = paved_on_land.get(&land).copied().unwrap_or(0.0);
            paved_on_land.insert(land, prev + km);
        }
        // Mean length of a step between neighbouring land cells, km.
        let mut step_sum = 0.0;
        let mut step_count = 0u32;
        let mut he = 0usize;
        while he < w.he_metrics.dist_meters.len() {
            let u = w.he_metrics.origin[he];
            let v = mesh.cell_neighbor_ids[he];
            if is_dry_land_cell(state, u) && is_dry_land_cell(state, v) {
                step_sum += haversine_meters(
                    mesh.cell_lon[u as usize] as f64,
                    mesh.cell_lat[u as usize] as f64,
                    mesh.cell_lon[v as usize] as f64,
                    mesh.cell_lat[v as usize] as f64,
                    w.r,
                );
                step_count += 1;
            }
            he += 7;
        }
        let cell_km = if step_count > 0 { step_sum / step_count as f64 / 1000.0 } else { 15.0 };
        let km_per_deg = (std::f64::consts::PI / 180.0) * (w.r / 1000.0);
        let mut settlements_on_land: FxHashMap<i32, Vec<&'a Settlement>> = FxHashMap::default();
        for &s in &w.stationable {
            let land = w.land_comp[s.cell_id as usize];
            if land < 0 {
                continue;
            }
            settlements_on_land.entry(land).or_default().push(s);
        }
        self.calls = PlanCalls { bulk_ids, cell_km, km_per_deg, paved_on_land, settlements_on_land, corridor_why: String::new() };
    }

    /// `gapCorridor(a, b)`: kept in `memo.corridor` (only read).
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

    /// `gapCorridorOf(a, b)`: cells no farther from `a` and `b` together than a line of the longest allowed detour could reach.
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
            let e = mesh.cell_neighbor_offsets[c + 1] as usize;
            for k in mesh.cell_neighbor_offsets[c] as usize..e {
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

    /// `hasPaved(polityId, land)`.
    #[inline]
    pub fn has_paved(&self, polity_id: u32, land: i32) -> bool {
        self.economy.paved_km.get(&(polity_id, land)).copied().unwrap_or(0.0) > 0.0
    }

    /// `isLineEnd(s)`: a capital, a provincial seat, a bulk exporter, or a port town.
    pub fn is_line_end(&self, s: &Settlement) -> bool {
        is_seat(s)
            || self.calls.bulk_ids.contains(&s.id)
            || (self.args.water_port_ids.contains(&s.id) && s.administrative_tier != AdministrativeTier::None)
    }

    /// `lonLatOf(c)`.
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

    /// `kmToPath(lon, lat, path)`: least distance, km, from the point to the polyline through `path`'s cells.
    pub fn km_to_path(&self, lon: f64, lat: f64, path: &[u32]) -> f64 {
        let cos = det_cos(lat * DEG_TO_RAD);
        let kpd = self.calls.km_per_deg;
        let mut best = f64::INFINITY;
        let mut px = 0.0;
        let mut py = 0.0;
        for i in 0..path.len() {
            let [clon, clat] = self.lon_lat_of(path[i]);
            let x = (clon - lon) * cos * kpd;
            let y = (clat - lat) * kpd;
            if i == 0 {
                best = hypot2(x, y);
            } else {
                let dx = x - px;
                let dy = y - py;
                let q = dx * dx + dy * dy;
                let t = if q < 1e-12 { 0.0 } else { fmg_js::max(0.0, fmg_js::min(1.0, -(px * dx + py * dy) / q)) };
                best = fmg_js::min(best, hypot2(px + t * dx, py + t * dy));
            }
            px = x;
            py = y;
        }
        best
    }

    /// `passedWithoutCall(path, soft)`: the first place `path` passes without calling.
    pub fn passed_without_call(&self, path: &[u32], soft: Option<&SoftCalls<'_, 'a>>) -> Option<CallNeed<'a>> {
        self.places_passed(path, soft).into_iter().next()
    }

    /// `placesPassed(path, soft)`: every place `path` passes without calling, in order along it.
    pub fn places_passed(&self, path: &[u32], soft: Option<&SoftCalls<'_, 'a>>) -> Vec<CallNeed<'a>> {
        if soft.is_some() {
            return self.places_passed_anew(path, soft);
        }
        if let Some(found) = self.args.memo.passed.borrow().get(path) {
            return found.clone();
        }
        let found = self.places_passed_anew(path, None);
        self.args.memo.passed.borrow_mut().insert(path.to_vec(), found.clone());
        found
    }

    fn places_passed_anew(&self, path: &[u32], soft: Option<&SoftCalls<'_, 'a>>) -> Vec<CallNeed<'a>> {
        let w = &self.world;
        let r = w.r;
        let rules = &RAIL_PLAN_RULES;
        let cell_km = self.calls.cell_km;
        let mut found: Vec<CallNeed<'a>> = Vec::new();
        let on_path: FxHashSet<u32> = path.iter().copied().collect();
        let near = self.corridor_around(path, fmg_js::max(2.0, ((rules.major_call_km + cell_km) / cell_km).ceil()));
        let land = w.land_comp[path[0] as usize];
        let mut ring_of_path: FxHashMap<u32, usize> = FxHashMap::default();
        for (i, &c) in path.iter().enumerate() {
            for &rc in self.mesh_ring2(c).iter() {
                ring_of_path.entry(rc).or_insert(i);
            }
        }
        // Ends with no station of the line within junctionCallKm of them: a call near them is wanted.
        let mut soft_ends: Vec<&'a Settlement> = Vec::new();
        if let Some(soft) = soft {
            for &e in soft.ends {
                let has = path.iter().enumerate().any(|(i, &c)| {
                    i > 0
                        && i < path.len() - 1
                        && w.settlement_cells.contains(&c)
                        && w.dist(w.settlement_by_cell[&c], e) <= rules.junction_call_km * 1000.0
                });
                if !has {
                    soft_ends.push(e);
                }
            }
        }
        let nearest_at = |s: &Settlement| -> usize {
            let mut at = 0;
            let mut d = f64::INFINITY;
            for (i, &c) in path.iter().enumerate() {
                let [lon, lat] = self.lon_lat_of(c);
                let dd = haversine_meters(lon, lat, s.lon, s.lat, r);
                if dd < d {
                    d = dd;
                    at = i;
                }
            }
            at
        };
        if let Some(list) = self.calls.settlements_on_land.get(&land) {
            for &s in list {
                if on_path.contains(&s.cell_id) || near[s.cell_id as usize] != 1 {
                    continue;
                }
                let mut need: Option<CallNeed<'a>> = None;
                let mut i = 0;
                while i < path.len() && need.is_none() {
                    if w.is_neighbour(path[i], s.cell_id) {
                        need = Some(CallNeed { s, how: CallHow::Adjacent, at: i });
                    }
                    i += 1;
                }
                if need.is_none() && is_seat(s) {
                    if let Some(&at) = ring_of_path.get(&s.cell_id) {
                        need = Some(CallNeed { s, how: CallHow::Seat, at });
                    }
                }
                let is_major_place = s.administrative_tier == AdministrativeTier::Capital
                    || (s.population >= rules.major_population
                        && (s.administrative_tier == AdministrativeTier::Provincial || self.args.water_port_ids.contains(&s.id)));
                if need.is_none()
                    && is_calling_place(s)
                    && self.km_to_path(s.lon, s.lat, path) < (if is_major_place { rules.major_call_km } else { rules.call_plan_km })
                {
                    need = Some(CallNeed { s, how: CallHow::Near, at: nearest_at(s) });
                }
                if need.is_none() {
                    if let Some(soft) = soft {
                        if !soft.skip.contains(&s.id)
                            && ring_of_path.contains_key(&s.cell_id)
                            && soft_ends.iter().any(|&e| {
                                w.dist(e, s) <= rules.junction_call_km * 1000.0 && w.dist(e, s) >= rules.min_soft_call_km * 1000.0
                            })
                        {
                            need = Some(CallNeed { s, how: CallHow::Soft, at: nearest_at(s) });
                        }
                    }
                }
                if let Some(need) = need {
                    found.push(need);
                }
            }
        }
        fmg_js::sort::sort_by(&mut found, |p, q| {
            let d = p.at as f64 - q.at as f64;
            if d != 0.0 {
                d
            } else {
                p.s.id as f64 - q.s.id as f64
            }
        });
        found
    }

    /// `clearanceOf(s)`: cells a line kept clear of `s` may not use (kept in `memo.clearance`).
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
        for &c in self.mesh_ring2(s.cell_id).iter() {
            let [lon, lat] = self.lon_lat_of(c);
            let km = haversine_meters(lon, lat, s.lon, s.lat, r) / 1000.0;
            if self.world.is_neighbour(c, s.cell_id) || is_seat(s) || (is_calling_place(s) && km < rules.call_plan_km + cell_km / 2.0) {
                out.insert(c);
            }
        }
        if is_calling_place(s) {
            let wide = self.corridor_around(&[s.cell_id], ((rules.call_plan_km + cell_km) / cell_km).ceil() + 1.0);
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
        fmg_js::sort::v8_sort_copy(&mut cells_out, |x, y| x as f64 - y as f64);
        cells_out
    }
}
