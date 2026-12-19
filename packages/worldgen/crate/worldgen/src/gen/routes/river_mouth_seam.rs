//! Smooth offshore seams where a river route meets its sea leg.

use super::land_clearance_at::DEG_TO_RAD;
use super::sea_hairpins::eliminate_offshore_hairpins;
use super::sea_loop_prune::prune_sea_self_crossings;
use super::sea_smooth::turn_angle_deg;
use super::segment_stays_ocean::segment_stays_ocean;
use crate::core::WorldState;
use crate::gen::spline::Point2D;

/// Smooths the river-to-ocean junction around `seam_idx` (vertex index in `coords`), verifying
/// offshore segments remain in drawn ocean, pruning any self-crossings, and eliminating `> 88°` hairpins.
pub fn smooth_mouth_seam(state: &WorldState, coords: &mut Vec<f32>, seam_idx: usize, ocean_hint: usize) {
    let n = coords.len() / 2;
    if n < 4 || seam_idx == 0 || seam_idx + 1 >= n {
        return;
    }
    let lo = seam_idx.saturating_sub(1).max(1);
    let hi = (seam_idx + 2).min(n - 2);
    for _pass in 0..2 {
        for idx in lo..=hi {
            let a: Point2D = [coords[(idx - 1) * 2] as f64, coords[(idx - 1) * 2 + 1] as f64];
            let b: Point2D = [coords[idx * 2] as f64, coords[idx * 2 + 1] as f64];
            let c: Point2D = [coords[(idx + 1) * 2] as f64, coords[(idx + 1) * 2 + 1] as f64];
            let cand: Point2D = [
                ((a[0] * 0.25 + b[0] * 0.5 + c[0] * 0.25) as f32 as f64),
                ((a[1] * 0.25 + b[1] * 0.5 + c[1] * 0.25) as f32 as f64),
            ];
            let ok = if idx >= seam_idx {
                segment_stays_ocean(state, a, cand, ocean_hint)
                    && segment_stays_ocean(state, cand, c, ocean_hint)
            } else {
                true
            };
            if ok {
                coords[idx * 2] = cand[0] as f32;
                coords[idx * 2 + 1] = cand[1] as f32;
            }
        }
    }
    sanitize_offshore_tail_f32(state, coords, seam_idx, ocean_hint);
}

/// The points of a river-to-sea route around its seam (from two points before it to the end),
/// with the ocean cell hint of each.
struct OffshoreTail {
    pts: Vec<Point2D>,
    hints: Vec<usize>,
    /// Index of the seam point within `pts`.
    seam_off: usize,
    ocean_hint: usize,
}

impl OffshoreTail {
    /// Removes hairpins from the sea part of the tail (after the seam). Returns whether it changed.
    fn eliminate_sea_hairpins(&mut self, state: &WorldState) -> bool {
        let sea_start = (self.seam_off + 1).min(self.pts.len());
        if self.pts.len().saturating_sub(sea_start) >= 3 {
            let mut sea_sub = self.pts[sea_start..].to_vec();
            let mut sea_hints = self.hints[sea_start..].to_vec();
            if eliminate_offshore_hairpins(state, &mut sea_sub, &mut sea_hints, 85.0) {
                self.pts.truncate(sea_start);
                self.pts.extend(sea_sub);
                self.hints.truncate(sea_start);
                self.hints.extend(sea_hints);
                return true;
            }
        }
        false
    }

    /// Pulls the sharp corner at `idx` (turning `ang` degrees) toward the chord between its
    /// neighbours, by the largest tried weight that eases the turn and keeps the way out in ocean.
    fn pull_corner_toward_chord(&mut self, state: &WorldState, idx: usize, ang: f64) -> bool {
        let (a, b, c) = (self.pts[idx - 1], self.pts[idx], self.pts[idx + 1]);
        let mid = [0.5 * (a[0] + c[0]), 0.5 * (a[1] + c[1])];
        for &w in &[0.90_f64, 0.70, 0.50, 0.30] {
            let cand = [((b[0] * (1.0 - w) + mid[0] * w) as f32 as f64), ((b[1] * (1.0 - w) + mid[1] * w) as f32 as f64)];
            let out_ok = idx <= self.seam_off
                || segment_stays_ocean(state, cand, c, self.ocean_hint)
                || (idx + 2 == self.pts.len() && crate::math::len2(cand[0] - c[0], cand[1] - c[1]) < 0.012);
            if out_ok && turn_angle_deg(a, cand, c) < ang - 5.0 {
                self.pts[idx] = cand;
                return true;
            }
        }
        false
    }

