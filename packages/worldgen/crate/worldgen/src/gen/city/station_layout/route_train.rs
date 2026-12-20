//! Shortest-path train routing over station tracks, accounting for engine orientation, shunting, and run-rounds.

use super::station_layout::StationTrack;
use super::track_graph::{RouteGraph, TrackGeometry, TrackNodes};
use crate::gen::city::geom_helpers::Pt;

use rustc_hash::{FxHashMap, FxHashSet};

/// A train's state on a station track evaluated by `route_train` goal predicates.
pub(super) struct TrainState<'r> {
    pub track: usize,
    /// `+1` running the way the track's points run, `-1` against.
    pub heading: f64,
    /// Whether the train is within the span of `pts` (a path drawn on this track).
    pub on_path: &'r dyn Fn(&[Pt]) -> bool,
    /// Whether the train has reached the end of its track it is heading for, with no track beyond (buffers).
    pub at_far_end: bool,
    /// Whether its engine is at the end it is heading for (leading), not pushing from the rear.
    pub engine_ahead: bool,
}

/// How a train may reverse at a track position (propelling shunt vs. running round its train).
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct TurnAllowed {
    pub shunt: bool,
    pub run_round: bool,
}

/// A start of `route_train`: a run of points on a track, travelled in their order.
#[derive(Clone, Debug)]
pub(super) struct TrainStart {
    pub track: usize,
    pub pts: Vec<Pt>,
    pub engine_ahead: Option<bool>,
    pub at_start: bool,
}

/// One piece of a train's way: the part of one track run along, in the order travelled.
#[derive(Clone, Debug)]
pub(super) struct RoutePiece {
    pub track: usize,
    pub pts: Vec<Pt>,
    pub engine_ahead: bool,
}

/// Finds the lowest-cost route for a train over `tracks` from `starts` to any state satisfying `goal`, or `None`.
pub(super) fn route_train(
    tracks: &[StationTrack],
    starts: &[TrainStart],
    goal: impl Fn(&TrainState) -> bool,
    can_turn: impl Fn(usize, bool, Pt, bool) -> TurnAllowed,
) -> Option<Vec<RoutePiece>> {
    let geo = TrackGeometry::new(tracks);
    let mut track_nodes = TrackNodes::default();
    let joins = track_nodes.join_track_ends(&geo);
    let start_states = track_nodes.start_states(&geo, starts);
    if start_states.is_empty() {
        return None;
    }
    let graph = RouteGraph::new(&geo, track_nodes.nodes, &joins);
    let mut search = RouteSearch::from_starts(&start_states);
    let reached = search.run(&graph, goal, can_turn)?;
    Some(route_pieces(&graph, &search.prev, reached))
}

const TURN_COST_M: f64 = 400.0;
// An engine running round its train: off it, along another track past it and back on (E).
const RUN_ROUND_COST_M: f64 = 300.0;
// Pushing wagons costs more than drawing them, so the engine leads wherever it can.
const PROPEL_FACTOR: f64 = 3.0;

// A state: the node, the heading, whether the engine leads (e), and whether the train came to the
// node by running along its track (m).
fn state_key(k: usize, h: f64, e: u8, m: u8) -> u64 {
    ((k as u64 * 2 + if h > 0.0 { 1 } else { 0 }) * 2 + e as u64) * 2 + m as u64
}

fn node_of(key: u64) -> usize {
    (key >> 3) as usize
}

fn heading_of(key: u64) -> f64 {
    if (key >> 2) & 1 == 1 {
        1.0
    } else {
        -1.0
    }
}

fn engine_of(key: u64) -> u8 {
    ((key >> 1) & 1) as u8
}

/// The shortest-way search over train states: the best distance to each, how it was reached, and those still open.
struct RouteSearch {
    dist: FxHashMap<u64, f64>,
    prev: FxHashMap<u64, u64>,
    open: Vec<(f64, usize, f64, u8, u8)>,
    done: FxHashSet<u64>,
}

impl RouteSearch {
    /// A search open at every start state.
    fn from_starts(start_states: &[(usize, f64, u8)]) -> Self {
        let mut dist: FxHashMap<u64, f64> = FxHashMap::default();
        let prev: FxHashMap<u64, u64> = FxHashMap::default();
        let mut open: Vec<(f64, usize, f64, u8, u8)> = Vec::new();
        for &(k, h, e) in start_states {
            dist.insert(state_key(k, h, e, 0), 0.0);
            open.push((0.0, k, h, e, 0));
        }
        RouteSearch { dist, prev, open, done: FxHashSet::default() }
    }

    /// Opens a state reached from `from_key` at distance `d`, if that is its best yet.
    fn relax(&mut self, from_key: u64, d: f64, k: usize, h: f64, e: u8, m: u8) {
        let key = state_key(k, h, e, m);
        if d < self.dist.get(&key).copied().unwrap_or(f64::INFINITY) {
            self.dist.insert(key, d);
            self.prev.insert(key, from_key);
            self.open.push((d, k, h, e, m));
        }
    }

