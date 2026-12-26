//! Connect point to main road network types (`ConnectOptions`) for street networks.

use super::street_line_emitter::LineLimits;
use super::generate_street_network::StreetNetworkState;
use crate::core::CityStreetTier;
use crate::gen::city::geom_helpers::Pt;
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::station_layout::{on_station_footprint, segment_near_station};

/// `connectPointToMainRoadNetwork`'s `options`.
#[derive(Clone, Debug, Default)]
pub(crate) struct ConnectOptions {
    pub allow_station: Option<bool>,
    pub edge_offset_m: Option<f64>,
    pub skip_dist_m: Option<f64>,
    pub prepend_pts: Option<Vec<Pt>>,
}

struct BestJoin {
    pt: Pt,
    dist: f64,
    score: f64,
    crosses_ocean: bool,
}

struct BestExt {
    ep: Pt,
    dir: Pt,
    score: f64,
}

/// What one `connectPointToMainRoadNetwork` call lays: the point, the street and how its path is emitted.
struct Connection<'o> {
    hub_pt: Pt,
    tier: CityStreetTier,
    w: f64,
    allow_station: bool,
    edge_offset_m: f64,
    prepend_pts: &'o Option<Vec<Pt>>,
}

impl StreetNetworkState {
    /// `emitPath`.
    fn emit_path(&mut self, ctx: &CitySiteContext, tier: CityStreetTier, w: f64, allow_station: bool, prepend: &Option<Vec<Pt>>, path_pts: Vec<Pt>) -> bool {
        let full_pts = match prepend {
            Some(pp) => {
                let mut v = pp.clone();
                v.extend_from_slice(&path_pts);
                v
            }
            None => path_pts,
        };
        if full_pts.len() < 2 {
            return false;
        }
        let before = self.raw_lines.len();
        self.add_line(ctx, tier, full_pts, w, LineLimits { check_dry: true, clip_to_city: false, allow_station });
        self.raw_lines.len() > before
    }

    /// The primary component's arterials and causeways (raw-line indexes).
    fn main_arterial_targets(&mut self) -> Vec<usize> {
        let comps = self.compute_main_road_components();
        comps
            .primary_component
            .iter()
            .copied()
            .filter(|&idx| {
                let t = self.raw_lines[idx].tier;
                t == CityStreetTier::Arterial || t == CityStreetTier::Causeway
            })
            .collect()
    }

    /// Scores a T-junction from the point onto segment a–b: keeps the nearest distance seen and the best join.
    fn consider_join(ctx: &CitySiteContext, hub_pt: Pt, a: Pt, b: Pt, raw_min_dist: &mut f64, best_join: &mut Option<BestJoin>) {
        let sdx = b[0] - a[0];
        let sdy = b[1] - a[1];
        let l2 = sdx * sdx + sdy * sdy;
        if l2 < 1e-4 {
            return;
        }
        let u = crate::math::clamp_nan_hi(((hub_pt[0] - a[0]) * sdx + (hub_pt[1] - a[1]) * sdy) / l2, 0.0, 1.0);
        let jx = a[0] + u * sdx;
        let jy = a[1] + u * sdy;
        let d = crate::math::len2(jx - hub_pt[0], jy - hub_pt[1]);
        if d < *raw_min_dist {
            *raw_min_dist = d;
        }
        if d < 1.5 {
            return;
        }
        // Branch-and-bound: all penalties are non-negative, so skip water checks if d already loses
        if let Some(bj) = best_join.as_ref() {
            if d >= bj.score {
                return;
            }
        }
        // Discourage acute near-parallel grazing merges into the middle of a segment
        let mut parallel_penalty = 0.0;
        if u > 0.05 && u < 0.95 {
            let seg_len = l2.sqrt();
            let dot = (((jx - hub_pt[0]) * sdx + (jy - hub_pt[1]) * sdy) / (d * seg_len)).abs();
            if dot > 0.85 {
                parallel_penalty = (dot - 0.85) * 900.0;
            }
        }
        if let Some(bj) = best_join.as_ref() {
            if d + parallel_penalty >= bj.score {
                return;
            }
        }
        let crosses_ocean = Self::segment_crosses_ocean_or_lake(ctx, hub_pt, [jx, jy]);
        if let Some(bj) = best_join.as_ref() {
            if d + parallel_penalty + (if crosses_ocean { 12_000.0 } else { 0.0 }) >= bj.score {
                return;
            }
        }
        let crosses_riv = !crosses_ocean && Self::segment_crosses_river(ctx, hub_pt, [jx, jy]);
        let score = d + (if crosses_ocean { 12_000.0 } else { 0.0 }) + (if crosses_riv { 210.0 } else { 0.0 }) + parallel_penalty;
        if best_join.as_ref().is_none_or(|bj| score < bj.score) {
            *best_join = Some(BestJoin { pt: [jx, jy], dist: d, score, crosses_ocean });
        }
    }

