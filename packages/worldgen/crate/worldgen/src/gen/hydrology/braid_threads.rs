//! Secondary threads and curvilinear cross-ties of a braided reach, each verified strictly inside
//! the swept braidplain polygon before it is emitted.

use super::branching_braid::{quintic_bell, unit_normal_at};
use super::branching_braid_bars::{constrain_channel_inside_braid, pack_braid_channel, smooth_channel_dry};
use super::terrain_surface::HydroSurface;
use crate::core::{compute_river_width_meters, Prng, RiverChannel};
use crate::gen::spline::Point2D;

/// One emitted thread: its spine index range `k0..=k1`, its points and their lateral offsets.
pub(super) type ThreadPath = (usize, usize, Vec<Point2D>, Vec<f64>);

/// A swept braidplain: the original spine, the woven main thalweg, the outer banks and the outer
/// ring every thread and tie must stay inside. Per-spine arrays are indexed `0..seg_n`.
pub(super) struct BraidPlain<'a> {
    pub surf: &'a HydroSurface<'a>,
    pub flux: &'a [f64],
    pub widths: &'a [f64],
    pub start: usize,
    pub seg_n: usize,
    pub span_m: f64,
    pub max_belt_hw: f64,
    pub main_side: f64,
    pub orig_spine: &'a [Point2D],
    pub main_woven: &'a [Point2D],
    pub main_off_arr: &'a [f64],
    pub left_outer: &'a [f64],
    pub right_outer: &'a [f64],
    pub braid_outer: &'a [Point2D],
}

/// The random shape of one secondary thread: where it leaves and rejoins, its lane, its bar bump.
struct ThreadPlan {
    k0: usize,
    k1: usize,
    lane_sign: f64,
    salt: f64,
    bar_u: f64,
    bar_sig_l: f64,
    bar_sig_r: f64,
    bar_push: f64,
    flux_share: f64,
}

/// The random shape of one cross-tie from a secondary thread (`pa`) over to the main thalweg (`pb`).
struct TiePlan {
    k_src: usize,
    k_dst: usize,
    pa: Point2D,
    pb: Point2D,
    off_a: f64,
    off_b: f64,
    tie_w: f64,
    steps: usize,
    bow_sign: f64,
    bow_rand: f64,
}

