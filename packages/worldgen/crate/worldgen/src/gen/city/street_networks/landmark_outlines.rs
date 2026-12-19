//! Each landmark's outline for `connectKeyLandmarks` (part of connect-key-landmarks.ts): how far a point or a
//! road lies from a landmark, and whether a road runs through one or over the railway.

use super::generate_street_network::StreetNetworkState;
use super::raw_street_line::RawStreetLine;
use crate::core::{CityLandmarkFeature, CityLandmarkPartRole, CityStreetTier, InstitutionKind};
use crate::gen::city::geom_helpers::{dist_point_to_segment_sq, point_in_poly, Pt};
use crate::gen::city::landmarks::{landmark_part_ring, LANDMARK_STREET_MARGIN_M};
use crate::gen::city::site_context::CitySiteContext;

/// Points every 2 m along a polyline (`samples`).
pub(super) fn samples(pts: &[Pt]) -> Vec<Pt> {
    let mut out: Vec<Pt> = Vec::new();
    for k in 0..pts.len().saturating_sub(1) {
        let q = pts[k];
        let r = pts[k + 1];
        let n = f64::max(1.0, (crate::math::len2(r[0] - q[0], r[1] - q[1]) / 2.0).ceil());
        let mut m = 0.0;
        while m < n {
            out.push([q[0] + ((r[0] - q[0]) * m) / n, q[1] + ((r[1] - q[1]) * m) / n]);
            m += 1.0;
        }
    }
    if let Some(&last) = pts.last() {
        out.push(last);
    }
    out
}

/// The box about a landmark's rings: [min x, min y, max x, max y].
fn outline_box(rs: &Vec<Vec<Pt>>) -> [f64; 4] {
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for ring in rs {
        for &[x, y] in ring {
            if x < min_x {
                min_x = x;
            }
            if y < min_y {
                min_y = y;
            }
            if x > max_x {
                max_x = x;
            }
            if y > max_y {
                max_y = y;
            }
        }
    }
    [min_x, min_y, max_x, max_y]
}

/// Each landmark's outline (its non-subterranean parts' rings) and outline box.
pub(super) struct Outlines {
    pub rings: Vec<Vec<Vec<Pt>>>,
    pub boxes: Vec<[f64; 4]>,
}

impl Outlines {
    /// Each landmark's outline (landmarks.ts parts), for keeping roads at its edge.
    pub(super) fn of(landmarks: &[CityLandmarkFeature]) -> Self {
        let rings: Vec<Vec<Vec<Pt>>> = landmarks
            .iter()
            .map(|lm| lm.parts.iter().filter(|pt| pt.role != CityLandmarkPartRole::Subterranean).map(landmark_part_ring).collect())
            .collect();
        let boxes: Vec<[f64; 4]> = rings.iter().map(outline_box).collect();
        Outlines { rings, boxes }
    }

    /// `distToBox`: distance from a point to a landmark's outline box (a lower bound on `distToLandmark`).
    pub(super) fn dist_to_box(&self, li: usize, p: Pt) -> f64 {
        let [min_x, min_y, max_x, max_y] = self.boxes[li];
        let dx = [min_x - p[0], 0.0, p[0] - max_x].iter().copied().fold(f64::NEG_INFINITY, f64::max);
        let dy = [min_y - p[1], 0.0, p[1] - max_y].iter().copied().fold(f64::NEG_INFINITY, f64::max);
        crate::math::len2(dx, dy)
    }

    /// `distToLandmark`: distance from a point to a landmark's nearest part (0 inside one).
    pub(super) fn dist_to_landmark(&self, li: usize, p: Pt) -> f64 {
        let mut best = f64::INFINITY;
        for ring in &self.rings[li] {
            if ring.len() >= 3 && point_in_poly(p[0], p[1], ring) {
                return 0.0;
            }
            for k in 0..ring.len() {
                let q = ring[k];
                let r = ring[(k + 1) % ring.len()];
                best = f64::min(best, dist_point_to_segment_sq(p[0], p[1], q[0], q[1], r[0], r[1]).sqrt());
            }
        }
        best
    }

    /// `withinOfLandmark`.
    pub(super) fn within_of_landmark(&self, li: usize, p: Pt, reach: f64) -> bool {
        self.dist_to_box(li, p) < reach && self.dist_to_landmark(li, p) < reach
    }
}

/// No road laid here runs through a landmark or within its footway: whether this one would.
pub(super) fn crosses_landmark(o: &Outlines, landmarks: &[CityLandmarkFeature], pts: &[Pt], width_m: f64) -> bool {
    let reach = width_m / 2.0 + LANDMARK_STREET_MARGIN_M + 0.25;
    samples(pts)
        .into_iter()
        .any(|p| landmarks.iter().enumerate().any(|(oi, lm)| lm.kind != InstitutionKind::Plaza && o.within_of_landmark(oi, p, reach)))
}

/// Nor over the railway: streets cross it only where the crossing pass draws a bridge or level crossing.
pub(super) fn crosses_station(ctx: &CitySiteContext, pts: &[Pt], width_m: f64) -> bool {
    if ctx.station.is_none() {
        return false;
    }
    for m in 0..pts.len().saturating_sub(1) {
        if StreetNetworkState::segment_hits_station(ctx, pts[m], pts[m + 1], width_m / 2.0) {
            return true;
        }
    }
    false
}

/// Whether a point touches (within 3 m) a road other than line `self_idx` that is not a bridge.
pub(super) fn touches_road(raw_lines: &[RawStreetLine], p: Pt, self_idx: usize) -> bool {
    raw_lines.iter().enumerate().any(|(oi, other)| {
        if oi == self_idx || other.pts.len() < 2 || other.tier == CityStreetTier::Bridge {
            return false;
        }
        for m in 0..other.pts.len() - 1 {
            let q = other.pts[m];
            let r = other.pts[m + 1];
            if dist_point_to_segment_sq(p[0], p[1], q[0], q[1], r[0], r[1]) < 9.0 {
                return true;
            }
        }
        false
    })
}