    /// 1. The closest point & best scored T-junction on the primary arterial network.
    fn best_join_onto(&self, ctx: &CitySiteContext, target_idxs: &[usize], hub_pt: Pt) -> (f64, Option<BestJoin>) {
        let mut raw_min_dist = f64::INFINITY;
        let mut best_join: Option<BestJoin> = None;
        for &ti in target_idxs {
            let pts = &self.raw_lines[ti].pts;
            for pi in 0..pts.len().saturating_sub(1) {
                Self::consider_join(ctx, hub_pt, pts[pi], pts[pi + 1], &mut raw_min_dist, &mut best_join);
            }
        }
        (raw_min_dist, best_join)
    }

    /// Scores continuing an open arterial end `ep` (coming from `prev`) straight on to the point.
    fn consider_extension(ctx: &CitySiteContext, hub_pt: Pt, ep: Pt, prev: Pt, raw_min_dist: f64, best_ext: &mut Option<BestExt>) {
        let edx = ep[0] - prev[0];
        let edy = ep[1] - prev[1];
        let e_len = crate::math::len2(edx, edy);
        if e_len < 6.0 {
            return;
        }
        let ux = edx / e_len;
        let uy = edy / e_len;
        let vx = hub_pt[0] - ep[0];
        let vy = hub_pt[1] - ep[1];
        let fwd = vx * ux + vy * uy;
        if fwd <= 10.0 {
            return;
        }
        let lat = (vx * -uy + vy * ux).abs();
        let dist_ep = crate::math::len2(vx, vy);
        // Near-axis forward continuation: lateral offset small relative to road spacing & forward run
        if lat > f64::max(58.0, dist_ep * 0.28) || fwd < lat * 0.85 {
            return;
        }
        if dist_ep > raw_min_dist + 95.0 {
            return;
        }
        let base_score = dist_ep + lat * 1.35;
        if let Some(be) = best_ext.as_ref() {
            if base_score >= be.score {
                return;
            }
        }
        if Self::segment_crosses_ocean_or_lake(ctx, ep, hub_pt) {
            return;
        }
        let crosses_riv = Self::segment_crosses_river(ctx, ep, hub_pt);
        let score = base_score + if crosses_riv { 190.0 } else { 0.0 };
        if best_ext.as_ref().is_none_or(|be| score < be.score) {
            *best_ext = Some(BestExt { ep, dir: [ux, uy], score });
        }
    }

    /// 2. The best collinear / near-axis continuation of an existing open arterial endpoint.
    fn best_extension_from(&self, ctx: &CitySiteContext, target_idxs: &[usize], hub_pt: Pt, raw_min_dist: f64) -> Option<BestExt> {
        let mut best_ext: Option<BestExt> = None;
        for &ti in target_idxs {
            let pts = &self.raw_lines[ti].pts;
            if pts.len() < 2 {
                continue;
            }
            // Skip closed loops (perimeter/inner rings)
            let first = pts[0];
            let last = pts[pts.len() - 1];
            if crate::math::len2(first[0] - last[0], first[1] - last[1]) < 14.0 {
                continue;
            }
            let endpoints = [(first, pts[1]), (last, pts[pts.len() - 2])];
            for (ep, prev) in endpoints {
                Self::consider_extension(ctx, hub_pt, ep, prev, raw_min_dist, &mut best_ext);
            }
        }
        best_ext
    }

    /// Emits the continuation of an open arterial end on to the point.
    fn emit_extension(&mut self, ctx: &CitySiteContext, c: &Connection, be: &BestExt) -> bool {
        let Connection { hub_pt, tier, w, allow_station, edge_offset_m, prepend_pts } = *c;
        let vx = hub_pt[0] - be.ep[0];
        let vy = hub_pt[1] - be.ep[1];
        let dist = crate::math::len2(vx, vy);
        let ux = vx / dist;
        let uy = vy / dist;
        // Overlap 2m back along the continued road's own centerline (collinear, never crossing out)
        let start_on_road: Pt = [be.ep[0] - be.dir[0] * 2.0, be.ep[1] - be.dir[1] * 2.0];
        let end_at_hub: Pt = if edge_offset_m > 0.0 && dist > edge_offset_m + 4.0 {
            [hub_pt[0] - ux * edge_offset_m, hub_pt[1] - uy * edge_offset_m]
        } else {
            hub_pt
        };
        if prepend_pts.is_some() {
            return self.emit_path(ctx, tier, w, allow_station, prepend_pts, vec![end_at_hub, be.ep, start_on_road]);
        }
        self.emit_path(ctx, tier, w, allow_station, prepend_pts, vec![start_on_road, be.ep, end_at_hub])
    }