    /// Replaces the sharp corner at `idx` with two points cutting it off (a bevel), when both new
    /// turns are gentle and the way out stays in ocean.
    fn bevel_corner(&mut self, state: &WorldState, idx: usize) -> bool {
        let (a, b, c) = (self.pts[idx - 1], self.pts[idx], self.pts[idx + 1]);
        let cos_lat = f64::cos(b[1] * DEG_TO_RAD).max(0.15);
        let la = crate::math::len2((a[0] - b[0]) * cos_lat, a[1] - b[1]);
        let lb = crate::math::len2((c[0] - b[0]) * cos_lat, c[1] - b[1]);
        let min_l = la.min(lb);
        if min_l > 1e-6 {
            for &frac in &[0.38_f64, 0.25, 0.14] {
                let fa = (min_l * frac / la).min(0.45);
                let fb = (min_l * frac / lb).min(0.45);
                let q = [((b[0] + (a[0] - b[0]) * fa) as f32 as f64), ((b[1] + (a[1] - b[1]) * fa) as f32 as f64)];
                let r = [((b[0] + (c[0] - b[0]) * fb) as f32 as f64), ((b[1] + (c[1] - b[1]) * fb) as f32 as f64)];
                if turn_angle_deg(a, q, r) <= 85.0
                    && turn_angle_deg(q, r, c) <= 85.0
                    && (idx == self.seam_off || segment_stays_ocean(state, r, c, self.ocean_hint))
                {
                    self.pts[idx] = q;
                    self.pts.insert(idx + 1, r);
                    self.hints.insert(idx + 1, self.ocean_hint);
                    return true;
                }
            }
        }
        false
    }

    /// Whether the corner at `idx` sits so close to the point before it that it can be dropped
    /// without leaving a sharp turn there.
    fn can_drop_corner(&self, idx: usize) -> bool {
        let (a, b, c) = (self.pts[idx - 1], self.pts[idx], self.pts[idx + 1]);
        crate::math::len2(a[0] - b[0], a[1] - b[1]) < 0.020
            && (idx < 2 || turn_angle_deg(self.pts[idx - 2], a, c) <= 85.0)
    }

    /// One pass easing sharp corners around the shoreline transition
    /// (`seam_off - 1 ..= seam_off + 2`). Returns whether any point changed.
    fn ease_shoreline_transition(&mut self, state: &WorldState) -> bool {
        let mut local = false;
        let max_idx = (self.seam_off + 2).min(self.pts.len().saturating_sub(2));
        let mut idx = self.seam_off.saturating_sub(1).max(1);
        while idx <= max_idx && idx + 1 < self.pts.len() {
            let ang = turn_angle_deg(self.pts[idx - 1], self.pts[idx], self.pts[idx + 1]);
            if ang <= 85.0 {
                idx += 1;
                continue;
            }
            if self.pull_corner_toward_chord(state, idx, ang) {
                local = true;
            } else if idx >= self.seam_off && self.pts.len() >= 4 {
                if self.bevel_corner(state, idx) {
                    local = true;
                    idx += 1;
                } else if self.can_drop_corner(idx) {
                    self.pts.remove(idx);
                    self.hints.remove(idx);
                    local = true;
                    continue;
                }
            }
            idx += 1;
        }
        local
    }
}

/// Sanitizes the offshore tail (`seam_idx..`) of a combined river-to-sea `Vec<f32>` route so
/// river-to-sea connectors have 0 self-crossings and 0 offshore `> 90°` hairpins while preserving
/// the inland thalweg and exact final harbor anchor.
fn sanitize_offshore_tail_f32(state: &WorldState, coords: &mut Vec<f32>, seam_idx: usize, ocean_hint: usize) {
    let n = coords.len() / 2;
    if n < 4 || seam_idx >= n.saturating_sub(1) {
        return;
    }
    let start_i = seam_idx.saturating_sub(2);
    let seam_off = seam_idx - start_i;
    let tail_pts: Vec<Point2D> = (start_i..n)
        .map(|k| [coords[k * 2] as f64, coords[k * 2 + 1] as f64])
        .collect();
    let tail_hints = vec![ocean_hint; tail_pts.len()];
    let mut tail = OffshoreTail { pts: tail_pts, hints: tail_hints, seam_off, ocean_hint };

    let mut changed = prune_sea_self_crossings(state, &mut tail.pts, &mut tail.hints);
    if tail.eliminate_sea_hairpins(state) {
        changed = true;
    }
    // Smooth any shoreline-transition hairpin (`seam_off - 1 ..= seam_off + 2`) AFTER offshore pruning!
    for _pass in 0..4 {
        if !tail.ease_shoreline_transition(state) {
            break;
        }
        changed = true;
    }
    if prune_sea_self_crossings(state, &mut tail.pts, &mut tail.hints) {
        changed = true;
    }
    if changed {
        coords.truncate(start_i * 2);
        for p in tail.pts {
            coords.push(p[0] as f32);
            coords.push(p[1] as f32);
        }
    }
}
