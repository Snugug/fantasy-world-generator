//! The smooth scalar field whose zero contour is a lake's shoreline: negative inside the lake,
//! positive outside.

use super::major_basins::LakeRecord;
use crate::core::derive_seed;
use crate::gen::noise::{create_noise_2d, Noise2D};
use crate::gen::spline::Point2D;
use crate::gen::terrain_ground::GroundSampler;

/// One lake's shoreline field: ground height relative to the lake surface, pulled down over the
/// basin's cells, walled in beyond them, roughened with noise and pushed away from the ocean.
pub(super) struct LakeShoreField<'a> {
    centroids: &'a [Point2D],
    nearby_ocean: &'a [Point2D],
    shore_noise: Noise2D,
    surface_elev: f64,
    max_depth: f64,
    cell_spacing_m: f64,
    m_per_deg_lon: f64,
    m_per_deg_lat: f64,
    fbm_scale: f64,
    fbm_amp: f64,
    k_soft: f64,
    r_core: f64,
    r_falloff: f64,
    core_bias_max: f64,
    barrier_scale: f64,
    ocean_sigma: f64,
    inv_ocean_sig2: f64,
}

impl<'a> LakeShoreField<'a> {
    /// The field for `lake`, whose cells sit at `centroids` and reach `max_depth` below its
    /// surface; `m_per_deg` is metres per degree of `[longitude, latitude]` at the lake.
    pub(super) fn new(
        lake: &LakeRecord,
        hydro_seed: u32,
        centroids: &'a [Point2D],
        nearby_ocean: &'a [Point2D],
        max_depth: f64,
        cell_spacing_m: f64,
        m_per_deg: [f64; 2],
    ) -> Self {
        let shore_noise = create_noise_2d(derive_seed(hydro_seed as f64, &format!("lake-ms:{}", lake.wid)));
        let ocean_sigma = (cell_spacing_m * 0.62).max(900.0);
        LakeShoreField {
            centroids,
            nearby_ocean,
            shore_noise,
            surface_elev: lake.surface_elev,
            max_depth,
            cell_spacing_m,
            m_per_deg_lon: m_per_deg[0],
            m_per_deg_lat: m_per_deg[1],
            fbm_scale: 1.0 / (cell_spacing_m * 0.54).max(1200.0),
            fbm_amp: (max_depth * 0.22).clamp(3.6, 12.0),
            k_soft: cell_spacing_m * 0.22,
            r_core: cell_spacing_m * 0.48,
            r_falloff: (cell_spacing_m * 0.42).max(500.0),
            core_bias_max: (max_depth * 0.36).clamp(3.5, 13.0),
            barrier_scale: max_depth * 1.15 + 28.0,
            ocean_sigma,
            inv_ocean_sig2: 1.0 / (ocean_sigma * ocean_sigma),
        }
    }

