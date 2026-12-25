//! The search behind `snap_to_flowing_river_bank`: walks river and channel polylines near a point
//! and keeps the nearest vertex whose bank can take a mill or tannery compound.

use super::route_clearance::RouteClearanceIndex;
use super::snap_waterfront::{WaterfrontFootprint, 
    probe_exact_river_bank, waterfront_footprint_is_dry_with, waterward_orientation, WaterfrontSnap,
};
use crate::core::{compute_river_width_meters, WorldState};
use crate::gen::polities::rendered_dry_land::near_any_waterfall;
use crate::gen::polities::rendered_dry_land_index::RenderedDryLandIndex;
use crate::gen::road_graph::river_crossing_index::RiverCrossingIndex;

/// One river or channel centerline with its per-vertex discharge, width and mouth blend.
struct ReachPolyline<'p> {
    coords: &'p [f32],
    discharges: &'p [f32],
    widths: Option<&'p [f32]>,
    mouth_blends: Option<&'p [f32]>,
    is_main: bool,
}

/// A centerline vertex that passed the reach filters: its position, its offset and distance from
/// the point being snapped (meters) and the river's width there.
struct ReachVertex {
    rx: f64,
    ry: f64,
    dx: f64,
    dy: f64,
    d: f64,
    w_m: f64,
}

/// Vertices per stretch of a polyline in `ReachBoxes`.
const STRETCH_VERTICES: usize = 16;

/// The bounding box of one stretch of a centerline (unbounded when a vertex is not a number).
#[derive(Clone, Copy)]
pub(super) struct StretchBox {
    min_lon: f32,
    max_lon: f32,
    min_lat: f32,
    max_lat: f32,
}

impl StretchBox {
    fn of(coords: &[f32]) -> Self {
        let mut b = Self { min_lon: f32::INFINITY, max_lon: f32::NEG_INFINITY, min_lat: f32::INFINITY, max_lat: f32::NEG_INFINITY };
        for xy in coords.as_chunks::<2>().0 {
            if xy[0].is_nan() || xy[1].is_nan() {
                return Self { min_lon: f32::NEG_INFINITY, max_lon: f32::INFINITY, min_lat: f32::NEG_INFINITY, max_lat: f32::INFINITY };
            }
            b.min_lon = b.min_lon.min(xy[0]);
            b.max_lon = b.max_lon.max(xy[0]);
            b.min_lat = b.min_lat.min(xy[1]);
            b.max_lat = b.max_lat.max(xy[1]);
        }
        b
    }
}

/// Stretch boxes of every river centerline and channel of a world, in the order
/// `snap_to_flowing_river_bank` scans them (each river, then its channels).
pub(crate) struct ReachBoxes {
    polylines: Vec<Vec<StretchBox>>,
}

impl ReachBoxes {
    pub(super) fn of(state: &WorldState) -> Self {
        let boxes_of = |coords: &[f32]| coords.chunks(STRETCH_VERTICES * 2).map(StretchBox::of).collect::<Vec<_>>();
        let mut polylines = Vec::new();
        for rv in &state.rivers {
            polylines.push(boxes_of(&rv.coordinates));
            for ch in rv.channels.iter().flatten() {
                polylines.push(boxes_of(&ch.coordinates));
            }
        }
        Self { polylines }
    }

    /// The stretch boxes of the `k`-th polyline in scan order.
    pub(super) fn polyline(&self, k: usize) -> &[StretchBox] {
        &self.polylines[k]
    }
}

/// The point being snapped, the limits its kind of site sets, and the best bank found so far.
pub(super) struct RiverBankSnapper<'a> {
    pub(super) state: &'a WorldState,
    pub(super) routes: &'a RouteClearanceIndex,
    pub(super) river_idx: &'a RiverCrossingIndex,
    pub(super) dry_idx: &'a RenderedDryLandIndex,
    pub(super) lon: f64,
    pub(super) lat: f64,
    pub(super) max_dist_m: f64,
    pub(super) is_watermill: bool,
    pub(super) map_width_km: f64,
    pub(super) m_lat: f64,
    pub(super) m_lon: f64,
    pub(super) clear_m: f64,
    pub(super) setback_m: f64,
    pub(super) max_w_m: f64,
    pub(super) min_q: f64,
    pub(super) footprint_probes: &'static [[f64; 2]],
    pub(super) best: Option<(f64, WaterfrontSnap)>,
}

