//! Port of packages/generator/src/city/peri-urban/lay-out-intramural-plots.ts.

use super::build_peri_urban_belt_args::PeriUrbanBelt;
use super::populate_orchard_canopies::poly_perimeter;
use super::split_poly_across_segments::{clearance_boxes_of, split_poly_across_segments, CorridorSeg};
use crate::core::{dequantize_city_meters, CityGroundKind, SettlementScaleBand};
use crate::gen::city::cadastral_fields::{
    bisect_convex_poly, build_organic_voronoi_cells, clip_polygon_half_plane, inset_convex_poly, point_in_poly,
    polygon_stats, VoronoiParcelSeed,
};
use crate::gen::city::geom_helpers::{dist_point_to_segment_sq, Pt};
use crate::gen::city::station_layout::on_station_footprint;
use fmg_js::math;
use std::f64::consts::PI;

fn push_footprint_clear(ring: &[i16], b_clear: &mut Vec<[f64; 3]>) {
    if ring.len() < 6 {
        return;
    }
    let mut sx = 0.0;
    let mut sy = 0.0;
    let n_pts = ring.len() >> 1;
    for k in 0..n_pts {
        sx += dequantize_city_meters(ring[k * 2] as f64);
        sy += dequantize_city_meters(ring[k * 2 + 1] as f64);
    }
    let cx = sx / n_pts as f64;
    let cy = sy / n_pts as f64;
    let mut max_r2 = 0.0;
    for k in 0..n_pts {
        let dx = dequantize_city_meters(ring[k * 2] as f64) - cx;
        let dy = dequantize_city_meters(ring[k * 2 + 1] as f64) - cy;
        let r2 = dx * dx + dy * dy;
        if r2 > max_r2 {
            max_r2 = r2;
        }
    }
    b_clear.push([cx, cy, max_r2.sqrt() + 4.0]);
}

/// What `placeIntramuralCell` reads besides the belt.
struct IntraScratch {
    b_clear: Vec<[f64; 3]>,
    intra_segs: Vec<CorridorSeg>,
    intra_split_boxes: Vec<f64>,
    placed_centers: Vec<Pt>,
}

impl PeriUrbanBelt<'_, '_> {
    fn is_intra_seed_clear(&self, sc: &IntraScratch, x: f64, y: f64) -> bool {
        if !self.ctx.is_dry(x, y, 7.0) || on_station_footprint(self.ctx.station.as_ref(), x, y, 16.0, false) {
            return false;
        }
        for bc in &sc.b_clear {
            let dx = x - bc[0];
            let dy = y - bc[1];
            let r = bc[2] + 5.0;
            if dx * dx + dy * dy < r * r {
                return false;
            }
        }
        for seg in &sc.intra_segs {
            let r = seg[4] + 3.0;
            if dist_point_to_segment_sq(x, y, seg[0], seg[1], seg[2], seg[3]) < r * r {
                return false;
            }
        }
        true
    }

