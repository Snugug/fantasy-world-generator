//! Port of packages/generator/src/rail/emit-trunks.ts.

use super::emit::Emit;
use crate::core::{Route, Settlement};
use crate::gen::det_geo::haversine_meters;
use crate::gen::det_math::{det_cos, det_sin};
use crate::gen::voronoi_geom::{find_nearest_cell, get_shared_voronoi_edge};
use rustc_hash::{FxHashMap, FxHashSet};
use std::f64::consts::PI;

/// A branch may part from the track anywhere from beyond its station's platforms (still in the
/// station's cell) through the junction cell: lines from other sides meet the track just outside the station and run in on it (research,
/// Rail curvature and station alignment: the York pattern; owner, 2026-11-22: a sweeping junction).
const JUNCTION_FROM_STATION_M: f64 = 1500.0;
/// Lengths a branch may run beside the track it leaves before curving away, longest first, m.
pub const JUNCTION_THROATS_M: [f64; 3] = [2500.0, 1200.0, 400.0];

/// What `emitTrunks` returns (its `JUNCTION_THROATS_M` and `onTrunk` are [`JUNCTION_THROATS_M`] and [`Emit::on_trunk`]).
#[derive(Debug, Default)]
pub struct EmitTrunks {
    /// `stationPoint`: where each station stands on its track (lon, lat).
    pub station_point: FxHashMap<u32, [f64; 2]>,
    /// `emittedPairs`, keyed `(min, max)` settlement ids (TS `${min}:${max}`).
    pub emitted_pairs: FxHashSet<(i32, i32)>,
    pub out: Vec<Route>,
    /// `nextId.now`.
    pub next_id: u32,
    /// The route laid over each piece of track (by edge key), as an index into `out`.
    pub edge_route: FxHashMap<u64, usize>,
    /// Box of each route of `out` (`emit::track_box`) with the point count it was worked out for.
    pub out_box: std::cell::RefCell<Vec<(usize, [f64; 4])>>,
}

/// What `onTrunk` returns: where a stretch leaves (or joins) a route already laid at a junction cell,
/// reached from the station at one end of that route: the route's points from the station to the
/// junction point, its tunnels there, the junction point, the direction the branch leaves in, and the
/// index where the route gains the junction point as a point of its own (-1: none).
#[derive(Clone, Debug)]
pub struct OnTrunk {
    pub coords: Vec<f32>,
    pub tunnels: Vec<[i64; 2]>,
    pub at: [f64; 2],
    pub dir: [f64; 2],
    pub insert_at: i64,
}

#[derive(Clone, Copy)]
struct Sample {
    seg: usize,
    t: f64,
    x: f64,
    y: f64,
}

impl Emit<'_, '_> {
    /// `emitTrunks(args, chainsPart)`: where each station stands on its track, and the trunk a branch leaves at a junction.
    pub fn emit_trunks(&mut self) {
        let station_point = self.compute_station_points();
        let mut emitted_pairs: FxHashSet<(i32, i32)> = FxHashSet::default();
        for r in self.args.existing_pinned_rail_routes {
            emitted_pairs.insert((
                r.from_settlement_id.min(r.to_settlement_id),
                r.from_settlement_id.max(r.to_settlement_id),
            ));
        }
        self.trunks = EmitTrunks {
            station_point,
            emitted_pairs,
            out: Vec::new(),
            next_id: self.args.start_route_id,
            edge_route: FxHashMap::default(),
            out_box: Default::default(),
        };
    }

