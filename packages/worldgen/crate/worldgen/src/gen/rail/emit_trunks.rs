//! Where each station stands on its track, and where a branch leaves a trunk already laid.

use super::emit::Emit;
use crate::core::geo::haversine_meters;
use crate::core::{Route, Settlement};
use crate::gen::voronoi_geom::{find_nearest_cell, get_shared_voronoi_edge};
use crate::math::{dot, unit_or_x_axis};
use rustc_hash::{FxHashMap, FxHashSet};
use std::f64::consts::PI;

/// A branch may part from the track anywhere from beyond its station's platforms (still in the
/// station's cell) through the junction cell: lines from other sides meet the track just outside the station and run in on it (research,
/// Rail curvature and station alignment: the York pattern; owner, 2026-11-22: a sweeping junction).
const JUNCTION_FROM_STATION_M: f64 = 1500.0;
/// Lengths a branch may run beside the track it leaves before curving away, longest first, m.
pub const JUNCTION_THROATS_M: [f64; 3] = [2500.0, 1200.0, 400.0];

/// The routes made so far and what is known of where they stand.
#[derive(Debug, Default)]
pub struct EmitTrunks {
    /// Where each station stands on its track (lon, lat).
    pub station_point: FxHashMap<u32, [f64; 2]>,
    /// Settlement id pairs `(min, max)` with a route already.
    pub emitted_pairs: FxHashSet<(i32, i32)>,
    pub out: Vec<Route>,
    pub next_id: u32,
    /// The route laid over each piece of track (by edge key), as an index into `out`.
    pub edge_route: FxHashMap<u64, usize>,
    /// Box of each route of `out` (`emit::track_box`) with the point count it was worked out for.
    pub out_box: std::cell::RefCell<Vec<(usize, [f64; 4])>>,
    /// The routes leaving each station throat (`emit_stems`).
    pub stems: FxHashMap<super::emit_stems::StemKey, Vec<super::emit_stems::StemMember>>,
}

/// Where a stretch leaves (or joins) a route already laid at a junction cell, reached from the
/// station at one end of that route: the route's points from the station to the junction point, its
/// tunnels there, the junction point, the direction the branch leaves in, and the index where the
/// route gains the junction point as a point of its own.
#[derive(Clone, Debug)]
pub struct OnTrunk {
    pub coords: Vec<f32>,
    pub tunnels: Vec<[i64; 2]>,
    pub at: [f64; 2],
    pub dir: [f64; 2],
    pub insert_at: Option<usize>,
}

/// A point on the trunk: on piece `seg`, `t` of the way along it.
#[derive(Clone, Copy)]
struct Sample {
    seg: usize,
    t: f64,
    x: f64,
    y: f64,
}

/// A trunk's drawn line read from the station a branch comes from.
struct TrunkRun<'t> {
    c: &'t [f32],
    n: usize,
    forward: bool,
    radius: f64,
}

impl TrunkRun<'_> {
    fn pt(&self, k: usize) -> [f64; 2] {
        let i = if self.forward { k } else { self.n - 1 - k };
        [self.c[2 * i] as f64, self.c[2 * i + 1] as f64]
    }

    /// Piece `k` sampled about every 500 m (a straight piece may cross a cell with no point of its own).
    fn piece_samples(&self, k: usize) -> impl Iterator<Item = Sample> {
        let ([x0, y0], [x1, y1]) = (self.pt(k), self.pt(k + 1));
        let steps = f64::max(1.0, (haversine_meters(x0, y0, x1, y1, self.radius) / 500.0).ceil()) as usize;
        (0..steps).map(move |s2| {
            let t = s2 as f64 / steps as f64;
            Sample { seg: k, t, x: x0 + (x1 - x0) * t, y: y0 + (y1 - y0) * t }
        })
    }

    /// The way the track runs on from point `sm` (away from the station), read about a km on.
    fn run_on(&self, sm: &Sample) -> [f64; 2] {
        let mut jj = sm.seg + 1;
        while jj < self.n - 1 && {
            let p = self.pt(jj);
            haversine_meters(sm.x, sm.y, p[0], p[1], self.radius) < 1000.0
        } {
            jj += 1;
        }
        let p = self.pt(jj);
        unit_or_x_axis((p[0] - sm.x) * f64::cos((sm.y * PI) / 180.0), p[1] - sm.y)
    }
}

/// Prepared junction candidates along one trunk route at a junction cell (hoisted out of the
/// `throat × choice` search loop in `lay_chain` so `samples_through` and `junction_order` run once).
pub struct TrunkJunction {
    samples: Vec<Sample>,
    order: Vec<usize>,
    off: [f64; 2],
    forward: bool,
    radius: f64,
}

