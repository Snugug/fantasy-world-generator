//! Where a river meets the sea: its mouth cells, its last dry vertex and ocean exit candidates.

use super::build_safe_sea_coordinates::get_adjacent_ocean_cells;
use super::land_clearance_at::DEG_TO_RAD;
use super::river_mouth_exit::RiverMouthExit;
use super::segment_stays_ocean::{is_point_in_drawn_ocean, pick_safe_harbor_point, segment_stays_ocean};
use crate::core::{MeshGraph, WorldState};
use crate::gen::road_graph::is_ocean_cell;
use crate::gen::spline::Point2D;
use crate::gen::voronoi_geom::get_shared_voronoi_edge;

/// The cells a river leaves the land through and the last river vertex kept on land.
#[derive(Clone, Copy)]
pub(super) struct MouthSite {
    pub(super) mouth_cell: usize,
    pub(super) ocean_cell: usize,
    pub(super) river_end_idx: usize,
}

/// The land cell the river leaves from: the cell of its second-to-last vertex or, when that is
/// already ocean, of the nearest upstream vertex still on land.
pub(super) fn mouth_land_cell(state: &WorldState, coords: &[f32], hint_cell: usize) -> usize {
    let mesh = &state.mesh;
    let c = |k: usize| coords[k] as f64;
    let vc = coords.len() / 2;
    let pre_lon = c((vc - 2) * 2);
    let pre_lat = c((vc - 2) * 2 + 1);

    let mut mouth_cell = mesh.nearest_cell(pre_lon, pre_lat, hint_cell);
    if is_ocean_cell(state, mouth_cell) {
        let mut vi = vc as i64 - 3;
        while vi >= 0 {
            let v = vi as usize;
            let cid = mesh.nearest_cell(c(v * 2), c(v * 2 + 1), mouth_cell);
            if !is_ocean_cell(state, cid) {
                mouth_cell = cid;
                break;
            }
            vi -= 1;
        }
    }
    mouth_cell
}

/// The ocean cell among `oceans` whose shared edge with `land_cell` has its midpoint nearest to
/// `pt`; `fallback` when none shares an edge.
pub(super) fn closest_ocean_across_edge(mesh: &MeshGraph, land_cell: usize, oceans: &[usize], pt: Point2D, fallback: usize) -> usize {
    let mut best_oc = fallback;
    let mut best_edge_dist = f64::INFINITY;
    for &oc in oceans {
        let Some(edge) = get_shared_voronoi_edge(mesh, land_cell, oc) else { continue };
        let d = crate::math::len2(edge.midpoint[0] - pt[0], edge.midpoint[1] - pt[1]);
        if d < best_edge_dist {
            best_edge_dist = d;
            best_oc = oc;
        }
    }
    best_oc
}

/// The first vertex of the final coastal reach (within `<= 3.5 km` of the mouth) lying in drawn ocean.
fn first_drawn_ocean_vertex(state: &WorldState, coords: &[f32], ocean_cell: usize) -> Option<usize> {
    let c = |k: usize| coords[k] as f64;
    let vc = coords.len() / 2;
    let mouth_lon = c((vc - 1) * 2);
    let mouth_lat = c((vc - 1) * 2 + 1);
    let scan_start = vc.saturating_sub(24).max(1);
    let m_lat_r = std::f64::consts::PI * state.meta.planet_radius_meters / 180.0;
    let m_lon_r = m_lat_r * f64::cos(mouth_lat * DEG_TO_RAD).max(0.15);
    for vi in scan_start..vc {
        let vx = c(vi * 2);
        let vy = c(vi * 2 + 1);
        let d_mouth = crate::math::len2((vx - mouth_lon) * m_lon_r, (vy - mouth_lat) * m_lat_r);
        if d_mouth <= 3500.0 && is_point_in_drawn_ocean(state, [vx, vy], ocean_cell) {
            return Some(vi);
        }
    }
    None
}

/// Prefer forward scan across the final coastal reach so we clamp at the FIRST drawn-ocean
/// shoreline crossing (never exiting at a second dip across a dry peninsula!). Fall back to
/// standard backward scan if no earlier hit.
pub(super) fn clamp_to_first_shoreline_crossing(state: &WorldState, coords: &[f32], site: &mut MouthSite) {
    let mesh = &state.mesh;
    let c = |k: usize| coords[k] as f64;
    let Some(fo) = first_drawn_ocean_vertex(state, coords, site.ocean_cell) else { return };
    let fo_end = fo.saturating_sub(1).max(1);
    let mut cand_mc = site.mouth_cell;
    let mut cand_oc = site.ocean_cell;
    let cc = mesh.nearest_cell(c(fo_end * 2), c(fo_end * 2 + 1), site.mouth_cell);
    if !is_ocean_cell(state, cc) {
        let cadj = get_adjacent_ocean_cells(state, cc);
        if !cadj.is_empty() {
            cand_mc = cc;
            cand_oc = closest_ocean_across_edge(mesh, cand_mc, &cadj, [c(fo * 2), c(fo * 2 + 1)], cand_oc);
        }
    }
    // Only commit `fo_end` if `fo` actually has an ocean sightline out of `cand_oc`;
    // otherwise keep the main mouth exit so coastal harbors never lose connectivity.
    let fo_pt = [((c(fo * 2)) as f32 as f64), ((c(fo * 2 + 1)) as f32 as f64)];
    let oc_at_fo = mesh.nearest_cell(fo_pt[0], fo_pt[1], cand_oc);
    let oc_center = [mesh.cell_lon[oc_at_fo] as f64, mesh.cell_lat[oc_at_fo] as f64];
    if is_ocean_cell(state, oc_at_fo) && segment_stays_ocean(state, fo_pt, oc_center, oc_at_fo) {
        site.river_end_idx = fo_end;
        site.mouth_cell = cand_mc;
        site.ocean_cell = cand_oc;
    } else {
        while site.river_end_idx > 1
            && is_point_in_drawn_ocean(state, [c(site.river_end_idx * 2), c(site.river_end_idx * 2 + 1)], site.ocean_cell)
        {
            site.river_end_idx -= 1;
        }
    }
}

