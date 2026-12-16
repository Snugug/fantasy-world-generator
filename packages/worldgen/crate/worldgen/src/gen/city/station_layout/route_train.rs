//! Port of packages/generator/src/city/station-layout/route-train.ts.

use super::cut_path::{TrainState, TurnAllowed};
use super::station_layout::{StationDir, StationTrack, StationTrackRole, AB};
use crate::core::{RailEraParams, StationCall};
use crate::gen::city::geom_helpers::Pt;

use rustc_hash::{FxHashMap, FxHashSet};

/// A start of `routeTrain`: a run of points on a track, travelled in their order.
#[derive(Clone, Debug)]
pub struct TrainStart {
    pub track: usize,
    pub pts: Vec<Pt>,
    pub engine_ahead: Option<bool>,
    pub at_start: bool,
}

/// One piece of a train's way: the part of one track run along, in the order travelled.
#[derive(Clone, Debug)]
pub struct RoutePiece {
    pub track: usize,
    pub pts: Vec<Pt>,
    pub engine_ahead: bool,
}

/// The way a train runs over a station's tracks (see the TS doc comment); None where no such way exists.
pub fn route_train(
    tracks: &[StationTrack],
    starts: &[TrainStart],
    goal: &dyn Fn(&TrainState) -> bool,
    can_turn: &dyn Fn(usize, bool, Pt, bool) -> TurnAllowed,
) -> Option<Vec<RoutePiece>> {
    const JOIN_M: f64 = 0.5;
    const TURN_COST_M: f64 = 400.0;
    // An engine running round its train: off it, along another track past it and back on (E).
    const RUN_ROUND_COST_M: f64 = 300.0;
    // Pushing wagons costs more than drawing them, so the engine leads wherever it can.
    const PROPEL_FACTOR: f64 = 3.0;
    // Track a train may not be pushed along: the open goods branch (G rule 10).
    let lead_only = |ti: usize| -> bool { tracks[ti].role == StationTrackRole::GoodsBranch };
    let cum: Vec<Vec<f64>> = tracks
        .iter()
        .map(|t| {
            let mut c = Vec::with_capacity(t.pts.len().max(1));
            c.push(0.0);
            for i in 1..t.pts.len() {
                c.push(c[i - 1] + crate::math::len2(t.pts[i][0] - t.pts[i - 1][0], t.pts[i][1] - t.pts[i - 1][1]));
            }
            c
        })
        .collect();
    let len_of = |ti: usize| -> f64 { cum[ti][cum[ti].len() - 1] };
    let project = |ti: usize, p: Pt| -> (f64, f64) {
        let pts = &tracks[ti].pts;
        let mut best = (0.0, f64::INFINITY);
        let mut i = 0;
        while i + 1 < pts.len() {
            let a = pts[i];
            let b = pts[i + 1];
            let dx = b[0] - a[0];
            let dy = b[1] - a[1];
            let len2 = dx * dx + dy * dy;
            let t = if len2 > 0.0 { f64::max(0.0, f64::min(1.0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2)) } else { 0.0 };
            let dist = crate::math::len2(a[0] + dx * t - p[0], a[1] + dy * t - p[1]);
            if dist < best.1 {
                best = (cum[ti][i] + t * len2.sqrt(), dist);
            }
            i += 1;
        }
        best
    };
    let point_at = |ti: usize, pos: f64| -> Pt {
        let pts = &tracks[ti].pts;
        let c = &cum[ti];
        let mut i = 0;
        while i + 2 < c.len() && c[i + 1] < pos {
            i += 1;
        }
        let seg = c[i + 1] - c[i];
        let t = if seg > 0.0 { f64::max(0.0, f64::min(1.0, (pos - c[i]) / seg)) } else { 0.0 };
        [pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t]
    };
    // The track's unit tangent at pos, the way its points run.
    let tangent = |ti: usize, pos: f64| -> Pt {
        let len = len_of(ti);
        let a = point_at(ti, f64::max(0.0, f64::min(len, pos - 1.0)));
        let b = point_at(ti, f64::max(0.0, f64::min(len, pos + 1.0)));
        let lh = crate::math::len2(b[0] - a[0], b[1] - a[1]);
        let l = if crate::truthy(lh) { lh } else { 1.0 };
        [(b[0] - a[0]) / l, (b[1] - a[1]) / l]
    };
    // Nodes: (track, pos), keyed by `${track}|${pos.toFixed(2)}`.
    let mut nodes: Vec<(usize, f64)> = Vec::new();
    let mut node_at: FxHashMap<(usize, String), usize> = FxHashMap::default();
    let mut node = |nodes: &mut Vec<(usize, f64)>, track: usize, pos: f64| -> usize {
        let key = (track, format!("{pos:.2}"));
        if let Some(&k) = node_at.get(&key) {
            return k;
        }
        nodes.push((track, pos));
        let k = nodes.len() - 1;
        node_at.insert(key, k);
        k
    };
    let mut joins: Vec<(usize, usize)> = Vec::new();
    for i in 0..tracks.len() {
        let pts = &tracks[i].pts;
        if pts.len() < 2 {
            continue;
        }
        node(&mut nodes, i, 0.0);
        node(&mut nodes, i, len_of(i));
        for (end, pos) in [(pts[0], 0.0), (pts[pts.len() - 1], len_of(i))] {
            for j in 0..tracks.len() {
                if j == i || tracks[j].pts.len() < 2 {
                    continue;
                }
                let q = project(j, end);
                // A reversing goods-branch leaves its parent track by a turnout at pos 0.
                if tracks[j].role == StationTrackRole::GoodsBranch && q.0 > 0.5 && q.0 < 20.0 {
                    continue;
                }
                if q.1 <= JOIN_M {
                    let a = node(&mut nodes, i, pos);
                    let b = node(&mut nodes, j, q.0);
                    joins.push((a, b));
                }
            }
        }
    }
    // Start states: every node within each start run (and its ends), heading the way the run goes.
    let mut start_states: Vec<(usize, f64, u8)> = Vec::new();
    for st in starts {
        if st.track >= tracks.len() || st.pts.len() < 2 {
            continue;
        }
        let p0 = project(st.track, st.pts[0]).0;
        let p1 = project(st.track, st.pts[st.pts.len() - 1]).0;
        let h = if p1 >= p0 { 1.0 } else { -1.0 };
        node(&mut nodes, st.track, p0);
        node(&mut nodes, st.track, p1);
        let lo = f64::min(p0, p1);
        let hi = f64::max(p0, p1);
        for (k, n) in nodes.iter().enumerate() {
            let at = if st.at_start { (n.1 - p0).abs() <= 1e-6 } else { n.1 >= lo - 1e-6 && n.1 <= hi + 1e-6 };
            if n.0 == st.track && at {
                start_states.push((k, h, if st.engine_ahead == Some(false) { 0 } else { 1 }));
            }
        }
    }
    if start_states.is_empty() {
        return None;
    }
    let mut by_track: FxHashMap<usize, Vec<usize>> = FxHashMap::default();
    for (k, n) in nodes.iter().enumerate() {
        by_track.entry(n.0).or_default().push(k);
    }
    for ks in by_track.values_mut() {
        ks.sort_by(|&x, &y| crate::ord(nodes[x].1 - nodes[y].1));
    }
    // Joins per node, in the order of `joins` (each join's other node).
    let mut adj: Vec<Vec<usize>> = vec![Vec::new(); nodes.len()];
    for &(a, b) in &joins {
        adj[a].push(b);
        adj[b].push(a);
    }
    let motion = |k: usize, h: f64| -> Pt {
        let t = tangent(nodes[k].0, nodes[k].1);
        [t[0] * h, t[1] * h]
    };
    // A state: the node, the heading, whether the engine leads (e), and whether the train came to the
    // node by running along its track (m).
    let state_key = |k: usize, h: f64, e: u8, m: u8| -> u64 {
        ((k as u64 * 2 + if h > 0.0 { 1 } else { 0 }) * 2 + e as u64) * 2 + m as u64
    };
    let node_of = |key: u64| -> usize { (key >> 3) as usize };
    let heading_of = |key: u64| -> f64 {
        if (key >> 2) & 1 == 1 {
            1.0
        } else {
            -1.0
        }
    };
    let engine_of = |key: u64| -> u8 { ((key >> 1) & 1) as u8 };
    let mut dist: FxHashMap<u64, f64> = FxHashMap::default();
    let mut prev: FxHashMap<u64, u64> = FxHashMap::default();
    let mut open: Vec<(f64, usize, f64, u8, u8)> = Vec::new();
    for &(k, h, e) in &start_states {
        dist.insert(state_key(k, h, e, 0), 0.0);
        open.push((0.0, k, h, e, 0));
    }
    let mut done: FxHashSet<u64> = FxHashSet::default();
    let relax = |dist: &mut FxHashMap<u64, f64>,
                 prev: &mut FxHashMap<u64, u64>,
                 open: &mut Vec<(f64, usize, f64, u8, u8)>,
                 from_key: u64,
                 d: f64,
                 k: usize,
                 h: f64,
                 e: u8,
                 m: u8| {
        let key = state_key(k, h, e, m);
        if d < dist.get(&key).copied().unwrap_or(f64::INFINITY) {
            dist.insert(key, d);
            prev.insert(key, from_key);
            open.push((d, k, h, e, m));
        }
    };
    let mut reached: Option<u64> = None;
    let is_goal = |k: usize, h: f64, e: u8| -> bool {
        let (n_track, n_pos) = nodes[k];
        let ks = &by_track[&n_track];
        let far_end = if h > 0.0 { n_pos >= len_of(n_track) - 1e-6 } else { n_pos <= 1e-6 };
        let beyond = !adj[k].is_empty();
        let on_path = |pts: &[Pt]| -> bool {
            let p0 = project(n_track, pts[0]).0;
            let p1 = project(n_track, pts[pts.len() - 1]).0;
            n_pos >= f64::min(p0, p1) - 1e-6 && n_pos <= f64::max(p0, p1) + 1e-6 && (if p1 >= p0 { 1.0 } else { -1.0 }) == h
        };
        goal(&TrainState { track: n_track, heading: h, at_far_end: far_end && !beyond, engine_ahead: e == 1, on_path: &on_path })
            && !ks.is_empty()
    };
    while !open.is_empty() {
        let mut bi = 0;
        for i in 1..open.len() {
            if open[i].0 < open[bi].0 {
                bi = i;
            }
        }
        let (d, k, h, e, m) = open.remove(bi);
        let key = state_key(k, h, e, m);
        if done.contains(&key) || d > dist.get(&key).copied().unwrap_or(f64::INFINITY) {
            continue;
        }
        done.insert(key);
        if is_goal(k, h, e) {
            reached = Some(key);
            break;
        }
        let (n_track, n_pos) = nodes[k];
        let ks = &by_track[&n_track];
        let idx = ks.iter().position(|&x| x == k).unwrap() as i64;
        let ni = idx + h as i64;
        if ni >= 0 && (ni as usize) < ks.len() && (e == 1 || !lead_only(n_track)) {
            let next = ks[ni as usize];
            relax(
                &mut dist,
                &mut prev,
                &mut open,
                key,
                d + (nodes[next].1 - n_pos).abs() * (if e == 1 { 1.0 } else { PROPEL_FACTOR }),
                next,
                h,
                e,
                1,
            );
        }
        let at_end = if h > 0.0 { n_pos >= len_of(n_track) - 1e-6 } else { n_pos <= 1e-6 };
        let turn = can_turn(n_track, at_end, point_at(n_track, n_pos), m == 1);
        // Setting back: the engine stays at its end, so it now pushes (or leads, if it pushed).
        if turn.shunt {
            relax(&mut dist, &mut prev, &mut open, key, d + TURN_COST_M, k, -h, 1 - e, 0);
        }
        // Running round: the engine changes ends.
        if turn.run_round {
            relax(&mut dist, &mut prev, &mut open, key, d + TURN_COST_M + RUN_ROUND_COST_M, k, -h, e, 0);
        }
        for &o in &adj[k] {
            if e == 0 && lead_only(nodes[o].0) {
                continue;
            }
            let mv = motion(k, h);
            for ho in [1.0, -1.0] {
                let mo = motion(o, ho);
                if mv[0] * mo[0] + mv[1] * mo[1] > 0.7 {
                    relax(&mut dist, &mut prev, &mut open, key, d, o, ho, e, 0);
                }
            }
        }
    }
    let reached = reached?;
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
        let mut seg: Vec<Pt> = vec![point_at(a.0, lo)];
        for j in 0..pts.len() {
            if c[j] > lo && c[j] < hi {
                seg.push(pts[j]);
            }
        }
        seg.push(point_at(a.0, hi));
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
    Some(out)
}

