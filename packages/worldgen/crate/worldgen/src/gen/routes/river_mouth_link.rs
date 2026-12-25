//! Continuous mouth-to-harbor estuary connectors with smooth offshore mouth seams.

use super::build_safe_sea_coordinates::build_safe_sea_coordinates_with_tangent;
use super::emit_sea_route::RoutesEmitSeaRoute;
use super::find_sea_path::{find_sea_path, OceanCellOverrides, SeaEnds};
use super::land_clearance_at::DEG_TO_RAD;
use super::river_mouth_exit::RiverMouthExit;
use super::river_mouth_seam::smooth_mouth_seam;
pub use super::river_thalweg::{append_river_span_thalweg, push_dedup_f32};
use super::sea_smooth::{pick_tangent_lead_to_target, turn_angle_deg};
use super::segment_stays_ocean::{segment_stays_ocean, ResolvedHarbor};
use crate::core::{River, Settlement, WorldState};
use crate::core::geo::haversine_meters;
use crate::gen::spline::Point2D;

/// The sea leg of a river route from a river mouth's sea point to a port's harbor sea point.
struct MouthToHarborLeg<'a> {
    state: &'a WorldState,
    mouth_exit: &'a RiverMouthExit,
    port_harbor: &'a ResolvedHarbor,
    /// Distance (meters) between the two sea points.
    d_sea: f64,
}

impl MouthToHarborLeg<'_> {
    /// When the harbor lies ahead of the river's exit direction, appends a lead-out point along
    /// that direction; otherwise appends an arc waypoint curving round to the harbor (if any).
    fn append_lead_out(&self, coords: &mut Vec<f32>) {
        let (state, mouth_exit, port_harbor) = (self.state, self.mouth_exit, self.port_harbor);
        let cos_lat = f64::cos(mouth_exit.mouth_sea_pt[1] * DEG_TO_RAD).max(0.15);
        let m_per_deg = std::f64::consts::PI * state.meta.planet_radius_meters / 180.0;
        let dx = (port_harbor.sea_pt[0] - mouth_exit.mouth_sea_pt[0]) * cos_lat;
        let dy = port_harbor.sea_pt[1] - mouth_exit.mouth_sea_pt[1];
        let dl = crate::math::len2(dx, dy).max(1e-9);
        let to_harbor = [dx / dl, dy / dl];
        let forward_dot = mouth_exit.exit_dir[0] * to_harbor[0] + mouth_exit.exit_dir[1] * to_harbor[1];

        if forward_dot > 0.15 {
            let lead_m = (self.d_sea * 0.35).clamp(120.0, 900.0);
            let p_lead: Point2D = [
                ((mouth_exit.mouth_sea_pt[0] + (mouth_exit.exit_dir[0] * lead_m) / (m_per_deg * cos_lat)) as f32 as f64),
                ((mouth_exit.mouth_sea_pt[1] + (mouth_exit.exit_dir[1] * lead_m) / m_per_deg) as f32 as f64),
            ];
            if segment_stays_ocean(state, mouth_exit.mouth_sea_pt, p_lead, mouth_exit.mouth_ocean_cell)
                && segment_stays_ocean(state, p_lead, port_harbor.sea_pt, mouth_exit.mouth_ocean_cell)
                && turn_angle_deg(mouth_exit.mouth_sea_pt, p_lead, port_harbor.sea_pt) <= 85.0
            {
                push_dedup_f32(coords, p_lead);
            }
        } else if let Some(p_arc) = self.arc_waypoint() {
            push_dedup_f32(coords, p_arc);
        }
    }

    /// An ocean-safe waypoint leaving along the river's exit direction and curving to the harbor.
    fn arc_waypoint(&self) -> Option<Point2D> {
        pick_tangent_lead_to_target(
            self.state,
            self.mouth_exit.mouth_sea_pt,
            self.mouth_exit.exit_dir,
            self.port_harbor.sea_pt,
            self.mouth_exit.mouth_ocean_cell,
        )
    }

    /// Appends the ocean lane found by `find_sea_path` from the mouth to the port, ending at the
    /// harbor's sea point. Returns false (appending nothing) when no lane is found.
    fn append_sea_path<'s>(&self, state: &'s WorldState, part: &mut RoutesEmitSeaRoute<'s>, mouth_port: &'s Settlement, coords: &mut Vec<f32>) -> bool {
        let (mouth_exit, port_harbor) = (self.mouth_exit, self.port_harbor);
        let r = state.meta.planet_radius_meters;
        let mut virtual_mouth = mouth_port.clone();
        virtual_mouth.cell_id = mouth_exit.mouth_cell as u32;
        virtual_mouth.lon = mouth_exit.mouth_sea_pt[0];
        virtual_mouth.lat = mouth_exit.mouth_sea_pt[1];
        let Some(sea_leg) = find_sea_path(
            state, SeaEnds { from_settlement: &virtual_mouth, to_settlement: mouth_port }, &part.existing_sea_edges,
            self.d_sea.max(5_000.0) * 4.5, Some(&mut part.route_scratch),
            OceanCellOverrides {
                start_oceans_override: Some(&[mouth_exit.mouth_ocean_cell]),
                goal_oceans_override: Some(&port_harbor.ocean_cells),
            },
            Some(&mut part.harbor_cache),
        ) else {
            return false;
        };
        if sea_leg.ocean_path.is_empty() {
            return false;
        }
        let sea_coords = build_safe_sea_coordinates_with_tangent(
            state, &sea_leg.ocean_path, SeaEnds { from_settlement: &virtual_mouth, to_settlement: mouth_port },
            Some(mouth_exit.mouth_sea_pt), Some(port_harbor.sea_pt), Some(&mut part.harbor_cache),
            Some(mouth_exit.exit_dir),
        );
        let mut k = 0usize;
        while k + 1 < sea_coords.len() {
            push_dedup_f32(coords, [sea_coords[k] as f64, sea_coords[k + 1] as f64]);
            k += 2;
        }
        if coords.len() >= 2 {
            let end_pt = [coords[coords.len() - 2] as f64, coords[coords.len() - 1] as f64];
            if haversine_meters(end_pt[0], end_pt[1], port_harbor.sea_pt[0], port_harbor.sea_pt[1], r) > 20.0 {
                push_dedup_f32(coords, port_harbor.sea_pt);
            }
        }
        true
    }
}

