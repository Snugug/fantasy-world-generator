//! Continuous `TerrainGround`-backed elevation, monotonic filled-potential, non-periodic fBm
//! bank erodibility, and exact fractal-coastline intersection helpers for hydrology.

use super::hydro_static::HydroStaticData;
use super::sanitize_river_polyline::is_dry_land_at_float32;
use crate::core::terrain_surface::ground_candidates_of::smooth_ground_elevation;
use crate::core::WorldState;
use crate::gen::spline::Point2D;
use crate::gen::terrain_ground::{ground_elevation_at, ground_sampler, TerrainGround};
use crate::gen::voronoi_geom::find_nearest_cell_in;
use std::ops::Deref;

/// Shared metric & terrain query context for one world's hydrology pass.
pub struct HydroSurface<'a> {
    pub state: &'a WorldState,
    pub tg: &'a TerrainGround,
    pub filled: &'a [f64],
    pub downhill: &'a [i32],
    pub static_data: &'a HydroStaticData,
}

impl<'a> Deref for HydroSurface<'a> {
    type Target = HydroStaticData;

    #[inline]
    fn deref(&self) -> &Self::Target {
        self.static_data
    }
}

impl<'a> HydroSurface<'a> {
    #[inline]
    pub fn from_static(
        state: &'a WorldState,
        tg: &'a TerrainGround,
        filled: &'a [f64],
        downhill: &'a [i32],
        static_data: &'a HydroStaticData,
    ) -> Self {
        Self { state, tg, filled, downhill, static_data }
    }

    #[inline]
    pub fn m_per_deg_lon(&self, lat: f64) -> f64 {
        self.m_per_deg_lat * (lat * std::f64::consts::PI / 180.0).cos().max(0.15)
    }

    #[inline]
    pub fn dist_m(&self, a: Point2D, b: Point2D) -> f64 {
        let mid_lat = (a[1] + b[1]) * 0.5;
        let dx = (b[0] - a[0]) * self.m_per_deg_lon(mid_lat);
        let dy = (b[1] - a[1]) * self.m_per_deg_lat;
        (dx * dx + dy * dy).sqrt()
    }

    #[inline]
    pub fn offset_m(&self, p: Point2D, dx_m: f64, dy_m: f64) -> Point2D {
        [p[0] + dx_m / self.m_per_deg_lon(p[1]), p[1] + dy_m / self.m_per_deg_lat]
    }

    #[inline]
    pub fn sample_elev(&self, lon: f64, lat: f64) -> f64 {
        ground_elevation_at(self.tg, self.state, lon, lat)
    }

    /// Evaluates continuous ground elevation when nearest cell `c` is already known (avoids duplicate walk).
    #[inline]
    pub fn sample_elev_at_cell(&self, c: usize, lon: f64, lat: f64) -> f64 {
        let g = self.tg.get(self.state);
        smooth_ground_elevation(self.state, &g.field, &g.table, c as u32, lon, lat)
    }

    /// Hoisted chain sampler reusing `GroundCandidates` across consecutive vertices in the same cell.
    pub fn sample_elevs_chain(&self, pts: &[Point2D]) -> Vec<f64> {
        let mut sampler = ground_sampler(self.tg, self.state);
        pts.iter().map(|&p| sampler.sample(p[0], p[1])).collect()
    }

    #[inline]
    pub fn is_dry_land(&self, lon: f64, lat: f64, hint: usize) -> bool {
        is_dry_land_at_float32(&self.state.mesh, &self.state.cells, lon, lat, hint)
    }

    /// Unified inland test when nearest cell `c` is already known (avoids duplicate work on deep inland cells).
    #[inline]
    pub fn is_strictly_inland_at_cell(&self, p: Point2D, c: usize) -> bool {
        if self.deep_inland_cell[c] != 0 {
            return true;
        }
        self.is_dry_land(p[0], p[1], c)
            && self.water_boundary.is_inside_landmass(self.state, p)
            && self.water_boundary.containing_lake(self.state, p).is_none()
    }