    /// One parcel per call (`placeIntramuralCell(ii)`).
    fn place_intramural_cell(&mut self, sc: &mut IntraScratch, ii: usize, seed: VoronoiParcelSeed, raw: &[Pt]) {
        let center = self.center;
        let a = math::atan2(seed.y - center[1], seed.x - center[0]);
        let w_r = self.wall_r_at(a) - 6.0;
        let core_r = fmg_js::max(45.0, w_r * 0.46);
        if w_r - core_r < 28.0 {
            return;
        }
        let cos_a = math::cos(a);
        let sin_a = math::sin(a);
        // Clip strictly INSIDE the outer wall and OUTSIDE the dense civic core
        let mut base_poly = clip_polygon_half_plane(raw, center[0] + cos_a * core_r, center[1] + sin_a * core_r, cos_a, sin_a);
        if base_poly.len() < 3 {
            return;
        }
        base_poly = clip_polygon_half_plane(&base_poly, center[0] + cos_a * w_r, center[1] + sin_a * w_r, -cos_a, -sin_a);
        if base_poly.len() < 3 {
            return;
        }

        // Split cleanly against every street, road, river, and inner/outer wall curtain!
        let sub_polys = split_poly_across_segments(base_poly, &sc.intra_segs, &sc.intra_split_boxes, 550.0);

        for (sp, sub) in sub_polys.into_iter().enumerate() {
            let dry_sub = self.trim_poly_to_dry_land(sub, 5.0);
            if dry_sub.len() < 3 {
                continue;
            }
            let poly = inset_convex_poly(&dry_sub, 1.6);
            if poly.len() < 3 {
                continue;
            }
            let st = polygon_stats(&poly);
            let intra_thickness = st.area / fmg_js::max(1.0, poly_perimeter(&poly));
            if st.area < 950.0 || intra_thickness < 6.5 {
                continue;
            }
            if !self.is_poly_strictly_dry(&poly, 5.0) {
                continue;
            }
            if self.poly_crosses_corridor(&poly) {
                continue;
            }

            // Verify centroid AND every vertex stay strictly INSIDE the outer wall curtain!
            let c_ang = math::atan2(st.cy - center[1], st.cx - center[0]);
            let c_rad = math::hypot2(st.cx - center[0], st.cy - center[1]);
            let c_wall_r = self.wall_r_at(c_ang);
            if c_wall_r <= 0.0 || c_rad >= c_wall_r - 5.0 {
                continue;
            }
            let mut outside_wall = false;
            for v in &poly {
                let va = math::atan2(v[1] - center[1], v[0] - center[0]);
                let vr = math::hypot2(v[0] - center[0], v[1] - center[1]);
                let vw = self.wall_r_at(va);
                if vw <= 0.0 || vr >= vw - 2.0 {
                    outside_wall = true;
                    break;
                }
            }
            if outside_wall {
                continue;
            }

            // Deduplicate overlapping split pockets from adjacent Voronoi seeds
            let mut dup = false;
            for prev in &sc.placed_centers {
                if math::hypot2(st.cx - prev[0], st.cy - prev[1]) < 14.0 {
                    dup = true;
                    break;
                }
            }
            if dup {
                continue;
            }

            // Skip if any urban building or landmark sits inside or right next to this intramural pocket
            let mut has_building = false;
            let n = poly.len();
            for bc in &sc.b_clear {
                if bc[0] + bc[2] < st.min_x || bc[0] - bc[2] > st.max_x || bc[1] + bc[2] < st.min_y || bc[1] - bc[2] > st.max_y {
                    continue;
                }
                if point_in_poly(bc[0], bc[1], &poly) {
                    has_building = true;
                    break;
                }
                let r2 = bc[2] * bc[2];
                for ei in 0..n {
                    let pa = poly[ei];
                    let pb = poly[(ei + 1) % n];
                    if dist_point_to_segment_sq(bc[0], bc[1], pa[0], pa[1], pb[0], pb[1]) < r2 {
                        has_building = true;
                        break;
                    }
                }
                if has_building {
                    break;
                }
            }
            if has_building {
                continue;
            }

            sc.placed_centers.push([st.cx, st.cy]);
            let r_roll = self.rng.next();
            // Only genuinely large walled open grounds (>= 3,200 m²) can hold an intramural orchard,
            // vineyard, or siege field; smaller urban pockets become vegetable or herb gardens only!
            let large_enough_for_orchard_or_field = st.area >= 3200.0 && intra_thickness >= 12.5;
            if self.orchard_ok && large_enough_for_orchard_or_field && r_roll < 0.34 {
                let roll = self.rng.next();
                let p = self.produce(CityGroundKind::Orchard, roll, true, false, false);
                self.push_ground(&poly, CityGroundKind::Orchard, (ii + sp) % 4, Some(p.label), Some(p.good), Some("Intramural orchard"));
                self.push_enclosure(&poly, None);
                let is_trellis = p.is_trellis.unwrap_or(false);
                let axis = if is_trellis { self.vineyard_axis_rad } else { self.orchard_axis_a };
                self.populate_orchard_canopies(&poly, axis, is_trellis);
            } else if !large_enough_for_orchard_or_field || r_roll < 0.74 {
                let plots = if st.area > 5000.0 {
                    bisect_convex_poly(&poly, 1.0, 2.0, self.rng, 1050.0, 15.0)
                } else {
                    vec![poly]
                };
                for (pi, plot) in plots.iter().enumerate() {
                    let roll = self.rng.next();
                    let p = self.produce(CityGroundKind::Garden, roll, true, false, false);
                    self.push_ground(
                        plot,
                        CityGroundKind::Garden,
                        (ii + sp + pi) % 4,
                        Some(p.label),
                        Some(p.good),
                        Some("Intramural garden"),
                    );
                    self.push_enclosure(plot, None);
                }
            } else {
                let roll = self.rng.next();
                let p = self.produce_no_ctx(CityGroundKind::Field, roll);
                self.push_ground(&poly, CityGroundKind::Field, (ii + sp) % 4, Some(p.label), Some(p.good), Some("Intramural field"));
                self.push_enclosure(&poly, None);
            }
        }
    }

