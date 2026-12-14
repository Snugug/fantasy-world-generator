//! Query methods (`near_waterfall`, `query_river_water`, `edge_hydro_cost`, `edge_hydro_cost_cached`)
//! on `RiverCrossingIndex`.

use super::river_crossing_index::{EdgeHydroCost, IndexedSeg, RiverCrossingIndex, RiverWaterHit, GRID_RES};
use crate::core::WorldState;
use crate::gen::det_math::det_cos;
use crate::gen::spline::Point2D;

const DEG_TO_RAD: f64 = std::f64::consts::PI / 180.0;

impl RiverCrossingIndex {
    /// Fast O(1)-grid early-exit check: true iff ANY grid bucket overlapping segment `(p0, p1)`
    /// padded by `pad_m + 120 m` contains at least one river segment or water polygon.
    #[inline]
    pub fn bbox_has_hydro(&self, p0: Point2D, p1: Point2D, pad_m: f64) -> bool {
        let mid_lat = (p0[1] + p1[1]) * 0.5;
        let cos_lat = det_cos(mid_lat * DEG_TO_RAD).max(0.15);
        let pad_eff = pad_m.max(0.0) + 120.0;
        let d_lat = pad_eff / self.m_per_deg_lat;
        let d_lon = pad_eff / (self.m_per_deg_lat * cos_lat);
        let gx0 = (((p0[0].min(p1[0]) - d_lon) - self.min_lon) * self.inv_dx)
            .floor()
            .clamp(0.0, (GRID_RES - 1) as f64) as usize;
        let gx1 = (((p0[0].max(p1[0]) + d_lon) - self.min_lon) * self.inv_dx)
            .floor()
            .clamp(0.0, (GRID_RES - 1) as f64) as usize;
        let gy0 = (((p0[1].min(p1[1]) - d_lat) - self.min_lat) * self.inv_dy)
            .floor()
            .clamp(0.0, (GRID_RES - 1) as f64) as usize;
        let gy1 = (((p0[1].max(p1[1]) + d_lat) - self.min_lat) * self.inv_dy)
            .floor()
            .clamp(0.0, (GRID_RES - 1) as f64) as usize;
        for gy in gy0..=gy1 {
            let row = gy * GRID_RES;
            for gx in gx0..=gx1 {
                if self.has_hydro_cell[row + gx] != 0 {
                    return true;
                }
            }
        }
        false
    }

    pub fn segment_crosses_river(&self, p0: Point2D, p1: Point2D, min_width_m: f64) -> bool {
        if !self.seg_bbox_hits_hydro(p0, p1, 0.0, min_width_m) {
            return false;
        }
        let cos_lat = det_cos((p0[1] + p1[1]) * 0.5 * DEG_TO_RAD).max(0.15);
        let dx = (p1[0] - p0[0]) * self.m_per_deg_lat * cos_lat;
        let dy = (p1[1] - p0[1]) * self.m_per_deg_lat;
        let len_m = (dx * dx + dy * dy).sqrt();
        let steps = ((len_m / 12.0).ceil() as usize).clamp(3, 256);
        for s in 1..steps {
            let t = s as f64 / steps as f64;
            if self
                .query_river_water(p0[0] + (p1[0] - p0[0]) * t, p0[1] + (p1[1] - p0[1]) * t, 0.0, min_width_m)
                .is_some()
            {
                return true;
            }
        }
        false
    }

    pub fn near_waterfall(&self, lon: f64, lat: f64, pad_m: f64) -> bool {
        if self.waterfalls.is_empty() {
            return false;
        }
        let cos_lat = det_cos(lat * DEG_TO_RAD).max(0.15);
        let m_lon = self.m_per_deg_lat * cos_lat;
        for wf in &self.waterfalls {
            let r_m = wf.excl_m + pad_m;
            let dy = (lat - wf.lat) * self.m_per_deg_lat;
            if dy.abs() > r_m {
                continue;
            }
            let dx = (lon - wf.lon) * m_lon;
            if dx * dx + dy * dy <= r_m * r_m {
                return true;
            }
        }
        false
    }

    /// Exact point-to-segment distance check against every waterfall exclusion disk (faster and
    /// strictly more accurate than discrete polyline stepping!).
    pub fn segment_near_waterfall(&self, p0: Point2D, p1: Point2D, pad_m: f64) -> bool {
        if self.waterfalls.is_empty() {
            return false;
        }
        let mid_lat = (p0[1] + p1[1]) * 0.5;
        let cos_lat = det_cos(mid_lat * DEG_TO_RAD).max(0.15);
        let m_lat = self.m_per_deg_lat;
        let m_lon = m_lat * cos_lat;
        let min_y = p0[1].min(p1[1]);
        let max_y = p0[1].max(p1[1]);
        let min_x = p0[0].min(p1[0]);
        let max_x = p0[0].max(p1[0]);
        for wf in &self.waterfalls {
            let r_m = wf.excl_m + pad_m;
            let r_lat = r_m / m_lat;
            if wf.lat < min_y - r_lat || wf.lat > max_y + r_lat {
                continue;
            }
            let r_lon = r_m / m_lon;
            if wf.lon < min_x - r_lon || wf.lon > max_x + r_lon {
                continue;
            }
            let (d_m, _) = dist_point_to_seg_m(wf.lon, wf.lat, p0, p1, m_lon, m_lat);
            if d_m <= r_m {
                return true;
            }
        }
        false
    }