/// A main-line lane of the layout as `assignStationServices` reads it (station coordinates).
#[derive(Clone, Debug)]
pub struct AssignLane {
    pub y: f64,
    pub role: StationTrackRole,
    pub conn_a: bool,
    pub conn_b: bool,
    /// Index into the layout's tracks (−1: none).
    pub track: i64,
    /// The lane's polyline, a side to b side.
    pub pts: Vec<[f64; 2]>,
    /// The running line it leaves at each end (its own y where it continues one straight).
    pub run_y: AB<f64>,
}

pub struct AssignInput<'t> {
    pub calls: &'t [StationCall],
    pub params: &'t RailEraParams,
    pub terminus: bool,
    pub lanes: Vec<AssignLane>,
    pub tracks: &'t mut Vec<StationTrack>,
    pub freight_tracks: Vec<usize>,
    /// Tracks the goods depot's loading bank and cattle dock serve.
    pub goods_platform_tracks: Option<Vec<usize>>,
    pub double_at: AB<bool>,
    pub track_spacing_m: f64,
    pub turnout_n: f64,
    pub throat_ends_m: AB<f64>,
    /// |s| of each end's platform zone edge.
    pub zone_m: AB<f64>,
    /// |s| of the inner end of each throat's crossover.
    pub crossover_m: AB<f64>,
    pub platform_ends_m: AB<f64>,
    pub platform_half_m: f64,
    /// Side (sign of y) of the goods yard (or a depot station's exchange yard) beside the platforms, or null.
    pub goods_side: Option<f64>,
    /// A depot station's exchange sidings.
    pub exchange_sidings: Option<Vec<usize>>,
    /// The service id its trip train is drawn under (`tripServiceIdFor`).
    pub trip_service_id: Option<u32>,
    /// The way of travel along the axis for which the exchange lead trails.
    pub exchange_trailing: Option<StationDir>,
    /// Side of the station building (the town side where it has none).
    pub building_side: f64,
    pub to_world: &'t dyn Fn(f64, f64) -> Pt,
}
