//! Ordered anchor points of a sea lane with the ocean cell hint of each.

use super::resolve_settlement_harbor::{resolve_settlement_harbor, HarborCache};
use super::sea_lane_refine::refine_sea_lane;
use super::sea_smooth::pick_tangent_lead_to_target;
use super::segment_stays_ocean::{find_safe_ocean_crossing, pick_safe_harbor_point, segment_stays_ocean, OceanCrossing, ResolvedHarbor};
use crate::core::{Settlement, WorldState};
use crate::gen::road_graph::is_ocean_cell;
use crate::gen::spline::Point2D;
use crate::gen::voronoi_geom::get_shared_voronoi_edge;
use crate::jsb::Float32Array;

/// Ordered anchor points of a sea lane with the ocean cell hint of each.
pub(super) struct SeaLane {
    pub(super) pts: Vec<Point2D>,
    pub(super) hints: Vec<usize>,
}

impl SeaLane {
    /// Appends an anchor unless it repeats the last one.
    pub(super) fn push(&mut self, pt: Point2D, hint: usize) {
        let differs = match self.pts.last() {
            None => true,
            Some(prev) => prev[0] != pt[0] || prev[1] != pt[1],
        };
        if differs {
            self.pts.push(pt);
            self.hints.push(hint);
        }
    }
}

/// The two ends of a sea lane along `ocean_path`: the first/last ocean cells with their centers
/// and harbor points, and each settlement's sea point and shore tangent (when known).
struct SeaLaneEnds<'a> {
    state: &'a WorldState,
    ocean_path: &'a [usize],
    first_ocean: usize,
    last_ocean: usize,
    first_center: Point2D,
    last_center: Point2D,
    from_harbor_pt: Point2D,
    to_harbor_pt: Point2D,
    from_sea_pt: Option<Point2D>,
    to_sea_pt: Option<Point2D>,
    eff_from_tan: Option<[f64; 2]>,
    eff_to_tan: Option<[f64; 2]>,
}

