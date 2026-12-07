//! Port of packages/generator/src/rail/emit-chains.ts.

use super::dry_land::edge_key;
use super::emit::Emit;
use crate::gen::det_geo::{haversine_meters, mercator_normalized_to_lon_lat};
use crate::gen::det_math::{det_acos, det_cos};
use fmg_js::collections::js_map;
use fmg_js::JsMap;
use rustc_hash::{FxHashMap, FxHashSet};
use std::f64::consts::PI;

/// `Chain`.
#[derive(Clone, Debug)]
pub struct Chain {
    pub u: u32,
    pub v: u32,
    pub cells: Vec<u32>,
}

/// What `emitChains` returns: the chains, and what `sideOfStart` / `tangentAt` read.
#[derive(Debug, Default)]
pub struct EmitChains {
    pub chains: Vec<Chain>,
    /// `sideByStart`, keyed `(station, first)` (TS `${station}:${first}`).
    pub side_by_start: FxHashMap<(u32, u32), i32>,
    /// `crossingByFirst`, keyed `(station, first)`.
    pub crossing_by_first: FxHashMap<(u32, u32), [f64; 2]>,
}

#[derive(Clone, Copy)]
struct Leg {
    first: u32,
    d: [f64; 2],
}

const SIDE_SIGHT_M: f64 = 30_000.0;
const ACROSS: f64 = 0.5;