impl RiverBankSnapper<'_> {
    /// Scans every river centerline, then that river's channels.
    pub(super) fn scan_rivers(&mut self) {
        let reach_boxes = self.routes.reach_boxes(self.state);
        let mut polyline = 0;
        for rv in &self.state.rivers {
            let main = ReachPolyline {
                coords: &rv.coordinates,
                discharges: &rv.discharge_at_vertex,
                widths: rv.width_meters_at_vertex.as_deref().map(|v| &**v),
                mouth_blends: rv.mouth_blend_at_vertex.as_deref().map(|v| &**v),
                is_main: true,
            };
            self.scan_polyline(&main, reach_boxes.polyline(polyline));
            polyline += 1;
            for ch in rv.channels.iter().flatten() {
                let channel = ReachPolyline {
                    coords: &ch.coordinates,
                    discharges: &ch.discharge_at_vertex,
                    widths: Some(&ch.width_meters_at_vertex),
                    mouth_blends: ch.mouth_blend_at_vertex.as_deref().map(|v| &**v),
                    is_main: false,
                };
                self.scan_polyline(&channel, reach_boxes.polyline(polyline));
                polyline += 1;
            }
        }
    }

    /// Tries every interior vertex of the polyline (skipping the headwater stretch of a main stem).
    /// `boxes` are the polyline's stretch boxes from `ReachBoxes`: a stretch wholly out of reach
    /// is passed over without visiting its vertices.
    fn scan_polyline(&mut self, line: &ReachPolyline, boxes: &[StretchBox]) {
        let vc = line.coords.len() >> 1;
        if vc < 6 {
            return;
        }
        let start_vi = if line.is_main { (vc / 14).clamp(4, 14).min(vc.saturating_sub(2)) } else { 1 };
        let end_vi = vc.saturating_sub(1);
        for (stretch, stretch_box) in boxes.iter().enumerate().skip(start_vi / STRETCH_VERTICES) {
            let first = (stretch * STRETCH_VERTICES).max(start_vi);
            let last = ((stretch + 1) * STRETCH_VERTICES).min(end_vi);
            if self.stretch_out_of_reach(stretch_box) {
                continue;
            }
            for vi in first..last {
                if let Some(v) = self.usable_reach_vertex(line, vi) {
                    self.snap_beside_vertex(line, vi, &v);
                }
            }
        }
    }

    /// True when every vertex inside `stretch_box` fails the distance test of
    /// `usable_reach_vertex`: the box lies at least the current reach away along one axis.
    fn stretch_out_of_reach(&self, stretch_box: &StretchBox) -> bool {
        let lim = self.best.map_or(self.max_dist_m, |(bd, _)| bd.min(self.max_dist_m));
        let south = (stretch_box.min_lat as f64 - self.lat) * self.m_lat;
        let north = (stretch_box.max_lat as f64 - self.lat) * self.m_lat;
        let west = (stretch_box.min_lon as f64 - self.lon) * self.m_lon;
        let east = (stretch_box.max_lon as f64 - self.lon) * self.m_lon;
        south >= lim || north <= -lim || west >= lim || east <= -lim
    }

    /// The vertex, if it is nearer than the best so far and the river there flows strongly enough,
    /// is neither too narrow nor too wide, is not an estuary (watermills) and has no waterfall near.
    fn usable_reach_vertex(&self, line: &ReachPolyline, vi: usize) -> Option<ReachVertex> {
        let (max_dist_m, best) = (self.max_dist_m, self.best);
        let rx = line.coords[vi * 2] as f64;
        let ry = line.coords[vi * 2 + 1] as f64;
        let dy = (ry - self.lat) * self.m_lat;
        let lim = best.map_or(max_dist_m, |(bd, _)| bd.min(max_dist_m));
        if dy.abs() >= lim {
            return None;
        }
        let dx = (rx - self.lon) * self.m_lon;
        if dx.abs() >= lim {
            return None;
        }
        let d = crate::math::len2(dx, dy);
        if d > max_dist_m || best.is_some_and(|(bd, _)| d >= bd) {
            return None;
        }
        let q = line.discharges.get(vi).copied().unwrap_or(0.0) as f64;
        if q < self.min_q {
            return None;
        }
        let w_m = line
            .widths
            .and_then(|w| w.get(vi).copied())
            .map_or_else(|| compute_river_width_meters(q, self.map_width_km), |v| v as f64);
        if w_m < 8.0 || w_m > self.max_w_m {
            return None;
        }
        let mb = line.mouth_blends.and_then(|m| m.get(vi).copied()).map_or(0.0, |v| v as f64);
        if self.is_watermill && mb >= 0.25 {
            return None;
        }
        if near_any_waterfall(self.state, rx, ry, 260.0, self.m_lat) {
            return None;
        }
        Some(ReachVertex { rx, ry, dx, dy, d, w_m })
    }

    /// Tries the bank on the point's side of the river, then the opposite bank, and records the
    /// first that takes the compound if it beats the best so far.
    fn snap_beside_vertex(&mut self, line: &ReachPolyline, vi: usize, v: &ReachVertex) {
        let coords = line.coords;
        let px_p = coords[(vi - 1) * 2] as f64;
        let py_p = coords[(vi - 1) * 2 + 1] as f64;
        let nx_p = coords[(vi + 1) * 2] as f64;
        let ny_p = coords[(vi + 1) * 2 + 1] as f64;
        let tx = (nx_p - px_p) * self.m_lon;
        let ty = (ny_p - py_p) * self.m_lat;
        let tl = crate::math::len2(tx, ty).max(1e-6);
        let ux = tx / tl;
        let uy = ty / tl;
        let pref_side = if -uy * (-v.dx) + ux * (-v.dy) >= 0.0 { 1.0 } else { -1.0 };

        for side in [pref_side, -pref_side] {
            // Outward normal from river toward chosen bank = (-uy * side, ux * side).
            let bank_nx = -uy * side;
            let bank_ny = ux * side;
            let Some((bx, by, orient)) = self.site_on_bank(v, bank_nx, bank_ny) else {
                continue;
            };
            // Slight tie-break penalty when choosing opposite bank.
            let score_d = v.d + if side == pref_side { 0.0 } else { 90.0 };
            if self.best.is_none_or(|(bd, _)| score_d < bd) {
                self.best = Some((
                    score_d,
                    WaterfrontSnap { lon: bx, lat: by, orientation_rad: orient, on_coast: false, on_river: true },
                ));
            }
            break;
        }
    }

    /// The site centre and orientation on the bank along outward normal `(bank_nx, bank_ny)`, if
    /// the bank is found, road-clear, faces this river squarely and keeps the compound dry.
    fn site_on_bank(&self, v: &ReachVertex, bank_nx: f64, bank_ny: f64) -> Option<(f64, f64, f64)> {
        let (m_lon, m_lat, is_watermill) = (self.m_lon, self.m_lat, self.is_watermill);
        let (bx, by) = probe_exact_river_bank(
            self.dry_idx,
            self.river_idx,
            v.rx,
            v.ry,
            bank_nx,
            bank_ny,
            v.w_m * 0.5,
            self.setback_m,
            m_lon,
            m_lat,
        )?;
        // Waterward vector points FROM bank BACK toward the river: (-bank_nx, -bank_ny).
        let orient = waterward_orientation(-bank_nx, -bank_ny);
        if !self.routes.is_clear_of_routes(bx, by, self.clear_m) {
            return None;
        }
        // Guarantee the snapped site unambiguously faces its nearest flowing river (no
        // squeezed two-channel ambiguity) and keep watermills out of wide-trunk aprons.
        let nh = self.river_idx.query_river_water(bx, by, 240.0, if is_watermill { 6.0 } else { 4.0 })?;
        if is_watermill && nh.width_m > 105.0 {
            return None;
        }
        let to_x = (nh.axis_pt[0] - bx) * m_lon;
        let to_y = (nh.axis_pt[1] - by) * m_lat;
        let to_l = crate::math::len2(to_x, to_y).max(1e-6);
        let align_dot = (to_x / to_l) * (-bank_nx) + (to_y / to_l) * (-bank_ny);
        if align_dot < 0.72 {
            return None;
        }
        let footprint =
            WaterfrontFootprint { lon: bx, lat: by, orientation_rad: orient, probes_local: self.footprint_probes, m_lon, m_lat };
        if !waterfront_footprint_is_dry_with(self.dry_idx, self.river_idx, &footprint) {
            return None;
        }
        Some((bx, by, orient))
    }
}