    /// `onTrunk(trunk, from, junction, offCell, choice)`: where a stretch leaves (or joins) route
    /// `out[trunk]` already laid at junction cell `junction`, reached from station `from` at one end of
    /// that route: the route's points from the station to the junction point (the middle of its run
    /// through the junction cell), its tunnels there, and the direction it runs on beyond the junction
    /// (away from the station).
    pub fn on_trunk(&self, trunk: usize, from: &Settlement, junction: u32, off_cell: u32, choice: usize) -> Option<OnTrunk> {
        let state = self.args.state;
        let mesh = &state.mesh;
        let radius = state.meta.planet_radius_meters;
        let trunk = &self.trunks.out[trunk];
        let c: &[f32] = &trunk.coordinates;
        let n = c.len() / 2;
        let forward = trunk.from_settlement_id as i64 == from.id as i64;
        if !forward && trunk.to_settlement_id as i64 != from.id as i64 {
            return None;
        }
        let idx = |k: usize| -> usize {
            if forward {
                k
            } else {
                n - 1 - k
            }
        };
        let pt_at = |k: usize| -> [f64; 2] { [c[2 * idx(k)] as f64, c[2 * idx(k) + 1] as f64] };
        // The track's run through the junction cell: its drawn line sampled about every 500 m (a straight
        // piece may cross a cell with no point of its own inside it), as (segment, share along it).
        let mut samples: Vec<Sample> = Vec::new();
        let mut hint = junction as usize;
        let mut inside = false;
        let mut k = 0;
        while k + 1 < n && !(inside && !samples.is_empty() && hint != junction as usize) {
            let [x0, y0] = pt_at(k);
            let [x1, y1] = pt_at(k + 1);
            let steps = fmg_js::max(1.0, (haversine_meters(x0, y0, x1, y1, radius) / 500.0).ceil()) as usize;
            for s2 in 0..steps {
                let t = s2 as f64 / steps as f64;
                let x = x0 + (x1 - x0) * t;
                let y = y0 + (y1 - y0) * t;
                hint = find_nearest_cell(mesh, x, y, hint as f64);
                if hint == junction as usize {
                    inside = true;
                    if k >= 1 || t > 0.0 {
                        samples.push(Sample { seg: k, t, x, y });
                    }
                } else if inside {
                    break;
                } else if hint != from.cell_id as usize {
                    samples.clear(); // the junction cell is not the station's neighbour on the track
                } else if hint == from.cell_id as usize && (k >= 1 || t > 0.0) && {
                    let p0 = pt_at(0);
                    haversine_meters(p0[0], p0[1], x, y, radius) >= JUNCTION_FROM_STATION_M
                } {
                    samples.push(Sample { seg: k, t, x, y });
                }
            }
            k += 1;
        }
        // The drawn track may cut the corner of the junction cell and never enter it: then the branch
        // leaves where the track passes closest by, within the cell's own reach of its centre.
        if samples.is_empty() {
            let jx = mesh.cell_lon[junction as usize] as f64;
            let jy = mesh.cell_lat[junction as usize] as f64;
            let mut reach = 0.0;
            for q in mesh.cell_vertex_offsets[junction as usize]..mesh.cell_vertex_offsets[junction as usize + 1] {
                let v = mesh.cell_vertex_ids[q as usize] as usize;
                reach = fmg_js::max(
                    reach,
                    haversine_meters(jx, jy, mesh.vertex_lon[v] as f64, mesh.vertex_lat[v] as f64, radius),
                );
            }
            let mut near = false;
            for k in 0..n.saturating_sub(1) {
                let [x0, y0] = pt_at(k);
                let [x1, y1] = pt_at(k + 1);
                let steps = fmg_js::max(1.0, (haversine_meters(x0, y0, x1, y1, radius) / 500.0).ceil()) as usize;
                let mut left = false;
                for s2 in 0..steps {
                    let t = s2 as f64 / steps as f64;
                    let x = x0 + (x1 - x0) * t;
                    let y = y0 + (y1 - y0) * t;
                    if (k >= 1 || t > 0.0) && haversine_meters(jx, jy, x, y, radius) <= reach {
                        near = true;
                        samples.push(Sample { seg: k, t, x, y });
                    } else if near {
                        left = true;
                    }
                }
                if left {
                    break;
                }
            }
        }
        if samples.is_empty() {
            return None;
        }
        // The way the track runs on from a point on segment `seg` (away from the station), read about a km on.
        let run_on = |seg: usize, x: f64, y: f64| -> [f64; 2] {
            let mut jj = seg + 1;
            while jj < n - 1 && {
                let p = pt_at(jj);
                haversine_meters(x, y, p[0], p[1], radius) < 1000.0
            } {
                jj += 1;
            }
            let p = pt_at(jj);
            let ex = (p[0] - x) * det_cos((y * PI) / 180.0);
            let ey = p[1] - y;
            let l = (ex * ex + ey * ey).sqrt();
            if l > 0.0 {
                [ex / l, ey / l]
            } else {
                [1.0, 0.0]
            }
        };
        // The junction point: the first point of the track's run through the junction cell from which
        // the branch's way off (the edge into its next cell) lies ahead, within the station limit, so
        // the branch runs on from the junction and never doubles back to it.
        let edge = get_shared_voronoi_edge(mesh, junction as usize, off_cell as usize);
        let gx = match edge {
            Some(e) => e.midpoint[0],
            None => mesh.cell_lon[off_cell as usize] as f64,
        };
        let gy = match edge {
            Some(e) => e.midpoint[1],
            None => mesh.cell_lat[off_cell as usize] as f64,
        };
        // Candidates in order: the point the branch turns least from (a sharp turn off the track is a
        // hook, owner 2026-11-22: "an almost exact 90 degree turn where Pakanaskia meets the line"),
        // nearer the station first among points within a few degrees of it.
        let scored: Vec<(usize, f64)> = samples
            .iter()
            .enumerate()
            .map(|(k, sm)| {
                let ex = (gx - sm.x) * det_cos((sm.y * PI) / 180.0);
                let ey = gy - sm.y;
                let l = (ex * ex + ey * ey).sqrt();
                let d = run_on(sm.seg, sm.x, sm.y);
                (k, if l > 0.0 { (ex * d[0] + ey * d[1]) / l } else { -2.0 })
            })
            .collect();
        let cosines: Vec<f64> = scored.iter().map(|x| x.1).collect();
        let best_cos = fmg_js::max_n(&cosines);
        let near = |x: &(usize, f64)| -> bool { x.1 >= best_cos - 0.02 };
        let mut first: Vec<(usize, f64)> = scored.iter().copied().filter(|x| near(x)).collect();
        fmg_js::sort::v8_sort_copy(&mut first, |a, b| a.0 as f64 - b.0 as f64);
        let mut rest: Vec<(usize, f64)> = scored.iter().copied().filter(|x| !near(x)).collect();
        fmg_js::sort::v8_sort_copy(&mut rest, |a, b| {
            let d = b.1 - a.1;
            if fmg_js::truthy(d) {
                d
            } else {
                a.0 as f64 - b.0 as f64
            }
        });
        let order: Vec<(usize, f64)> = first.into_iter().chain(rest).collect();
        if choice >= order.len() {
            return None;
        }
        let at = samples[order[choice].0];
        // The shared run: the track's points from the station up to the junction point.
        let mut pts: Vec<f32> = Vec::new();
        for k in 0..=at.seg {
            let p = pt_at(k);
            pts.push(p[0] as f32);
            pts.push(p[1] as f32);
        }
        if at.t > 0.0 {
            pts.push(at.x as f32);
            pts.push(at.y as f32);
        }
        let last_idx = pts.len() / 2 - 1;
        let mut tunnels: Vec<[i64; 2]> = Vec::new();
        if let Some(spans) = trunk.tunnel_spans.as_ref() {
            let n1 = n as i64 - 1;
            for &[a, b] in spans {
                let (a, b) = (a as i64, b as i64);
                let ka = if forward { a } else { n1 - b };
                let kb = if forward { b } else { n1 - a };
                if kb <= (at.seg as i64).min(last_idx as i64) {
                    tunnels.push([ka, kb]);
                }
            }
        }
        // A branch leaves the track at a turnout of about 5° (1 in 8 to 1 in 12; research, Rail curvature and
        // station alignment), turned towards the side its way off lies on: it parts from the track at once.
        let along = run_on(at.seg, at.x, at.y);
        let ox = (gx - at.x) * det_cos((at.y * PI) / 180.0);
        let oy = gy - at.y;
        let side = if along[0] * oy - along[1] * ox >= 0.0 { 1.0 } else { -1.0 };
        let turn = (5.0 * PI) / 180.0;
        let (cs, sn) = (det_cos(turn), side * det_sin(turn));
        let dir = [along[0] * cs - along[1] * sn, along[0] * sn + along[1] * cs];
        // Where the junction point lies inside a piece of the track, the track gains it as a point of its
        // own (index in the track's stored order), so both lines share it exactly.
        let insert_at = if at.t > 0.0 {
            if forward {
                at.seg as i64 + 1
            } else {
                n as i64 - 1 - at.seg as i64
            }
        } else {
            -1
        };
        let at_pt = [pts[2 * last_idx] as f64, pts[2 * last_idx + 1] as f64];
        Some(OnTrunk { coords: pts, tunnels, at: at_pt, dir, insert_at })
    }
}