/// Tests candidate sea points for a river's ocean exit, given its mouth site and exit tangent.
pub(super) struct OceanExitProbe<'a> {
    pub(super) state: &'a WorldState,
    pub(super) site: MouthSite,
    /// The river's last dry vertex.
    pub(super) end_lon: f64,
    pub(super) end_lat: f64,
    pub(super) cos_lat: f64,
    /// Unit downstream exit tangent `(east, north)`.
    pub(super) exit_dir: [f64; 2],
    /// The exit tangent as degrees of longitude / latitude per degree of latitude travelled.
    pub(super) u_lon: f64,
    pub(super) u_lat: f64,
    pub(super) meters_to_deg_lat: f64,
}

impl<'a> OceanExitProbe<'a> {
    /// Measures the exit tangent at the site's last dry vertex; `None` when the river has no
    /// direction there.
    pub(super) fn at_river_end(state: &'a WorldState, coords: &[f32], site: MouthSite) -> Option<Self> {
        let c = |k: usize| coords[k] as f64;
        let vc = coords.len() / 2;
        let river_end_idx = site.river_end_idx;
        let end_lon = c(river_end_idx * 2);
        let end_lat = c(river_end_idx * 2 + 1);
        let tan_start = river_end_idx.saturating_sub(3);
        let tan_end = (river_end_idx + 1).min(vc - 1);
        let cos_lat = f64::max(0.15, f64::cos(end_lat * DEG_TO_RAD));
        let t_dx = (c(tan_end * 2) - c(tan_start * 2)) * cos_lat;
        let t_dy = c(tan_end * 2 + 1) - c(tan_start * 2 + 1);
        let t_len = crate::math::len2(t_dx, t_dy);
        if t_len < 1e-9 {
            return None;
        }
        let exit_dir = [t_dx / t_len, t_dy / t_len];
        let u_lon = exit_dir[0] / cos_lat;
        let u_lat = exit_dir[1];
        let meters_to_deg_lat = 180.0 / (std::f64::consts::PI * state.meta.planet_radius_meters);
        Some(Self { state, site, end_lon, end_lat, cos_lat, exit_dir, u_lon, u_lat, meters_to_deg_lat })
    }

    /// The exit through `cand` into ocean cell `oc_at_cand`.
    fn exit_at(&self, cand: Point2D, oc_at_cand: usize) -> RiverMouthExit {
        RiverMouthExit {
            mouth_cell: self.site.mouth_cell,
            mouth_ocean_cell: oc_at_cand,
            mouth_sea_pt: cand,
            river_end_idx: self.site.river_end_idx,
            exit_dir: self.exit_dir,
        }
    }

    /// Accepts `cand` as the exit's sea point when it lies in drawn ocean with an ocean-safe line
    /// (direct, via the harbor point, or via a seaward lead) to its ocean cell's center.
    pub(super) fn try_ocean_exit_candidate(&self, cand: Point2D) -> Option<RiverMouthExit> {
        let state = self.state;
        let mesh = &state.mesh;
        if !is_point_in_drawn_ocean(state, cand, self.site.ocean_cell) {
            return None;
        }
        let oc_at_cand = mesh.nearest_cell(cand[0], cand[1], self.site.ocean_cell);
        if !is_ocean_cell(state, oc_at_cand) {
            return None;
        }
        let oc_center: Point2D = [mesh.cell_lon[oc_at_cand] as f64, mesh.cell_lat[oc_at_cand] as f64];
        let edge = get_shared_voronoi_edge(mesh, self.site.mouth_cell, oc_at_cand);
        let h_pt = pick_safe_harbor_point(state, oc_at_cand, edge.as_ref());
        if segment_stays_ocean(state, cand, oc_center, oc_at_cand)
            || (segment_stays_ocean(state, cand, h_pt, oc_at_cand) && segment_stays_ocean(state, h_pt, oc_center, oc_at_cand))
        {
            return Some(self.exit_at(cand, oc_at_cand));
        }
        // Relaxed 2-segment ocean-safe exit: step further seaward along exit_dir to clear coves.
        for lead_m in [350.0, 750.0, 1400.0] {
            let mid: Point2D = [
                ((cand[0] + self.u_lon * lead_m * self.meters_to_deg_lat) as f32 as f64),
                ((cand[1] + self.u_lat * lead_m * self.meters_to_deg_lat) as f32 as f64),
            ];
            if segment_stays_ocean(state, cand, mid, oc_at_cand)
                && (segment_stays_ocean(state, mid, oc_center, oc_at_cand)
                    || (segment_stays_ocean(state, mid, h_pt, oc_at_cand) && segment_stays_ocean(state, h_pt, oc_center, oc_at_cand)))
            {
                return Some(self.exit_at(cand, oc_at_cand));
            }
        }
        None
    }
}