    /// 5C. Intramural gardens, orchards & siege-provision fields STRICTLY INSIDE fortified walls where open space exists!
    fn lay_out_intramural_plots(&mut self) {
        if self.walls_water.walls.is_empty() || self.is_pastoral_only {
            return;
        }
        let center = self.center;
        let mut b_clear: Vec<[f64; 3]> = Vec::new();
        for b in self.buildings {
            push_footprint_clear(&b.ring, &mut b_clear);
        }
        for lm in self.landmarks {
            for p in &lm.parts {
                push_footprint_clear(&p.ring, &mut b_clear);
            }
        }

        let mut intra_segs: Vec<CorridorSeg> = Vec::with_capacity(self.corridor_segs.len() + self.wall_segs.len());
        intra_segs.extend_from_slice(&self.corridor_segs);
        intra_segs.extend_from_slice(&self.wall_segs);
        for st in &self.streets.raw_lines {
            let clear = fmg_js::max(4.5, st.width_m * 0.65 + 2.0);
            for i in 0..st.pts.len().saturating_sub(1) {
                let a = st.pts[i];
                let b = st.pts[i + 1];
                intra_segs.push([a[0], a[1], b[0], b[1], clear]);
            }
        }
        let intra_split_boxes = clearance_boxes_of(&intra_segs);
        let mut sc = IntraScratch { b_clear, intra_segs, intra_split_boxes, placed_centers: Vec::new() };

        let mut intra_seeds: Vec<VoronoiParcelSeed> = Vec::new();
        const INTRA_SAMPLES: f64 = 40.0;
        let radial_bands = [0.56, 0.70, 0.82, 0.92];
        let mut i = 0.0;
        while i < INTRA_SAMPLES {
            let base_a = (i / INTRA_SAMPLES) * PI * 2.0;
            i += 1.0;
            let w_r = self.wall_r_at(base_a);
            if w_r < 115.0 {
                continue;
            }
            let mut added_here = false;
            for (bi, band) in radial_bands.iter().enumerate() {
                let a = base_a + self.rng.range(-0.03, 0.03) + if bi % 2 == 1 { PI / INTRA_SAMPLES } else { 0.0 };
                let w_ra = self.wall_r_at(a);
                if w_ra < 115.0 {
                    continue;
                }
                let r = w_ra * band;
                let x = center[0] + math::cos(a) * r;
                let y = center[1] + math::sin(a) * r;
                if !self.is_intra_seed_clear(&sc, x, y) {
                    continue;
                }
                intra_seeds.push(VoronoiParcelSeed { x, y, ring_frac: *band, is_guard: false });
                added_here = true;
            }
            if added_here {
                intra_seeds.push(VoronoiParcelSeed {
                    x: center[0] + math::cos(base_a) * fmg_js::max(25.0, w_r * 0.42),
                    y: center[1] + math::sin(base_a) * fmg_js::max(25.0, w_r * 0.42),
                    ring_frac: -1.0,
                    is_guard: true,
                });
                intra_seeds.push(VoronoiParcelSeed {
                    x: center[0] + math::cos(base_a) * (w_r + 30.0),
                    y: center[1] + math::sin(base_a) * (w_r + 30.0),
                    ring_frac: 2.0,
                    is_guard: true,
                });
            }
        }
        if intra_seeds.len() >= 6 {
            let intra_ext = self.mean_urban_r + 240.0;
            let intra_cells = build_organic_voronoi_cells(
                &intra_seeds,
                [center[0] - intra_ext, center[1] - intra_ext, center[0] + intra_ext, center[1] + intra_ext],
            );
            for (ii, cell) in intra_cells.iter().enumerate() {
                self.place_intramural_cell(&mut sc, ii, cell.seed, &cell.poly);
            }
        }
    }

    /// Part of `buildPeriUrbanBelt`: `layOutIntramuralPlots`, `windmillsPlaced`, `maxWindmills`, `draftPaddocksPlaced`, `maxDraftPaddocks`.
    pub fn lay_out_intramural_plots_part(&mut self) {
        self.lay_out_intramural_plots();
        self.windmills_placed = 0;
        self.max_windmills = if self.ctx.local_river_runs.is_empty() && !self.is_arid_no_river { 2 } else { 1 };
        self.draft_paddocks_placed = 0;
        self.max_draft_paddocks = match self.scale_band {
            SettlementScaleBand::Metropolis => 4,
            SettlementScaleBand::City => 3,
            _ => 2,
        };
    }
}
