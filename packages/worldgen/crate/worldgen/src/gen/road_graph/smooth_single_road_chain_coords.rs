//! Port of packages/generator/src/road-graph/smooth-single-road-chain-coords.ts.

use super::get_route_spatial_cache::{find_terrain_deflected_land_crossing, get_route_spatial_cache, segment_stays_dry_land};
use super::river_crossing_index::{get_river_crossing_index, RiverCrossingIndex};
use crate::core::{Settlement, WorldState};
use crate::gen::spline::Point2D;
use crate::gen::voronoi_geom::get_shared_voronoi_edge;
use std::collections::BTreeMap;

/// `ReadonlyMap<number, Settlement>` keyed by cell id.
pub type SettlementByCell<'a> = BTreeMap<usize, &'a Settlement>;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct DryWaypoint {
    pub pt: Point2D,
    pub hint: usize,
}

pub fn compute_dry_step_waypoints(state: &WorldState, u: usize, v: usize, p_u: Point2D, p_v: Point2D) -> Option<Vec<DryWaypoint>> {
    // Pure in its arguments for a fixed world: memoised while a `MemoScope` is open.
    let key = (u, v, [p_u[0].to_bits(), p_u[1].to_bits(), p_v[0].to_bits(), p_v[1].to_bits()]);
    crate::memo::memo_dry_step(key, || {
        compute_dry_step_waypoints_uncached(state, u, v, p_u, p_v).map(|w| w.iter().map(|x| (x.pt, x.hint)).collect())
    })
    .map(|w| w.into_iter().map(|(pt, hint)| DryWaypoint { pt, hint }).collect())
}

/// The two ends of a step between neighbouring cells `u` and `v`: whether each first goes by
/// its cell's center, and so where the crossing between the cells starts and ends.
struct DryStepEnds {
    u: usize,
    v: usize,
    c_u: Point2D,
    c_v: Point2D,
    use_cu: bool,
    use_cv: bool,
    start_a: Point2D,
    end_b: Point2D,
}

impl DryStepEnds {
    fn of(state: &WorldState, (u, v): (usize, usize), (p_u, p_v): (Point2D, Point2D)) -> Self {
        let mesh = &state.mesh;
        let c_u: Point2D = [((mesh.cell_lon[u] as f64) as f32 as f64), ((mesh.cell_lat[u] as f64) as f32 as f64)];
        let c_v: Point2D = [((mesh.cell_lon[v] as f64) as f32 as f64), ((mesh.cell_lat[v] as f64) as f32 as f64)];
        let use_cu = crate::math::len2(c_u[0] - p_u[0], c_u[1] - p_u[1]) > 1e-5
            && segment_stays_dry_land(state, p_u, c_u, u)
            && segment_stays_dry_land(state, c_u, p_u, u);
        let use_cv = crate::math::len2(c_v[0] - p_v[0], c_v[1] - p_v[1]) > 1e-5
            && segment_stays_dry_land(state, c_v, p_v, v)
            && segment_stays_dry_land(state, p_v, c_v, v);
        let start_a = if use_cu { c_u } else { p_u };
        let end_b = if use_cv { c_v } else { p_v };
        Self { u, v, c_u, c_v, use_cu, use_cv, start_a, end_b }
    }

    /// The step's waypoints: the cell centers gone by, with `crossing` (if any) between them.
    fn waypoints_through(&self, crossing: Option<Point2D>) -> Vec<DryWaypoint> {
        let mut out = Vec::new();
        if self.use_cu {
            out.push(DryWaypoint { pt: self.c_u, hint: self.u });
        }
        if let Some(cand) = crossing {
            out.push(DryWaypoint { pt: cand, hint: self.u });
        }
        if self.use_cv {
            out.push(DryWaypoint { pt: self.c_v, hint: self.v });
        }
        out
    }
}

