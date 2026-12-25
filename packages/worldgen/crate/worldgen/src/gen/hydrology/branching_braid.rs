//! Variable-topology planar braided river corridors (`2..=5` staggered threads, curvilinear
//! cross-ties, and `2..=7` dry gravel/alluvial bar polygon holes carved inside a unified `C²`-ramped
//! braidplain polygon — sweeping `braid_poly` FIRST and verifying 100% of every emitted braid
//! vertex and segment midpoint strictly inside `braid_poly.outer_ring`!).

use super::bank_polygons::sweep_river_ribbon;
use super::braid_threads::BraidPlain;
use super::branching_braid_bars::{constrain_channel_inside_braid, smooth_channel_dry, synthesize_braid_bars, BarLanes};
use super::terrain_surface::HydroSurface;
use crate::core::{Prng, RiverChannel, RiverIslandKind, RiverWaterPolygon};
use crate::gen::spline::Point2D;

#[inline]
pub fn unit_normal_at(surf: &HydroSurface<'_>, pts: &[Point2D], idx: usize) -> (f64, f64) {
    let p0 = pts[idx.saturating_sub(1)];
    let p1 = pts[(idx + 1).min(pts.len() - 1)];
    let m_lon = surf.m_per_deg_lon(pts[idx][1]);
    let tx = (p1[0] - p0[0]) * m_lon;
    let ty = (p1[1] - p0[1]) * surf.m_per_deg_lat;
    let tl = (tx * tx + ty * ty).sqrt().max(1.0);
    (-ty / tl, tx / tl)
}

#[inline]
pub fn quintic_bell(u: f64) -> f64 {
    let t = (u.clamp(0.0, 1.0) * std::f64::consts::PI).sin().max(0.0);
    t * t * t * (10.0 - 15.0 * t + 6.0 * t * t)
}

/// The reach a channel is split over: the flux and width at each vertex of the centerline, and the
/// reach's first and last vertex.
#[derive(Clone, Copy)]
pub struct SplitReach<'p> {
    pub flux: &'p [f64],
    pub widths: &'p [f64],
    pub start: usize,
    pub end: usize,
}

/// Builds a variable-topology planar braidplain reach with `2..=5` staggered threads, curvilinear
/// cross-ties strictly bounded inside the braidplain, and `2..=7` dry gravel/alluvial bar holes.
pub fn build_bank_first_braid(
    surf: &HydroSurface<'_>,
    pts: &mut [Point2D],
    reach: SplitReach<'_>,
    braid_intensity: f64,
    rng: &mut Prng,
) -> Option<(Vec<RiverWaterPolygon>, Vec<RiverChannel>)> {
    let SplitReach { flux, widths, start, end } = reach;
    let seg_n = end - start + 1;
    let span_m: f64 = (start..end).map(|k| surf.dist_m(pts[k], pts[k + 1])).sum();
    if seg_n < 8 || span_m < 3200.0 {
        return None;
    }

    let orig_spine: Vec<Point2D> = pts[start..=end].to_vec();
    let w_avg = widths[start..=end].iter().sum::<f64>() / seg_n as f64;
    let intensity = braid_intensity.clamp(0.15, 1.0);
    let max_belt_hw = (w_avg * (1.35 + 0.85 * intensity)).clamp(155.0, 390.0);
    let n_threads = draw_thread_count(w_avg, rng);

    // 1. Place the navigable main thalweg smoothly along ONE clear outer lane (`main_side ∈ {-1, +1}`).
    let main_side = if rng.next() < 0.5 { 1.0 } else { -1.0 };
    let main_salt = rng.next() * 41.0;
    let belt = BraidBelt { surf, orig_spine: &orig_spine, span_m, max_belt_hw, main_salt };
    let (mut main_woven, main_off_arr) = belt.weave_main_thalweg(main_side);
    let (left_outer, right_outer) = belt.outer_banks(&widths[start..=end]);

    // 2. Synthesize 2..=7 staggered dry gravel bar holes & sweep `braid_poly` FIRST so every
    //    emitted braid channel can be strictly verified inside `braid_poly.outer_ring`!
    let bars = synthesize_braid_bars(
        surf,
        &orig_spine,
        BarLanes { left_outer: &left_outer, right_outer: &right_outer, main_off_arr: &main_off_arr, main_side },
        w_avg,
        max_belt_hw,
        span_m,
        rng,
    );
    let braid_poly = belt.sweep_braidplain(pts, widths, start..=end, &left_outer, &right_outer, bars)?;
    let braid_outer = braidplain_outer_ring(&braid_poly)?;

    // Clamp `main_woven` inside `braid_outer` before writing to `pts[start..=end]`.
    let main_ks: Vec<usize> = (0..seg_n).collect();
    let _ = constrain_channel_inside_braid(&braid_outer, &orig_spine, &orig_spine, &main_ks, &mut main_woven);
    pts[start..=end].copy_from_slice(&main_woven);

    let plain = BraidPlain {
        surf,
        flux,
        widths,
        start,
        seg_n,
        span_m,
        max_belt_hw,
        main_side,
        orig_spine: &orig_spine,
        main_woven: &main_woven,
        main_off_arr: &main_off_arr,
        left_outer: &left_outer,
        right_outer: &right_outer,
        braid_outer: &braid_outer,
    };
    // 3. Secondary threads, then 4. cross-braid ties between them and the main thalweg.
    let mut channels: Vec<RiverChannel> = Vec::new();
    let thread_paths = plain.build_threads(n_threads, rng, &mut channels);
    plain.build_cross_ties(&thread_paths, rng, &mut channels);

    if channels.is_empty() {
        return None;
    }
    Some((vec![braid_poly], channels))
}

