//! Port of packages/generator/src/city/site-context/scan-shore-rings.ts.

use super::build_city_site_context_args::{BestShore, SiteBuild};
use super::get_world_water_index::{HarborWaterfront, LocalRiverRun};
use crate::core::SettlementTerrainFeature;
use crate::gen::city::geom_helpers::{ring_bbox, Pt};
use fmg_js::math;

/// `x || 1` for a length.
#[inline]
pub(crate) fn or_one(x: f64) -> f64 {
    if fmg_js::truthy(x) {
        x
    } else {
        1.0
    }
}

impl SiteBuild<'_> {
    /// `scanShoreRings(rings, isOcean, riverMouthClearM)`: `rings` is `landmassRings` when `isOcean`, else `lakeRings`.
    fn scan_shore_rings(&self, is_ocean: bool, river_mouth_clear_m: f64, best_shore: &mut Option<BestShore>) {
        let rings = if is_ocean { &self.q.landmass_rings } else { &self.q.lake_rings };
        let local_river_runs = &self.q.local_river_runs;
        let shore_search_r_sq = self.shore_search_r_sq;
        for (ri, item) in rings.iter().enumerate() {
            let ring = &item.ring;
            let n = ring.len();
            for i in 0..n {
                let a = ring[i];
                let b = ring[(i + 1) % n];
                if self.is_on_box_edge(a, b) {
                    continue;
                }
                let dx = b[0] - a[0];
                let dy = b[1] - a[1];
                let l2 = dx * dx + dy * dy;
                if l2 < 1e-4 {
                    continue;
                }
                let u_closest = fmg_js::max(0.0, fmg_js::min(1.0, (-a[0] * dx - a[1] * dy) / l2));
                let near_x = a[0] + u_closest * dx;
                let near_y = a[1] + u_closest * dy;
                if near_x * near_x + near_y * near_y > shore_search_r_sq * 1.44 {
                    continue;
                }

                if river_mouth_clear_m <= 0.0 || local_river_runs.is_empty() {
                    let d_sq = near_x * near_x + near_y * near_y;
                    if d_sq <= shore_search_r_sq && best_shore.as_ref().is_none_or(|bs| d_sq < bs.dist_sq) {
                        *best_shore = Some(BestShore { ring: ri, edge_idx: i, anchor: [near_x, near_y], dist_sq: d_sq, is_ocean });
                    }
                    continue;
                }
                // Sample along shoreline edge so long coastal segments flanking a river mouth are found cleanly
                let edge_len = l2.sqrt();
                let samples = fmg_js::max(2.0, fmg_js::min(20.0, (edge_len / 55.0).ceil()));
                let mut s = 0.0;
                while s <= samples {
                    let t = s / samples;
                    let cx_pt = a[0] + t * dx;
                    let cy_pt = a[1] + t * dy;
                    let d_sq = cx_pt * cx_pt + cy_pt * cy_pt;
                    s += 1.0;
                    if d_sq > shore_search_r_sq {
                        continue;
                    }
                    if best_shore.as_ref().is_some_and(|bs| d_sq >= bs.dist_sq) {
                        continue;
                    }
                    if self.q.is_in_river(cx_pt, cy_pt, river_mouth_clear_m) {
                        continue;
                    }
                    *best_shore = Some(BestShore { ring: ri, edge_idx: i, anchor: [cx_pt, cy_pt], dist_sq: d_sq, is_ocean });
                }
            }
        }
    }

    /// Part of `buildCitySiteContext`: `scanShoreRings`, `harborWaterfront`, `envMinX`, `envMinY`, `envMaxX`, `envMaxY` and what goes with them.
    pub(crate) fn city_site_context_scan_shore_rings(&mut self) {
        let settlement = self.settlement;
        if !self.q.full_box_dry_land {
            // Keep ocean/lake port docks & breakwaters clear of river mouths (relaxing only if no open coast exists)
            let mouth_clears: &[f64] = if !self.q.local_river_runs.is_empty() { &[220.0, 120.0, 48.0, 0.0] } else { &[0.0] };
            let mut best = self.best_shore.take();
            for &clear_m in mouth_clears {
                self.scan_shore_rings(true, clear_m, &mut best);
                self.scan_shore_rings(false, clear_m, &mut best);
                if best.is_some() {
                    break;
                }
            }
            self.best_shore = best;
        }
        self.harbor_waterfront = None;
        let has_rivers = !self.q.local_river_runs.is_empty() || !self.q.local_river_polys.is_empty();
        if let Some(found_shore) = self.best_shore {
            let BestShore { ring: ring_idx, edge_idx, anchor, is_ocean, .. } = found_shore;
            let ring: &[Pt] =
                if is_ocean { &self.q.landmass_rings[ring_idx].ring } else { &self.q.lake_rings[ring_idx].ring };
            let n = ring.len() as isize;
            let at = |idx: isize| -> Pt { ring[(((idx % n) + n) % n) as usize] };
            let max_arc_r = fmg_js::max(480.0, self.base_radius_m * 0.85);
            let mut back_pts: Vec<Pt> = Vec::new();
            let mut step: isize = 0;
            while step >= -5 {
                let idx = (edge_idx as isize + step + n) % n;
                let p = at(idx);
                let prev = at((idx - 1 + n) % n);
                step -= 1;
                if math::hypot2(p[0] - anchor[0], p[1] - anchor[1]) > max_arc_r {
                    break;
                }
                if has_rivers && self.q.is_in_river(p[0], p[1], 18.0) {
                    break;
                }
                back_pts.push([p[0], p[1]]);
                if self.is_on_box_edge(prev, p) && !back_pts.is_empty() {
                    break;
                }
            }
            back_pts.reverse();
            let mut fwd_pts: Vec<Pt> = Vec::new();
            for step in 1..=6isize {
                let idx = (edge_idx as isize + step + n) % n;
                let p = at(idx);
                let next = at((idx + 1) % n);
                if math::hypot2(p[0] - anchor[0], p[1] - anchor[1]) > max_arc_r {
                    break;
                }
                if has_rivers && self.q.is_in_river(p[0], p[1], 18.0) {
                    break;
                }
                fwd_pts.push([p[0], p[1]]);
                if step < 6 && self.is_on_box_edge(p, next) && !fwd_pts.is_empty() {
                    break;
                }
            }
            let mut arc: Vec<Pt> = back_pts;
            arc.extend_from_slice(&fwd_pts);
            let edge_a = ring[edge_idx];
            let edge_b = ring[(edge_idx + 1) % n as usize];
            let edx = edge_b[0] - edge_a[0];
            let edy = edge_b[1] - edge_a[1];
            let elen = or_one(math::hypot2(edx, edy));
            let mut nx = -edy / elen;
            let mut ny = edx / elen;
            // Verify normal points from dry land directly into ocean/lake water
            let test_pos = self.q.is_in_ocean_or_lake(anchor[0] + nx * 18.0, anchor[1] + ny * 18.0);
            let test_neg = self.q.is_in_ocean_or_lake(anchor[0] - nx * 18.0, anchor[1] - ny * 18.0);
            if !test_pos && test_neg {
                nx = -nx;
                ny = -ny;
            } else if test_pos == test_neg {
                let far_pos = self.q.is_in_ocean_or_lake(anchor[0] + nx * 48.0, anchor[1] + ny * 48.0);
                let far_neg = self.q.is_in_ocean_or_lake(anchor[0] - nx * 48.0, anchor[1] - ny * 48.0);
                if !far_pos && far_neg {
                    nx = -nx;
                    ny = -ny;
                }
            }
            // Pull anchor 4m inland from raw coast polygon edge so docks straddle shoreline naturally
            let clean_anchor: Pt = if self.q.is_in_ocean_or_lake(anchor[0] - nx * 6.0, anchor[1] - ny * 6.0) {
                [anchor[0], anchor[1]]
            } else {
                [anchor[0] - nx * 4.0, anchor[1] - ny * 4.0]
            };
            self.harbor_waterfront = Some(HarborWaterfront {
                is_ocean,
                shore_arc: if arc.len() >= 2 { arc } else { vec![edge_a, edge_b] },
                anchor_point: clean_anchor,
                water_normal: [nx, ny],
                tangent_angle_rad: math::atan2(-nx, ny),
            });

            // Harbor settlements extend their urban perimeter cleanly out to the oceanfront!
            let anchor_dist = math::hypot2(anchor[0], anchor[1]);
            if self.has_harbor && anchor_dist > 80.0 && !self.q.is_in_ocean_or_lake(0.0, 0.0) {
                let a_ux = anchor[0] / anchor_dist;
                let a_uy = anchor[1] / anchor_dist;
                let target_reach = fmg_js::min(7_000.0, anchor_dist + 140.0);
                for v in self.envelope.iter_mut() {
                    let [vx, vy] = *v;
                    let vr = or_one(math::hypot2(vx, vy));
                    let dot = (vx / vr) * a_ux + (vy / vr) * a_uy;
                    if dot <= 0.28 || vr >= target_reach {
                        continue;
                    }
                    let blend = (dot - 0.28) / 0.72;
                    let new_r = vr + (target_reach - vr) * blend;
                    *v = [(vx / vr) * new_r, (vy / vr) * new_r];
                }
                let mut s_r = 0.0;
                let mut m_r = 0.0;
                for &[x, y] in &self.envelope {
                    let r = math::hypot2(x, y);
                    s_r += r;
                    if r > m_r {
                        m_r = r;
                    }
                }
                self.base_radius_m = fmg_js::min(7_000.0, fmg_js::max(120.0, s_r / self.envelope.len() as f64));
                self.max_extent_m = fmg_js::min(7_400.0, fmg_js::max(self.base_radius_m * 1.35, m_r * 1.15));
            }
        } else if (self.has_harbor || settlement.physical_form.terrain_features.contains(&SettlementTerrainFeature::RiverCrossing))
            && has_rivers
        {
            // Prefer real curving bank polygon edges when present (estuaries, braided corridors, wide trunks).
            let mut best_poly_bank: Option<(Pt, Pt, f64, f64, f64)> = None;
            for poly in &self.q.local_river_polys {
                let rings = std::iter::once(&poly.outer).chain(poly.islands.iter());
                for item in rings {
                    let ring = &item.ring;
                    let n = ring.len();
                    if n < 3 {
                        continue;
                    }
                    for i in 0..n {
                        let a = ring[i];
                        let b = ring[(i + 1) % n];
                        if self.is_on_box_edge(a, b) {
                            continue;
                        }
                        let dx = b[0] - a[0];
                        let dy = b[1] - a[1];
                        let l2 = dx * dx + dy * dy;
                        if l2 < 4.0 {
                            continue;
                        }
                        let u = fmg_js::max(0.0, fmg_js::min(1.0, (-a[0] * dx - a[1] * dy) / l2));
                        let px = a[0] + u * dx;
                        let py = a[1] + u * dy;
                        let d_sq = px * px + py * py;
                        if d_sq > self.shore_search_r_sq * 1.44 {
                            continue;
                        }
                        if best_poly_bank.is_none_or(|b| d_sq < b.4) {
                            let l = l2.sqrt();
                            best_poly_bank = Some(([px, py], [dx / l, dy / l], a[0], a[1], d_sq));
                        }
                    }
                }
            }
            if let Some((pt, [ux, uy], _, _, _)) = best_poly_bank {
                let mut water_nx = -uy;
                let mut water_ny = ux;
                let pos_wet = self.q.is_in_river(pt[0] + water_nx * 8.0, pt[1] + water_ny * 8.0, 0.0);
                let neg_wet = self.q.is_in_river(pt[0] - water_nx * 8.0, pt[1] - water_ny * 8.0, 0.0);
                if !pos_wet && neg_wet {
                    water_nx = -water_nx;
                    water_ny = -water_ny;
                }
                let bank_pt = [pt[0] - water_nx * 3.0, pt[1] - water_ny * 3.0];
                self.harbor_waterfront = Some(HarborWaterfront {
                    is_ocean: false,
                    shore_arc: vec![[bank_pt[0] - ux * 80.0, bank_pt[1] - uy * 80.0], bank_pt, [bank_pt[0] + ux * 80.0, bank_pt[1] + uy * 80.0]],
                    anchor_point: bank_pt,
                    water_normal: [water_nx, water_ny],
                    tangent_angle_rad: math::atan2(-water_nx, water_ny),
                });
            } else {
            // River port / wharf along nearest navigable river bank
            struct BestRiv<'r> {
                run: &'r LocalRiverRun,
                pt: Pt,
                ux: f64,
                uy: f64,
                d_sq: f64,
            }
            let mut best_riv: Option<BestRiv> = None;
            for run in &self.q.local_river_runs {
                for w in run.pts.windows(2) {
                    let a = w[0];
                    let b = w[1];
                    let dx = b[0] - a[0];
                    let dy = b[1] - a[1];
                    let l2 = dx * dx + dy * dy;
                    if l2 < 1e-4 {
                        continue;
                    }
                    let u = fmg_js::max(0.0, fmg_js::min(1.0, (-a[0] * dx - a[1] * dy) / l2));
                    let px = a[0] + u * dx;
                    let py = a[1] + u * dy;
                    let d_sq = px * px + py * py;
                    if best_riv.as_ref().is_none_or(|br| d_sq < br.d_sq) {
                        let l = l2.sqrt();
                        best_riv = Some(BestRiv { run, pt: [px, py], ux: dx / l, uy: dy / l, d_sq });
                    }
                }
            }
            if let Some(BestRiv { run, pt, ux, uy, .. }) = best_riv {
                // Pick the riverbank closest to settlement center (fallback: left normal)
                let mut dry_nx = -uy;
                let mut dry_ny = ux;
                if pt[0] * dry_nx + pt[1] * dry_ny > 0.0 {
                    dry_nx = -dry_nx;
                    dry_ny = -dry_ny;
                }
                let bank_x = pt[0] + dry_nx * run.half_width_m;
                let bank_y = pt[1] + dry_ny * run.half_width_m;
                let water_nx = -dry_nx;
                let water_ny = -dry_ny;
                self.harbor_waterfront = Some(HarborWaterfront {
                    is_ocean: false,
                    shore_arc: vec![[bank_x - ux * 80.0, bank_y - uy * 80.0], [bank_x, bank_y], [bank_x + ux * 80.0, bank_y + uy * 80.0]],
                    anchor_point: [bank_x, bank_y],
                    water_normal: [water_nx, water_ny],
                    tangent_angle_rad: math::atan2(-water_nx, water_ny),
                });
            }
            }
        }
        let [env_min_x, env_min_y, env_max_x, env_max_y] = ring_bbox(&self.envelope);
        self.q.env_min_x = env_min_x;
        self.q.env_min_y = env_min_y;
        self.q.env_max_x = env_max_x;
        self.q.env_max_y = env_max_y;
        // Extract incoming regional land roads, rail corridors, airship & teleportation bearings
        self.probe_dist = fmg_js::min(self.base_radius_m * 0.4, 250.0);
        self.has_rail_endpoint = false;
    }
}