    /// Takes the nearest open state (the first of equals).
    fn take_nearest(&mut self) -> (f64, usize, f64, u8, u8) {
        let open = &mut self.open;
        let mut bi = 0;
        for i in 1..open.len() {
            if open[i].0 < open[bi].0 {
                bi = i;
            }
        }
        open.remove(bi)
    }

    /// Searches until a goal state is reached; its key, or None when the open states run out.
    fn run(
        &mut self,
        graph: &RouteGraph,
        goal: impl Fn(&TrainState) -> bool,
        can_turn: impl Fn(usize, bool, Pt, bool) -> TurnAllowed,
    ) -> Option<u64> {
        while !self.open.is_empty() {
            let (d, k, h, e, m) = self.take_nearest();
            let key = state_key(k, h, e, m);
            if self.done.contains(&key) || d > self.dist.get(&key).copied().unwrap_or(f64::INFINITY) {
                continue;
            }
            self.done.insert(key);
            if graph.is_goal(&goal, k, h, e) {
                return Some(key);
            }
            self.expand(graph, &can_turn, (d, k, h, e, m));
        }
        None
    }

    /// Opens the states one move on from a state: along its track, turned back, or over a join.
    fn expand(&mut self, graph: &RouteGraph, can_turn: impl Fn(usize, bool, Pt, bool) -> TurnAllowed, state: (f64, usize, f64, u8, u8)) {
        let (d, k, h, e, m) = state;
        let (geo, nodes) = (graph.geo, &graph.nodes);
        let key = state_key(k, h, e, m);
        let (n_track, n_pos) = nodes[k];
        let ks = &graph.by_track[&n_track];
        let idx = ks.iter().position(|&x| x == k).unwrap() as i64;
        let ni = idx + h as i64;
        if ni >= 0 && (ni as usize) < ks.len() && (e == 1 || !geo.lead_only(n_track)) {
            let next = ks[ni as usize];
            self.relax(key, d + (nodes[next].1 - n_pos).abs() * (if e == 1 { 1.0 } else { PROPEL_FACTOR }), next, h, e, 1);
        }
        let at_end = if h > 0.0 { n_pos >= geo.len_of(n_track) - 1e-6 } else { n_pos <= 1e-6 };
        let turn = can_turn(n_track, at_end, geo.point_at(n_track, n_pos), m == 1);
        // Setting back: the engine stays at its end, so it now pushes (or leads, if it pushed).
        if turn.shunt {
            self.relax(key, d + TURN_COST_M, k, -h, 1 - e, 0);
        }
        // Running round: the engine changes ends.
        if turn.run_round {
            self.relax(key, d + TURN_COST_M + RUN_ROUND_COST_M, k, -h, e, 0);
        }
        for &o in &graph.adj[k] {
            if e == 0 && geo.lead_only(nodes[o].0) {
                continue;
            }
            let mv = graph.motion(k, h);
            for ho in [1.0, -1.0] {
                let mo = graph.motion(o, ho);
                if mv[0] * mo[0] + mv[1] * mo[1] > 0.7 {
                    self.relax(key, d, o, ho, e, 0);
                }
            }
        }
    }
}

/// The pieces of track run along on the way to the state reached, in the order travelled.
fn route_pieces(graph: &RouteGraph, prev: &FxHashMap<u64, u64>, reached: u64) -> Vec<RoutePiece> {
    let (geo, nodes) = (graph.geo, &graph.nodes);
    let (tracks, cum) = (geo.tracks, &geo.cum);
    let mut chain: Vec<u64> = Vec::new();
    let mut key = Some(reached);
    while let Some(kk) = key {
        chain.push(kk);
        key = prev.get(&kk).copied();
    }
    chain.reverse();
    let mut out: Vec<RoutePiece> = Vec::new();
    for i in 0..chain.len().saturating_sub(1) {
        let a = nodes[node_of(chain[i])];
        let b = nodes[node_of(chain[i + 1])];
        if a.0 != b.0 || (b.1 - a.1).abs() < 1e-6 {
            continue;
        }
        let pts = &tracks[a.0].pts;
        let c = &cum[a.0];
        let lo = f64::min(a.1, b.1);
        let hi = f64::max(a.1, b.1);
        let mut seg: Vec<Pt> = vec![geo.point_at(a.0, lo)];
        for j in 0..pts.len() {
            if c[j] > lo && c[j] < hi {
                seg.push(pts[j]);
            }
        }
        seg.push(geo.point_at(a.0, hi));
        if b.1 < a.1 {
            seg.reverse();
        }
        let same_run = match out.last() {
            Some(last) => {
                last.track == a.0
                    && i > 0
                    && heading_of(chain[i]) == heading_of(chain[i - 1])
                    && engine_of(chain[i]) == engine_of(chain[i - 1])
            }
            None => false,
        };
        if same_run {
            out.last_mut().unwrap().pts.extend_from_slice(&seg[1..]);
        } else {
            out.push(RoutePiece { track: a.0, pts: seg, engine_ahead: engine_of(chain[i]) == 1 });
        }
    }
    out
}