    /// Queries whether `(lon, lat)` lies inside a river `water_polygon` (outside dry island holes)
    /// or within a river/channel width tube (`half_w + margin_m`, minimum width `min_width_m`).
    pub fn query_river_water(&self, lon: f64, lat: f64, margin_m: f64, min_width_m: f64) -> Option<RiverWaterHit> {
        let gx_c = ((lon - self.min_lon) * self.inv_dx).floor().clamp(0.0, (GRID_RES - 1) as f64) as usize;
        let gy_c = ((lat - self.min_lat) * self.inv_dy).floor().clamp(0.0, (GRID_RES - 1) as f64) as usize;
        let ci = gy_c * GRID_RES + gx_c;

        // Fast-path: when `margin_m <= 35 m`, every segment within `w*0.5 + margin_m` is guaranteed
        // to be present in `seg_cells[ci]` (segments are inserted padded by `w*0.65 + 40 m`).
        if margin_m <= 35.0 && self.has_hydro_cell[ci] == 0 {
            return None;
        }

        let mut poly_river_id: Option<u32> = None;
        let mut in_dry_island_of: Option<u32> = None;
        for &pi in &self.poly_cells[ci] {
            let p = &self.polys[pi as usize];
            if !p.outer.contains(lon, lat) {
                continue;
            }
            let in_isl = p.islands.iter().any(|isl| isl.contains(lon, lat));
            if in_isl {
                in_dry_island_of = Some(p.river_id);
            } else {
                poly_river_id = Some(p.river_id);
                break;
            }
        }

        if margin_m <= 35.0 && poly_river_id.is_none() && self.seg_cells[ci].is_empty() {
            return None;
        }

        let cos_lat = det_cos(lat * DEG_TO_RAD).max(0.15);
        let m_lon = self.m_per_deg_lat * cos_lat;
        let m_lat = self.m_per_deg_lat;

        let (gx0, gx1, gy0, gy1) = if margin_m <= 35.0 && poly_river_id.is_none() {
            (gx_c, gx_c, gy_c, gy_c)
        } else {
            let pad_m = margin_m.max(0.0) + 120.0;
            let d_lat = pad_m / m_lat;
            let d_lon = pad_m / m_lon;
            (
                (((lon - d_lon) - self.min_lon) * self.inv_dx).floor().clamp(0.0, (GRID_RES - 1) as f64) as usize,
                (((lon + d_lon) - self.min_lon) * self.inv_dx).floor().clamp(0.0, (GRID_RES - 1) as f64) as usize,
                (((lat - d_lat) - self.min_lat) * self.inv_dy).floor().clamp(0.0, (GRID_RES - 1) as f64) as usize,
                (((lat + d_lat) - self.min_lat) * self.inv_dy).floor().clamp(0.0, (GRID_RES - 1) as f64) as usize,
            )
        };

        let mut best_seg: Option<(f64, &IndexedSeg, Point2D)> = None;
        let inv_m_lon = 1.0 / m_lon;
        let inv_m_lat = 1.0 / m_lat;
        for gy in gy0..=gy1 {
            let row = gy * GRID_RES;
            for gx in gx0..=gx1 {
                let bucket = &self.seg_cells[row + gx];
                if bucket.is_empty() {
                    continue;
                }
                for &si in bucket {
                    let seg = &self.segs[si as usize];
                    let hit_by_poly = poly_river_id == Some(seg.river_id);
                    if !hit_by_poly {
                        if seg.width_m < min_width_m {
                            continue;
                        }
                        if let Some(isl_rid) = in_dry_island_of {
                            if seg.river_id == isl_rid {
                                continue;
                            }
                        }
                        let max_r = seg.width_m * 0.5 + margin_m;
                        if max_r < 0.0 {
                            continue;
                        }
                        let r_lat = max_r * inv_m_lat;
                        if lat < seg.bb[1] - r_lat || lat > seg.bb[3] + r_lat {
                            continue;
                        }
                        let r_lon = max_r * inv_m_lon;
                        if lon < seg.bb[0] - r_lon || lon > seg.bb[2] + r_lon {
                            continue;
                        }
                        let (d_m, proj) = dist_point_to_seg_m(lon, lat, seg.a, seg.b, m_lon, m_lat);
                        if d_m <= max_r && best_seg.is_none_or(|(bd, _, _)| d_m < bd) {
                            best_seg = Some((d_m, seg, proj));
                        }
                    } else {
                        let (d_m, proj) = dist_point_to_seg_m(lon, lat, seg.a, seg.b, m_lon, m_lat);
                        if best_seg.is_none_or(|(bd, _, _)| d_m < bd) {
                            best_seg = Some((d_m, seg, proj));
                        }
                    }
                }
            }
        }

        if let Some((d_m, seg, proj)) = best_seg {
            let eff_w = if poly_river_id == Some(seg.river_id) {
                seg.width_m.max(d_m * 2.1)
            } else {
                seg.width_m
            };
            return Some(RiverWaterHit {
                river_id: seg.river_id,
                width_m: eff_w,
                tangent: seg.tangent,
                axis_pt: proj,
            });
        }
        if let Some(rid) = poly_river_id {
            return Some(RiverWaterHit {
                river_id: rid,
                width_m: 180.0,
                tangent: [1.0, 0.0],
                axis_pt: [lon, lat],
            });
        }
        None
    }

