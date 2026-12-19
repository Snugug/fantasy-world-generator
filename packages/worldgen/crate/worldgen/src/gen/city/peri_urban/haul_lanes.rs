//! Peri-urban unpaved haul/access lanes (`CityPeriUrbanBelt.streets`) connecting every outer
//! extractive (`QuarryPit`, `IndustrialYard`, `SaltPan`) parcel cleanly to the road network, plus
//! exact-width riparian dry-land helpers.

use super::build_peri_urban_belt_args::PeriUrbanBelt;
use crate::core::{dequantize_city_meters, encode_meter_polyline, CityGroundKind, CityStreetSegment, CityStreetTier};
use crate::gen::city::geom_helpers::{dist_point_to_segment_sq, Pt};
use crate::gen::city::station_layout::on_station_footprint;

pub fn min_dist_to_segs(x: f64, y: f64, segs: &[[f64; 4]]) -> f64 {
    let mut best_sq = f64::INFINITY;
    for s in segs {
        let d2 = dist_point_to_segment_sq(x, y, s[0], s[1], s[2], s[3]);
        if d2 < best_sq {
            best_sq = d2;
        }
    }
    if best_sq < f64::INFINITY {
        best_sq.sqrt()
    } else {
        f64::INFINITY
    }
}

/// A candidate haul lane: its length, where it leaves the ring, and where it joins a road.
type HaulLink = (f64, Pt, Pt);

fn nearest_point_on_seg(px: f64, py: f64, s: &[f64; 4]) -> (Pt, f64) {
    let dx = s[2] - s[0];
    let dy = s[3] - s[1];
    let l2 = dx * dx + dy * dy;
    let t = if l2 > 1e-6 { (((px - s[0]) * dx + (py - s[1]) * dy) / l2).clamp(0.0, 1.0) } else { 0.0 };
    let nx = s[0] + dx * t;
    let ny = s[1] + dy * t;
    ([nx, ny], crate::math::len2(px - nx, py - ny))
}

impl PeriUrbanBelt<'_, '_> {
    pub fn is_point_corridor_blocked(&self, x: f64, y: f64, extra_r: f64) -> bool {
        if on_station_footprint(self.ctx.station.as_ref(), x, y, extra_r + 14.0, false) {
            return true;
        }
        for s in &self.corridor_segs {
            let r = s[4] + extra_r;
            if dist_point_to_segment_sq(x, y, s[0], s[1], s[2], s[3]) < r * r {
                return true;
            }
        }
        // Keep peri-urban buildings clear of all rail corridors & spurs even though ground tiles seamlessly!
        let rail_clear = 9.0 + extra_r;
        let rail_clear_sq = rail_clear * rail_clear;
        for line in &self.rail_lines {
            for s in line {
                if dist_point_to_segment_sq(x, y, s[0], s[1], s[2], s[3]) < rail_clear_sq {
                    return true;
                }
            }
        }
        false
    }

    /// Exact-stream-width dry-land test for peri-urban field parcels (using true stream half-width
    /// without the 9 m urban floor so 8–10 m streams never carve 200 m blank trenches!).
    pub fn is_pt_peri_dry(&self, x: f64, y: f64, margin_m: f64) -> bool {
        let ctx = self.ctx;
        !ctx.is_in_ocean_or_lake(x, y) && !ctx.is_in_river_exact(x, y, margin_m) && ctx.is_on_allowed_bank(x, y)
    }

