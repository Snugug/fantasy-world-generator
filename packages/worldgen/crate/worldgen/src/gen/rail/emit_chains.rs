//! The chains of track between stations, the side each leaves its station on, and its tangent there.

use super::dry_land::edge_key;
use super::emit::Emit;
use crate::core::geo::{haversine_meters, mercator_normalized_to_lon_lat};
use crate::math::{clamp_acos, dot, unit_or_x_axis};
use rustc_hash::{FxHashMap, FxHashSet};
use std::f64::consts::PI;

/// A run of track cells from one stop (station or junction) to the next.
#[derive(Clone, Debug)]
pub struct Chain {
    pub u: u32,
    pub v: u32,
    pub cells: Vec<u32>,
}

/// The chains, and the side and crossing tangent of each track at its station.
#[derive(Debug, Default)]
pub struct EmitChains {
    pub chains: Vec<Chain>,
    /// The side (+1 or -1 along the station's axis) each track leaves by, by (station, first cell).
    pub side_by_start: FxHashMap<(u32, u32), i32>,
    /// The crossing line's way out, by (station, first cell).
    pub crossing_by_first: FxHashMap<(u32, u32), [f64; 2]>,
}

/// A track out of a station: its first cell and the way it heads (Mercator).
#[derive(Clone, Copy)]
struct Leg {
    first: u32,
    d: [f64; 2],
}

const SIDE_SIGHT_M: f64 = 30_000.0;
const ACROSS: f64 = 0.5;

impl Emit<'_, '_> {
    /// The chains of track between stations, the side each leaves its station on, and the crossing
    /// lines' tangents there.
    pub fn emit_chains(&mut self) {
        let mut chains = self.walk_chains();
        self.add_junction_stretches(&mut chains);
        // Every track at a station leaves along the station's axis, so tracks that continue each other
        // share a tangent there.
        let mut side_by_start: FxHashMap<(u32, u32), i32> = FxHashMap::default();
        // Each station's sides are its own: the order the stations are read in does not matter.
        for (station, legs) in self.legs_out(&chains) {
            for (first, side) in self.sides_at(station, &legs) {
                side_by_start.insert((station, first), side);
            }
        }
        // The crossing line's way out at `station` for its track whose first cell is `first`, if any
        // (found by the station at the track's far end).
        let mut crossing_by_first: FxHashMap<(u32, u32), [f64; 2]> = FxHashMap::default();
        for ch in &chains {
            let n = ch.cells.len();
            for (st, first, far) in [(ch.u, ch.cells[1], ch.v), (ch.v, ch.cells[n - 2], ch.u)] {
                if let Some(way) = (self.args.crossing_tangent)(st, far) {
                    crossing_by_first.insert((st, first), way);
                }
            }
        }
        self.chains = EmitChains { chains, side_by_start, crossing_by_first };
    }

    /// The graph walked from each stop (station or node not on a plain run) out along each way.
    fn walk_chains(&self) -> Vec<Chain> {
        let (graph, sbc) = (self.args.rail_graph, self.args.settlement_by_cell);
        let nbs_of = |c: &u32| graph.node_neighbors[c].iter().copied();
        let mut nodes: Vec<u32> = graph.node_neighbors.iter().filter(|e| sbc(*e.0).is_some() || e.1.len() != 2).map(|e| *e.0).collect();
        nodes.sort_unstable();
        let is_stop: FxHashSet<u32> = nodes.iter().copied().collect();
        let mut visited: FxHashSet<u64> = FxHashSet::default();
        let mut chains: Vec<Chain> = Vec::new();
        for &start in &nodes {
            let mut firsts: Vec<u32> = nbs_of(&start).collect();
            firsts.sort_unstable();
            for first in firsts {
                if !visited.insert(edge_key(start, first)) {
                    continue;
                }
                let mut cells = vec![start, first];
                let (mut prev, mut cur) = (start, first);
                while !is_stop.contains(&cur) {
                    let Some(next) = nbs_of(&cur).find(|&c| c != prev && !visited.contains(&edge_key(cur, c))) else { break };
                    visited.insert(edge_key(cur, next));
                    cells.push(next);
                    (prev, cur) = (cur, next);
                }
                chains.push(Chain { u: start, v: cur, cells });
            }
        }
        chains
    }

    /// Stretches through a junction in open country: the graph walk stops at the junction (it is no
    /// station), so those stretches are taken whole from the lines, station to station. The first of
    /// them laid over a piece of track lays it; the others run on it to the junction and leave there.
    fn add_junction_stretches(&self, chains: &mut Vec<Chain>) {
        let (graph, sbc) = (self.args.rail_graph, self.args.settlement_by_cell);
        let is_junction = |c: &u32| sbc(*c).is_none() && graph.node_neighbors.get(c).map_or(0, |s| s.len()) >= 3;
        let mut stretches: Vec<&[u32]> = self.args.station_stretches.to_vec();
        // One stretch between two stations: its end cells tell it apart.
        stretches.sort_unstable_by_key(|a| (a[0], a[a.len() - 1]));
        for cells in stretches {
            if cells.len() >= 3 && cells[1..cells.len() - 1].iter().any(is_junction) {
                chains.push(Chain { u: cells[0], v: cells[cells.len() - 1], cells: cells.to_vec() });
            }
        }
    }

    /// The tracks out of each station with an axis: the way each heads, read some way out.
    fn legs_out(&self, chains: &[Chain]) -> FxHashMap<u32, Vec<Leg>> {
        let mut legs_out: FxHashMap<u32, Vec<Leg>> = FxHashMap::default();
        let graph = self.args.rail_graph;
        for ch in chains.iter().filter(|ch| ch.cells.len() >= 2) {
            let n = ch.cells.len();
            for (station, first, back) in [(ch.u, ch.cells[1], false), (ch.v, ch.cells[n - 2], true)] {
                if !graph.station_axis.contains_key(&station) {
                    continue;
                }
                let sight = if back { self.sight_cell(station, ch.cells.iter().rev()) } else { self.sight_cell(station, ch.cells.iter()) };
                legs_out.entry(station).or_default().push(Leg { first, d: graph.dir_from(station, sight) });
            }
        }
        legs_out
    }