    /// Cached per-mesh-half-edge `edge_hydro_cost` (O(1) on repeat A* / Dijkstra visits).
    #[inline]
    pub fn edge_hydro_cost_cached(&self, state: &WorldState, u: usize, v: usize, half_edge_idx: usize) -> EdgeHydroCost {
        {
            let cache = self.half_edge_hydro.borrow();
            if let Some(Some(hit)) = cache.get(half_edge_idx) {
                return *hit;
            }
        }
        let val = self.edge_hydro_cost(state, u, v);
        let mut cache = self.half_edge_hydro.borrow_mut();
        if cache.is_empty() {
            cache.resize(state.mesh.cell_neighbor_ids.len(), None);
        }
        if half_edge_idx < cache.len() {
            cache[half_edge_idx] = Some(val);
        }
        // Symmetric cache populate for twin half-edge `v -> u` (undirected segment has identical hydro cost).
        let offs = &state.mesh.cell_neighbor_offsets;
        if v + 1 < offs.len() {
            let s0 = offs[v] as usize;
            let s1 = offs[v + 1] as usize;
            for th in s0..s1 {
                if state.mesh.cell_neighbor_ids[th] as usize == u && th < cache.len() {
                    cache[th] = Some(val);
                    break;
                }
            }
        }
        val
    }

    /// Computes hydrographic crossing cost for Voronoi half-edge `(u, v)`: checks waterfall
    /// exclusion and counts distinct river/channel crossings (stems + braids + deltas).
    pub fn edge_hydro_cost(&self, state: &WorldState, u: usize, v: usize) -> EdgeHydroCost {
        let p0: Point2D = [state.mesh.cell_lon[u] as f64, state.mesh.cell_lat[u] as f64];
        let p1: Point2D = [state.mesh.cell_lon[v] as f64, state.mesh.cell_lat[v] as f64];
        if self.segment_near_waterfall(p0, p1, 0.0) {
            return EdgeHydroCost { near_waterfall: true, ..Default::default() };
        }
        if !self.bbox_has_hydro(p0, p1, 0.0) {
            return EdgeHydroCost::default();
        }
        let cos_lat = det_cos((p0[1] + p1[1]) * 0.5 * DEG_TO_RAD).max(0.15);
        let len_m = (((p1[0] - p0[0]) * self.m_per_deg_lat * cos_lat).powi(2)
            + ((p1[1] - p0[1]) * self.m_per_deg_lat).powi(2))
        .sqrt();
        let steps = ((len_m / 90.0).ceil() as usize).clamp(4, 36);
        let mut in_wet = false;
        let mut cur_max_w = 0.0f64;
        let mut cost = EdgeHydroCost::default();
        for s in 1..steps {
            let t = s as f64 / steps as f64;
            let x = p0[0] + (p1[0] - p0[0]) * t;
            let y = p0[1] + (p1[1] - p0[1]) * t;
            if let Some(hit) = self.query_river_water(x, y, 0.0, 14.0) {
                if !in_wet {
                    in_wet = true;
                    cur_max_w = hit.width_m;
                } else {
                    cur_max_w = cur_max_w.max(hit.width_m);
                }
            } else if in_wet {
                cost.channel_count += 1;
                cost.max_width_m = cost.max_width_m.max(cur_max_w);
                cost.total_width_m += cur_max_w;
                in_wet = false;
                cur_max_w = 0.0;
            }
        }
        if in_wet {
            cost.channel_count += 1;
            cost.max_width_m = cost.max_width_m.max(cur_max_w);
            cost.total_width_m += cur_max_w;
        }
        cost
    }
}

#[inline]
fn dist_point_to_seg_m(lon: f64, lat: f64, a: Point2D, b: Point2D, m_lon: f64, m_lat: f64) -> (f64, Point2D) {
    let abx = (b[0] - a[0]) * m_lon;
    let aby = (b[1] - a[1]) * m_lat;
    let apx = (lon - a[0]) * m_lon;
    let apy = (lat - a[1]) * m_lat;
    let ab2 = abx * abx + aby * aby;
    let t = if ab2 > 1e-6 { ((apx * abx + apy * aby) / ab2).clamp(0.0, 1.0) } else { 0.0 };
    let px = a[0] + (b[0] - a[0]) * t;
    let py = a[1] + (b[1] - a[1]) * t;
    let dx = (lon - px) * m_lon;
    let dy = (lat - py) * m_lat;
    ((dx * dx + dy * dy).sqrt(), [px, py])
}
