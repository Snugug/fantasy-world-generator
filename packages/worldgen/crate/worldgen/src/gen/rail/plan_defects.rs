//! Port of packages/generator/src/rail/plan-defects.ts.
//!
//! What makes a searched line unfit (it wanders, hooks or doubles back), and the corridor a line is
//! searched in.

use rustc_hash::{FxHashMap, FxHashSet};

use crate::gen::det_math::det_acos;
use crate::gen::rail::dry_land::{edge_key, unit_vec};
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_paths::HOOK;
use crate::gen::rail::rules::{COS_MAX_RUNNING, COS_MAX_STATION, COS_RELAXED_RUNNING, COS_SIDE_BY_SIDE, RAIL_NETWORK_RULES};
use crate::gen::rail::search_types::{grade_forbids, REFUSED};
use crate::core::MeshGraph;

/// `planDefects`'s part (it keeps no state of its own).
#[derive(Default)]
pub struct PlanDefects {}

/// `{ why, at }`: what is wrong with a line and where (path index).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Defect {
    pub why: &'static str,
    pub at: usize,
}

impl<'a> Plan<'a> {
    /// `planDefects(reportPart, worldPart, pathsPart)`.
    pub fn plan_defects(&mut self) {
        self.defects = PlanDefects {};
    }

    /// `wanders(path, shared)`: faults of a line as a whole, which no turn limit catches.
    pub fn wanders(&self, path: &[u32], shared: &[bool]) -> Option<Defect> {
        let w = &self.world;
        let n = path.len();
        // Stretches.
        {
            let mut from: i64 = -1;
            let mut meters = 0.0;
            for i in 0..n {
                if i > 0 {
                    meters += self.cell_meters(path[i - 1], path[i]);
                }
                if i > 0 && shared[i - 1] {
                    from = -1;
                }
                let Some(&town) = w.settlement_by_cell.get(&path[i]) else { continue };
                if from >= 0 {
                    let a = w.settlement_by_cell[&path[from as usize]];
                    if meters > RAIL_NETWORK_RULES.max_stretch_detour * w.dist(a, town) {
                        return Some(Defect { why: "winds between two stations", at: from as usize });
                    }
                }
                from = i as i64;
                meters = 0.0;
            }
        }
        // Two lines side by side out of one station.
        {
            let mut stops: Vec<usize> = Vec::new();
            for i in 0..n {
                if w.settlement_cells.contains(&path[i]) {
                    stops.push(i);
                }
            }
            let nx = &w.nodes.nx;
            let ny = &w.nodes.ny;
            let bearing = |from: u32, to: u32| unit_vec(nx[to as usize] - nx[from as usize], ny[to as usize] - ny[from as usize]);
            let mut k = 0;
            while k + 1 < stops.len() {
                if shared[stops[k]] {
                    k += 1;
                    continue;
                }
                for (here, there) in [(stops[k], stops[k + 1]), (stops[k + 1], stops[k])] {
                    let station = w.settlement_by_cell[&path[here]];
                    let toward = bearing(path[here], path[there]);
                    if let Some(joined) = w.joined_of.get(&station.id) {
                        for &other_id in joined {
                            let Some(other) = w.settlement_by_id.get(&other_id) else { continue };
                            if other.cell_id == path[there] {
                                continue;
                            }
                            let b = bearing(path[here], other.cell_id);
                            if toward[0] * b[0] + toward[1] * b[1] > *COS_SIDE_BY_SIDE {
                                return Some(Defect { why: "leaves beside another line", at: here });
                            }
                        }
                    }
                }
                k += 1;
            }
        }
        // Running beside other track.
        let g = &w.rail_graph;
        let mut by_station: FxHashSet<u32> = FxHashSet::default();
        for &c in path {
            if w.settlement_cells.contains(&c) {
                for &r in self.mesh_ring2(c).iter() {
                    by_station.insert(r);
                }
            }
        }
        let away_from_stations = |c: u32| g.station_ring[c as usize] != 1 && !by_station.contains(&c);
        let mut next: FxHashMap<u32, Vec<u32>> = FxHashMap::default();
        for i in 0..n.saturating_sub(1) {
            next.entry(path[i]).or_default().push(path[i + 1]);
            next.entry(path[i + 1]).or_default().push(path[i]);
        }
        let on_path: FxHashSet<u32> = path.iter().copied().collect();
        for i in 0..n {
            let c = path[i];
            if (i > 0 && shared[i - 1]) || (i + 1 < n && shared[i]) || !away_from_stations(c) {
                continue;
            }
            let mut near: Option<Vec<u32>> = None;
            for &o in self.mesh_ring2(c).iter() {
                if o == c || (!on_path.contains(&o) && !g.has_node(o)) || !away_from_stations(o) {
                    continue;
                }
                near.get_or_insert_with(Vec::new).push(o);
            }
            let Some(near) = near else { continue };
            // Cells within parallelApartCells along the track, this line and the track already laid together.
            let mut along: FxHashSet<u32> = FxHashSet::default();
            along.insert(c);
            let mut frontier = vec![c];
            let mut step = 0.0;
            while step < RAIL_NETWORK_RULES.parallel_apart_cells {
                let mut out: Vec<u32> = Vec::new();
                for &x in &frontier {
                    if let Some(list) = next.get(&x) {
                        for &y in list {
                            if along.insert(y) {
                                out.push(y);
                            }
                        }
                    }
                    if let Some(nbs) = g.node_neighbors.get(&x) {
                        for &y in nbs {
                            if along.insert(y) {
                                out.push(y);
                            }
                        }
                    }
                }
                frontier = out;
                step += 1.0;
            }
            if near.iter().any(|o| !along.contains(o)) {
                return Some(Defect { why: "runs beside another line", at: i });
            }
        }
        None
    }

