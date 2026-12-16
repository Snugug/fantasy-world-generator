//! Port of packages/generator/src/city/street-networks/connect-key-landmarks.ts.

use super::connect_point_to_main_road_network::ConnectOptions;
use super::encode_new_raw_lines::is_transit_kind;
use super::generate_street_network::StreetNetworkState;
use super::raw_street_line::StreetNetworkResult;
use crate::core::{CityLandmarkFeature, CityLandmarkPartRole, CityStreetTier, InstitutionKind, InstitutionScale};
use crate::gen::city::geom_helpers::{dist_point_to_segment_sq, point_in_poly, Pt};
use crate::gen::city::landmarks::{landmark_part_ring, LANDMARK_STREET_MARGIN_M};
use crate::gen::city::site_context::CitySiteContext;

/// `connectKeyLandmarks` on the result: the result's `streets` / `raw_lines` are the arrays the TS
/// closure shares with it, so they are lent to the state for the call.
pub fn street_network_connect_key_landmarks(net: &mut StreetNetworkResult, ctx: &CitySiteContext, landmarks: &[CityLandmarkFeature]) {
    let Some(mut s) = net.net.take() else { return };
    s.raw_lines = std::mem::take(&mut net.raw_lines);
    s.streets = std::mem::take(&mut net.streets);
    s.connect_key_landmarks(ctx, landmarks);
    net.raw_lines = std::mem::take(&mut s.raw_lines);
    net.streets = std::mem::take(&mut s.streets);
    net.net = Some(s);
}

