//! The tracks of a station as `routeTrain` searches them: distances along each track, the nodes where
//! tracks join and where trains start, and the joins between them.

use super::cut_path::TrainState;
use super::route_train::TrainStart;
use super::station_layout::{StationTrack, StationTrackRole};
use crate::gen::city::geom_helpers::Pt;

use rustc_hash::FxHashMap;

const JOIN_M: f64 = 0.5;

/// The tracks with the running distance along each one's points.
pub(super) struct TrackGeometry<'t> {
    pub tracks: &'t [StationTrack],
    pub cum: Vec<Vec<f64>>,
}

impl<'t> TrackGeometry<'t> {
    /// The tracks with their cumulative lengths measured.
    pub(super) fn new(tracks: &'t [StationTrack]) -> Self {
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
        TrackGeometry { tracks, cum }
    }

    /// Track a train may not be pushed along: the open goods branch (G rule 10).
    pub(super) fn lead_only(&self, ti: usize) -> bool {
        self.tracks[ti].role == StationTrackRole::GoodsBranch
    }

    /// The track's whole length.
    pub(super) fn len_of(&self, ti: usize) -> f64 {
        self.cum[ti][self.cum[ti].len() - 1]
    }

    /// The nearest place on a track to a point: (position along it, distance off it).
    pub(super) fn project(&self, ti: usize, p: Pt) -> (f64, f64) {
        let pts = &self.tracks[ti].pts;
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
                best = (self.cum[ti][i] + t * len2.sqrt(), dist);
            }
            i += 1;
        }
        best
    }

    /// The point at a position along a track.
    pub(super) fn point_at(&self, ti: usize, pos: f64) -> Pt {
        let pts = &self.tracks[ti].pts;
        let c = &self.cum[ti];
        let mut i = 0;
        while i + 2 < c.len() && c[i + 1] < pos {
            i += 1;
        }
        let seg = c[i + 1] - c[i];
        let t = if seg > 0.0 { f64::max(0.0, f64::min(1.0, (pos - c[i]) / seg)) } else { 0.0 };
        [pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t]
    }

    /// The track's unit tangent at pos, the way its points run.
    pub(super) fn tangent(&self, ti: usize, pos: f64) -> Pt {
        let len = self.len_of(ti);
        let a = self.point_at(ti, f64::max(0.0, f64::min(len, pos - 1.0)));
        let b = self.point_at(ti, f64::max(0.0, f64::min(len, pos + 1.0)));
        let lh = crate::math::len2(b[0] - a[0], b[1] - a[1]);
        let l = if crate::truthy(lh) { lh } else { 1.0 };
        [(b[0] - a[0]) / l, (b[1] - a[1]) / l]
    }
}

/// Nodes: (track, pos), keyed by `${track}|${pos.toFixed(2)}`.
#[derive(Default)]
pub(super) struct TrackNodes {
    pub nodes: Vec<(usize, f64)>,
    node_at: FxHashMap<(usize, String), usize>,
}

impl TrackNodes {
    /// The node at a position on a track, made if it is new.
    fn node(&mut self, track: usize, pos: f64) -> usize {
        let key = (track, format!("{pos:.2}"));
        if let Some(&k) = self.node_at.get(&key) {
            return k;
        }
        self.nodes.push((track, pos));
        let k = self.nodes.len() - 1;
        self.node_at.insert(key, k);
        k
    }

    /// Every track's two ends as nodes, and the joins where an end meets another track.
    pub(super) fn join_track_ends(&mut self, geo: &TrackGeometry) -> Vec<(usize, usize)> {
        let tracks = geo.tracks;
        let mut joins: Vec<(usize, usize)> = Vec::new();
        for i in 0..tracks.len() {
            let pts = &tracks[i].pts;
            if pts.len() < 2 {
                continue;
            }
            self.node(i, 0.0);
            self.node(i, geo.len_of(i));
            for (end, pos) in [(pts[0], 0.0), (pts[pts.len() - 1], geo.len_of(i))] {
                for j in 0..tracks.len() {
                    if j == i || tracks[j].pts.len() < 2 {
                        continue;
                    }
                    let q = geo.project(j, end);
                    // A reversing goods-branch leaves its parent track by a turnout at pos 0.
                    if tracks[j].role == StationTrackRole::GoodsBranch && q.0 > 0.5 && q.0 < 20.0 {
                        continue;
                    }
                    if q.1 <= JOIN_M {
                        let a = self.node(i, pos);
                        let b = self.node(j, q.0);
                        joins.push((a, b));
                    }
                }
            }
        }
        joins
    }