    /// `lineDefect(path, emergency)`: every rule a line must meet before it is laid. What is wrong
    /// and where (path index), or None.
    pub fn line_defect(&mut self, path: &[u32], emergency: bool) -> Option<Defect> {
        let n = path.len();
        if n < 2 {
            return Some(Defect { why: "empty", at: 0 });
        }
        {
            let mut seen: FxHashSet<u32> = FxHashSet::default();
            for i in 0..n {
                if !seen.insert(path[i]) {
                    return Some(Defect { why: "visits a cell twice", at: i });
                }
            }
        }
        let mut shared: Vec<bool> = Vec::with_capacity(n - 1);
        for i in 0..n - 1 {
            shared.push(self.world.rail_graph.edges.contains(&edge_key(path[i], path[i + 1])));
        }
        for i in 1..n - 1 {
            let c = path[i];
            let station = self.world.settlement_cells.contains(&c);
            if shared[i - 1] != shared[i] && !station {
                // A junction in open country.
                if self.world.rail_graph.node_neighbors.get(&c).map_or(0, |s| s.len()) != 2 {
                    return Some(Defect { why: "joins track at a junction already", at: i });
                }
                if self.cos_of_turn(path[i - 1], c, path[i + 1]) < *COS_MAX_STATION {
                    return Some(Defect { why: "leaves track too sharply", at: i });
                }
            }
            if shared[i - 1] || shared[i] {
                continue;
            }
            let limit = if !station {
                *COS_RELAXED_RUNNING
            } else if self.world.bent_through.contains(&c) {
                *COS_MAX_RUNNING
            } else {
                *COS_MAX_STATION
            };
            if self.cos_of_turn(path[i - 1], c, path[i + 1]) < limit {
                return Some(Defect { why: if station { "turns at a station" } else { "turns too sharply" }, at: i });
            }
        }
        for i in 0..n - 1 {
            if shared[i] {
                continue;
            }
            let u = path[i];
            let v = path[i + 1];
            let he = self.world.half_edge_of(u, v);
            if he < 0 {
                return Some(Defect { why: "not neighbours", at: i });
            }
            let he = he as u32;
            let vd = self.world.he_metrics.ensure(he);
            if vd == 0 || vd > (if emergency { 2 } else { 1 }) {
                return Some(Defect { why: "not buildable ground", at: i });
            }
            if self.world.rail_graph.would_cross_existing(he, u, v) {
                return Some(Defect { why: "crosses track", at: i });
            }
            // New track touches track only at stations, or at the junction where it leaves or joins it.
            let w = &self.world;
            if w.rail_graph.has_node(u) && !w.settlement_cells.contains(&u) && !(i > 0 && shared[i - 1]) {
                return Some(Defect { why: "touches track", at: i });
            }
            if w.rail_graph.has_node(v) && !w.settlement_cells.contains(&v) && !(i + 1 < n - 1 && shared[i + 1]) {
                return Some(Defect { why: "touches track", at: i + 1 });
            }
            let mut cos_turn = 1.0;
            if w.settlement_cells.contains(&u) {
                let admitted = w.rail_graph.admit_new_track(u, v, None);
                if admitted == REFUSED {
                    return Some(Defect { why: "does not fit the station", at: i });
                }
                if i == 0 || shared[i - 1] {
                    cos_turn = admitted;
                }
            }
            if w.settlement_cells.contains(&v) && w.rail_graph.admit_new_track(v, u, None) == REFUSED {
                return Some(Defect { why: "does not fit the station", at: i + 1 });
            }
            if i > 0 && !shared[i - 1] {
                cos_turn = self.cos_of_turn(path[i - 1], u, v);
            }
            let he_before = if i > 0 && !shared[i - 1] { w.half_edge_of(path[i - 1], u) } else { -1 };
            let m = &w.he_metrics;
            if grade_forbids(m, m.tunnel(), he, he_before, det_acos(cos_turn)) {
                return Some(Defect { why: "over the ruling gradient", at: i });
            }
        }
        let mut i = 0;
        while i + 1 < n {
            if shared[i] {
                i += 1;
                continue;
            }
            let mut j = i;
            while j + 1 < n && !shared[j] {
                j += 1;
            }
            let hook = self.hook_near_station(path, i, j);
            if hook >= 0 {
                return Some(Defect { why: HOOK, at: hook as usize });
            }
            i = j;
        }
        self.wanders(path, &shared)
    }