impl Emit<'_, '_> {
    /// `emitChains(args)`: the chains of track between stations, the side each leaves its station on,
    /// and its tangent and throat there.
    pub fn emit_chains(&mut self) {
        let rail_graph = self.args.rail_graph;
        let sbc = self.args.settlement_by_cell;
        let state = self.args.state;
        let mut chains: Vec<Chain> = Vec::new();
        let mut visited: FxHashSet<u64> = FxHashSet::default();
        let mut nodes: Vec<u32> = rail_graph
            .node_neighbors
            .iter()
            .filter(|(&c, nb)| sbc(c).is_some() || nb.len() != 2)
            .map(|(&c, _)| c)
            .collect();
        fmg_js::sort::v8_sort_copy(&mut nodes, |a, b| a as f64 - b as f64);
        let is_stop: FxHashSet<u32> = nodes.iter().copied().collect();
        for &start in &nodes {
            let mut nbs: Vec<u32> = rail_graph.node_neighbors[&start].iter().copied().collect();
            fmg_js::sort::v8_sort_copy(&mut nbs, |a, b| a as f64 - b as f64);
            for first in nbs {
                if visited.contains(&edge_key(start, first)) {
                    continue;
                }
                visited.insert(edge_key(start, first));
                let mut cells_out = vec![start, first];
                let mut prev = start;
                let mut cur = first;
                while !is_stop.contains(&cur) {
                    let mut next: i64 = -1;
                    for &cand in rail_graph.node_neighbors[&cur].iter() {
                        if cand != prev && !visited.contains(&edge_key(cur, cand)) {
                            next = cand as i64;
                            break;
                        }
                    }
                    if next == -1 {
                        break;
                    }
                    let next = next as u32;
                    visited.insert(edge_key(cur, next));
                    cells_out.push(next);
                    prev = cur;
                    cur = next;
                }
                let end = cells_out[cells_out.len() - 1];
                chains.push(Chain { u: start, v: end, cells: cells_out });
            }
        }
        // Stretches through a junction in open country: the graph walk above stops at the junction (it is
        // no station), so those stretches are taken whole from the lines, station to station. The first of
        // them laid over a piece of track lays it; the others run on it to the junction and leave there.
        let is_junction =
            |c: u32| -> bool { sbc(c).is_none() && rail_graph.node_neighbors.get(&c).map_or(0, |s| s.len()) >= 3 };
        let mut stretches: Vec<&[u32]> = self.args.station_stretches.to_vec();
        fmg_js::sort::sort_by(&mut stretches, |a, b| {
            let d = a[0] as f64 - b[0] as f64;
            if fmg_js::truthy(d) {
                d
            } else {
                a[a.len() - 1] as f64 - b[b.len() - 1] as f64
            }
        });
        for cells in stretches {
            if cells.len() < 3 || !cells[1..cells.len() - 1].iter().any(|&c| is_junction(c)) {
                continue;
            }
            chains.push(Chain { u: cells[0], v: cells[cells.len() - 1], cells: cells.to_vec() });
        }
        // Every track at a station leaves along the station's axis, so tracks that continue each other
        // share a tangent there. Tracks leaving the same end run together for one handle length, then part.
        // The end of the station a track leaves by: the side the line is heading for some way out
        // (owner, 2026-11-19: Pakanaskia's line, at right angles to Okintelle's axis, left by the far end
        // because its first cell lay a little that way, and then could not run on to Thal), not the side
        // its first cell happens to lie on.
        let mut side_by_start: FxHashMap<(u32, u32), i32> = FxHashMap::default();
        let mesh = &state.mesh;
        let radius = state.meta.planet_radius_meters;
        // The cell some way out along `cellsOut` (from a station): where the line is heading.
        let sight_cell = |station: u32, cells_out: &mut dyn Iterator<Item = u32>| -> u32 {
            let mut last = station;
            for c in cells_out {
                if haversine_meters(
                    mesh.cell_lon[station as usize] as f64,
                    mesh.cell_lat[station as usize] as f64,
                    mesh.cell_lon[c as usize] as f64,
                    mesh.cell_lat[c as usize] as f64,
                    radius,
                ) >= SIDE_SIGHT_M
                {
                    return c;
                }
                last = c;
            }
            last
        };
        let mut legs_out: JsMap<u32, Vec<Leg>> = js_map();
        {
            let mut add_leg = |station: u32, first: u32, cells_out: &mut dyn Iterator<Item = u32>, len: usize| {
                if !rail_graph.station_axis.contains_key(&station) || len < 2 {
                    return;
                }
                let d = rail_graph.dir_from(station, sight_cell(station, cells_out));
                legs_out.entry(station).or_default().push(Leg { first, d });
            };
            for ch in &chains {
                let n = ch.cells.len();
                if n >= 2 {
                    add_leg(ch.u, ch.cells[1], &mut ch.cells.iter().copied(), n);
                    add_leg(ch.v, ch.cells[n - 2], &mut ch.cells.iter().rev().copied(), n);
                } else {
                    add_leg(ch.u, 0, &mut std::iter::empty(), n);
                    add_leg(ch.v, 0, &mut std::iter::empty(), n);
                }
            }
        }
        // A track heading well off the axis leaves by the end it heads for. One heading nearly across
        // the axis (within 30° of square to it) could leave by either: it leaves by the end opposite the
        // track it lines up with best, so the line the map shows straightest is straight on the track
        // (owner, 2026-11-19: Quang–Xuzhou–Changzi; Pinsk–Ugano–Grod; Pakanaskia–Okintelle–Thal).
        for (&station, legs) in legs_out.iter() {
            let axis = rail_graph.station_axis[&station];
            let along = |d: [f64; 2]| -> f64 { d[0] * axis[0] + d[1] * axis[1] };
            let mut side: JsMap<u32, i32> = js_map();
            for l in legs {
                if along(l.d).abs() >= ACROSS {
                    side.insert(l.first, if along(l.d) >= 0.0 { 1 } else { -1 });
                }
            }
            for (li, l) in legs.iter().enumerate() {
                if side.contains_key(&l.first) {
                    continue;
                }
                let mut partner: Option<usize> = None;
                // The track it lines up with best (owner, 2026-11-19: Pakanaskia runs on to Thal at Okintelle)
                // where that is clear; where two line up about as well (within 20°), the one its trains
                // continue on (spec 2026-11-20, junction rule: most of its tonnes beyond, else the track whose
                // line ends soonest: Chaoxian, the Abilley line on to Jing).
                let mut ranked: Vec<(usize, f64)> = legs
                    .iter()
                    .enumerate()
                    .filter(|&(oi, _)| oi != li)
                    .map(|(oi, o)| {
                        (oi, det_acos(fmg_js::max(-1.0, fmg_js::min(1.0, -(l.d[0] * o.d[0] + l.d[1] * o.d[1])))))
                    })
                    .collect();
                fmg_js::sort::sort_by(&mut ranked, |x, y| {
                    let d = x.1 - y.1;
                    if fmg_js::truthy(d) {
                        d
                    } else {
                        legs[x.0].first as f64 - legs[y.0].first as f64
                    }
                });
                if !ranked.is_empty() {
                    partner = Some(ranked[0].0);
                    let close: Vec<u32> =
                        ranked.iter().filter(|x| x.1 - ranked[0].1 < (20.0 * PI) / 180.0).map(|x| legs[x.0].first).collect();
                    if close.len() > 1 {
                        let cont = (self.args.continuing_first)(station, l.first, &close);
                        if let Some(cont) = cont {
                            if let Some(oi) = legs.iter().position(|o| o.first == cont) {
                                partner = Some(oi);
                            }
                        }
                    }
                }
                // Never by a hook of more than 100° beside the station (the track layer's hairpin limit): a
                // track heading that far from the partner's far end leaves by its own end, and the line ends
                // there (owner, 2026-11-21: Abilley's line made "a harsh 90 degree turn" round Chaoxian to run on
                // to Jing; it ends at Chaoxian).
                let partner_side = partner.and_then(|p| side.get(&legs[p].first).copied());
                if let (Some(_), Some(ps)) = (partner, partner_side) {
                    if along(l.d) * -(ps as f64) < -0.17 {
                        side.insert(l.first, if along(l.d) >= 0.0 { 1 } else { -1 });
                    } else {
                        side.insert(l.first, -ps);
                    }
                } else {
                    let own = if along(l.d) >= 0.0 { 1 } else { -1 };
                    side.insert(l.first, own);
                    if let Some(p) = partner {
                        side.insert(legs[p].first, -own);
                    }
                }
            }
            for (&first, &sd) in side.iter() {
                side_by_start.insert((station, first), sd);
            }
        }
        // The crossing line's way out at `station` for its track whose first cell is `first`, if any (found by the station at the track's far end).
        let mut crossing_by_first: FxHashMap<(u32, u32), [f64; 2]> = FxHashMap::default();
        for ch in &chains {
            let n = ch.cells.len();
            for (st, first, far) in [(ch.u, ch.cells[1], ch.v), (ch.v, ch.cells[n - 2], ch.u)] {
                if let Some(way) = (self.args.crossing_tangent)(st, far) {
                    crossing_by_first.insert((st, first), way);
                }
            }
        }
        // (The TS works out `throatSpan` here too; nothing reads it.)
        self.chains = EmitChains { chains, side_by_start, crossing_by_first };
    }

