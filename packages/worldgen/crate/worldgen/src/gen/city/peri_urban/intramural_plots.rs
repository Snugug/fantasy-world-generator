//! Intramural garden, orchard, and siege-provision plot seeding inside fortified walls, plus
//! farmstead quota initialization for windmills and draft paddocks.

use super::belt_context::PeriUrbanBelt;
use super::split_poly_across_segments::{clearance_boxes_of, CorridorSeg};
use crate::core::{dequantize_city_meters, SettlementScaleBand};
use crate::gen::city::cadastral_fields::{build_organic_voronoi_cells, VoronoiParcelSeed};
use crate::gen::city::geom_helpers::{dist_point_to_segment_sq, Pt};
use crate::gen::city::station_layout::on_station_footprint;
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

/// Scratch geometry shared while splitting and deduplicating intramural open pockets.
pub(super) struct IntraScratch {
    pub(super) b_clear: Vec<[f64; 3]>,
    pub(super) intra_segs: Vec<CorridorSeg>,
    pub(super) intra_split_boxes: Vec<f64>,
    pub(super) placed_centers: Vec<Pt>,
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

    /// A clearance disc around every building and landmark part.
    fn building_clearances(&self) -> Vec<[f64; 3]> {
        let mut b_clear: Vec<[f64; 3]> = Vec::new();
        for b in self.buildings {
            push_footprint_clear(&b.ring, &mut b_clear);
        }
        for lm in self.landmarks {
            for p in &lm.parts {
                push_footprint_clear(&p.ring, &mut b_clear);
            }
        }
        b_clear
    }

    /// Every corridor, wall, and street the intramural pockets are split against.
    fn intramural_split_segs(&self) -> Vec<CorridorSeg> {
        let mut intra_segs: Vec<CorridorSeg> = Vec::with_capacity(self.corridor_segs.len() + self.wall_segs.len());
        intra_segs.extend_from_slice(&self.corridor_segs);
        intra_segs.extend_from_slice(&self.wall_segs);
        for st in &self.streets.raw_lines {
            let clear = f64::max(4.5, st.width_m * 0.65 + 2.0);
            for i in 0..st.pts.len().saturating_sub(1) {
                let a = st.pts[i];
                let b = st.pts[i + 1];
                intra_segs.push([a[0], a[1], b[0], b[1], clear]);
            }
        }
        intra_segs
    }

    /// Jittered seeds in four radial bands inside the wall, with a guard seed either side of each spoke.
    fn seed_intramural_bands(&mut self, sc: &IntraScratch) -> Vec<VoronoiParcelSeed> {
        let center = self.center;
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
                let x = center[0] + f64::cos(a) * r;
                let y = center[1] + f64::sin(a) * r;
                if !self.is_intra_seed_clear(sc, x, y) {
                    continue;
                }
                intra_seeds.push(VoronoiParcelSeed { x, y, ring_frac: *band, is_guard: false });
                added_here = true;
            }
            if added_here {
                intra_seeds.push(VoronoiParcelSeed {
                    x: center[0] + f64::cos(base_a) * f64::max(25.0, w_r * 0.42),
                    y: center[1] + f64::sin(base_a) * f64::max(25.0, w_r * 0.42),
                    ring_frac: -1.0,
                    is_guard: true,
                });
                intra_seeds.push(VoronoiParcelSeed {
                    x: center[0] + f64::cos(base_a) * (w_r + 30.0),
                    y: center[1] + f64::sin(base_a) * (w_r + 30.0),
                    ring_frac: 2.0,
                    is_guard: true,
                });
            }
        }
        intra_seeds
    }

    /// Lays out intramural gardens, orchards, and siege-provision fields strictly inside fortified walls.
    fn lay_out_intramural_plots(&mut self) {
        if self.walls_water.walls.is_empty() || self.is_pastoral_only {
            return;
        }
        let center = self.center;
        let b_clear = self.building_clearances();
        let intra_segs = self.intramural_split_segs();
        let intra_split_boxes = clearance_boxes_of(&intra_segs);
        let mut sc = IntraScratch { b_clear, intra_segs, intra_split_boxes, placed_centers: Vec::new() };

        let intra_seeds = self.seed_intramural_bands(&sc);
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

    /// Populates intramural open pockets inside the walls and initializes windmill and draft-paddock quotas.
    pub fn lay_out_intramural_plots_and_quotas(&mut self) {
        self.lay_out_intramural_plots();
        self.quotas.windmills_placed = 0;
        self.quotas.max_windmills = if self.ctx.local_river_runs.is_empty() && !self.is_arid_no_river { 2 } else { 1 };
        self.quotas.draft_paddocks_placed = 0;
        self.quotas.max_draft_paddocks = match self.scale_band {
            SettlementScaleBand::Metropolis => 4,
            SettlementScaleBand::City => 3,
            _ => 2,
        };
    }
}
