//! Clip voronoi cell for peri urban.

use super::belt_context::PeriUrbanBelt;
use super::collect_passing_routes::min_dist_to_segs;
use super::orchard_canopies::{poly_perimeter, ClippedParcel};
use super::split_poly_across_segments::{clearance_boxes_of, push_poly_box, split_poly_across_segments};
use crate::gen::city::cadastral_fields::{
    clip_poly_outside_wall_segment, clip_polygon_half_plane, inset_convex_poly, polygon_stats, VoronoiParcelSeed,
};
use crate::gen::city::geom_helpers::Pt;

impl PeriUrbanBelt<'_, '_> {
    /// Gently trims wet shoreline corners inward toward dry ground using exact stream half-widths
    /// (unified with `collect_passing_routes` split clearance so narrow streams never carve blank trenches).
    pub fn trim_poly_to_dry_land(&self, poly: Vec<Pt>, margin_m: f64) -> Vec<Pt> {
        if poly.len() < 3 {
            return Vec::new();
        }
        let mut cur = poly;
        for _pass in 0..6 {
            let st = polygon_stats(&cur);
            if !self.is_pt_peri_dry(st.cx, st.cy, margin_m) {
                return Vec::new();
            }
            let mut wet_idx: Option<usize> = None;
            for (i, v) in cur.iter().enumerate() {
                if !self.is_pt_peri_dry(v[0], v[1], margin_m) {
                    wet_idx = Some(i);
                    break;
                }
            }
            let Some(wet_idx) = wet_idx else { break };
            let wv = cur[wet_idx];
            let mut lo = 0.0;
            let mut hi = 1.0;
            for _b in 0..7 {
                let mid = (lo + hi) * 0.5;
                let px = st.cx + (wv[0] - st.cx) * mid;
                let py = st.cy + (wv[1] - st.cy) * mid;
                if self.is_pt_peri_dry(px, py, margin_m + 1.5) {
                    lo = mid;
                } else {
                    hi = mid;
                }
            }
            let dx = st.cx - wv[0];
            let dy = st.cy - wv[1];
            let dl = crate::math::len2(dx, dy);
            if dl < 1e-4 || lo < 0.15 {
                return Vec::new();
            }
            let clip_x = st.cx + (wv[0] - st.cx) * lo;
            let clip_y = st.cy + (wv[1] - st.cy) * lo;
            cur = clip_polygon_half_plane(&cur, clip_x, clip_y, dx / dl, dy / dl);
            if cur.len() < 3 {
                return Vec::new();
            }
        }
        if self.is_poly_peri_dry(&cur, margin_m) {
            cur
        } else {
            Vec::new()
        }
    }

    pub fn poly_crosses_corridor(&self, poly: &[Pt]) -> bool {
        let n = poly.len();
        for i in 0..n {
            let a = poly[i];
            let b = poly[(i + 1) % n];
            if self.segment_crosses_corridor(a[0], a[1], b[0], b[1]) {
                return true;
            }
        }
        false
    }

    /// One parcel per call (`clipVoronoiCell(ci)`).
    fn clip_voronoi_cell(&mut self, ci: usize) {
        let center = self.center;
        let seed = self.voronoi_cells[ci].seed;
        let seed_ang = f64::atan2(seed.y - center[1], seed.x - center[0]);
        let cos_r = f64::cos(seed_ang);
        let sin_r = f64::sin(seed_ang);

        let in_r = self.inner_r_at(seed_ang);
        let initial = clip_polygon_half_plane(
            &self.voronoi_cells[ci].poly,
            center[0] + cos_r * in_r,
            center[1] + sin_r * in_r,
            cos_r,
            sin_r,
        );
        if initial.len() < 3 {
            return;
        }
        // Strictly clip OUTSIDE every wall curtain segment so NO exterior parcel EVER has a wall running through it!
        let parts = self.clip_outside_walls(initial);
        // Split across roads and rivers preserving BOTH abutting halves (never rails, for Rail-OFF continuity).
        let pieces = parts
            .into_iter()
            .flat_map(|part| split_poly_across_segments(part, &self.corridor_segs, &self.corridor_split_boxes, 850.0));
        for (pi, piece) in pieces.collect::<Vec<_>>().into_iter().enumerate() {
            self.keep_clipped_piece(ci * 8 + pi, seed, piece);
        }
    }

