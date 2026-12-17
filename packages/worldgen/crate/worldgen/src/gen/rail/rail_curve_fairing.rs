//! Fairing rail curves after the track has been moved off the water: sharp zigzags cut off by
//! chords, and the remaining sharp corners rounded with Bézier curves (radius about 220 m or more),
//! keeping sea and lakes dry, the ends fixed and the tunnels as they were.

use super::lay_draw::MIN_STEP_M;
use super::rail_water::{lerp, lon_scale, midpoint, round_f32, TrackLine, Waters};
use crate::gen::spline::Point2D;

/// `line` with its zigzags cut off and its sharp corners rounded.
pub(super) fn fair_macro_rail_curves(w: &Waters, mut line: TrackLine) -> TrackLine {
    if line.pts.len() < 4 {
        return line;
    }
    for _pass in 0..48 {
        match collapse_one_zigzag(w, &line) {
            Some(next) => line = next,
            None => break,
        }
    }
    bezier_round_sharp_corners(w, line)
}

/// The turn in degrees at `b` on the way `a -> b -> c`.
fn turn_deg_geo(a: Point2D, b: Point2D, c: Point2D) -> f64 {
    let cos_lat = lon_scale(b[1]);
    let (v1x, v1y) = ((b[0] - a[0]) * cos_lat, b[1] - a[1]);
    let (v2x, v2y) = ((c[0] - b[0]) * cos_lat, c[1] - b[1]);
    let (l1, l2) = (crate::math::len2(v1x, v1y), crate::math::len2(v2x, v2y));
    if l1 < 1e-9 || l2 < 1e-9 {
        return 0.0;
    }
    ((v1x * v2x + v1y * v2y) / (l1 * l2)).clamp(-1.0, 1.0).acos().to_degrees()
}

/// Metres along `pts` to each point.
fn cum_geo_m(w: &Waters, pts: &[Point2D]) -> Vec<f64> {
    let mut cum = Vec::with_capacity(pts.len());
    cum.push(0.0);
    for s in pts.windows(2) {
        cum.push(cum.last().copied().unwrap_or(0.0) + w.meters(s[0], s[1]));
    }
    cum
}

/// The point `s` metres along `pts` (rounded to `f32`) and the segment it is on.
fn sample_geo_at(pts: &[Point2D], cum: &[f64], s: f64) -> (Point2D, usize) {
    let target = s.clamp(0.0, *cum.last().unwrap_or(&0.0));
    let mut seg = 0usize;
    while seg + 1 < cum.len() - 1 && cum[seg + 1] < target {
        seg += 1;
    }
    let (s0, s1) = (cum[seg], cum[seg + 1]);
    let t = if s1 > s0 + 1e-9 { ((target - s0) / (s1 - s0)).clamp(0.0, 1.0) } else { 0.0 };
    (round_f32(lerp(pts[seg], pts[seg + 1], t)), seg)
}

/// Where an arc `s` metres along `pts` meets the track, and the segment it is on. An arc end
/// nearer than a drawn step (`MIN_STEP_M`) to the point of the track kept beside it (the segment's
/// start for the arc's first end, `first`, else its end) is that point: the track kept never ends
/// in a stub shorter than a drawn step, which stored as `f32` is a false corner.
fn arc_end_at(pts: &[Point2D], cum: &[f64], s: f64, first: bool) -> (Point2D, usize) {
    let (p, seg) = sample_geo_at(pts, cum, s);
    let kept = if first { seg } else { seg + 1 };
    let s = s.clamp(0.0, *cum.last().unwrap_or(&0.0));
    if (cum[kept] - s).abs() < MIN_STEP_M {
        (pts[kept], seg)
    } else {
        (p, seg)
    }
}

/// The turn at point `i`, also measured between the points 30 m either side when there is room.
fn corner_turn(pts: &[Point2D], cum: &[f64], i: usize) -> f64 {
    let total = *cum.last().unwrap_or(&0.0);
    let mut ang = turn_deg_geo(pts[i - 1], pts[i], pts[i + 1]);
    if cum[i] > 30.0 && total - cum[i] > 30.0 {
        let (pb, _) = sample_geo_at(pts, cum, cum[i] - 30.0);
        let (pf, _) = sample_geo_at(pts, cum, cum[i] + 30.0);
        ang = ang.max(turn_deg_geo(pb, pts[i], pf));
    }
    ang
}

