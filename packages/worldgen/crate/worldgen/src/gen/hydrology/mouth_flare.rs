//! Bank half-widths and mouth blends where a river opens into the sea or a lake: Savenije
//! estuary funnels, drowned-valley rias and plain flared mouths.

use super::bank_polygons::build_streamlined_island;
use super::delta_prograde::dry_coastal_slope;
use super::ria_morphology::{build_ria_drowned_coves, RiaBanks};
use super::terrain_surface::HydroSurface;
use crate::core::{Prng, RiverIslandKind, RiverMouthKind, RiverWaterPolygon};
use crate::gen::spline::Point2D;

/// A river's banks being widened toward its mouth. `left_hw`, `right_hw` and `mouth_blends` are
/// per centerline point; `widths` is the caller's and is widened in step.
pub(super) struct MouthFlare<'a> {
    pub surf: &'a HydroSurface<'a>,
    pub pts: &'a [Point2D],
    pub bank_overrides: &'a [Option<(f64, f64)>],
    pub widths: &'a mut [f64],
    pub dist_from_mouth: Vec<f64>,
    pub shore_idx: usize,
    shore_dist_offset: f64,
    total_river_len: f64,
    pub left_hw: Vec<f64>,
    pub right_hw: Vec<f64>,
    pub mouth_blends: Vec<f64>,
    pub extra_polys: Vec<RiverWaterPolygon>,
    pub shoal_islands: Vec<(Vec<Point2D>, RiverIslandKind)>,
}

/// Funnel dimensions of one estuary: fluvial width, mouth width, convergence length, bank salts.
struct EstuaryFunnel {
    w_fluv: f64,
    b0: f64,
    lb: f64,
    salt_l: f64,
    salt_r: f64,
}

impl<'a> MouthFlare<'a> {
    /// Measures the river back from its mouth and starts both banks at half the fluvial width
    /// (or at the island-split override where there is one).
    pub(super) fn new(
        surf: &'a HydroSurface<'a>,
        pts: &'a [Point2D],
        widths: &'a mut [f64],
        bank_overrides: &'a [Option<(f64, f64)>],
        mouth_wid: i32,
        mouth_kind: RiverMouthKind,
    ) -> Self {
        let n = pts.len();
        let mut dist_from_mouth = vec![0.0_f64; n];
        for i in (0..n.saturating_sub(1)).rev() {
            dist_from_mouth[i] = dist_from_mouth[i + 1] + surf.dist_m(pts[i], pts[i + 1]);
        }
        let total_river_len = dist_from_mouth.first().copied().unwrap_or(0.0).max(1000.0);
        // Shoreline index: for non-delta mouths with submarine overlap `pts[n-1]`, shore is `n - 2`.
        let shore_idx = if n >= 3 && mouth_wid >= 0 && mouth_kind != RiverMouthKind::Delta {
            n - 2
        } else {
            n.saturating_sub(1)
        };
        let shore_dist_offset = dist_from_mouth.get(shore_idx).copied().unwrap_or(0.0);

        let mouth_blends = vec![0.0_f64; n];
        let mut left_hw: Vec<f64> = widths.iter().map(|&w| w * 0.5).collect();
        let mut right_hw: Vec<f64> = widths.iter().map(|&w| w * 0.5).collect();
        // Apply coupled clearance-conserving island-split envelopes directly to the unified trunk!
        for i in 0..n {
            if let Some((ov_l, ov_r)) = bank_overrides.get(i).copied().flatten() {
                left_hw[i] = ov_l;
                right_hw[i] = ov_r;
            }
        }
        MouthFlare {
            surf,
            pts,
            bank_overrides,
            widths,
            dist_from_mouth,
            shore_idx,
            shore_dist_offset,
            total_river_len,
            left_hw,
            right_hw,
            mouth_blends,
            extra_polys: Vec::new(),
            shoal_islands: Vec::new(),
        }
    }

