//! Coastal and lake shoreline scanning for harbor siting and envelope bounds setup.

use super::site_build::{BestShore, SiteBuild};
use crate::core::SettlementTerrainFeature;
use crate::gen::city::geom_helpers::{ring_bbox, Pt};

/// `x || 1` for a length.
#[inline]
pub(crate) fn or_one(x: f64) -> f64 {
    if x != 0.0 && !x.is_nan() { x } else { 1.0 }
}

/// One shoreline edge under scan: which ring and edge it is, where it starts and how it runs.
struct ShoreEdge {
    ring: usize,
    edge_idx: usize,
    is_ocean: bool,
    a: Pt,
    dx: f64,
    dy: f64,
    /// The edge's squared length.
    l2: f64,
}

impl SiteBuild<'_> {
    fn dry_path_crosses_river(&self, from: Pt, to: Pt) -> bool {
        if self.q.local_river_runs.is_empty() && self.q.local_river_polys.is_empty() {
            return false;
        }
        let d = crate::math::len2(to[0] - from[0], to[1] - from[1]);
        let steps = ((d / 20.0).ceil() as usize).clamp(3, 80);
        for s in 1..steps {
            let t = s as f64 / steps as f64;
            let x = from[0] + (to[0] - from[0]) * t;
            let y = from[1] + (to[1] - from[1]) * t;
            if self.q.is_in_river(x, y, 0.0) {
                return true;
            }
        }
        false
    }

    /// Sample along shoreline edge so long coastal segments flanking a river mouth are found cleanly
    fn sample_shore_edge(&self, edge: &ShoreEdge, river_mouth_clear_m: f64, best_shore: &mut Option<BestShore>) {
        let ShoreEdge { ring: ri, edge_idx: i, is_ocean, a, dx, dy, l2 } = *edge;
        let shore_search_r_sq = self.shore_search_r_sq;
        let [cx0, cy0] = self.q.center;
        let edge_len = l2.sqrt();
        let samples = crate::math::clamp_nan_hi((edge_len / 55.0).ceil(), 2.0, 20.0);
        let mut s = 0.0;
        while s <= samples {
            let t = s / samples;
            let cx_pt = a[0] + t * dx;
            let cy_pt = a[1] + t * dy;
            let d_sq = (cx_pt - cx0) * (cx_pt - cx0) + (cy_pt - cy0) * (cy_pt - cy0);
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
            // Enforce same-bank dry connectivity: never jump across a river onto an empty far-bank cape!
            if !self.q.same_bank_as_center(cx_pt, cy_pt) && self.dry_path_crosses_river([cx0, cy0], [cx_pt, cy_pt]) {
                continue;
            }
            *best_shore = Some(BestShore { ring: ri, edge_idx: i, anchor: [cx_pt, cy_pt], dist_sq: d_sq, is_ocean });
        }
    }

    /// `scanShoreRings(rings, isOcean, riverMouthClearM)`: `rings` is `landmassRings` when `isOcean`, else `lakeRings`.
    fn scan_shore_rings(&self, is_ocean: bool, river_mouth_clear_m: f64, best_shore: &mut Option<BestShore>) {
        let rings = if is_ocean { &self.q.landmass_rings } else { &self.q.lake_rings };
        let has_rivers = !self.q.local_river_runs.is_empty() || !self.q.local_river_polys.is_empty();
        let shore_search_r_sq = self.shore_search_r_sq;
        let [cx0, cy0] = self.q.center;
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
                let u_closest = crate::math::clamp_nan_hi(((cx0 - a[0]) * dx + (cy0 - a[1]) * dy) / l2, 0.0, 1.0);
                let near_x = a[0] + u_closest * dx;
                let near_y = a[1] + u_closest * dy;
                let near_d_sq = (near_x - cx0) * (near_x - cx0) + (near_y - cy0) * (near_y - cy0);
                if near_d_sq > shore_search_r_sq * 1.44 {
                    continue;
                }

                if river_mouth_clear_m <= 0.0 || !has_rivers {
                    if near_d_sq <= shore_search_r_sq
                        && best_shore.as_ref().is_none_or(|bs| near_d_sq < bs.dist_sq)
                        && (!has_rivers
                            || (self.q.same_bank_as_center(near_x, near_y)
                                && !self.dry_path_crosses_river([cx0, cy0], [near_x, near_y])))
                    {
                        *best_shore = Some(BestShore { ring: ri, edge_idx: i, anchor: [near_x, near_y], dist_sq: near_d_sq, is_ocean });
                    }
                    continue;
                }
                self.sample_shore_edge(&ShoreEdge { ring: ri, edge_idx: i, is_ocean, a, dx, dy, l2 }, river_mouth_clear_m, best_shore);
            }
        }
    }

    /// The nearest usable ocean or lake shore, searched with ever smaller river-mouth clearance.
    fn find_best_shore(&mut self, has_rivers: bool) {
        // Keep ocean/lake port docks & breakwaters strictly clear of river mouths (never relaxing to 0.0).
        let mouth_clears: &[f64] = if has_rivers { &[220.0, 120.0, 48.0, 18.0] } else { &[0.0] };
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

    /// Scans ocean/lake shorelines for a harbor waterfront (or river wharf fallback), records the
    /// city envelope bounding box, and initializes corridor scan defaults.
    pub(crate) fn survey_harbor_and_shoreline(&mut self) {
        let settlement = self.settlement;
        let has_rivers = !self.q.local_river_runs.is_empty() || !self.q.local_river_polys.is_empty();
        if !self.q.full_box_dry_land {
            self.find_best_shore(has_rivers);
        }
        self.harbor_waterfront = None;
        if let Some(found_shore) = self.best_shore {
            self.harbor_waterfront = self.harbor_waterfront_at(&found_shore, has_rivers);
            self.extend_envelope_to_harbor(found_shore.anchor);
        } else if (self.has_harbor || settlement.physical_form.terrain_features.contains(&SettlementTerrainFeature::RiverCrossing))
            && has_rivers
        {
            self.resolve_same_bank_river_wharf();
        }
        let [env_min_x, env_min_y, env_max_x, env_max_y] = ring_bbox(&self.envelope);
        self.q.env_min_x = env_min_x;
        self.q.env_min_y = env_min_y;
        self.q.env_max_x = env_max_x;
        self.q.env_max_y = env_max_y;
        // Extract incoming regional land roads, rail corridors, airship & teleportation bearings
        self.probe_dist = f64::min(self.base_radius_m * 0.4, 250.0);
        self.has_rail_endpoint = false;
    }
}