/// Where a river route leaves its river for the sea: the river, the vertex the route docks at,
/// and the river's way out of its mouth.
pub struct MouthDock<'a> {
    pub river: &'a River,
    pub dock_vi: usize,
    pub exit: &'a RiverMouthExit,
}

/// Appends a continuous, gap-free estuary-to-sea connector from a river route ending at `dock_vi`
/// (on `mouth_rv`) through `mouth_exit.river_end_idx -> mouth_exit.mouth_sea_pt -> harbor.sea_pt`.
pub fn append_mouth_to_harbor_connector<'s>(
    state: &'s WorldState,
    part: &mut RoutesEmitSeaRoute<'s>,
    dock: MouthDock<'_>,
    mouth_port: &'s Settlement,
    port_harbor: &ResolvedHarbor,
    coords: &mut Vec<f32>,
) {
    let MouthDock { river: mouth_rv, dock_vi, exit: mouth_exit } = dock;
    let r = state.meta.planet_radius_meters;
    let end_vi = mouth_exit.river_end_idx.min((mouth_rv.coordinates.len() / 2).saturating_sub(1));
    if dock_vi < end_vi {
        append_river_span_thalweg(mouth_rv, dock_vi, end_vi, r, coords);
    }
    let seam_idx = (coords.len() / 2).saturating_sub(1);
    let river_end: Point2D = [coords[seam_idx * 2] as f64, coords[seam_idx * 2 + 1] as f64];
    let d_sea = haversine_meters(
        mouth_exit.mouth_sea_pt[0],
        mouth_exit.mouth_sea_pt[1],
        port_harbor.sea_pt[0],
        port_harbor.sea_pt[1],
        r,
    );
    let leg = MouthToHarborLeg { state, mouth_exit, port_harbor, d_sea };
    // When `port_harbor.sea_pt` is already right at the river mouth (`<= 450 m`) and detouring via
    // `mouth_sea_pt` would create a sharp lateral L-hook (`> 80°`), link directly to `port_harbor.sea_pt`!
    if d_sea <= 20.0
        || (d_sea <= 450.0
            && turn_angle_deg(river_end, mouth_exit.mouth_sea_pt, port_harbor.sea_pt) > 80.0)
    {
        push_dedup_f32(coords, port_harbor.sea_pt);
    } else {
        push_dedup_f32(coords, mouth_exit.mouth_sea_pt);
        if segment_stays_ocean(state, mouth_exit.mouth_sea_pt, port_harbor.sea_pt, mouth_exit.mouth_ocean_cell) {
            leg.append_lead_out(coords);
            push_dedup_f32(coords, port_harbor.sea_pt);
        } else if let Some(p_arc) = leg.arc_waypoint() {
            // A direct ocean-safe coastal arc waypoint BEFORE falling back to coarse Voronoi `find_sea_path`.
            push_dedup_f32(coords, p_arc);
            push_dedup_f32(coords, port_harbor.sea_pt);
        } else if !leg.append_sea_path(state, part, mouth_port, coords) {
            push_dedup_f32(coords, port_harbor.sea_pt);
        }
    }
    smooth_mouth_seam(state, coords, seam_idx, mouth_exit.mouth_ocean_cell);
}