    /// Whether an island-split envelope already fixes the banks at point `i`.
    fn has_override(&self, i: usize) -> bool {
        self.bank_overrides.get(i).copied().flatten().is_some()
    }

    /// Physically scaled Savenije exponential convergence (NO 1,050 m floor, capped <= 0.22 * river_len!).
    pub(super) fn flare_estuary(&mut self, mouth_flux: f64, rng: &mut Prng) {
        let n = self.pts.len();
        let (s_coast, _) = dry_coastal_slope(self.surf, self.pts);
        let w_fluv = self.widths[self.shore_idx].max(24.0);
        let flare_mult = (2.4 + 2.0 * (mouth_flux / 350.0).clamp(0.0, 1.0) * (0.75 + 0.5 * rng.next())).clamp(2.2, 4.4);
        let b0 = (w_fluv * flare_mult).clamp(w_fluv * 2.2, 2600.0);
        let slope_norm = (s_coast / 0.0012).clamp(0.6, 2.5);
        let lb = ((w_fluv * 42.0) / slope_norm)
            .clamp(4_500.0, 22_000.0)
            .min(self.total_river_len * 0.22)
            .max(1800.0);
        let salt_l = rng.next() * 47.0;
        let salt_r = rng.next() * 73.0;
        let funnel = EstuaryFunnel { w_fluv, b0, lb, salt_l, salt_r };

        for i in 0..n {
            let x = (self.dist_from_mouth[i] - self.shore_dist_offset).max(0.0);
            // Smoothly taper estuary flare to exact 0.0 at `x = 2.8 * lb` so inland fluvial reaches
            // beyond `3 * lb` strictly satisfy calibrated Moody & Troutman fluvial width `<= 420 m`.
            let u_cut = ((2.8 - x / lb) / 0.6).clamp(0.0, 1.0);
            let cut_tap = u_cut * u_cut * (3.0 - 2.0 * u_cut);
            let exp_w = (-x / lb).exp() * cut_tap;
            if exp_w > 0.01 && !self.has_override(i) {
                self.widen_estuary_banks_at(i, exp_w, &funnel);
            }
            // Decay mouth_blend cleanly right from `shore_idx` (zero 460 m inland 1.0 plateau!).
            self.mouth_blends[i] = (-x / (lb * 0.75)).exp().clamp(0.0, 1.0);
        }
        if n > 0 {
            self.mouth_blends[n - 1] = 1.0;
        }
        self.add_estuary_shoal_island(&funnel, rng);
    }

    /// Widens both banks at point `i` to the funnel width there, leaning toward the lower shore
    /// and roughened by the terrain, capped at 2750 m bank to bank.
    fn widen_estuary_banks_at(&mut self, i: usize, exp_w: f64, funnel: &EstuaryFunnel) {
        let (surf, pts) = (self.surf, self.pts);
        let target_w = funnel.w_fluv + (funnel.b0 - funnel.w_fluv) * exp_w;
        let (nx, ny) = normal_at(surf, pts, i);
        let probe = (target_w * 0.75).clamp(260.0, 1400.0);
        let pl = surf.offset_m(pts[i], nx * probe, ny * probe);
        let pr = surf.offset_m(pts[i], -nx * probe, -ny * probe);
        let hl = surf.sample_elev(pl[0], pl[1]).max(0.0);
        let hr = surf.sample_elev(pr[0], pr[1]).max(0.0);
        let asym = ((hr - hl) / (hl + hr + 16.0)).clamp(-0.14, 0.14);
        let rl = 1.0 + 0.08 * exp_w * surf.bank_roughness(pts[i][0], pts[i][1], (target_w * 2.6).max(1100.0), funnel.salt_l);
        let rr = 1.0 + 0.08 * exp_w * surf.bank_roughness(pts[i][0], pts[i][1], (target_w * 2.6).max(1100.0), funnel.salt_r);
        let lw = (target_w * 0.5 * (1.0 + asym * exp_w) * rl).max(self.widths[i] * 0.5);
        let rw = (target_w * 0.5 * (1.0 - asym * exp_w) * rr).max(self.widths[i] * 0.5);
        let capped_sum = (lw + rw).min(2750.0);
        let scale = capped_sum / (lw + rw).max(1.0);
        self.left_hw[i] = lw * scale;
        self.right_hw[i] = rw * scale;
        self.widths[i] = capped_sum;
    }

