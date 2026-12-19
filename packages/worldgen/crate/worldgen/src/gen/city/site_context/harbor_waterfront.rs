//! The harbor waterfront at the chosen shore edge: its shore arc, the normal into the water and
//! the envelope's reach out to it (the harbor half of scan-shore-rings.ts).

use super::build_city_site_context_args::{BestShore, SiteBuild};
use super::get_world_water_index::HarborWaterfront;
use super::scan_shore_rings::or_one;
use crate::gen::city::geom_helpers::Pt;

/// A shore ring walked from the chosen edge, wrapping round its ends.
struct ShoreWalk<'r> {
    ring: &'r [Pt],
    edge_idx: usize,
    anchor: Pt,
    max_arc_r: f64,
    has_rivers: bool,
}

impl ShoreWalk<'_> {
    /// The ring vertex at `idx`, wrapped.
    fn at(&self, idx: isize) -> Pt {
        let n = self.ring.len() as isize;
        self.ring[(((idx % n) + n) % n) as usize]
    }
}

impl SiteBuild<'_> {
    /// The shore vertices from the chosen edge backwards (up to six), in ring order, stopping
    /// at the arc reach, a river or the clip box.
    fn shore_arc_behind(&self, walk: &ShoreWalk<'_>) -> Vec<Pt> {
        let (edge_idx, anchor, max_arc_r, has_rivers) = (walk.edge_idx, walk.anchor, walk.max_arc_r, walk.has_rivers);
        let n = walk.ring.len() as isize;
        let at = |idx: isize| walk.at(idx);
        let mut back_pts: Vec<Pt> = Vec::new();
        let mut step: isize = 0;
        while step >= -5 {
            let idx = (edge_idx as isize + step + n) % n;
            let p = at(idx);
            let prev = at((idx - 1 + n) % n);
            step -= 1;
            if crate::math::len2(p[0] - anchor[0], p[1] - anchor[1]) > max_arc_r {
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
        back_pts
    }

    /// The shore vertices from the chosen edge forwards (up to six), with the same stops.
    fn shore_arc_ahead(&self, walk: &ShoreWalk<'_>) -> Vec<Pt> {
        let (edge_idx, anchor, max_arc_r, has_rivers) = (walk.edge_idx, walk.anchor, walk.max_arc_r, walk.has_rivers);
        let n = walk.ring.len() as isize;
        let at = |idx: isize| walk.at(idx);
        let mut fwd_pts: Vec<Pt> = Vec::new();
        for step in 1..=6isize {
            let idx = (edge_idx as isize + step + n) % n;
            let p = at(idx);
            let next = at((idx + 1) % n);
            if crate::math::len2(p[0] - anchor[0], p[1] - anchor[1]) > max_arc_r {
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
        fwd_pts
    }

    /// The chosen edge's normal, turned to point from dry land into the ocean or lake.
    fn water_normal_at(&self, ring: &[Pt], edge_idx: usize, anchor: Pt) -> (f64, f64) {
        let n = ring.len() as isize;
        let edge_a = ring[edge_idx];
        let edge_b = ring[(edge_idx + 1) % n as usize];
        let edx = edge_b[0] - edge_a[0];
        let edy = edge_b[1] - edge_a[1];
        let elen = or_one(crate::math::len2(edx, edy));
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
        (nx, ny)
    }

    /// Build a short dry tangent arc around `clean_anchor` clear of river mouths
    /// (never falling back to an unclipped mouth-spanning coastline chord!).
    fn tangent_arc_at(&self, clean_anchor: Pt, (nx, ny): (f64, f64), has_rivers: bool) -> Vec<Pt> {
        let tx = -ny;
        let ty = nx;
        let mut pts = Vec::new();
        for off in [-45.0, 0.0, 45.0] {
            let px = clean_anchor[0] + tx * off;
            let py = clean_anchor[1] + ty * off;
            if !has_rivers || !self.q.is_in_river(px, py, 14.0) {
                pts.push([px, py]);
            }
        }
        if pts.len() >= 2 { pts } else { vec![clean_anchor] }
    }

    /// The waterfront at the found shore, if a shore arc of at least two points can be had.
    pub(super) fn harbor_waterfront_at(&self, found_shore: &BestShore, has_rivers: bool) -> Option<HarborWaterfront> {
        let BestShore { ring: ring_idx, edge_idx, anchor, is_ocean, .. } = *found_shore;
        let ring: &[Pt] =
            if is_ocean { &self.q.landmass_rings[ring_idx].ring } else { &self.q.lake_rings[ring_idx].ring };
        let max_arc_r = f64::max(480.0, self.base_radius_m * 0.85);
        let walk = ShoreWalk { ring, edge_idx, anchor, max_arc_r, has_rivers };
        let back_pts = self.shore_arc_behind(&walk);
        let fwd_pts = self.shore_arc_ahead(&walk);
        let mut arc: Vec<Pt> = back_pts;
        arc.extend_from_slice(&fwd_pts);
        let (nx, ny) = self.water_normal_at(ring, edge_idx, anchor);
        // Pull anchor 4m inland from raw coast polygon edge so docks straddle shoreline naturally
        let clean_anchor: Pt = if self.q.is_in_ocean_or_lake(anchor[0] - nx * 6.0, anchor[1] - ny * 6.0) {
            [anchor[0], anchor[1]]
        } else {
            [anchor[0] - nx * 4.0, anchor[1] - ny * 4.0]
        };
        let safe_arc: Vec<Pt> = if arc.len() >= 2 { arc } else { self.tangent_arc_at(clean_anchor, (nx, ny), has_rivers) };
        if safe_arc.len() >= 2 {
            Some(HarborWaterfront {
                is_ocean,
                shore_arc: safe_arc,
                anchor_point: clean_anchor,
                water_normal: [nx, ny],
                tangent_angle_rad: f64::atan2(-nx, ny),
            })
        } else {
            None
        }
    }

    /// Harbor settlements extend their urban perimeter cleanly out to the oceanfront!
    pub(super) fn extend_envelope_to_harbor(&mut self, anchor: Pt) {
        let anchor_dist = crate::math::len2(anchor[0], anchor[1]);
        if self.has_harbor && anchor_dist > 80.0 && !self.q.is_in_ocean_or_lake(0.0, 0.0) {
            let a_ux = anchor[0] / anchor_dist;
            let a_uy = anchor[1] / anchor_dist;
            let target_reach = f64::min(7_000.0, anchor_dist + 140.0);
            for v in self.envelope.iter_mut() {
                let [vx, vy] = *v;
                let vr = or_one(crate::math::len2(vx, vy));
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
                let r = crate::math::len2(x, y);
                s_r += r;
                if r > m_r {
                    m_r = r;
                }
            }
            self.base_radius_m = f64::min(7_000.0, f64::max(120.0, s_r / self.envelope.len() as f64));
            self.max_extent_m = f64::min(7_400.0, f64::max(self.base_radius_m * 1.35, m_r * 1.15));
        }
    }
}