    /// Unified inland test: strictly dry on Voronoi AND inside rendered `landmass_polygons`
    /// AND outside all rendered lake `polygon_rings`.
    #[inline]
    pub fn is_strictly_inland(&self, p: Point2D, hint: usize) -> bool {
        self.is_dry_land(p[0], p[1], hint)
            && self.water_boundary.is_inside_landmass(self.state, p)
            && self.water_boundary.containing_lake(self.state, p).is_none()
    }

    /// True iff `p` lies strictly inside the rendered target ocean or lake polygon.
    #[inline]
    pub fn is_inside_target_water(&self, p: Point2D, mouth_wid: i32) -> bool {
        self.water_boundary.is_inside_target_water(self.state, p, mouth_wid)
    }

    /// True iff Voronoi cell `c` lies within 2 graph hops of the ocean (`waterbody_id == 0`).
    #[inline]
    pub fn is_near_ocean_cell(&self, c: usize) -> bool {
        self.near_ocean_cell.get(c).copied().unwrap_or(0) != 0
    }

    #[inline]
    pub fn nearest_cell(&self, lon: f64, lat: f64, hint: usize) -> usize {
        let seed = if hint == 0 {
            let gx = (((lon - self.grid_min_lon) * self.grid_inv_dx).floor() as isize)
                .clamp(0, (self.grid_cols - 1) as isize) as usize;
            let gy = (((lat - self.grid_min_lat) * self.grid_inv_dy).floor() as isize)
                .clamp(0, (self.grid_rows - 1) as isize) as usize;
            self.cell_grid[gy * self.grid_cols + gx] as usize
        } else {
            hint
        };
        find_nearest_cell_in(&self.spatial_grid, &self.state.mesh, lon, lat, seed as f64)
    }

    /// Continuous depression-filled potential in meters with a tiny topological rank tie-breaker
    /// so flat filled plains still slope strictly downhill.
    pub fn sample_filled_potential(&self, lon: f64, lat: f64, hint: usize) -> f64 {
        let mesh = &self.state.mesh;
        let c = self.nearest_cell(lon, lat, hint);
        let mut w_sum = 0.0;
        let mut v_sum = 0.0;
        let add = |cell: usize, w_sum: &mut f64, v_sum: &mut f64| {
            let d = self.dist_m([lon, lat], [mesh.cell_lon[cell] as f64, mesh.cell_lat[cell] as f64]);
            let w = 1.0 / (d * d + 1.0e4);
            let pot = self.filled[cell] + (self.topo_rank[cell] as f64) * 1.0e-3;
            *w_sum += w;
            *v_sum += w * pot;
        };
        add(c, &mut w_sum, &mut v_sum);
        let s = mesh.cell_neighbor_offsets[c] as usize;
        let e = mesh.cell_neighbor_offsets[c + 1] as usize;
        for i in s..e {
            add(mesh.cell_neighbor_ids[i] as usize, &mut w_sum, &mut v_sum);
        }
        if w_sum > 0.0 { v_sum / w_sum } else { self.filled[c] }
    }

    /// Non-periodic multi-octave bank erodibility in `[0.35, 1.65]`.
    #[inline]
    pub fn erodibility_at(&self, lon: f64, lat: f64, scale_m: f64) -> f64 {
        let inv = 1.0 / scale_m.max(800.0);
        let x = lon * self.m_per_deg_lon(lat) * inv;
        let y = lat * self.m_per_deg_lat * inv;
        let n = self.erodibility_noise.fbm(x, y, 4);
        (1.0 + n * 0.72).clamp(0.35, 1.65)
    }

    /// Non-periodic fBm alluvial terrace half-width multiplier in `[0.42, 2.05]`.
    #[inline]
    pub fn terrace_belt_factor(&self, lon: f64, lat: f64) -> f64 {
        let inv = 1.0 / (self.avg_cell_spacing_m * 1.6).max(3000.0);
        let x = lon * self.m_per_deg_lon(lat) * inv;
        let y = lat * self.m_per_deg_lat * inv;
        (1.12 + self.belt_noise.fbm(x + 17.3, y - 9.1, 3) * 1.05).clamp(0.42, 2.05)
    }