    /// The field at `(lon, lat)`, a grid node `edge_cells` nodes in from the grid's border.
    pub(super) fn phi_at(&self, sampler: &mut GroundSampler<'_>, lon: f64, lat: f64, edge_cells: usize) -> f64 {
        let (max_depth, cell_spacing_m) = (self.max_depth, self.cell_spacing_m);
        let (min_d, d_soft) = self.soft_distance_to_basin(lon, lat);

        let h_ground = sampler.sample(lon, lat);
        let h_rel = h_ground - self.surface_elev;
        // Smooth bounded terrain term so extreme cliff outliers never crush organic shoreline coves.
        let h_span = (max_depth * 1.15).max(16.0);
        let h_eff = h_span * (h_rel / h_span).tanh();

        // Smooth basin-core negative pull (C² quintic falloff from centroid core to rim).
        let u_core = (1.0 - (d_soft / (cell_spacing_m * 0.72)).clamp(0.0, 1.0)).clamp(0.0, 1.0);
        let core_w = u_core * u_core * (3.0 - 2.0 * u_core);
        let core_pull = -self.core_bias_max * core_w;

        // Smooth C¹ confining rim barrier outside `r_core` (0 value & 0 slope at `d_soft <= r_core`).
        let excess = ((d_soft - self.r_core) / self.r_falloff).max(0.0);
        let barrier = excess * excess * (1.0 + 0.35 * excess) * self.barrier_scale;

        // Two-octave organic shoreline fBm (macro bays/peninsulas + micro coves).
        let px = lon * self.m_per_deg_lon * self.fbm_scale;
        let py = lat * self.m_per_deg_lat * self.fbm_scale;
        let n_macro = self.shore_noise.fbm(px, py, 3);
        let n_micro = self.shore_noise.fbm(px * 2.65 + 11.7, py * 2.65 - 5.3, 2);
        let noise_term = (0.62 * n_macro + 0.38 * n_micro) * self.fbm_amp;

        let ocean_rep = self.ocean_repulsion(lon, lat);

        // Smooth outer safety frame within 3 cells of bbox border so contour NEVER touches border.
        let frame_guard = if edge_cells < 4 {
            let t = (4 - edge_cells) as f64 / 4.0;
            t * t * (max_depth + 60.0)
        } else {
            0.0
        };

        let mut phi = h_eff + core_pull + barrier + noise_term + ocean_rep + frame_guard;
        if min_d < cell_spacing_m * 0.22 && ocean_rep < 2.0 {
            let c_u = 1.0 - (min_d / (cell_spacing_m * 0.22));
            phi -= c_u * c_u * 6.0;
        }
        phi
    }

    /// Smooth log-sum-exp (soft-min) distance to the basin's Voronoi centroids (C∞ smooth!):
    /// `(nearest centroid distance, soft distance)`.
    fn soft_distance_to_basin(&self, lon: f64, lat: f64) -> (f64, f64) {
        let (centroids, k_soft) = (self.centroids, self.k_soft);
        let (m_per_deg_lon, m_per_deg_lat) = (self.m_per_deg_lon, self.m_per_deg_lat);
        let mut min_d = f64::INFINITY;
        let mut dists_buf = [0.0_f64; 32];
        let use_buf = centroids.len() <= dists_buf.len();
        for (ci, &c) in centroids.iter().enumerate() {
            let ddx = (lon - c[0]) * m_per_deg_lon;
            let ddy = (lat - c[1]) * m_per_deg_lat;
            let d = crate::math::len2(ddx, ddy);
            if d < min_d {
                min_d = d;
            }
            if use_buf {
                dists_buf[ci] = d;
            }
        }
        let mut exp_sum = 0.0_f64;
        if use_buf {
            for &d in &dists_buf[..centroids.len()] {
                exp_sum += (-(d - min_d) / k_soft).exp();
            }
        } else {
            for &c in centroids {
                let d = crate::math::len2((lon - c[0]) * m_per_deg_lon, (lat - c[1]) * m_per_deg_lat);
                exp_sum += (-(d - min_d) / k_soft).exp();
            }
        }
        (min_d, min_d - k_soft * exp_sum.max(1.0).ln())
    }

    /// Smooth C∞ Gaussian repulsion from nearby ocean cells (zero Voronoi ocean contact!).
    fn ocean_repulsion(&self, lon: f64, lat: f64) -> f64 {
        let ocean_sigma = self.ocean_sigma;
        let mut ocean_rep = 0.0_f64;
        for &oc in self.nearby_ocean {
            let ddx = (lon - oc[0]) * self.m_per_deg_lon;
            let ddy = (lat - oc[1]) * self.m_per_deg_lat;
            let d2 = ddx * ddx + ddy * ddy;
            if d2 < ocean_sigma * ocean_sigma * 9.0 {
                ocean_rep += 95.0 * (-d2 * self.inv_ocean_sig2).exp();
            }
        }
        ocean_rep
    }
}