    /// Start states: every node within each start run (and its ends), heading the way the run goes.
    pub(super) fn start_states(&mut self, geo: &TrackGeometry, starts: &[TrainStart]) -> Vec<(usize, f64, u8)> {
        let mut start_states: Vec<(usize, f64, u8)> = Vec::new();
        for st in starts {
            if st.track >= geo.tracks.len() || st.pts.len() < 2 {
                continue;
            }
            let p0 = geo.project(st.track, st.pts[0]).0;
            let p1 = geo.project(st.track, st.pts[st.pts.len() - 1]).0;
            let h = if p1 >= p0 { 1.0 } else { -1.0 };
            self.node(st.track, p0);
            self.node(st.track, p1);
            let lo = f64::min(p0, p1);
            let hi = f64::max(p0, p1);
            for (k, n) in self.nodes.iter().enumerate() {
                let at = if st.at_start { (n.1 - p0).abs() <= 1e-6 } else { n.1 >= lo - 1e-6 && n.1 <= hi + 1e-6 };
                if n.0 == st.track && at {
                    start_states.push((k, h, if st.engine_ahead == Some(false) { 0 } else { 1 }));
                }
            }
        }
        start_states
    }
}

/// The finished graph: the nodes, each track's nodes in order along it, and each node's joins.
pub(super) struct RouteGraph<'g, 't> {
    pub geo: &'g TrackGeometry<'t>,
    pub nodes: Vec<(usize, f64)>,
    pub by_track: FxHashMap<usize, Vec<usize>>,
    /// Joins per node, in the order of `joins` (each join's other node).
    pub adj: Vec<Vec<usize>>,
}

impl<'g, 't> RouteGraph<'g, 't> {
    /// The graph over the nodes and joins found.
    pub(super) fn new(geo: &'g TrackGeometry<'t>, nodes: Vec<(usize, f64)>, joins: &[(usize, usize)]) -> Self {
        let mut by_track: FxHashMap<usize, Vec<usize>> = FxHashMap::default();
        for (k, n) in nodes.iter().enumerate() {
            by_track.entry(n.0).or_default().push(k);
        }
        for ks in by_track.values_mut() {
            ks.sort_by(|&x, &y| nodes[x].1.total_cmp(&nodes[y].1));
        }
        let mut adj: Vec<Vec<usize>> = vec![Vec::new(); nodes.len()];
        for &(a, b) in joins {
            adj[a].push(b);
            adj[b].push(a);
        }
        RouteGraph { geo, nodes, by_track, adj }
    }

    /// The direction a train heading `h` moves in at a node.
    pub(super) fn motion(&self, k: usize, h: f64) -> Pt {
        let t = self.geo.tangent(self.nodes[k].0, self.nodes[k].1);
        [t[0] * h, t[1] * h]
    }

    /// Whether a train at node `k`, heading `h` with its engine leading or not (`e`), is where it was sent.
    pub(super) fn is_goal(&self, goal: &dyn Fn(&TrainState) -> bool, k: usize, h: f64, e: u8) -> bool {
        let geo = self.geo;
        let (n_track, n_pos) = self.nodes[k];
        let ks = &self.by_track[&n_track];
        let far_end = if h > 0.0 { n_pos >= geo.len_of(n_track) - 1e-6 } else { n_pos <= 1e-6 };
        let beyond = !self.adj[k].is_empty();
        let on_path = |pts: &[Pt]| -> bool {
            let p0 = geo.project(n_track, pts[0]).0;
            let p1 = geo.project(n_track, pts[pts.len() - 1]).0;
            n_pos >= f64::min(p0, p1) - 1e-6 && n_pos <= f64::max(p0, p1) + 1e-6 && (if p1 >= p0 { 1.0 } else { -1.0 }) == h
        };
        goal(&TrainState { track: n_track, heading: h, at_far_end: far_end && !beyond, engine_ahead: e == 1, on_path: &on_path })
            && !ks.is_empty()
    }
}