    /// Places one streamlined shoal island in the outer estuary when it is long and wide enough.
    fn add_estuary_shoal_island(&mut self, funnel: &EstuaryFunnel, rng: &mut Prng) {
        let n = self.pts.len();
        let widths = &*self.widths;
        let est_start = self.dist_from_mouth.iter().position(|&d| d < funnel.lb * 0.60).unwrap_or(n);
        if n.saturating_sub(est_start) >= 8 && funnel.b0 >= 1150.0 {
            let s0 = est_start + 1;
            let s1 = (n - 3).min(s0 + (n - est_start) / 2);
            if s1 >= s0 + 3 {
                let mid = (s0 + s1) / 2;
                if widths[mid] >= 950.0 {
                    let isl_hw = (widths[mid] * 0.12).clamp(45.0, 150.0);
                    // Offset strictly clear of thalweg centerline!
                    let off = (if rng.next() < 0.5 { 1.0 } else { -1.0 }) * (isl_hw + widths[mid] * 0.14);
                    let ring = build_streamlined_island(self.surf, &self.pts[s0..=s1], off, isl_hw, rng.next() * 91.0);
                    if ring.len() >= 6 {
                        self.shoal_islands.push((ring, RiverIslandKind::Alluvial));
                    }
                }
            }
        }
    }

    /// Drowned-valley ria: a gentler funnel with cove-scalloped banks and lateral drowned coves.
    pub(super) fn flare_ria(&mut self, mouth_target: u8, rng: &mut Prng) {
        let (surf, pts) = (self.surf, self.pts);
        let n = pts.len();
        let w_fluv = self.widths[self.shore_idx].max(20.0);
        let lb = (w_fluv * 34.0).clamp(5_500.0, 16_000.0).min(self.total_river_len * 0.22).max(2000.0);
        let b0 = (w_fluv * (2.0 + 1.2 * rng.next())).clamp(w_fluv * 1.8, 1400.0);
        let salt_l = rng.next() * 61.0;
        let salt_r = rng.next() * 89.0;
        for i in 0..n {
            let x = (self.dist_from_mouth[i] - self.shore_dist_offset).max(0.0);
            let u_cut = ((2.8 - x / lb) / 0.6).clamp(0.0, 1.0);
            let cut_tap = u_cut * u_cut * (3.0 - 2.0 * u_cut);
            let exp_w = (-x / lb).exp() * cut_tap;
            let target_w = w_fluv + (b0 - w_fluv) * exp_w;
            if exp_w > 0.03 && !self.has_override(i) {
                let cove_l = 1.0 + 0.22 * exp_w * surf.bank_roughness(pts[i][0], pts[i][1], 1200.0, salt_l).max(-0.2);
                let cove_r = 1.0 + 0.22 * exp_w * surf.bank_roughness(pts[i][0], pts[i][1], 1200.0, salt_r).max(-0.2);
                let lw = (target_w * 0.5 * cove_l).max(self.widths[i] * 0.5);
                let rw = (target_w * 0.5 * cove_r).max(self.widths[i] * 0.5);
                self.left_hw[i] = lw;
                self.right_hw[i] = rw;
                self.widths[i] = lw + rw;
            }
            self.mouth_blends[i] = (-x / (lb * 0.72)).exp().clamp(0.0, 1.0);
        }
        if n > 0 {
            self.mouth_blends[n - 1] = 1.0;
        }
        // Synthesize 2..5 drowned dendritic lateral valley coves!
        self.extra_polys.extend(build_ria_drowned_coves(
            surf,
            pts,
            RiaBanks {
                left_hw: &self.left_hw,
                right_hw: &self.right_hw,
                dist_from_mouth: &self.dist_from_mouth,
                mouth_blends: &self.mouth_blends,
            },
            lb,
            mouth_target,
            rng,
        ));
    }