    /// The cell some way out along `cells_out` (from `station`): where the line is heading.
    fn sight_cell<'c>(&self, station: u32, cells_out: impl Iterator<Item = &'c u32>) -> u32 {
        let mesh = &self.args.state.mesh;
        let radius = self.args.state.meta.planet_radius_meters;
        let (lon, lat) = (mesh.cell_lon[station as usize] as f64, mesh.cell_lat[station as usize] as f64);
        let mut last = station;
        for &c in cells_out {
            if haversine_meters(lon, lat, mesh.cell_lon[c as usize] as f64, mesh.cell_lat[c as usize] as f64, radius) >= SIDE_SIGHT_M {
                return c;
            }
            last = c;
        }
        last
    }

    /// The end of `station` each track leaves by: the side the line heads for some way out (owner,
    /// 2026-11-19: Pakanaskia's line left Okintelle by the far end because its first cell lay a little
    /// that way, and then could not run on to Thal), not the side its first cell lies on. A track
    /// heading nearly across the axis (within 30° of square to it) leaves by the end opposite the track
    /// it lines up with best, so the line the map shows straightest is straight on the track (owner,
    /// 2026-11-19: Quang–Xuzhou–Changzi; Pinsk–Ugano–Grod; Pakanaskia–Okintelle–Thal).
    fn sides_at(&mut self, station: u32, legs: &[Leg]) -> FxHashMap<u32, i32> {
        let axis = self.args.rail_graph.station_axis[&station];
        let own_side = |d: [f64; 2]| if dot(d, axis) >= 0.0 { 1 } else { -1 };
        let mut side: FxHashMap<u32, i32> = FxHashMap::default();
        for l in legs.iter().filter(|l| dot(l.d, axis).abs() >= ACROSS) {
            side.insert(l.first, own_side(l.d));
        }
        for (li, l) in legs.iter().enumerate() {
            if side.contains_key(&l.first) {
                continue;
            }
            let partner = self.partner_leg(station, legs, li);
            // Never by a hook of more than 100° beside the station (the track layer's hairpin limit): a
            // track heading that far from the partner's far end leaves by its own end, and the line ends
            // there (owner, 2026-11-21: Abilley's line round Chaoxian ends at Chaoxian).
            match partner.and_then(|p| side.get(&legs[p].first).copied()) {
                Some(ps) => {
                    side.insert(l.first, if dot(l.d, axis) * -(ps as f64) < -0.17 { own_side(l.d) } else { -ps });
                }
                None => {
                    side.insert(l.first, own_side(l.d));
                    if let Some(p) = partner {
                        side.insert(legs[p].first, -own_side(l.d));
                    }
                }
            }
        }
        side
    }

    /// The track `legs[li]` lines up with best (owner, 2026-11-19: Pakanaskia runs on to Thal at
    /// Okintelle) where that is clear; where two line up about as well (within 20°), the one its
    /// trains continue on (spec 2026-11-20, junction rule).
    fn partner_leg(&mut self, station: u32, legs: &[Leg], li: usize) -> Option<usize> {
        let l = legs[li];
        let turns: Vec<(usize, f64)> =
            legs.iter().enumerate().filter(|&(oi, _)| oi != li).map(|(oi, o)| (oi, clamp_acos(-dot(l.d, o.d)))).collect();
        let &(best, best_turn) = turns.iter().min_by(|x, y| x.1.total_cmp(&y.1).then(legs[x.0].first.cmp(&legs[y.0].first)))?;
        let close: Vec<u32> = turns.iter().filter(|x| x.1 - best_turn < (20.0 * PI) / 180.0).map(|x| legs[x.0].first).collect();
        if close.len() > 1 {
            if let Some(cont) = (self.args.continuing_first)(station, l.first, &close) {
                if let Some(oi) = legs.iter().position(|o| o.first == cont) {
                    return Some(oi);
                }
            }
        }
        Some(best)
    }

    /// The side `station`'s track whose first cell is `first` leaves by.
    pub fn side_of_start(&self, station: u32, first: u32) -> i32 {
        match self.chains.side_by_start.get(&(station, first)) {
            Some(&s) => s,
            None => self.args.rail_graph.side_of(station, first),
        }
    }

    /// The way `station`'s track whose first cell is `first` leaves it: the crossing line's, else along the axis.
    pub fn tangent_at(&self, station: u32, first: u32) -> Option<[f64; 2]> {
        if let Some(&crossing) = self.chains.crossing_by_first.get(&(station, first)) {
            return Some(crossing);
        }
        let axis = self.args.rail_graph.station_axis.get(&station)?;
        let side = self.side_of_start(station, first) as f64;
        Some([axis[0] * side, axis[1] * side])
    }

    /// A Mercator direction at a station as a (lon·cos lat, lat) direction.
    pub fn lon_lat_dir_of(&self, station: u32, d: [f64; 2]) -> [f64; 2] {
        let nx = self.args.node_nx[station as usize];
        let ny = self.args.node_ny[station as usize];
        let [lon0, lat0] = mercator_normalized_to_lon_lat(nx, ny);
        let [lon1, lat1] = mercator_normalized_to_lon_lat(nx + d[0] * 1e-5, ny + d[1] * 1e-5);
        unit_or_x_axis((lon1 - lon0) * f64::cos((lat0 * PI) / 180.0), lat1 - lat0)
    }
}