    /// `commit(path)`: lays `path` on the graph and registers it.
    pub fn commit(&mut self, path: &[u32]) {
        let w = &mut self.world;
        w.rail_graph.add_path(path);
        w.register_path(path);
        for &c in path {
            if w.settlement_cells.contains(&c) {
                w.rail_graph.settle_axis(c);
            }
        }
    }

    /// `corridorAround(path, width)`: marks 1 every cell within `width` cells of `path`.
    pub fn corridor_around(&self, path: &[u32], width: f64) -> Vec<u8> {
        corridor_around(&self.args.state.mesh, path, width)
    }
}

/// `corridorAround` on a mesh.
pub fn corridor_around(mesh: &MeshGraph, path: &[u32], width: f64) -> Vec<u8> {
    let mut mask = vec![0u8; mesh.cell_count as usize];
    let mut frontier: Vec<u32> = Vec::new();
    for &c in path {
        if mask[c as usize] == 1 {
            continue;
        }
        mask[c as usize] = 1;
        frontier.push(c);
    }
    let mut ring = 0.0;
    while ring < width {
        let mut next: Vec<u32> = Vec::new();
        for &c in &frontier {
            let e = mesh.cell_neighbor_offsets[c as usize + 1] as usize;
            for k in mesh.cell_neighbor_offsets[c as usize] as usize..e {
                let nb = mesh.cell_neighbor_ids[k];
                if mask[nb as usize] == 1 {
                    continue;
                }
                mask[nb as usize] = 1;
                next.push(nb);
            }
        }
        frontier = next;
        ring += 1.0;
    }
    mask
}