    /// Natural simple or lake mouth: a short, mild flare with terrain-roughened banks.
    pub(super) fn flare_simple(&mut self, rng: &mut Prng) {
        let (surf, pts) = (self.surf, self.pts);
        let n = pts.len();
        let w_fluv = self.widths[self.shore_idx].max(10.0);
        let flare_len = (w_fluv * 16.0).clamp(900.0, 3200.0).min(self.total_river_len * 0.20);
        let blend_len = (w_fluv * 14.0).clamp(1200.0, 6200.0).min(self.total_river_len * 0.25);
        let flare_mult = 1.38 + 0.42 * rng.next();
        let salt_l = rng.next() * 53.0;
        let salt_r = rng.next() * 79.0;
        for i in 0..n {
            let x = (self.dist_from_mouth[i] - self.shore_dist_offset).max(0.0);
            let exp_f = (-x / flare_len.max(300.0)).exp();
            if exp_f > 0.04 && !self.has_override(i) {
                let target_w = w_fluv * (1.0 + (flare_mult - 1.0) * exp_f * exp_f);
                let rl = 1.0 + 0.16 * surf.bank_roughness(pts[i][0], pts[i][1], 650.0, salt_l);
                let rr = 1.0 + 0.16 * surf.bank_roughness(pts[i][0], pts[i][1], 650.0, salt_r);
                let lw = (target_w * 0.5 * rl).max(self.widths[i] * 0.5);
                let rw = (target_w * 0.5 * rr).max(self.widths[i] * 0.5);
                self.left_hw[i] = lw;
                self.right_hw[i] = rw;
                self.widths[i] = lw + rw;
            }
            self.mouth_blends[i] = (-x / blend_len.max(400.0)).exp().clamp(0.0, 1.0);
        }
        if n > 0 {
            self.mouth_blends[n - 1] = 1.0;
        }
    }

    /// Record exact `mouth_opening_span` for ALL ocean/lake mouths (NO 24 m width floor!).
    pub(super) fn opening_span(
        &self,
        mouth_wid: i32,
        mouth_kind: RiverMouthKind,
        shore_outward_normal: Option<[f64; 2]>,
    ) -> Option<[[f64; 2]; 2]> {
        let (surf, pts, shore_idx) = (self.surf, self.pts, self.shore_idx);
        if mouth_wid >= 0 && pts.len() >= 2 && mouth_kind != RiverMouthKind::Delta {
            let p = pts[shore_idx];
            let (tx, ty) = if let Some(wn) = shore_outward_normal {
                (-wn[1], wn[0])
            } else {
                normal_at(surf, pts, shore_idx)
            };
            let l_span = (self.left_hw[shore_idx] * 1.18).max(16.0);
            let r_span = (self.right_hw[shore_idx] * 1.18).max(16.0);
            return Some([
                surf.offset_m(p, tx * l_span, ty * l_span),
                surf.offset_m(p, -tx * r_span, -ty * r_span),
            ]);
        }
        None
    }
}

#[inline]
fn normal_at(surf: &HydroSurface<'_>, pts: &[Point2D], idx: usize) -> (f64, f64) {
    let p0 = pts[idx.saturating_sub(1)];
    let p1 = pts[(idx + 1).min(pts.len() - 1)];
    let m_lon = surf.m_per_deg_lon(pts[idx][1]);
    let tx = (p1[0] - p0[0]) * m_lon;
    let ty = (p1[1] - p0[1]) * surf.m_per_deg_lat;
    let tl = (tx * tx + ty * ty).sqrt().max(1.0);
    (-ty / tl, tx / tl)
}