/// The sharpest turn anywhere along `pts`.
fn max_turn_30m_geo(w: &Waters, pts: &[Point2D]) -> f64 {
    if pts.len() < 3 {
        return 0.0;
    }
    let cum = cum_geo_m(w, pts);
    (1..pts.len() - 1).fold(0.0f64, |best, i| best.max(corner_turn(pts, &cum, i)))
}

/// `line` with its first open-air zigzag (a turn over 26°) cut off by the longest dry chord that
/// will do, if any.
fn collapse_one_zigzag(w: &Waters, line: &TrackLine) -> Option<TrackLine> {
    let (pts, tun) = (&line.pts, &line.tun);
    (1..pts.len().saturating_sub(1)).find_map(|i| {
        if tun[i - 1] || tun[i] {
            return None;
        }
        let ang = turn_deg_geo(pts[i - 1], pts[i], pts[i + 1]);
        if ang <= 26.0 {
            return None;
        }
        let (lo, hi) = zigzag_chord(w, line, i, ang > 40.0)?;
        Some(line.splice(lo, [(pts[hi], false)], hi))
    })
}

/// The longest open-air chord (up to 14 segments, 1.4 km) across point `i` that may replace the
/// track (a short bridge allowed if the turn is `severe`).
fn zigzag_chord(w: &Waters, line: &TrackLine, i: usize, severe: bool) -> Option<(usize, usize)> {
    let n = line.pts.len();
    for span in (2..=14usize).rev() {
        for back in 1..span {
            let fwd = span - back;
            if i < back || i + fwd >= n {
                continue;
            }
            let (lo, hi) = (i - back, i + fwd);
            if (lo..hi).any(|k| line.tun[k]) || w.meters(line.pts[lo], line.pts[hi]) > 1_400.0 {
                continue;
            }
            if w.chord_fair_ok(line.pts[lo], line.pts[hi], severe) {
                return Some((lo, hi));
            }
        }
    }
    None
}

/// `line` with its sharp corners (over 13.5°, at a point or over 30 m) rounded, sharpest first.
/// A corner that cannot be rounded, or only partly, is left and the others are still rounded.
fn bezier_round_sharp_corners(w: &Waters, mut line: TrackLine) -> TrackLine {
    let mut skipped: Vec<Point2D> = Vec::new();
    for _pass in 0..160 {
        if line.pts.len() < 3 {
            break;
        }
        let cum = cum_geo_m(w, &line.pts);
        let Some((ci, ang)) = sharpest_corner(&line.pts, &cum, &skipped) else { break };
        match round_corner(w, &line, &cum, ci, ang) {
            Some(rounded) => {
                line = rounded.line;
                if rounded.turn_after > 13.5 {
                    skipped.push(rounded.arc_mid);
                }
            }
            None => skipped.push(line.pts[ci]),
        }
    }
    line
}

/// The sharpest corner over 13.5° not at a skipped point.
fn sharpest_corner(pts: &[Point2D], cum: &[f64], skipped: &[Point2D]) -> Option<(usize, f64)> {
    let mut worst: Option<(usize, f64)> = None;
    for i in 1..pts.len() - 1 {
        if skipped.iter().any(|sp| (sp[0] - pts[i][0]).abs() < 1e-5 && (sp[1] - pts[i][1]).abs() < 1e-5) {
            continue;
        }
        let ang = corner_turn(pts, cum, i);
        if ang > 13.5 && worst.is_none_or(|(_, wa)| ang > wa) {
            worst = Some((i, ang));
        }
    }
    worst
}

/// A corner rounded: the new line, its sharpest turn left near the arc, and the arc's middle.
struct Rounded {
    line: TrackLine,
    turn_after: f64,
    arc_mid: Point2D,
}