impl SeaLaneEnds<'_> {
    /// Use outward shore-normal / river-exit tangent lead-out to skip arbitrary lateral
    /// `first_center` Voronoi detours whenever an ocean-clear direct offshore curve exists!
    /// Returns whether the departure was placed.
    fn push_tangent_departure(&self, lane: &mut SeaLane) -> bool {
        let (Some(fsp), Some(tan)) = (self.from_sea_pt, self.eff_from_tan) else { return false };
        let next_target: Option<Point2D> = if self.ocean_path.len() >= 2 {
            match find_safe_ocean_crossing(self.state, self.ocean_path[0], self.ocean_path[1]) {
                Some(OceanCrossing::Point(pt)) => Some(pt),
                _ => {
                    let v = self.ocean_path[1];
                    Some([((self.state.mesh.cell_lon[v] as f64) as f32 as f64), ((self.state.mesh.cell_lat[v] as f64) as f32 as f64)])
                }
            }
        } else {
            self.to_sea_pt
        };
        if let Some(nt) = next_target {
            if let Some(p_lead) = pick_tangent_lead_to_target(self.state, fsp, tan, nt, self.first_ocean) {
                lane.push(fsp, self.first_ocean);
                lane.push(p_lead, self.first_ocean);
                return true;
            } else if segment_stays_ocean(self.state, fsp, nt, self.first_ocean) {
                lane.push(fsp, self.first_ocean);
                return true;
            }
        }
        if let Some(p_lead) = pick_tangent_lead_to_target(self.state, fsp, tan, self.first_center, self.first_ocean) {
            lane.push(fsp, self.first_ocean);
            lane.push(p_lead, self.first_ocean);
            lane.push(self.first_center, self.first_ocean);
            return true;
        }
        false
    }

    /// Leaves by the first ocean cell's center, through the sea point and/or harbor point when
    /// those keep the way in ocean.
    fn push_center_departure(&self, lane: &mut SeaLane) {
        match self.from_sea_pt {
            Some(fsp) if segment_stays_ocean(self.state, fsp, self.first_center, self.first_ocean) => lane.push(fsp, self.first_ocean),
            Some(fsp)
                if segment_stays_ocean(self.state, fsp, self.from_harbor_pt, self.first_ocean)
                    && segment_stays_ocean(self.state, self.from_harbor_pt, self.first_center, self.first_ocean) =>
            {
                lane.push(fsp, self.first_ocean);
                lane.push(self.from_harbor_pt, self.first_ocean);
            }
            _ => {
                if (self.from_harbor_pt[0] != self.first_center[0] || self.from_harbor_pt[1] != self.first_center[1])
                    && segment_stays_ocean(self.state, self.from_harbor_pt, self.first_center, self.first_ocean)
                {
                    lane.push(self.from_harbor_pt, self.first_ocean);
                }
            }
        }
        lane.push(self.first_center, self.first_ocean);
    }

    /// Adds the ocean-safe crossing into each next cell of the path and that cell's center.
    fn push_path_crossings(&self, lane: &mut SeaLane) {
        for i in 0..self.ocean_path.len() - 1 {
            let u = self.ocean_path[i];
            let v = self.ocean_path[i + 1];
            let p_v: Point2D = [((self.state.mesh.cell_lon[v] as f64) as f32 as f64), ((self.state.mesh.cell_lat[v] as f64) as f32 as f64)];
            if let Some(OceanCrossing::Point(crossing)) = find_safe_ocean_crossing(self.state, u, v) {
                lane.push(crossing, u);
            }
            // On the final leg, allow shore-normal arrival lead-in to skip lateral `last_center`!
            let is_last_step = i + 2 == self.ocean_path.len();
            if !is_last_step {
                lane.push(p_v, v);
            }
        }
    }

    /// Arrives at the destination sea point straight from the last anchor, with a shore-normal
    /// lead-in when one is ocean-clear. Returns whether the arrival was placed.
    fn push_tangent_arrival(&self, lane: &mut SeaLane) -> bool {
        let (Some(tsp), Some(tan)) = (self.to_sea_pt, self.eff_to_tan) else { return false };
        if let Some(&prev_pt) = lane.pts.last() {
            if let Some(p_lead) = pick_tangent_lead_to_target(self.state, tsp, tan, prev_pt, self.last_ocean) {
                lane.push(p_lead, self.last_ocean);
                lane.push(tsp, self.last_ocean);
                return true;
            } else if segment_stays_ocean(self.state, prev_pt, tsp, self.last_ocean) {
                lane.push(tsp, self.last_ocean);
                return true;
            }
        }
        false
    }

    /// Arrives by the last ocean cell's center, then to the sea point (by lead-in, directly or
    /// through the harbor point, whichever keeps the way in ocean).
    fn push_center_arrival(&self, lane: &mut SeaLane) {
        if self.ocean_path.len() >= 2 {
            lane.push(self.last_center, self.last_ocean);
        }
        let mut arrived_via_center_lead = false;
        if let (Some(tsp), Some(tan)) = (self.to_sea_pt, self.eff_to_tan) {
            if let Some(p_lead) = pick_tangent_lead_to_target(self.state, tsp, tan, self.last_center, self.last_ocean) {
                lane.push(p_lead, self.last_ocean);
                lane.push(tsp, self.last_ocean);
                arrived_via_center_lead = true;
            }
        }
        if !arrived_via_center_lead {
            match self.to_sea_pt {
                Some(tsp) if segment_stays_ocean(self.state, self.last_center, tsp, self.last_ocean) => lane.push(tsp, self.last_ocean),
                Some(tsp)
                    if segment_stays_ocean(self.state, self.last_center, self.to_harbor_pt, self.last_ocean)
                        && segment_stays_ocean(self.state, self.to_harbor_pt, tsp, self.last_ocean) =>
                {
                    lane.push(self.to_harbor_pt, self.last_ocean);
                    lane.push(tsp, self.last_ocean);
                }
                _ => {
                    if (self.to_harbor_pt[0] != self.last_center[0] || self.to_harbor_pt[1] != self.last_center[1])
                        && segment_stays_ocean(self.state, self.last_center, self.to_harbor_pt, self.last_ocean)
                    {
                        lane.push(self.to_harbor_pt, self.last_ocean);
                    }
                }
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub fn build_safe_sea_coordinates_with_tangent(
    state: &WorldState,
    ocean_path: &[usize],
    from_settlement: &Settlement,
    to_settlement: &Settlement,
    from_sea_pt_override: Option<Point2D>,
    to_sea_pt_override: Option<Point2D>,
    mut harbor_cache: Option<&mut HarborCache>,
    from_tangent: Option<[f64; 2]>,
) -> Float32Array {
    let from_harbor = resolve_settlement_harbor(state, from_settlement, harbor_cache.as_deref_mut());
    let to_harbor = resolve_settlement_harbor(state, to_settlement, harbor_cache.as_deref_mut());
    let from = SeaLaneEnd {
        settlement: from_settlement,
        sea_pt: from_sea_pt_override.or_else(|| from_harbor.as_ref().map(|h| h.sea_pt)),
        tangent: from_tangent.or_else(|| from_harbor.as_ref().map(|h| h.outward_normal)),
    };
    let to = SeaLaneEnd {
        settlement: to_settlement,
        sea_pt: to_sea_pt_override.or_else(|| to_harbor.as_ref().map(|h| h.sea_pt)),
        tangent: to_harbor.as_ref().map(|h| h.outward_normal),
    };
    sea_lane_coordinates(state, ocean_path, &from, &to)
}

/// One end of a sea lane: the settlement, its sea point and the direction the lane leaves or
/// reaches it by (when known).
pub(super) struct SeaLaneEnd<'a> {
    pub(super) settlement: &'a Settlement,
    pub(super) sea_pt: Option<Point2D>,
    pub(super) tangent: Option<[f64; 2]>,
}

impl<'a> SeaLaneEnd<'a> {
    /// The end at `settlement`, by its resolved harbor (if it has one).
    pub(super) fn at_harbor(settlement: &'a Settlement, harbor: Option<&ResolvedHarbor>) -> Self {
        Self { settlement, sea_pt: harbor.map(|h| h.sea_pt), tangent: harbor.map(|h| h.outward_normal) }
    }
}

/// The refined coordinates (lon, lat pairs) of the sea lane along `ocean_path` between two ends.
/// Reads only the world, so lanes may be drawn on any thread in any order.
pub(super) fn sea_lane_coordinates(state: &WorldState, ocean_path: &[usize], from: &SeaLaneEnd, to: &SeaLaneEnd) -> Float32Array {
    let mesh = &state.mesh;
    let first_ocean = ocean_path[0];
    let last_ocean = ocean_path[ocean_path.len() - 1];

    let start_edge = get_shared_voronoi_edge(mesh, from.settlement.cell_id as usize, first_ocean);
    let end_edge = get_shared_voronoi_edge(mesh, last_ocean, to.settlement.cell_id as usize);

    let first_center: Point2D = [((mesh.cell_lon[first_ocean] as f64) as f32 as f64), ((mesh.cell_lat[first_ocean] as f64) as f32 as f64)];
    let last_center: Point2D = [((mesh.cell_lon[last_ocean] as f64) as f32 as f64), ((mesh.cell_lat[last_ocean] as f64) as f32 as f64)];

    let ends = SeaLaneEnds {
        state,
        ocean_path,
        first_ocean,
        last_ocean,
        first_center,
        last_center,
        from_harbor_pt: pick_safe_harbor_point(state, first_ocean, start_edge.as_ref()),
        to_harbor_pt: pick_safe_harbor_point(state, last_ocean, end_edge.as_ref()),
        from_sea_pt: from.sea_pt,
        to_sea_pt: to.sea_pt,
        eff_from_tan: from.tangent,
        eff_to_tan: to.tangent,
    };
    let mut lane = SeaLane { pts: Vec::new(), hints: Vec::new() };
    if !ends.push_tangent_departure(&mut lane) {
        ends.push_center_departure(&mut lane);
    }
    ends.push_path_crossings(&mut lane);
    if !ends.push_tangent_arrival(&mut lane) {
        ends.push_center_arrival(&mut lane);
    }
    refine_sea_lane(state, &mut lane, ocean_path.len());
    let ocean_pts = lane.pts;

    let mut full: Vec<f32> = Vec::with_capacity(ocean_pts.len() * 2);
    for pt in &ocean_pts {
        full.push(pt[0] as f32);
        full.push(pt[1] as f32);
    }
    Float32Array::from(full)
}

pub fn get_adjacent_ocean_cells(state: &WorldState, land_cell: usize) -> Vec<usize> {
    let mesh = &state.mesh;
    let mut out = Vec::new();
    let s = mesh.cell_neighbor_offsets[land_cell] as usize;
    let e = mesh.cell_neighbor_offsets[land_cell + 1] as usize;
    for i in s..e {
        let nb = mesh.cell_neighbor_ids[i] as usize;
        if is_ocean_cell(state, nb) && get_shared_voronoi_edge(mesh, land_cell, nb).is_some() {
            out.push(nb);
        }
    }
    out
}