    /// 3. Emits a flush T-junction terminating EXACTLY at the receiving road's centerline.
    fn emit_join(&mut self, ctx: &CitySiteContext, c: &Connection, bj: &BestJoin) -> bool {
        let Connection { hub_pt, tier, w, allow_station, edge_offset_m, prepend_pts } = *c;
        let dux = (bj.pt[0] - hub_pt[0]) / bj.dist;
        let duy = (bj.pt[1] - hub_pt[1]) / bj.dist;
        let start_pt: Pt = if edge_offset_m > 0.0 && bj.dist > edge_offset_m + 4.0 {
            [hub_pt[0] + dux * edge_offset_m, hub_pt[1] + duy * edge_offset_m]
        } else {
            hub_pt
        };
        let p = bj.pt;
        self.emit_path(ctx, tier, w, allow_station, prepend_pts, vec![start_pt, p])
    }

    /// Fallback when no dry arterial exists yet (e.g., purely radial fallback): towards the inner ring.
    fn emit_radial_fallback(&mut self, ctx: &CitySiteContext, c: &Connection) -> bool {
        let Connection { hub_pt, tier, w, allow_station, edge_offset_m, prepend_pts } = *c;
        let dx = hub_pt[0] - self.cx;
        let dy = hub_pt[1] - self.cy;
        let dist = crate::math::len2(dx, dy);
        if dist < f64::max(20.0, edge_offset_m + 8.0) {
            return false;
        }
        let ux = dx / dist;
        let uy = dy / dist;
        let start_pt: Pt = if edge_offset_m > 0.0 { [hub_pt[0] - ux * edge_offset_m, hub_pt[1] - uy * edge_offset_m] } else { hub_pt };
        let ring_pt: Pt = [
            self.cx + ux * f64::min(self.inner_ring_r, dist * 0.5),
            self.cy + uy * f64::min(self.inner_ring_r, dist * 0.5),
        ];
        if Self::segment_crosses_ocean_or_lake(ctx, start_pt, ring_pt) {
            return false;
        }
        self.emit_path(ctx, tier, w, allow_station, prepend_pts, vec![start_pt, ring_pt])
    }

    /// `connectPointToMainRoadNetwork`: connects a hub, external gate, or major institution cleanly
    /// onto the actually-emitted primary paved arterial network.
    pub(crate) fn connect_point_to_main_road_network(
        &mut self,
        ctx: &CitySiteContext,
        hub_pt: Pt,
        tier: CityStreetTier,
        w: f64,
        options: ConnectOptions,
    ) -> bool {
        let allow_station = options.allow_station.unwrap_or(true);
        let edge_offset_m = options.edge_offset_m.unwrap_or(0.0);
        let skip_dist_m = options.skip_dist_m.unwrap_or(edge_offset_m + 10.0);
        let target_idxs = self.main_arterial_targets();
        let c = Connection { hub_pt, tier, w, allow_station, edge_offset_m, prepend_pts: &options.prepend_pts };

        if !target_idxs.is_empty() {
            let (raw_min_dist, best_join) = self.best_join_onto(ctx, &target_idxs, hub_pt);

            if raw_min_dist <= skip_dist_m && options.prepend_pts.is_none() {
                return true; // Already directly adjacent to a main paved road
            }

            let best_ext = self.best_extension_from(ctx, &target_idxs, hub_pt, raw_min_dist);

            if let Some(be) = &best_ext {
                if best_join.as_ref().is_none_or(|bj| be.score <= bj.score + 85.0) {
                    return self.emit_extension(ctx, &c, be);
                }
            }

            if let Some(bj) = &best_join {
                if !bj.crosses_ocean || bj.dist < 60.0 {
                    return self.emit_join(ctx, &c, bj);
                }
            }
        }

        self.emit_radial_fallback(ctx, &c)
    }

    /// `segmentHitsStation`: exact station-footprint hit check for a road segment.
    pub(crate) fn segment_hits_station(ctx: &CitySiteContext, a: Pt, b: Pt, r: f64) -> bool {
        let Some(station) = ctx.station.as_ref() else { return false };
        if !segment_near_station(station, a[0], a[1], b[0], b[1], r) {
            return false;
        }
        let len = crate::math::len2(b[0] - a[0], b[1] - a[1]);
        let steps = f64::max(1.0, (len / 3.0).ceil());
        let n = steps as usize;
        for k in 0..=n {
            let t = k as f64 / steps;
            if on_station_footprint(Some(station), a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, r, true) {
                return true;
            }
        }
        false
    }
}