fn compute_dry_step_waypoints_uncached(state: &WorldState, u: usize, v: usize, p_u: Point2D, p_v: Point2D) -> Option<Vec<DryWaypoint>> {
    if u > v {
        let mut rev = compute_dry_step_waypoints(state, v, u, p_v, p_u)?;
        rev.reverse();
        return Some(rev);
    }

    let mesh = &state.mesh;
    let edge = get_shared_voronoi_edge(mesh, u, v)?;

    let via = find_terrain_deflected_land_crossing(state, u, v, p_u, p_v);
    if let Some(via) = via {
        if segment_stays_dry_land(state, p_u, via, u)
            && segment_stays_dry_land(state, via, p_u, u)
            && segment_stays_dry_land(state, via, p_v, v)
            && segment_stays_dry_land(state, p_v, via, v)
        {
            return Some(vec![DryWaypoint { pt: via, hint: u }]);
        }
    }
    if segment_stays_dry_land(state, p_u, p_v, u) && segment_stays_dry_land(state, p_v, p_u, v) {
        return Some(Vec::new());
    }

    let ends = DryStepEnds::of(state, (u, v), (p_u, p_v));
    let (start_a, end_b) = (ends.start_a, ends.end_b);

    if segment_stays_dry_land(state, start_a, end_b, u) && segment_stays_dry_land(state, end_b, start_a, v) {
        return Some(ends.waypoints_through(None));
    }

    for alpha in [0.5, 0.45, 0.55, 0.38, 0.62, 0.3, 0.7, 0.22, 0.78, 0.14, 0.86, 0.08, 0.92] {
        let cand: Point2D = [
            ((edge.v0[0] + (edge.v1[0] - edge.v0[0]) * alpha) as f32 as f64),
            ((edge.v0[1] + (edge.v1[1] - edge.v0[1]) * alpha) as f32 as f64),
        ];
        if segment_stays_dry_land(state, start_a, cand, u)
            && segment_stays_dry_land(state, cand, start_a, u)
            && segment_stays_dry_land(state, cand, end_b, v)
            && segment_stays_dry_land(state, end_b, cand, v)
        {
            return Some(ends.waypoints_through(Some(cand)));
        }
    }
    None
}

pub fn has_dry_cell_crossing(state: &WorldState, u: usize, v: usize, settlement_by_cell: &SettlementByCell) -> bool {
    let spatial = get_route_spatial_cache(state);
    if spatial.deep_dry[u] == 1 && spatial.deep_dry[v] == 1 && !settlement_by_cell.contains_key(&u) && !settlement_by_cell.contains_key(&v) {
        return true;
    }
    let mesh = &state.mesh;
    let p_u: Point2D = match settlement_by_cell.get(&u) {
        Some(s) => [(s.lon as f32 as f64), (s.lat as f32 as f64)],
        None => [((mesh.cell_lon[u] as f64) as f32 as f64), ((mesh.cell_lat[u] as f64) as f32 as f64)],
    };
    let p_v: Point2D = match settlement_by_cell.get(&v) {
        Some(s) => [(s.lon as f32 as f64), (s.lat as f32 as f64)],
        None => [((mesh.cell_lon[v] as f64) as f32 as f64), ((mesh.cell_lat[v] as f64) as f32 as f64)],
    };
    compute_dry_step_waypoints(state, u, v, p_u, p_v).is_some()
}

/// The chain's node points joined by the dry waypoints of each step, with a cell hint for each.
fn chain_points_with_waypoints(state: &WorldState, chain_cells: &[usize], settlement_by_cell: &SettlementByCell) -> (Vec<Point2D>, Vec<usize>) {
    let mesh = &state.mesh;
    let node_pt = |c: usize| -> Point2D {
        if let Some(s) = settlement_by_cell.get(&c) {
            return [(s.lon as f32 as f64), (s.lat as f32 as f64)];
        }
        [((mesh.cell_lon[c] as f64) as f32 as f64), ((mesh.cell_lat[c] as f64) as f32 as f64)]
    };

    let mut pts: Vec<Point2D> = vec![node_pt(chain_cells[0])];
    let mut hints: Vec<usize> = vec![chain_cells[0]];

    for i in 0..chain_cells.len().saturating_sub(1) {
        let u = chain_cells[i];
        let v = chain_cells[i + 1];
        let p_u = pts[pts.len() - 1];
        let p_v = node_pt(v);
        if let Some(waypoints) = compute_dry_step_waypoints(state, u, v, p_u, p_v) {
            for wp in waypoints {
                pts.push(wp.pt);
                hints.push(wp.hint);
            }
        }
        pts.push(p_v);
        hints.push(v);
    }
    (pts, hints)
}