impl TrunkJunction {
    /// How many of its lines the junction orders.
    pub fn line_count(&self) -> usize {
        self.order.len()
    }
}

impl Emit<'_, '_> {
    /// Where each station stands on its track, and the routes already pinned.
    pub fn emit_trunks(&mut self) {
        let station_point = self.compute_station_points();
        let emitted_pairs = self
            .args
            .existing_pinned_rail_routes
            .iter()
            .map(|r| (r.from_settlement_id.min(r.to_settlement_id), r.from_settlement_id.max(r.to_settlement_id)))
            .collect();
        self.trunks = EmitTrunks { station_point, emitted_pairs, next_id: self.args.start_route_id, ..Default::default() };
    }

    /// Computes and orders all candidate junction points along `out[trunk]` at `junction` towards
    /// `off_cell` once so `lay_chain` can probe choices in O(1) without re-sampling the trunk.
    pub fn prepare_trunk_junction(&self, trunk: usize, from: &Settlement, junction: u32, off_cell: u32) -> Option<TrunkJunction> {
        let route = &self.trunks.out[trunk];
        let forward = route.from_settlement_id as i64 == from.id as i64;
        if !forward && route.to_settlement_id as i64 != from.id as i64 {
            return None;
        }
        let c: &[f32] = &route.coordinates;
        let radius = self.args.state.meta.planet_radius_meters;
        let run = TrunkRun { c, n: c.len() / 2, forward, radius };
        let mut samples = self.samples_through(&run, junction, from.cell_id);
        if samples.is_empty() {
            samples = self.samples_near(&run, junction);
        }
        if samples.is_empty() {
            return None;
        }
        let mesh = &self.args.state.mesh;
        let off = match get_shared_voronoi_edge(mesh, junction as usize, off_cell as usize) {
            Some(e) => e.midpoint,
            None => [mesh.cell_lon[off_cell as usize] as f64, mesh.cell_lat[off_cell as usize] as f64],
        };
        let order = junction_order(&run, &samples, off);
        Some(TrunkJunction { samples, order, off, forward, radius })
    }

    /// The `choice`th best junction point from a prepared [`TrunkJunction`].
    pub fn on_trunk_choice(&self, trunk: usize, plan: &TrunkJunction, choice: usize) -> Option<OnTrunk> {
        let route = &self.trunks.out[trunk];
        let c: &[f32] = &route.coordinates;
        let run = TrunkRun { c, n: c.len() / 2, forward: plan.forward, radius: plan.radius };
        let at = plan.samples[*plan.order.get(choice)?];
        Some(branch_from(&run, route, at, plan.off))
    }

    /// Where a stretch leaves (or joins) route `out[trunk]` already laid at junction cell `junction`
    /// towards `off_cell`, reached from station `from` at one end of that route: the `choice`th best
    /// junction point, in the middle of the track's run through the junction cell.
    pub fn on_trunk(&self, trunk: usize, from: &Settlement, junction: u32, off_cell: u32, choice: usize) -> Option<OnTrunk> {
        let plan = self.prepare_trunk_junction(trunk, from, junction, off_cell)?;
        self.on_trunk_choice(trunk, &plan, choice)
    }

    /// The track's run through the junction cell, from where it leaves the station's own reach; none
    /// where the junction cell is not the station's neighbour on the track.
    fn samples_through(&self, run: &TrunkRun, junction: u32, station_cell: u32) -> Vec<Sample> {
        let mesh = &self.args.state.mesh;
        let p0 = run.pt(0);
        let mut samples: Vec<Sample> = Vec::new();
        let mut hint = junction as usize;
        let mut inside = false;
        let mut k = 0;
        while k + 1 < run.n && !(inside && !samples.is_empty() && hint != junction as usize) {
            for sm in run.piece_samples(k) {
                let away = k >= 1 || sm.t > 0.0;
                hint = find_nearest_cell(mesh, sm.x, sm.y, hint as f64);
                if hint == junction as usize {
                    inside = true;
                    if away {
                        samples.push(sm);
                    }
                } else if inside {
                    break;
                } else if hint != station_cell as usize {
                    samples.clear();
                } else if away && haversine_meters(p0[0], p0[1], sm.x, sm.y, run.radius) >= JUNCTION_FROM_STATION_M {
                    samples.push(sm);
                }
            }
            k += 1;
        }
        samples
    }