    /// Non-periodic asymmetric bank offset factor in `[-1.0, 1.0]` for estuary/braid sculpting.
    #[inline]
    pub fn bank_roughness(&self, lon: f64, lat: f64, scale_m: f64, salt: f64) -> f64 {
        let inv = 1.0 / scale_m.max(400.0);
        let x = lon * self.m_per_deg_lon(lat) * inv + salt * 31.7;
        let y = lat * self.m_per_deg_lat * inv - salt * 19.3;
        self.bank_noise.fbm(x, y, 3).clamp(-1.0, 1.0)
    }

    /// Finds the exact coastline ring crossing for segment `p_in -> p_out` on rendered
    /// `landmass_polygons` (`mouth_wid == 0`) or lake `polygon_rings` (`mouth_wid >= 1`).
    /// Falls back ONLY to a forward-cone raycast (`dot >= 0.35`, never 20 km sideways jumps!).
    pub fn find_coastline_crossing(
        &self,
        p_in: Point2D,
        p_out: Point2D,
        mouth_wid: i32,
    ) -> Option<(Point2D, usize, usize)> {
        if let Some((_, pt, ri, si, _)) = self.water_boundary.exact_segment_crossing(self.state, p_in, p_out, mouth_wid) {
            return Some((pt, ri, si));
        }
        let m_lon = self.m_per_deg_lon(p_in[1]);
        let dx = (p_out[0] - p_in[0]) * m_lon;
        let dy = (p_out[1] - p_in[1]) * self.m_per_deg_lat;
        let dl = (dx * dx + dy * dy).sqrt();
        if dl < 1.0 {
            return None;
        }
        let max_d = (dl * 3.0).clamp(600.0, self.avg_cell_spacing_m * 0.85);
        self.water_boundary
            .raycast_shoreline(self.state, p_in, [dx / dl, dy / dl], max_d, 0.35, mouth_wid)
            .map(|(pt, ri, si, _, _)| (pt, ri, si))
    }
}

#[inline]
pub fn closest_point_on_segment(p: Point2D, a: Point2D, b: Point2D) -> Point2D {
    let dx = b[0] - a[0];
    let dy = b[1] - a[1];
    let len2 = dx * dx + dy * dy;
    if len2 <= 1e-18 {
        return a;
    }
    let t = (((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2).clamp(0.0, 1.0);
    [a[0] + dx * t, a[1] + dy * t]
}

#[inline]
pub fn segment_intersection(a: Point2D, b: Point2D, c: Point2D, d: Point2D) -> Option<(f64, Point2D)> {
    let r = [b[0] - a[0], b[1] - a[1]];
    let s = [d[0] - c[0], d[1] - c[1]];
    let denom = r[0] * s[1] - r[1] * s[0];
    if denom.abs() < 1e-15 {
        return None;
    }
    let qp = [c[0] - a[0], c[1] - a[1]];
    let t = (qp[0] * s[1] - qp[1] * s[0]) / denom;
    let u = (qp[0] * r[1] - qp[1] * r[0]) / denom;
    if (0.0..=1.0).contains(&t) && (0.0..=1.0).contains(&u) {
        Some((t, [a[0] + r[0] * t, a[1] + r[1] * t]))
    } else {
        None
    }
}

/// Returns true iff segment `a-b` properly intersects segment `c-d` (strictly interior).
#[inline]
pub fn segments_cross(a: Point2D, b: Point2D, c: Point2D, d: Point2D) -> bool {
    let r = [b[0] - a[0], b[1] - a[1]];
    let s = [d[0] - c[0], d[1] - c[1]];
    let denom = r[0] * s[1] - r[1] * s[0];
    if denom.abs() < 1e-15 {
        return false;
    }
    let qp = [c[0] - a[0], c[1] - a[1]];
    let t = (qp[0] * s[1] - qp[1] * s[0]) / denom;
    let u = (qp[0] * r[1] - qp[1] * r[0]) / denom;
    t > 1e-4 && t < 1.0 - 1e-4 && u > 1e-4 && u < 1.0 - 1e-4
}