impl BraidPlain<'_> {
    /// Build `n_threads` staggered secondary threads strictly verified inside `braid_outer`.
    pub(super) fn build_threads(&self, n_threads: usize, rng: &mut Prng, channels: &mut Vec<RiverChannel>) -> Vec<ThreadPath> {
        let mut thread_paths: Vec<ThreadPath> = Vec::new();
        for ti in 0..n_threads {
            let plan = self.draw_thread_plan(ti, n_threads, rng);
            let sub_n = plan.k1 - plan.k0 + 1;
            let mut ch_pts = Vec::with_capacity(sub_n);
            let mut ch_offs = Vec::with_capacity(sub_n);
            let mut ch_ks = Vec::with_capacity(sub_n);
            let mut ch_flux = Vec::with_capacity(sub_n);
            let mut ch_w = Vec::with_capacity(sub_n);
            for j in 0..sub_n {
                let k = plan.k0 + j;
                let idx = self.start + k;
                let (cand, off) = self.thread_vertex(&plan, j, sub_n);
                ch_pts.push(cand);
                ch_offs.push(off);
                ch_ks.push(k);
                let f_loc = (self.flux[idx] * plan.flux_share).max(4.0);
                ch_flux.push(f_loc);
                let w_loc = compute_river_width_meters(f_loc, self.surf.map_width_km).clamp(16.0, (self.widths[idx] * 0.52).max(24.0));
                ch_w.push(w_loc);
            }
            smooth_channel_dry(self.surf, &mut ch_pts, 2);
            if !constrain_channel_inside_braid(self.braid_outer, self.orig_spine, self.main_woven, &ch_ks, &mut ch_pts) {
                continue;
            }
            channels.push(pack_braid_channel(&ch_pts, &ch_flux, &ch_w));
            thread_paths.push((plan.k0, plan.k1, ch_pts, ch_offs));
        }
        thread_paths
    }

    /// Draws thread `ti`'s stagger along the reach, lane, bar bump and share of the discharge.
    fn draw_thread_plan(&self, ti: usize, n_threads: usize, rng: &mut Prng) -> ThreadPlan {
        let seg_n = self.seg_n;
        let frac = (ti as f64 + 0.5) / n_threads as f64;
        let lane_sign = -self.main_side * (1.0 - 1.55 * frac);
        let stagger_a = if ti == 0 { 0.0 } else { (0.04 + 0.20 * rng.next_unit()).min(0.28) };
        let stagger_b = if ti == 0 { 1.0 } else { (0.72 + 0.24 * rng.next_unit()).max(stagger_a + 0.38).min(1.0) };
        let k0 = ((stagger_a * (seg_n - 1) as f64).round() as usize).min(seg_n - 5);
        let k1 = ((stagger_b * (seg_n - 1) as f64).round() as usize).clamp(k0 + 4, seg_n - 1);
        let salt = rng.next_unit() * 73.0 + ti as f64 * 17.0;
        let bar_u = 0.26 + 0.48 * rng.next_unit();
        let bar_sig_l = 0.14 + 0.12 * rng.next_unit();
        let bar_sig_r = 0.14 + 0.14 * rng.next_unit();
        let bar_push = (if rng.next_unit() < 0.5 { 1.0 } else { -1.0 }) * (0.20 + 0.16 * rng.next_unit());
        let flux_share = (0.36 / n_threads as f64 + 0.12 * rng.next_unit()).clamp(0.12, 0.34);
        ThreadPlan { k0, k1, lane_sign, salt, bar_u, bar_sig_l, bar_sig_r, bar_push, flux_share }
    }

    /// Point `j` of a thread and its lateral offset: woven off the spine in the middle, pinned to
    /// the main thalweg at both ends and wherever the woven point leaves dry, level ground.
    fn thread_vertex(&self, plan: &ThreadPlan, j: usize, sub_n: usize) -> (Point2D, f64) {
        let (surf, orig_spine, span_m) = (self.surf, self.orig_spine, self.span_m);
        let k = plan.k0 + j;
        let u_local = j as f64 / (sub_n - 1) as f64;
        let u_glob = k as f64 / (self.seg_n - 1) as f64;
        let env = quintic_bell(u_local) * (0.35 + 0.65 * quintic_bell(u_glob));
        let p = orig_spine[k];
        let (nx, ny) = unit_normal_at(surf, orig_spine, k);
        let fbm_macro = surf.bank_roughness(p[0], p[1], (span_m * 0.34).max(1900.0), plan.salt);
        let fbm_med = surf.bank_roughness(p[0], p[1], (span_m * 0.17).max(950.0), plan.salt + 19.3);
        let du = u_local - plan.bar_u;
        let sig = if du < 0.0 { plan.bar_sig_l } else { plan.bar_sig_r };
        let bar_bump = (-0.5 * (du / sig) * (du / sig)).exp();
        let weave = plan.lane_sign * 0.70 + 0.28 * fbm_macro + 0.15 * fbm_med + plan.bar_push * bar_bump;
        let mut off = (self.max_belt_hw * 0.80 * env * weave).clamp(-self.right_outer[k] * 0.82, self.left_outer[k] * 0.82);
        let mut cand = if j == 0 || j + 1 == sub_n {
            off = self.main_off_arr[k];
            self.main_woven[k]
        } else {
            surf.offset_m(p, nx * off, ny * off)
        };
        if j > 0 && j + 1 < sub_n {
            let h_ref = surf.sample_elev(orig_spine[k][0], orig_spine[k][1]);
            if !surf.is_strictly_inland(cand, surf.nearest_cell(cand[0], cand[1], 0))
                || surf.sample_elev(cand[0], cand[1]) > h_ref + 1.5
            {
                off = self.main_off_arr[k];
                cand = self.main_woven[k];
            }
        }
        (cand, off)
    }

    /// Curvilinear cross-braid ties strictly in `(k, lat_off)` coordinates clamped inside
    /// `[-right_outer[k] + tie_w * 0.65, +left_outer[k] - tie_w * 0.65]` & verified inside `braid_outer`.
    pub(super) fn build_cross_ties(&self, thread_paths: &[ThreadPath], rng: &mut Prng, channels: &mut Vec<RiverChannel>) {
        let n_ties = (1 + (rng.next_unit() * 3.5).floor() as usize).clamp(1, 4).min(thread_paths.len());
        for path in thread_paths.iter().take(n_ties) {
            let Some(plan) = self.draw_tie_plan(path, rng) else { continue };
            let Some((mut tie, tie_ks)) = self.trace_tie(&plan) else { continue };
            if !constrain_channel_inside_braid(self.braid_outer, self.orig_spine, self.main_woven, &tie_ks, &mut tie) {
                continue;
            }
            let tie_flux = vec![self.flux[self.start + plan.k_src] * 0.16; tie.len()];
            let tie_ws = vec![plan.tie_w; tie.len()];
            channels.push(pack_braid_channel(&tie, &tie_flux, &tie_ws));
        }
    }

    /// Draws where a tie leaves `thread` and rejoins the main thalweg, its width and its bow;
    /// `None` when the thread is too short to tie.
    fn draw_tie_plan(&self, thread: &ThreadPath, rng: &mut Prng) -> Option<TiePlan> {
        let seg_n = self.seg_n;
        let (k0, k1, ref src_thread, ref src_offs) = *thread;
        let sub_len = k1 - k0;
        if sub_len < 4 {
            return None;
        }
        let j_src = ((0.20 + 0.52 * rng.next_unit()) * sub_len as f64).round() as usize;
        let j_clamped = j_src.min(src_thread.len() - 1);
        let k_src = k0 + j_clamped.min(sub_len - 1);
        let k_dst = (k_src + (seg_n / 6).max(2)).min(seg_n - 2);
        if k_dst <= k_src + 1 {
            return None;
        }
        let pa = src_thread[j_clamped];
        let pb = self.main_woven[k_dst];
        let off_a = src_offs[j_clamped];
        let off_b = self.main_off_arr[k_dst];
        let tie_w = (self.widths[self.start + k_src] * (0.24 + 0.12 * rng.next_unit())).clamp(14.0, 48.0);
        let steps = (9 + (rng.next_unit() * 7.0).floor() as usize).clamp(9, 15);
        let bow_sign = if rng.next_unit() < 0.5 { 1.0 } else { -1.0 };
        let bow_rand = 0.45 + 0.55 * rng.next_unit();
        Some(TiePlan { k_src, k_dst, pa, pb, off_a, off_b, tie_w, steps, bow_sign, bow_rand })
    }

    /// Traces a tie's points and the spine index of each; `None` if any point between its ends
    /// leaves dry ground or climbs above both ends.
    fn trace_tie(&self, plan: &TiePlan) -> Option<(Vec<Point2D>, Vec<usize>)> {
        let (seg_n, steps) = (self.seg_n, plan.steps);
        let mut tie = Vec::with_capacity(steps + 1);
        let mut tie_ks = Vec::with_capacity(steps + 1);
        for s in 0..=steps {
            let t = s as f64 / steps as f64;
            let kf = plan.k_src as f64 + (plan.k_dst - plan.k_src) as f64 * t;
            tie_ks.push(kf.round().clamp(0.0, (seg_n - 1) as f64) as usize);

            let p = if s == 0 {
                plan.pa
            } else if s == steps {
                plan.pb
            } else {
                self.tie_interior_point(plan, t, kf)?
            };
            tie.push(p);
        }
        Some((tie, tie_ks))
    }

    /// The tie's point at parameter `t` (fractional spine index `kf`): the spine there, pushed
    /// sideways by the blended end offsets plus the bow. `None` if it is not dry, level ground.
    fn tie_interior_point(&self, plan: &TiePlan, t: f64, kf: f64) -> Option<Point2D> {
        let (surf, orig_spine, seg_n) = (self.surf, self.orig_spine, self.seg_n);
        let (pa, pb) = (plan.pa, plan.pb);
        let k_lo = (kf.floor() as usize).min(seg_n - 1);
        let k_hi = (k_lo + 1).min(seg_n - 1);
        let frac_k = (kf - k_lo as f64).clamp(0.0, 1.0);
        let sp = [
            orig_spine[k_lo][0] * (1.0 - frac_k) + orig_spine[k_hi][0] * frac_k,
            orig_spine[k_lo][1] * (1.0 - frac_k) + orig_spine[k_hi][1] * frac_k,
        ];
        let (nx0, ny0) = unit_normal_at(surf, orig_spine, k_lo);
        let (nx1, ny1) = unit_normal_at(surf, orig_spine, k_hi);
        let nx = nx0 * (1.0 - frac_k) + nx1 * frac_k;
        let ny = ny0 * (1.0 - frac_k) + ny1 * frac_k;
        let nl = crate::math::len2(nx, ny).max(1e-6);
        let (nx, ny) = (nx / nl, ny / nl);
        let lo_k = self.left_outer[k_lo] * (1.0 - frac_k) + self.left_outer[k_hi] * frac_k;
        let ro_k = self.right_outer[k_lo] * (1.0 - frac_k) + self.right_outer[k_hi] * frac_k;
        let max_bow = 0.22 * lo_k.min(ro_k);
        let raw_off = plan.off_a * (1.0 - t) + plan.off_b * t + (t * std::f64::consts::PI).sin() * plan.bow_sign * max_bow * plan.bow_rand;
        let min_off = -ro_k + plan.tie_w * 0.65;
        let max_off = lo_k - plan.tie_w * 0.65;
        let lat_off = if min_off <= max_off { raw_off.clamp(min_off, max_off) } else { 0.0 };
        let cand = surf.offset_m(sp, nx * lat_off, ny * lat_off);
        let h_max = surf.sample_elev(pa[0], pa[1]).max(surf.sample_elev(pb[0], pb[1])) + 1.2;
        if !surf.is_strictly_inland(cand, surf.nearest_cell(cand[0], cand[1], 0))
            || surf.sample_elev(cand[0], cand[1]) > h_max
        {
            return None;
        }
        Some(cand)
    }
}