/// Points every 2 m along a polyline (`samples`).
fn samples(pts: &[Pt]) -> Vec<Pt> {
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

/// Each landmark's outline (its non-subterranean parts' rings) and outline box.
struct Outlines {
    rings: Vec<Vec<Vec<Pt>>>,
    boxes: Vec<[f64; 4]>,
}

impl Outlines {
    /// `distToBox`: distance from a point to a landmark's outline box (a lower bound on `distToLandmark`).
    fn dist_to_box(&self, li: usize, p: Pt) -> f64 {
        let [min_x, min_y, max_x, max_y] = self.boxes[li];
        let dx = [min_x - p[0], 0.0, p[0] - max_x].iter().copied().fold(f64::NEG_INFINITY, f64::max);
        let dy = [min_y - p[1], 0.0, p[1] - max_y].iter().copied().fold(f64::NEG_INFINITY, f64::max);
        crate::math::len2(dx, dy)
    }

    /// `distToLandmark`: distance from a point to a landmark's nearest part (0 inside one).
    fn dist_to_landmark(&self, li: usize, p: Pt) -> f64 {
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
    fn within_of_landmark(&self, li: usize, p: Pt, reach: f64) -> bool {
        self.dist_to_box(li, p) < reach && self.dist_to_landmark(li, p) < reach
    }
}

impl StreetNetworkState {
    /// `mainRoadNear`.
    fn main_road_near(&self, o: &Outlines, li: usize, reach: f64) -> bool {
        for line in &self.raw_lines {
            if line.tier != CityStreetTier::Arterial && line.tier != CityStreetTier::Causeway {
                continue;
            }
            let r = reach + line.width_m / 2.0;
            let [min_x, min_y, max_x, max_y] = o.boxes[li];
            let pts = &line.pts;
            for k in 0..pts.len().saturating_sub(1) {
                let q = pts[k];
                let w = pts[k + 1];
                // A segment whose box is farther than r from the landmark's box has no sample within r.
                if f64::min(q[0], w[0]) > max_x + r
                    || f64::max(q[0], w[0]) < min_x - r
                    || f64::min(q[1], w[1]) > max_y + r
                    || f64::max(q[1], w[1]) < min_y - r
                {
                    continue;
                }
                for p in samples(&[q, w]) {
                    if o.dist_to_box(li, p) <= r && o.dist_to_landmark(li, p) <= r {
                        return true;
                    }
                }
            }
        }
        false
    }

    /// Mirrors a change to raw line `k`'s points onto the emitted bridge sharing its array (TS aliasing).
    fn sync_bridge_pts(&mut self, k: usize) {
        if let Some(&bi) = self.bridge_of_raw.get(&k) {
            self.emitted_bridges[bi].pts = self.raw_lines[k].pts.clone();
        }
    }

    /// `connectKeyLandmarks`: connects placed key institutions (transit hubs & major/monumental
    /// landmarks) to the main paved road network.
    pub(crate) fn connect_key_landmarks(&mut self, ctx: &CitySiteContext, landmarks: &[CityLandmarkFeature]) {
        let spur_width = f64::max(8.5, self.profile.arterial_width_m * 0.85);
        // Each landmark's outline (landmarks.ts parts), for keeping roads at its edge.
        let rings: Vec<Vec<Vec<Pt>>> = landmarks
            .iter()
            .map(|lm| lm.parts.iter().filter(|pt| pt.role != CityLandmarkPartRole::Subterranean).map(landmark_part_ring).collect())
            .collect();
        let boxes: Vec<[f64; 4]> = rings
            .iter()
            .map(|rs: &Vec<Vec<Pt>>| {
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
            })
            .collect();
        let o = Outlines { rings, boxes };
        // Clear of a landmark's parts: a road's half width and its footway.
        let pad = spur_width / 2.0 + LANDMARK_STREET_MARGIN_M + 0.5;
        self.flush_new_bridges();
        let start_len = self.raw_lines.len();
        for (i, lm) in landmarks.iter().enumerate() {
            // The station has its own approach from its forecourt (section 7).
            if lm.kind == InstitutionKind::RailStation {
                continue;
            }
            // Connect transit hubs, major/monumental landmarks, AND any non-park/non-garden/non-plaza
            // outer landmark sitting > 35 m from an existing street so zero buildings/institutions
            // are stranded unreachable on the outer urban fringe!
            if lm.kind == InstitutionKind::Park || lm.kind == InstitutionKind::Garden || lm.kind == InstitutionKind::Plaza {
                continue;
            }
            let is_transit = is_transit_kind(lm.kind);
            let is_major_civic = lm.scale == InstitutionScale::Monumental || lm.scale == InstitutionScale::Major;
            let near_thresh = if is_transit || is_major_civic { 20.0 } else { 34.0 };
            if self.main_road_near(&o, i, near_thresh) {
                continue;
            }
            let spur_tier = if is_transit || is_major_civic { CityStreetTier::Arterial } else { CityStreetTier::Secondary };
            let spur_w = if is_transit || is_major_civic { spur_width } else { f64::max(5.5, spur_width * 0.72) };
            let [min_x, min_y, max_x, max_y] = lm.bounds_meters;
            let rim_r = f64::max(12.0, f64::min(32.0, ((max_x - min_x) + (max_y - min_y)) * 0.22));
            let before = self.raw_lines.len();
            self.connect_point_to_main_road_network(
                ctx,
                lm.centroid,
                spur_tier,
                spur_w,
                ConnectOptions {
                    allow_station: Some(true),
                    edge_offset_m: Some(0.0),
                    skip_dist_m: Some(f64::max(12.0, rim_r * 0.85)),
                    prepend_pts: None,
                },
            );
            for k in before..self.raw_lines.len() {
                // Cut the road where it leaves its landmark's padded outline: it runs up to the edge.
                let inside = |p: Pt| -> bool { o.dist_to_landmark(i, p) < pad };
                let pts = &self.raw_lines[k].pts;
                let mut j = 0;
                while j < pts.len() && inside(pts[j]) {
                    j += 1;
                }
                if j >= pts.len() {
                    self.raw_lines[k].pts.clear();
                    self.sync_bridge_pts(k);
                    continue;
                }
                if j > 0 {
                    let a = pts[j - 1];
                    let b = pts[j];
                    let mut lo = 0.0;
                    let mut hi = 1.0;
                    for _ in 0..24 {
                        let mid = (lo + hi) / 2.0;
                        if inside([a[0] + (b[0] - a[0]) * mid, a[1] + (b[1] - a[1]) * mid]) {
                            lo = mid;
                        } else {
                            hi = mid;
                        }
                    }
                    let np: Pt = [a[0] + (b[0] - a[0]) * hi, a[1] + (b[1] - a[1]) * hi];
                    self.raw_lines[k].pts.splice(0..j, [np]);
                    self.sync_bridge_pts(k);
                }
            }
        }
        self.ensure_main_road_connectivity(ctx);
        self.flush_new_bridges();
        // No road laid here runs through a landmark or within its footway: one that would is not built.
        let crosses_landmark = |pts: &[Pt], width_m: f64| -> bool {
            let reach = width_m / 2.0 + LANDMARK_STREET_MARGIN_M + 0.25;
            samples(pts)
                .into_iter()
                .any(|p| landmarks.iter().enumerate().any(|(oi, lm)| lm.kind != InstitutionKind::Plaza && o.within_of_landmark(oi, p, reach)))
        };
        // Nor over the railway: streets cross it only where the crossing pass above draws a bridge or level crossing.
        let crosses_station = |pts: &[Pt], width_m: f64| -> bool {
            if ctx.station.is_none() {
                return false;
            }
            for m in 0..pts.len().saturating_sub(1) {
                if Self::segment_hits_station(ctx, pts[m], pts[m + 1], width_m / 2.0) {
                    return true;
                }
            }
            false
        };
        for k in start_len..self.raw_lines.len() {
            let line = &self.raw_lines[k];
            if line.tier != CityStreetTier::Bridge
                && line.pts.len() >= 2
                && (crosses_landmark(&line.pts, line.width_m) || crosses_station(&line.pts, line.width_m))
            {
                self.raw_lines[k].pts.clear();
                self.sync_bridge_pts(k);
            }
        }
        self.connect_all_bridgeheads_to_streets(ctx);
        // A bridge laid for a road that is not built goes with it.
        let touches_road = |raw_lines: &[super::raw_street_line::RawStreetLine], p: Pt, self_idx: usize| -> bool {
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
        };
        for k in start_len..self.raw_lines.len() {
            let line = &self.raw_lines[k];
            if line.tier != CityStreetTier::Bridge || line.pts.len() < 2 {
                continue;
            }
            if crosses_landmark(&line.pts, line.width_m)
                || crosses_station(&line.pts, line.width_m)
                || !touches_road(&self.raw_lines, line.pts[0], k)
                || !touches_road(&self.raw_lines, line.pts[line.pts.len() - 1], k)
            {
                self.raw_lines[k].pts.clear();
                self.sync_bridge_pts(k);
            }
        }
        self.encode_new_raw_lines();
    }
}