    /// `sideOfStart(station, first)`.
    pub fn side_of_start(&self, station: u32, first: u32) -> i32 {
        match self.chains.side_by_start.get(&(station, first)) {
            Some(&s) => s,
            None => self.args.rail_graph.side_of(station, first),
        }
    }

    /// `crossingAt(station, first)`.
    fn crossing_at(&self, station: u32, first: u32) -> Option<[f64; 2]> {
        self.chains.crossing_by_first.get(&(station, first)).copied()
    }

    /// `tangentAt(station, first)` (emit-chains).
    pub fn tangent_at(&self, station: u32, first: u32) -> Option<[f64; 2]> {
        if let Some(crossing) = self.crossing_at(station, first) {
            return Some(crossing);
        }
        let axis = self.args.rail_graph.station_axis.get(&station)?;
        let side = self.side_of_start(station, first) as f64;
        Some([axis[0] * side, axis[1] * side])
    }

    /// `lonLatDirOf(station, d)`: a Mercator direction at a station as a (lon·cos lat, lat) direction.
    pub fn lon_lat_dir_of(&self, station: u32, d: [f64; 2]) -> [f64; 2] {
        let nx = self.args.node_nx[station as usize];
        let ny = self.args.node_ny[station as usize];
        let [lon0, lat0] = mercator_normalized_to_lon_lat(nx, ny);
        let [lon1, lat1] = mercator_normalized_to_lon_lat(nx + d[0] * 1e-5, ny + d[1] * 1e-5);
        let dx = (lon1 - lon0) * det_cos((lat0 * PI) / 180.0);
        let dy = lat1 - lat0;
        let len = (dx * dx + dy * dy).sqrt();
        if len > 0.0 {
            [dx / len, dy / len]
        } else {
            [1.0, 0.0]
        }
    }
}
