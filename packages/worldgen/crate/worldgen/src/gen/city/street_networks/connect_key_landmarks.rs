//! Port of packages/generator/src/city/street-networks/connect-key-landmarks.ts.

use super::connect_point_to_main_road_network::ConnectOptions;
use super::encode_new_raw_lines::is_transit_kind;
use super::generate_street_network::StreetNetworkState;
use super::landmark_outlines::{crosses_landmark, crosses_station, samples, touches_road, Outlines};
use super::raw_street_line::StreetNetworkResult;
use crate::core::{CityLandmarkFeature, CityStreetTier, InstitutionKind, InstitutionScale};
use crate::gen::city::geom_helpers::Pt;
use crate::gen::city::landmarks::LANDMARK_STREET_MARGIN_M;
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

    /// Cuts spur `k` where it leaves landmark `i`'s padded outline: it runs up to the edge.
    fn cut_spur_at_outline(&mut self, o: &Outlines, i: usize, k: usize, pad: f64) {
        let inside = |p: Pt| -> bool { o.dist_to_landmark(i, p) < pad };
        let pts = &self.raw_lines[k].pts;
        let mut j = 0;
        while j < pts.len() && inside(pts[j]) {
            j += 1;
        }
        if j >= pts.len() {
            self.raw_lines[k].pts.clear();
            self.sync_bridge_pts(k);
            return;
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

    /// Connects one landmark to the main road network by a spur, unless a main road already passes it.
    fn connect_landmark(&mut self, ctx: &CitySiteContext, o: &Outlines, i: usize, lm: &CityLandmarkFeature, spur_width: f64, pad: f64) {
        // The station has its own approach from its forecourt (section 7).
        if lm.kind == InstitutionKind::RailStation {
            return;
        }
        // Connect transit hubs, major/monumental landmarks, AND any non-park/non-garden/non-plaza
        // outer landmark sitting > 35 m from an existing street so zero buildings/institutions
        // are stranded unreachable on the outer urban fringe!
        if lm.kind == InstitutionKind::Park || lm.kind == InstitutionKind::Garden || lm.kind == InstitutionKind::Plaza {
            return;
        }
        let is_transit = is_transit_kind(lm.kind);
        let is_major_civic = lm.scale == InstitutionScale::Monumental || lm.scale == InstitutionScale::Major;
        let near_thresh = if is_transit || is_major_civic { 20.0 } else { 34.0 };
        if self.main_road_near(o, i, near_thresh) {
            return;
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
            self.cut_spur_at_outline(o, i, k, pad);
        }
    }

    /// No road laid here (from raw line `start_len` on) runs through a landmark, within its footway or over the
    /// railway: one that would is not built.
    fn drop_roads_through_landmarks(&mut self, ctx: &CitySiteContext, o: &Outlines, landmarks: &[CityLandmarkFeature], start_len: usize) {
        for k in start_len..self.raw_lines.len() {
            let line = &self.raw_lines[k];
            if line.tier != CityStreetTier::Bridge
                && line.pts.len() >= 2
                && (crosses_landmark(o, landmarks, &line.pts, line.width_m) || crosses_station(ctx, &line.pts, line.width_m))
            {
                self.raw_lines[k].pts.clear();
                self.sync_bridge_pts(k);
            }
        }
    }

    /// A bridge laid for a road that is not built goes with it.
    fn drop_bridges_without_roads(&mut self, ctx: &CitySiteContext, o: &Outlines, landmarks: &[CityLandmarkFeature], start_len: usize) {
        for k in start_len..self.raw_lines.len() {
            let line = &self.raw_lines[k];
            if line.tier != CityStreetTier::Bridge || line.pts.len() < 2 {
                continue;
            }
            if crosses_landmark(o, landmarks, &line.pts, line.width_m)
                || crosses_station(ctx, &line.pts, line.width_m)
                || !touches_road(&self.raw_lines, line.pts[0], k)
                || !touches_road(&self.raw_lines, line.pts[line.pts.len() - 1], k)
            {
                self.raw_lines[k].pts.clear();
                self.sync_bridge_pts(k);
            }
        }
    }

    /// `connectKeyLandmarks`: connects placed key institutions (transit hubs & major/monumental
    /// landmarks) to the main paved road network.
    pub(crate) fn connect_key_landmarks(&mut self, ctx: &CitySiteContext, landmarks: &[CityLandmarkFeature]) {
        let spur_width = f64::max(8.5, self.profile.arterial_width_m * 0.85);
        // Each landmark's outline (landmarks.ts parts), for keeping roads at its edge.
        let o = Outlines::of(landmarks);
        // Clear of a landmark's parts: a road's half width and its footway.
        let pad = spur_width / 2.0 + LANDMARK_STREET_MARGIN_M + 0.5;
        self.flush_new_bridges();
        let start_len = self.raw_lines.len();
        for (i, lm) in landmarks.iter().enumerate() {
            self.connect_landmark(ctx, &o, i, lm, spur_width, pad);
        }
        self.ensure_main_road_connectivity(ctx);
        self.flush_new_bridges();
        self.drop_roads_through_landmarks(ctx, &o, landmarks, start_len);
        self.connect_all_bridgeheads_to_streets(ctx);
        self.drop_bridges_without_roads(ctx, &o, landmarks, start_len);
        self.encode_new_raw_lines();
    }
}