    /// The drawn track may cut the corner of the junction cell and never enter it: then the branch
    /// leaves where the track passes closest by, within the cell's own reach of its centre.
    fn samples_near(&self, run: &TrunkRun, junction: u32) -> Vec<Sample> {
        let mesh = &self.args.state.mesh;
        let j = junction as usize;
        let (jx, jy) = (mesh.cell_lon[j] as f64, mesh.cell_lat[j] as f64);
        let reach = (mesh.cell_vertex_offsets[j]..mesh.cell_vertex_offsets[j + 1]).fold(0.0, |reach, q| {
            let v = mesh.cell_vertex_ids[q as usize] as usize;
            f64::max(reach, haversine_meters(jx, jy, mesh.vertex_lon[v] as f64, mesh.vertex_lat[v] as f64, run.radius))
        });
        let mut samples: Vec<Sample> = Vec::new();
        for k in 0..run.n.saturating_sub(1) {
            let mut left = false;
            for sm in run.piece_samples(k) {
                if (k >= 1 || sm.t > 0.0) && haversine_meters(jx, jy, sm.x, sm.y, run.radius) <= reach {
                    samples.push(sm);
                } else if !samples.is_empty() {
                    left = true;
                }
            }
            if left {
                break;
            }
        }
        samples
    }
}

/// Junction points by index, each with the cosine of the turn a branch makes there.
type Scored = Vec<(usize, f64)>;

/// Candidate junction points in order: the point the branch (towards `off`) turns least from (a
/// sharp turn off the track is a hook, owner 2026-11-22), nearer the station first among points
/// within a few degrees of it.
fn junction_order(run: &TrunkRun, samples: &[Sample], off: [f64; 2]) -> Vec<usize> {
    let scored: Vec<(usize, f64)> = samples
        .iter()
        .enumerate()
        .map(|(k, sm)| {
            let e = [(off[0] - sm.x) * f64::cos((sm.y * PI) / 180.0), off[1] - sm.y];
            let l = (e[0] * e[0] + e[1] * e[1]).sqrt();
            (k, if l > 0.0 { dot(e, run.run_on(sm)) / l } else { -2.0 })
        })
        .collect();
    let best_cos = scored.iter().map(|x| x.1).fold(f64::NEG_INFINITY, f64::max);
    let (first, mut rest): (Scored, Scored) = scored.into_iter().partition(|x| x.1 >= best_cos - 0.02);
    rest.sort_unstable_by(|a, b| b.1.total_cmp(&a.1).then(a.0.cmp(&b.0)));
    first.into_iter().chain(rest).map(|x| x.0).collect()
}

/// The branch leaving trunk `route` (read as `run`) at junction point `at` towards `off`: the shared
/// run from the station, its tunnels, and a turnout of about 5° (1 in 8 to 1 in 12; research, Rail
/// curvature and station alignment) towards the side its way off lies on.
fn branch_from(run: &TrunkRun, route: &Route, at: Sample, off: [f64; 2]) -> OnTrunk {
    let mut coords: Vec<f32> = (0..=at.seg).flat_map(|k| run.pt(k).map(|v| v as f32)).collect();
    if at.t > 0.0 {
        coords.extend([at.x as f32, at.y as f32]);
    }
    let last_idx = coords.len() / 2 - 1;
    let n1 = run.n as i64 - 1;
    let tunnels: Vec<[i64; 2]> = route
        .tunnel_spans
        .iter()
        .flatten()
        .map(|&[a, b]| if run.forward { [a as i64, b as i64] } else { [n1 - b as i64, n1 - a as i64] })
        .filter(|&[_, kb]| kb <= (at.seg as i64).min(last_idx as i64))
        .collect();
    let along = run.run_on(&at);
    let (ox, oy) = ((off[0] - at.x) * f64::cos((at.y * PI) / 180.0), off[1] - at.y);
    let side = if along[0] * oy - along[1] * ox >= 0.0 { 1.0 } else { -1.0 };
    let turn = (5.0 * PI) / 180.0;
    let (cs, sn) = (f64::cos(turn), side * f64::sin(turn));
    let dir = [along[0] * cs - along[1] * sn, along[0] * sn + along[1] * cs];
    // Where the junction point lies inside a piece of the track, the track gains it as a point of its
    // own (index in the track's stored order), so both lines share it exactly.
    let insert_at = (at.t > 0.0).then(|| if run.forward { at.seg + 1 } else { run.n - 1 - at.seg });
    let at_pt = [coords[2 * last_idx] as f64, coords[2 * last_idx + 1] as f64];
    OnTrunk { coords, tunnels, at: at_pt, dir, insert_at }
}