/// One pass of corner cutting, cutting each corner only where the cut stays on dry land and
/// clear of waterfalls.
fn cut_corners_on_dry_land(state: &WorldState, hydro: &RiverCrossingIndex, pts: &[Point2D], hints: &[usize]) -> (Vec<Point2D>, Vec<usize>) {
    let smooth_seg_ok = |p0: Point2D, p1: Point2D, hint: usize| -> bool {
        segment_stays_dry_land(state, p0, p1, hint) && !hydro.segment_near_waterfall(p0, p1, 0.0)
    };
    let mut next_pts: Vec<Point2D> = vec![pts[0]];
    let mut next_hints: Vec<usize> = vec![hints[0]];
    for i in 0..pts.len() - 1 {
        let a = pts[i];
        let b = pts[i + 1];
        let h_a = hints[i];
        let h_b = hints[i + 1];
        let q: Point2D = [((a[0] * 0.75 + b[0] * 0.25) as f32 as f64), ((a[1] * 0.75 + b[1] * 0.25) as f32 as f64)];
        let r: Point2D = [((a[0] * 0.25 + b[0] * 0.75) as f32 as f64), ((a[1] * 0.25 + b[1] * 0.75) as f32 as f64)];
        if i == 0 {
            if smooth_seg_ok(a, r, h_a) && smooth_seg_ok(r, b, h_b) {
                next_pts.push(r);
                next_hints.push(h_b);
            }
        } else if i == pts.len() - 2 {
            let prev_accepted = next_pts[next_pts.len() - 1];
            if smooth_seg_ok(prev_accepted, q, h_a) && smooth_seg_ok(q, b, h_b) {
                next_pts.push(q);
                next_pts.push(b);
            } else {
                next_pts.push(a);
                next_pts.push(b);
            }
            next_hints.push(h_a);
            next_hints.push(h_b);
        } else {
            let prev_accepted = next_pts[next_pts.len() - 1];
            if smooth_seg_ok(prev_accepted, q, h_a)
                && smooth_seg_ok(q, r, h_a)
                && smooth_seg_ok(r, b, h_b)
            {
                next_pts.push(q);
                next_pts.push(r);
                next_hints.push(h_a);
                next_hints.push(h_b);
            } else {
                next_pts.push(a);
                next_hints.push(h_a);
            }
        }
    }
    (next_pts, next_hints)
}

pub fn smooth_single_road_chain_coords(state: &WorldState, chain_cells: &[usize], settlement_by_cell: &SettlementByCell) -> Vec<Point2D> {
    let (mut pts, mut hints) = chain_points_with_waypoints(state, chain_cells, settlement_by_cell);

    let hydro = get_river_crossing_index(state);
    for _pass in 0..3 {
        if pts.len() < 3 {
            break;
        }
        (pts, hints) = cut_corners_on_dry_land(state, &hydro, &pts, &hints);
    }

    let min_count = (chain_cells.len() as i64 - 1) * 4 + 1;
    let mut sub_guard = 0;
    while (pts.len() as i64) < min_count && pts.len() >= 2 && {
        let g = sub_guard;
        sub_guard += 1;
        g < 4
    } {
        let mut exp: Vec<Point2D> = vec![pts[0]];
        for i in 0..pts.len() - 1 {
            let a = pts[i];
            let b = pts[i + 1];
            let mid: Point2D = [(((a[0] + b[0]) * 0.5) as f32 as f64), (((a[1] + b[1]) * 0.5) as f32 as f64)];
            if segment_stays_dry_land(state, a, mid, chain_cells[0]) && segment_stays_dry_land(state, mid, b, chain_cells[0]) {
                exp.push(mid);
                exp.push(b);
            } else {
                exp.push(b);
            }
        }
        if exp.len() == pts.len() {
            break;
        }
        pts = exp;
    }
    pts
}

/// Runoff-flux threshold above which a cell counts as a river for road costing.
pub fn river_threshold_for(state: &WorldState) -> f64 {
    f64::min(26.0, f64::max(11.5, 13.5 * f64::powf(state.mesh.cell_count as f64 / 4000.0, -0.1))) * 1.5
}

#[derive(Clone, Debug, PartialEq)]
pub struct MeshPathResult {
    pub path: Vec<usize>,
    pub cost: f64,
    pub raw_meters: f64,
}