    /// The convex parts of `poly` that lie off the city side of every wall curtain segment.
    fn clip_outside_walls(&self, poly: Vec<Pt>) -> Vec<Vec<Pt>> {
        let center = self.center;
        let mut parts = vec![poly];
        let mut bx: Vec<f64> = Vec::with_capacity(4);
        for (wi, ws) in self.wall_segs.iter().enumerate() {
            let boxes = &self.wall_clip_boxes[wi * 4..wi * 4 + 4];
            let mut next: Vec<Vec<Pt>> = Vec::with_capacity(parts.len());
            for part in parts {
                bx.clear();
                push_poly_box(&part, &mut bx);
                // Same box test the clip opens with: a rejected wall segment leaves the parcel untouched.
                if bx[2] < boxes[0] || bx[0] > boxes[1] || bx[3] < boxes[2] || bx[1] > boxes[3] {
                    next.push(part);
                    continue;
                }
                next.extend(clip_poly_outside_wall_segment(&part, center[0], center[1], ws[0], ws[1], ws[2], ws[3], ws[4]));
            }
            parts = next;
            if parts.is_empty() {
                break;
            }
        }
        parts
    }

    /// Keeps one clipped piece of a Voronoi cell as a parcel when it is dry, whole and outside the walls.
    fn keep_clipped_piece(&mut self, ci: usize, seed: VoronoiParcelSeed, piece: Vec<Pt>) {
        let center = self.center;
        let dry_raw = self.trim_poly_to_dry_land(piece, 4.5);
        if dry_raw.len() < 3 {
            return;
        }
        let poly = inset_convex_poly(&dry_raw, 2.5);
        if poly.len() < 3 || !self.is_poly_peri_dry(&poly, 4.0) || self.poly_crosses_corridor(&poly) {
            return;
        }
        let stats = polygon_stats(&poly);
        if stats.area < 950.0 || stats.area / f64::max(1.0, poly_perimeter(&poly)) < 6.2 {
            return;
        }
        // Belt-and-suspenders check: centroid and vertices must stay outside any outer wall curtain!
        let p_ang = f64::atan2(stats.cy - center[1], stats.cx - center[0]);
        let p_rad = crate::math::len2(stats.cx - center[0], stats.cy - center[1]);
        let p_wall_r = self.wall_r_at(p_ang);
        if p_wall_r > 0.0 && p_rad < p_wall_r + 4.0 {
            return;
        }
        let rail_info = self.rail_proximity_info(stats.cx, stats.cy);
        let dist_river = min_dist_to_segs(stats.cx, stats.cy, &self.river_segs);
        let dist_road = min_dist_to_segs(stats.cx, stats.cy, &self.road_segs);
        self.clipped_cells.push(ClippedParcel {
            ci,
            seed,
            raw_clipped: dry_raw,
            poly,
            stats,
            ang: p_ang,
            dist_river,
            dist_road,
            squeezed_between_rails: rail_info.squeezed_between_two_rails,
            orchard_cluster: None,
        });
    }

    /// Precomputes padded bounding boxes for all field-splitting road and river corridors.
    pub fn build_corridor_split_boxes(&mut self) {
        self.corridor_split_boxes = clearance_boxes_of(&self.corridor_segs);
    }

    /// Clips all exterior Voronoi parcel cells against walls, corridors, and shorelines, then
    /// reserves special-use extractive and industrial parcels.
    pub fn clip_cells_and_reserve_special_uses(&mut self) {
        self.wall_clip_boxes = clearance_boxes_of(&self.wall_segs);
        for ci in 0..self.voronoi_cells.len() {
            self.clip_voronoi_cell(ci);
        }
        self.reserve_extractive_cell();
        self.reserve_industrial_cells();
    }
}