/// Rounds the corner at `ci` (turning `ang` degrees), trying shorter cuts until one fits.
fn round_corner(w: &Waters, line: &TrackLine, cum: &[f64], ci: usize, ang: f64) -> Option<Rounded> {
    let total = *cum.last().unwrap_or(&0.0);
    let s_center = cum[ci];
    let max_cut = (s_center * 0.88).min((total - s_center) * 0.88);
    let half = (ang.to_radians() * 0.5).clamp(0.05, 1.48);
    let ideal_cut = (250.0 * half.tan()).clamp(150.0, 560.0);
    let handle_frac = ((4.0 / 3.0) * (half * 0.5).tan() / half.tan()).clamp(0.24, 0.68);
    let corner = Corner { w, line, cum, ci, ang, handle_frac };
    [ideal_cut, ideal_cut * 0.72, ideal_cut * 0.50, 120.0, 75.0, 45.0].into_iter().find_map(|want_cut| {
        let cut = want_cut.min(max_cut);
        if cut < 18.0 {
            return None;
        }
        corner.rounded_with_cut(cut)
    })
}

/// A sharp corner being rounded.
struct Corner<'c> {
    w: &'c Waters<'c>,
    line: &'c TrackLine,
    cum: &'c [f64],
    ci: usize,
    ang: f64,
    /// How far along each tangent the Bézier handles reach.
    handle_frac: f64,
}

impl Corner<'_> {
    /// The corner rounded from `cut` metres before to `cut` metres after it, with the apex pulled
    /// in by one of a few amounts, if the arc stays clear of water and really eases the turn.
    fn rounded_with_cut(&self, cut: f64) -> Option<Rounded> {
        let (pts, tun) = (&self.line.pts, &self.line.tun);
        let s_center = self.cum[self.ci];
        let (p_lo, lo_seg) = arc_end_at(pts, self.cum, s_center - cut, true);
        let (p_hi, hi_seg) = arc_end_at(pts, self.cum, s_center + cut, false);
        let segs = lo_seg..=hi_seg.min(tun.len().saturating_sub(1));
        let all_tun = segs.clone().all(|k| tun[k]);
        let allow_br = segs.into_iter().any(|k| self.w.seg_has_any_water(pts[k], pts[k + 1])) || self.ang > 30.0;
        let arc_steps = ((cut * 2.0 / 26.0).ceil() as usize).clamp(6, 22);
        let mid_chord = midpoint(p_lo, p_hi);
        for apex_scale in [1.0_f64, 0.55, 0.25, 1.30] {
            let ctrl = lerp(mid_chord, pts[self.ci], apex_scale);
            let (c1, c2) = (lerp(p_lo, ctrl, self.handle_frac), lerp(p_hi, ctrl, self.handle_frac));
            let arc: Vec<Point2D> = (0..=arc_steps).map(|k| round_f32(cubic_bezier(p_lo, c1, c2, p_hi, k as f64 / arc_steps as f64))).collect();
            if !all_tun && !arc.windows(2).all(|s| self.w.chord_fair_ok(s[0], s[1], allow_br)) {
                continue;
            }
            let mut check_arc = Vec::with_capacity(arc.len() + 2);
            check_arc.extend(pts.get(lo_seg));
            check_arc.extend_from_slice(&arc);
            check_arc.extend(pts.get(hi_seg + 1));
            let turn_after = max_turn_30m_geo(self.w, &check_arc);
            if turn_after >= self.ang - 1.5 {
                continue;
            }
            let (t_lo, t_hi) = (tun[lo_seg], tun[hi_seg.min(tun.len() - 1)]);
            let seg_tun = |ai: usize| match ai {
                0 => t_lo,
                _ if all_tun => true,
                _ if t_lo != t_hi => if ai * 2 <= arc.len() { t_lo } else { t_hi },
                _ => false,
            };
            let line = self.line.splice(lo_seg, arc.iter().enumerate().map(|(ai, &p)| (p, seg_tun(ai))), hi_seg);
            return Some(Rounded { line, turn_after, arc_mid: arc[arc.len() / 2] });
        }
        None
    }
}

/// The point at `t` on the cubic Bézier curve `p0, c1, c2, p3`.
fn cubic_bezier(p0: Point2D, c1: Point2D, c2: Point2D, p3: Point2D, t: f64) -> Point2D {
    let omt = 1.0 - t;
    let at = |i: usize| omt * omt * omt * p0[i] + 3.0 * omt * omt * t * c1[i] + 3.0 * omt * t * t * c2[i] + t * t * t * p3[i];
    [at(0), at(1)]
}