/// The swept braidplain's outer ring as points; `None` when it carries no bar islands or the
/// ring is degenerate.
fn braidplain_outer_ring(braid_poly: &RiverWaterPolygon) -> Option<Vec<Point2D>> {
    if braid_poly.islands.is_empty() {
        return None;
    }
    let braid_outer: Vec<Point2D> = (0..braid_poly.outer_ring.len() / 2)
        .map(|k| [braid_poly.outer_ring[k * 2] as f64, braid_poly.outer_ring[k * 2 + 1] as f64])
        .collect();
    if braid_outer.len() < 4 {
        return None;
    }
    Some(braid_outer)
}

/// Draws how many secondary threads (`2..=5`) a reach of mean width `w_avg` splits into.
fn draw_thread_count(w_avg: f64, rng: &mut Prng) -> usize {
    let base_threads: usize = if w_avg >= 180.0 {
        3 + (rng.next() * 3.0).floor() as usize
    } else if w_avg >= 95.0 {
        2 + (rng.next() * 3.0).floor() as usize
    } else {
        2 + usize::from(rng.next() > 0.45)
    };
    base_threads.clamp(2, 5)
}

/// The braided reach before it is swept: its original spine and the belt it may spread over.
struct BraidBelt<'a> {
    surf: &'a HydroSurface<'a>,
    orig_spine: &'a [Point2D],
    span_m: f64,
    max_belt_hw: f64,
    main_salt: f64,
}

