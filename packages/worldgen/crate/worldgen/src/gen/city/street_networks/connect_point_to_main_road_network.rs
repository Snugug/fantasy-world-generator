//! Port of packages/generator/src/city/street-networks/connect-point-to-main-road-network.ts.

use super::generate_street_network::StreetNetworkState;
use crate::core::CityStreetTier;
use crate::gen::city::geom_helpers::Pt;
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::station_layout::{on_station_footprint, segment_near_station};
use fmg_js::math;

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
        self.add_line(ctx, tier, full_pts, w, true, false, allow_station);
        self.raw_lines.len() > before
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
        let comps = self.compute_main_road_components();
        let target_idxs: Vec<usize> = comps
            .primary_component
            .iter()
            .copied()
            .filter(|&idx| {
                let t = self.raw_lines[idx].tier;
                t == CityStreetTier::Arterial || t == CityStreetTier::Causeway
            })
            .collect();

        if !target_idxs.is_empty() {
            // 1. Find closest point & best scored T-junction on the primary arterial network
            let mut raw_min_dist = f64::INFINITY;
            let mut best_join: Option<BestJoin> = None;
            for &ti in &target_idxs {
                let pts = &self.raw_lines[ti].pts;
                for pi in 0..pts.len().saturating_sub(1) {
                    let a = pts[pi];
                    let b = pts[pi + 1];
                    let sdx = b[0] - a[0];
                    let sdy = b[1] - a[1];
                    let l2 = sdx * sdx + sdy * sdy;
                    if l2 < 1e-4 {
                        continue;
                    }
                    let u = fmg_js::max(0.0, fmg_js::min(1.0, ((hub_pt[0] - a[0]) * sdx + (hub_pt[1] - a[1]) * sdy) / l2));
                    let jx = a[0] + u * sdx;
                    let jy = a[1] + u * sdy;
                    let d = math::hypot2(jx - hub_pt[0], jy - hub_pt[1]);
                    if d < raw_min_dist {
                        raw_min_dist = d;
                    }
                    if d < 1.5 {
                        continue;
                    }
                    // Branch-and-bound: all penalties are non-negative, so skip water checks if d already loses
                    if let Some(bj) = &best_join {
                        if d >= bj.score {
                            continue;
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
                    if let Some(bj) = &best_join {
                        if d + parallel_penalty >= bj.score {
                            continue;
                        }
                    }
                    let crosses_ocean = Self::segment_crosses_ocean_or_lake(ctx, hub_pt, [jx, jy]);
                    if let Some(bj) = &best_join {
                        if d + parallel_penalty + (if crosses_ocean { 12_000.0 } else { 0.0 }) >= bj.score {
                            continue;
                        }
                    }
                    let crosses_riv = !crosses_ocean && Self::segment_crosses_river(ctx, hub_pt, [jx, jy]);
                    let score = d + (if crosses_ocean { 12_000.0 } else { 0.0 }) + (if crosses_riv { 210.0 } else { 0.0 }) + parallel_penalty;
                    if best_join.as_ref().is_none_or(|bj| score < bj.score) {
                        best_join = Some(BestJoin { pt: [jx, jy], dist: d, score, crosses_ocean });
                    }
                }
            }

            if raw_min_dist <= skip_dist_m && options.prepend_pts.is_none() {
                return true; // Already directly adjacent to a main paved road
            }

            // 2. Check for collinear / near-axis continuation of an existing open arterial endpoint
            let mut best_ext: Option<BestExt> = None;
            for &ti in &target_idxs {
                let pts = &self.raw_lines[ti].pts;
                if pts.len() < 2 {
                    continue;
                }
                // Skip closed loops (perimeter/inner rings)
                let first = pts[0];
                let last = pts[pts.len() - 1];
                if math::hypot2(first[0] - last[0], first[1] - last[1]) < 14.0 {
                    continue;
                }
                let endpoints = [(first, pts[1]), (last, pts[pts.len() - 2])];
                for (ep, prev) in endpoints {
                    let edx = ep[0] - prev[0];
                    let edy = ep[1] - prev[1];
                    let e_len = math::hypot2(edx, edy);
                    if e_len < 6.0 {
                        continue;
                    }
                    let ux = edx / e_len;
                    let uy = edy / e_len;
                    let vx = hub_pt[0] - ep[0];
                    let vy = hub_pt[1] - ep[1];
                    let fwd = vx * ux + vy * uy;
                    if fwd <= 10.0 {
                        continue;
                    }
                    let lat = (vx * -uy + vy * ux).abs();
                    let dist_ep = math::hypot2(vx, vy);
                    // Near-axis forward continuation: lateral offset small relative to road spacing & forward run
                    if lat > fmg_js::max(58.0, dist_ep * 0.28) || fwd < lat * 0.85 {
                        continue;
                    }
                    if dist_ep > raw_min_dist + 95.0 {
                        continue;
                    }
                    let base_score = dist_ep + lat * 1.35;
                    if let Some(be) = &best_ext {
                        if base_score >= be.score {
                            continue;
                        }
                    }
                    if Self::segment_crosses_ocean_or_lake(ctx, ep, hub_pt) {
                        continue;
                    }
                    let crosses_riv = Self::segment_crosses_river(ctx, ep, hub_pt);
                    let score = base_score + if crosses_riv { 190.0 } else { 0.0 };
                    if best_ext.as_ref().is_none_or(|be| score < be.score) {
                        best_ext = Some(BestExt { ep, dir: [ux, uy], score });
                    }
                }
            }

            if let Some(be) = &best_ext {
                if best_join.as_ref().is_none_or(|bj| be.score <= bj.score + 85.0) {
                    let vx = hub_pt[0] - be.ep[0];
                    let vy = hub_pt[1] - be.ep[1];
                    let dist = math::hypot2(vx, vy);
                    let ux = vx / dist;
                    let uy = vy / dist;
                    // Overlap 2m back along the continued road's own centerline (collinear, never crossing out)
                    let start_on_road: Pt = [be.ep[0] - be.dir[0] * 2.0, be.ep[1] - be.dir[1] * 2.0];
                    let end_at_hub: Pt = if edge_offset_m > 0.0 && dist > edge_offset_m + 4.0 {
                        [hub_pt[0] - ux * edge_offset_m, hub_pt[1] - uy * edge_offset_m]
                    } else {
                        hub_pt
                    };
                    if options.prepend_pts.is_some() {
                        return self.emit_path(ctx, tier, w, allow_station, &options.prepend_pts, vec![end_at_hub, be.ep, start_on_road]);
                    }
                    return self.emit_path(ctx, tier, w, allow_station, &options.prepend_pts, vec![start_on_road, be.ep, end_at_hub]);
                }
            }

            // 3. Emit flush T-junction terminating EXACTLY at the receiving road's centerline
            if let Some(bj) = &best_join {
                if !bj.crosses_ocean || bj.dist < 60.0 {
                    let dux = (bj.pt[0] - hub_pt[0]) / bj.dist;
                    let duy = (bj.pt[1] - hub_pt[1]) / bj.dist;
                    let start_pt: Pt = if edge_offset_m > 0.0 && bj.dist > edge_offset_m + 4.0 {
                        [hub_pt[0] + dux * edge_offset_m, hub_pt[1] + duy * edge_offset_m]
                    } else {
                        hub_pt
                    };
                    let p = bj.pt;
                    return self.emit_path(ctx, tier, w, allow_station, &options.prepend_pts, vec![start_pt, p]);
                }
            }
        }

        // Fallback when no dry arterial exists yet (e.g., purely radial fallback)
        let dx = hub_pt[0] - self.cx;
        let dy = hub_pt[1] - self.cy;
        let dist = math::hypot2(dx, dy);
        if dist < fmg_js::max(20.0, edge_offset_m + 8.0) {
            return false;
        }
        let ux = dx / dist;
        let uy = dy / dist;
        let start_pt: Pt = if edge_offset_m > 0.0 { [hub_pt[0] - ux * edge_offset_m, hub_pt[1] - uy * edge_offset_m] } else { hub_pt };
        let ring_pt: Pt = [
            self.cx + ux * fmg_js::min(self.inner_ring_r, dist * 0.5),
            self.cy + uy * fmg_js::min(self.inner_ring_r, dist * 0.5),
        ];
        if Self::segment_crosses_ocean_or_lake(ctx, start_pt, ring_pt) {
            return false;
        }
        self.emit_path(ctx, tier, w, allow_station, &options.prepend_pts, vec![start_pt, ring_pt])
    }

    /// `segmentHitsStation`: exact station-footprint hit check for a road segment.
    pub(crate) fn segment_hits_station(ctx: &CitySiteContext, a: Pt, b: Pt, r: f64) -> bool {
        let Some(station) = ctx.station.as_ref() else { return false };
        if !segment_near_station(station, a[0], a[1], b[0], b[1], r) {
            return false;
        }
        let len = math::hypot2(b[0] - a[0], b[1] - a[1]);
        let steps = fmg_js::max(1.0, (len / 3.0).ceil());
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