    pub fn is_poly_peri_dry(&self, poly: &[Pt], margin_m: f64) -> bool {
        let n = poly.len();
        if n < 3 {
            return false;
        }
        let (mut sx, mut sy) = (0.0, 0.0);
        for i in 0..n {
            let a = poly[i];
            let b = poly[(i + 1) % n];
            sx += a[0];
            sy += a[1];
            if !self.is_pt_peri_dry(a[0], a[1], margin_m) {
                return false;
            }
            if !self.is_pt_peri_dry((a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5, margin_m) {
                return false;
            }
        }
        self.is_pt_peri_dry(sx / n as f64, sy / n as f64, margin_m)
    }

    fn segment_is_dry_haul(&self, a: Pt, b: Pt) -> bool {
        let d = crate::math::len2(b[0] - a[0], b[1] - a[1]);
        let steps = ((d / 16.0).ceil() as usize).clamp(2, 56);
        for s in 1..steps {
            let t = s as f64 / steps as f64;
            let x = a[0] + (b[0] - a[0]) * t;
            let y = a[1] + (b[1] - a[1]) * t;
            if !self.is_pt_peri_dry(x, y, 0.5) {
                return false;
            }
            if on_station_footprint(self.ctx.station.as_ref(), x, y, 6.0, false) {
                return false;
            }
        }
        true
    }

    /// The rings of every extractive ground area, each with its priority (quarry pits, salt pans, yards).
    fn haul_target_rings(&self) -> Vec<(u8, Vec<Pt>)> {
        let mut target_rings: Vec<(u8, Vec<Pt>)> = Vec::new();
        for ga in &self.ground_areas {
            let prio = match ga.kind {
                CityGroundKind::QuarryPit => 0u8,
                CityGroundKind::SaltPan => 1u8,
                CityGroundKind::IndustrialYard => 2u8,
                _ => continue,
            };
            let n = ga.ring.len() >> 1;
            if n < 3 {
                continue;
            }
            let pts: Vec<Pt> = (0..n)
                .map(|i| [dequantize_city_meters(ga.ring[i * 2] as f64), dequantize_city_meters(ga.ring[i * 2 + 1] as f64)])
                .collect();
            target_rings.push((prio, pts));
        }
        target_rings
    }

    /// Every road, street and gate segment a haul lane may join.
    fn haul_candidate_segs(&self) -> Vec<[f64; 4]> {
        let mut candidate_segs: Vec<[f64; 4]> = self.road_segs.clone();
        for st in &self.streets.raw_lines {
            if matches!(
                st.tier,
                CityStreetTier::Arterial | CityStreetTier::Secondary | CityStreetTier::Causeway | CityStreetTier::Alley
            ) {
                for w in st.pts.windows(2) {
                    candidate_segs.push([w[0][0], w[0][1], w[1][0], w[1][1]]);
                }
            }
        }
        for g in &self.ctx.road_gate_entries {
            candidate_segs.push([g.pos[0] - 2.0, g.pos[1], g.pos[0] + 2.0, g.pos[1]]);
        }
        candidate_segs
    }

    /// The shortest dry straight link from `ring` to a candidate segment (length 0 when the ring already
    /// touches one), and the nearest links that would need a detour.
    fn nearest_haul_links(&self, ring: &[Pt], candidate_segs: &[[f64; 4]]) -> (Option<HaulLink>, Vec<HaulLink>) {
        let mut best_direct: Option<HaulLink> = None;
        let mut fallback_cands: Vec<HaulLink> = Vec::new();
        for &v in ring {
            for s in candidate_segs {
                let (rp, d) = nearest_point_on_seg(v[0], v[1], s);
                if d < 20.0 {
                    best_direct = Some((0.0, v, rp));
                    break;
                }
                if d > 2600.0 {
                    continue;
                }
                if !self.is_pt_peri_dry(rp[0], rp[1], 0.0) {
                    continue;
                }
                if best_direct.is_none_or(|(bd, _, _)| d < bd) && self.segment_is_dry_haul(v, rp) {
                    best_direct = Some((d, v, rp));
                } else if fallback_cands.len() < 48 || fallback_cands.last().is_some_and(|(ld, _, _)| d < *ld) {
                    fallback_cands.push((d, v, rp));
                    if fallback_cands.len() > 64 {
                        fallback_cands.sort_by(|a, b| a.0.total_cmp(&b.0));
                        fallback_cands.truncate(24);
                    }
                }
            }
            if best_direct.is_some_and(|(d, _, _)| d == 0.0) {
                break;
            }
        }
        (best_direct, fallback_cands)
    }

    /// A dry lane with one elbow set off to either side of a straight link.
    fn one_elbow_detour(&self, distinct: &[HaulLink]) -> Option<Vec<Pt>> {
        for &(_, start_pt, end_pt) in distinct {
            let dx = end_pt[0] - start_pt[0];
            let dy = end_pt[1] - start_pt[1];
            let l = crate::math::len2(dx, dy).max(1.0);
            let (nx, ny) = (-dy / l, dx / l);
            for &off in &[35.0, 80.0, 145.0, 230.0, 340.0, 480.0] {
                for sgn in [1.0, -1.0] {
                    let wp = [
                        (start_pt[0] + end_pt[0]) * 0.5 + nx * off * sgn,
                        (start_pt[1] + end_pt[1]) * 0.5 + ny * off * sgn,
                    ];
                    if self.is_pt_peri_dry(wp[0], wp[1], 1.0)
                        && self.segment_is_dry_haul(start_pt, wp)
                        && self.segment_is_dry_haul(wp, end_pt)
                    {
                        return Some(vec![start_pt, wp, end_pt]);
                    }
                }
            }
        }
        None
    }

    /// 2-elbow dry arc detour around urban edge / stream head if 1-elbow failed.
    fn two_elbow_arc_detour(&self, distinct: &[HaulLink]) -> Option<Vec<Pt>> {
        for &(_, start_pt, end_pt) in distinct.iter().take(6) {
            let [cx, cy] = self.center;
            let a0 = f64::atan2(start_pt[1] - cy, start_pt[0] - cx);
            let a1 = f64::atan2(end_pt[1] - cy, end_pt[0] - cx);
            let mut da = a1 - a0;
            while da > std::f64::consts::PI {
                da -= std::f64::consts::TAU;
            }
            while da < -std::f64::consts::PI {
                da += std::f64::consts::TAU;
            }
            let r0 = crate::math::len2(start_pt[0] - cx, start_pt[1] - cy);
            let r1 = crate::math::len2(end_pt[0] - cx, end_pt[1] - cy);
            for &r_mult in &[1.0, 1.18, 0.85] {
                let r_mid = ((r0 + r1) * 0.5 * r_mult).max(self.mean_urban_r + 24.0);
                let wp1 = [cx + f64::cos(a0 + da * 0.33) * r_mid, cy + f64::sin(a0 + da * 0.33) * r_mid];
                let wp2 = [cx + f64::cos(a0 + da * 0.67) * r_mid, cy + f64::sin(a0 + da * 0.67) * r_mid];
                if self.is_pt_peri_dry(wp1[0], wp1[1], 1.0)
                    && self.is_pt_peri_dry(wp2[0], wp2[1], 1.0)
                    && self.segment_is_dry_haul(start_pt, wp1)
                    && self.segment_is_dry_haul(wp1, wp2)
                    && self.segment_is_dry_haul(wp2, end_pt)
                {
                    return Some(vec![start_pt, wp1, wp2, end_pt]);
                }
            }
        }
        None
    }

    /// A dry detour to one of the nearest distinct road points, for a ring with no dry straight link.
    fn dry_haul_detour(&self, mut fallback_cands: Vec<HaulLink>) -> Option<Vec<Pt>> {
        fallback_cands.sort_by(|a, b| a.0.total_cmp(&b.0));
        // Deduplicate target endpoints so we test roads in different sectors/banks, not 20 points on the same blocked bank.
        let mut distinct: Vec<HaulLink> = Vec::new();
        for cand in fallback_cands {
            if !distinct.iter().any(|(_, _, ep)| crate::math::len2(ep[0] - cand.2[0], ep[1] - cand.2[1]) < 45.0) {
                distinct.push(cand);
                if distinct.len() >= 12 {
                    break;
                }
            }
        }
        self.one_elbow_detour(&distinct).or_else(|| self.two_elbow_arc_detour(&distinct))
    }

    /// Emits dry unpaved haul cart tracks (`CityPeriUrbanBelt.streets`) connecting EVERY realized
    /// peri-urban `QuarryPit`, `IndustrialYard`, and `SaltPan` ground area to the road network.
    pub fn emit_peri_urban_haul_lanes(&mut self) {
        let mut target_rings = self.haul_target_rings();
        if target_rings.is_empty() {
            return;
        }
        // Connect QuarryPits first so every pit rim gets a guaranteed dry haul track to the road network.
        target_rings.sort_by_key(|(prio, _)| *prio);

        let mut candidate_segs = self.haul_candidate_segs();
        if candidate_segs.is_empty() {
            return;
        }

        let mut next_id = 95_000 + self.settlement.id * 64;
        for (_prio, ring) in target_rings {
            let (best_direct, fallback_cands) = self.nearest_haul_links(&ring, &candidate_segs);
            if best_direct.is_some_and(|(d, _, _)| d == 0.0) {
                continue;
            }
            let emitted_pts: Option<Vec<Pt>> = if let Some((_, start_pt, end_pt)) = best_direct {
                let mid = [(start_pt[0] + end_pt[0]) * 0.5, (start_pt[1] + end_pt[1]) * 0.5];
                Some(vec![start_pt, mid, end_pt])
            } else {
                self.dry_haul_detour(fallback_cands)
            };

            if let Some(pts) = emitted_pts {
                for w in pts.windows(2) {
                    candidate_segs.push([w[0][0], w[0][1], w[1][0], w[1][1]]);
                }
                self.haul_streets.push(CityStreetSegment {
                    id: next_id,
                    tier: CityStreetTier::Alley,
                    coords: encode_meter_polyline(&pts),
                    width_meters: 6.0,
                    min_zoom: 9,
                    rail_crossing: None,
                    rail_bridge: None,
                    freight: None,
                });
                next_id += 1;
            }
        }
    }
}