impl BraidBelt<'_> {
    /// Shifts the main thalweg toward the `main_side` lane wherever that stays on dry, level
    /// ground; returns the woven line and the lateral offset applied at each spine point.
    fn weave_main_thalweg(&self, main_side: f64) -> (Vec<Point2D>, Vec<f64>) {
        let (surf, orig_spine) = (self.surf, self.orig_spine);
        let seg_n = orig_spine.len();
        let mut main_woven = orig_spine.to_vec();
        let mut main_off_arr = vec![0.0_f64; seg_n];
        for k in 1..seg_n - 1 {
            let u = k as f64 / (seg_n - 1) as f64;
            let env = quintic_bell(u);
            let p = orig_spine[k];
            let (nx, ny) = unit_normal_at(surf, orig_spine, k);
            let fbm = surf.bank_roughness(p[0], p[1], (self.span_m * 0.28).max(1600.0), self.main_salt);
            let off = main_side * self.max_belt_hw * (0.64 + 0.14 * fbm) * env;
            let cand = surf.offset_m(p, nx * off, ny * off);
            let h_prev = surf.sample_elev(orig_spine[k][0], orig_spine[k][1]);
            if surf.is_strictly_inland(cand, surf.nearest_cell(cand[0], cand[1], 0))
                && surf.sample_elev(cand[0], cand[1]) <= h_prev + 1.5
            {
                main_woven[k] = cand;
                main_off_arr[k] = off;
            }
        }
        smooth_channel_dry(surf, &mut main_woven, 2);
        (main_woven, main_off_arr)
    }

    /// Left and right outer half-widths of the braidplain: the river's own width at both ends,
    /// swelling to the roughened belt width in between. `reach_widths` is per spine point.
    fn outer_banks(&self, reach_widths: &[f64]) -> (Vec<f64>, Vec<f64>) {
        let (surf, orig_spine, span_m, max_belt_hw) = (self.surf, self.orig_spine, self.span_m, self.max_belt_hw);
        let seg_n = orig_spine.len();
        let mut left_outer = vec![0.0_f64; seg_n];
        let mut right_outer = vec![0.0_f64; seg_n];
        for k in 0..seg_n {
            let u = k as f64 / (seg_n - 1) as f64;
            let env = quintic_bell(u);
            let w_orig = reach_widths[k];
            let rough_l = 1.0 + 0.18 * surf.bank_roughness(orig_spine[k][0], orig_spine[k][1], (span_m * 0.25).max(1400.0), self.main_salt + 7.1);
            let rough_r = 1.0 + 0.18 * surf.bank_roughness(orig_spine[k][0], orig_spine[k][1], (span_m * 0.25).max(1400.0), self.main_salt + 23.7);
            left_outer[k] = 0.5 * w_orig * (1.0 - env) + (max_belt_hw * rough_l).max(0.5 * w_orig) * env;
            right_outer[k] = 0.5 * w_orig * (1.0 - env) + (max_belt_hw * rough_r).max(0.5 * w_orig) * env;
        }
        (left_outer, right_outer)
    }

    /// Sweeps the unified braidplain polygon (two river points of lead-in and lead-out either
    /// side of `reach`) with the dry `bars` carved out as islands.
    fn sweep_braidplain(
        &self,
        pts: &[Point2D],
        widths: &[f64],
        reach: std::ops::RangeInclusive<usize>,
        left_outer: &[f64],
        right_outer: &[f64],
        bars: Vec<(Vec<Point2D>, RiverIslandKind)>,
    ) -> Option<RiverWaterPolygon> {
        let (start, end) = (*reach.start(), *reach.end());
        let seg_n = self.orig_spine.len();
        let mut sweep_pts = Vec::with_capacity(seg_n + 4);
        let mut lhw = Vec::with_capacity(seg_n + 4);
        let mut rhw = Vec::with_capacity(seg_n + 4);
        let pre_lo = start.saturating_sub(2);
        for k in pre_lo..start {
            sweep_pts.push(pts[k]);
            lhw.push(widths[k] * 0.5);
            rhw.push(widths[k] * 0.5);
        }
        for k in 0..seg_n {
            sweep_pts.push(self.orig_spine[k]);
            lhw.push(left_outer[k]);
            rhw.push(right_outer[k]);
        }
        let post_hi = (end + 2).min(pts.len() - 1);
        for k in (end + 1)..=post_hi {
            sweep_pts.push(pts[k]);
            lhw.push(widths[k] * 0.5);
            rhw.push(widths[k] * 0.5);
        }
        let blends = vec![0.0_f64; sweep_pts.len()];
        sweep_river_ribbon(self.surf, &sweep_pts, &lhw, &rhw, &blends, 0, bars)
    }
}
