//! Moving laid track off the water: extra points where a line meets water, points in the sea or a
//! lake moved onto dry land, chords across coves bent round them, and river meanders cut off.

use super::rail_bridge_spans::flag_runs;
use super::rail_water::{lerp, midpoint, probe_points, round_f32, wet_probe_span, TrackLine, Waters};
use crate::gen::road_graph::river_bridge_probes::deflect_out_of_water;
use crate::gen::spline::Point2D;

/// `line` with extra points close together wherever a segment meets water, so later steps can
/// move the wet part alone.
pub(super) fn subdivide_wet_neighborhoods(w: &Waters, line: &TrackLine) -> TrackLine {
    let mut out = TrackLine::with_capacity(line.pts.len() + 32);
    let mut wet_buf: Vec<bool> = Vec::new();
    let mut parts_buf: Vec<(f64, f64)> = Vec::new();
    out.push(line.pts[0], false);
    for (k, &tun) in line.tun.iter().enumerate() {
        let (a, b) = (line.pts[k], line.pts[k + 1]);
        if !tun {
            densify_wet_stretch(w, a, b, &mut wet_buf, &mut parts_buf, &mut out);
        }
        out.push(b, tun);
    }
    out
}

/// Pushes points every ~32 m over each wet part of `a -> b` (with 140 m either side; parts whose
/// margins meet are one part).
fn densify_wet_stretch(
    w: &Waters,
    a: Point2D,
    b: Point2D,
    wet: &mut Vec<bool>,
    parts: &mut Vec<(f64, f64)>,
    out: &mut TrackLine,
) {
    let mut near = w.water_near(a, b);
    if !near.rivers && !near.sea {
        return;
    }
    let len_m = w.meters(a, b);
    if len_m <= 48.0 {
        return;
    }
    near.lakes = near.sea && w.lakes.bbox_hits_any_lake(a, b);
    let probes = near.probes(len_m, 4);
    wet.clear();
    wet.resize(probes, false);
    for (s, p) in probe_points(a, b, probes) {
        wet[s] = w.water_at(p, near);
    }
    let pad_t = (140.0 / len_m).min(0.45);
    padded_wet_parts_into(wet, pad_t, parts);
    for &(t_lo, t_hi) in parts.iter() {
        let sub_steps = ((((t_hi - t_lo) * len_m) / 32.0).ceil() as usize).clamp(2, 96);
        if t_lo > 0.02 {
            out.push(lerp(a, b, t_lo), false);
        }
        for s in 1..sub_steps {
            out.push(lerp(a, b, t_lo + (t_hi - t_lo) * (s as f64 / sub_steps as f64)), false);
        }
        if t_hi < 0.98 {
            out.push(lerp(a, b, t_hi), false);
        }
    }
}

/// The wet parts of a segment probed at `wet` (probe `s` at `s / wet.len()` of the way), as
/// fractions of it, each `pad_t` wider either side; parts that then meet are merged.
fn padded_wet_parts_into(wet: &[bool], pad_t: f64, parts: &mut Vec<(f64, f64)>) {
    let probes = wet.len() as f64;
    parts.clear();
    for (first, end) in flag_runs(wet) {
        let t_lo = (first as f64 / probes - pad_t).clamp(0.0, 1.0);
        let t_hi = ((end - 1) as f64 / probes + pad_t).clamp(0.0, 1.0);
        match parts.last_mut() {
            Some(last) if t_lo <= last.1 => last.1 = last.1.max(t_hi),
            _ => parts.push((t_lo, t_hi)),
        }
    }
}

/// `line` with its points in the sea or a lake moved onto dry land, and its chords across coastal
/// coves and lake bays bent round them.
pub(super) fn deflect_ocean_and_lake_grazes(w: &Waters, mut line: TrackLine) -> TrackLine {
    pull_points_ashore(w, &mut line);
    for _pass in 0..5 {
        let (next, changed) = bend_round_coves(w, &line);
        line = next;
        if !changed {
            break;
        }
    }
    line
}

/// Whether `p` is in a lake or the sea (river water aside).
fn in_ocean_or_lake(w: &Waters, p: Point2D) -> bool {
    (w.lakes.bbox_hits_any_lake(p, p) && w.lakes.point_in_any_lake(p[0], p[1]))
        || (!w.dry.is_dry_land(p[0], p[1]) && (!w.rivers.bbox_has_hydro(p, p, 14.0) || w.river_at(p, 14.0).is_none()))
}

/// Moves each contiguous open-air run in sea or lake water onto dry land, **only** when every
/// point in that run can be projected ashore (a coastal/cove graze). Genuine open-sea or wide-lake
/// bridge crossings (where mid-crossing points have no shore within reach) are left untouched on
/// their smooth bridge alignment so shore-adjacent bridge vertices are never torn sideways into
/// sharp abutment kinks.
fn pull_points_ashore(w: &Waters, line: &mut TrackLine) {
    let (pts, tun) = (&mut line.pts, &line.tun);
    let n = pts.len();
    let mut moved = vec![false; n];
    let mut i = 1usize;
    while i < n.saturating_sub(1) {
        if tun[i - 1] || tun[i] || !in_ocean_or_lake(w, pts[i]) {
            i += 1;
            continue;
        }
        let run_start = i;
        while i < n.saturating_sub(1) && !tun[i - 1] && !tun[i] && in_ocean_or_lake(w, pts[i]) {
            i += 1;
        }
        let run_end = i;
        let mut projected: Vec<Point2D> = Vec::with_capacity(run_end - run_start);
        let mut all_ashore = true;
        for k in run_start..run_end {
            match w.project_out_of_ocean_or_lake(pts[k], pts[k - 1], pts[k + 1]) {
                Some(p) => projected.push(p),
                None => {
                    all_ashore = false;
                    break;
                }
            }
        }
        if all_ashore {
            for (offset, p) in projected.into_iter().enumerate() {
                pts[run_start + offset] = p;
                moved[run_start + offset] = true;
            }
        }
    }
    if !moved.iter().any(|&m| m) {
        return;
    }
    smooth_pulled_points(w, pts, tun, &moved);
}

/// Eases points moved ashore toward their neighbours where that stays dry.
fn smooth_pulled_points(w: &Waters, pts: &mut [Point2D], tun: &[bool], moved: &[bool]) {
    for _ in 0..3 {
        let prev = pts.to_vec();
        for i in 1..pts.len() - 1 {
            if !moved[i] || tun[i - 1] || tun[i] {
                continue;
            }
            let cand = round_f32([
                prev[i - 1][0] * 0.25 + prev[i][0] * 0.5 + prev[i + 1][0] * 0.25,
                prev[i - 1][1] * 0.25 + prev[i][1] * 0.5 + prev[i + 1][1] * 0.25,
            ]);
            if w.dry.is_dry_land(cand[0], cand[1])
                && !w.lakes.point_in_any_lake(cand[0], cand[1])
                && w.river_at(cand, 8.0).is_none()
            {
                pts[i] = cand;
            }
        }
    }
}

/// One pass putting a dry point in the middle of each open-air chord between dry points that cuts
/// across a cove or bay; whether any was added.
fn bend_round_coves(w: &Waters, line: &TrackLine) -> (TrackLine, bool) {
    let mut changed = false;
    let mut out = TrackLine::with_capacity(line.pts.len() + 8);
    out.push(line.pts[0], false);
    for (k, &tun) in line.tun.iter().enumerate() {
        let (a, b) = (line.pts[k], line.pts[k + 1]);
        if tun || !w.dry.bbox_may_have_water(a, b) || in_ocean_or_lake(w, a) || in_ocean_or_lake(w, b) {
            out.push(b, tun);
            continue;
        }
        if let Some(p) = cove_detour(w, a, b) {
            out.push(p, false);
            changed = true;
        }
        out.push(b, false);
    }
    (out, changed)
}

/// The dry point to bend `a -> b` through when it cuts across sea or lake water.
fn cove_detour(w: &Waters, a: Point2D, b: Point2D) -> Option<Point2D> {
    let has_lake = w.lakes.bbox_hits_any_lake(a, b);
    let has_hydro = w.river_near(a, b, 14.0);
    let len_m = w.meters(a, b);
    if len_m <= 10.0 {
        return None;
    }
    let probes = ((len_m / 12.0).ceil() as usize).clamp(3, 128);
    let (fw, lw) = wet_probe_span(a, b, probes, |p| {
        (has_lake && w.lakes.point_in_any_lake(p[0], p[1]))
            || (!w.dry.is_dry_land(p[0], p[1]) && (!has_hydro || w.river_at(p, 14.0).is_none()))
    })?;
    let tm = ((fw + lw) as f64 * 0.5) / probes as f64;
    w.project_out_of_ocean_or_lake(lerp(a, b, tm), a, b)
}

/// `line` with up to three meanders cut off: two river crossings close together that come back to
/// the same bank are replaced by a dry chord (or a chord bent once round the river).
pub(super) fn collapse_same_bank_meanders(w: &Waters, mut line: TrackLine) -> TrackLine {
    for _pass in 0..3 {
        if line.tun.len() < 3 {
            break;
        }
        let runs = wet_segment_runs(w, &line);
        if runs.len() < 2 {
            break;
        }
        let Some((lo, hi, patch)) = runs.windows(2).find_map(|r| meander_shortcut(w, &line, r[0], r[1])) else {
            break;
        };
        line = line.splice(lo, patch.into_iter().skip(1).map(|p| (p, false)), hi);
    }
    line
}

/// The runs of consecutive open-air segments over water, as `(first segment, end point)`.
fn wet_segment_runs(w: &Waters, line: &TrackLine) -> Vec<(usize, usize)> {
    let pts = &line.pts;
    let wet: Vec<bool> = (0..line.tun.len())
        .map(|k| !line.tun[k] && w.river_near(pts[k], pts[k + 1], 0.0) && w.seg_has_any_water(pts[k], pts[k + 1]))
        .collect();
    flag_runs(&wet)
}

/// The shortcut from the start of wet run `(s0, e0)` to the end of the next one `(s1, e1)`: the
/// points from `pts[s0]` to `pts[e1]`, if the two crossings are a meander that can be cut off.
fn meander_shortcut(w: &Waters, line: &TrackLine, (s0, e0): (usize, usize), (s1, e1): (usize, usize)) -> Option<(usize, usize, Vec<Point2D>)> {
    let pts = &line.pts;
    if (s0..e1).any(|x| line.tun[x]) {
        return None;
    }
    let gap_m = (e0..s1).fold(0.0, |m, g| m + w.meters(pts[g], pts[g + 1]));
    if gap_m > 650.0 {
        return None;
    }
    let (p0, p1) = (pts[s0], pts[e1]);
    if w.meters(p0, p1) > 1200.0 || w.lakes.segment_crosses_any_lake(p0, p1) {
        return None;
    }
    if !w.seg_has_any_water(p0, p1) {
        return Some((s0, e1, vec![p0, p1]));
    }
    let mid = midpoint(p0, p1);
    let h = w.river_at(mid, 160.0)?;
    let same_bank = w.bank_side(&h, p0) * w.bank_side(&h, p1) > 0.0;
    if !same_bank {
        return None;
    }
    let wp = deflect_out_of_water(w.state, w.rivers, mid, &h, p0, w.m_per_deg, false)?;
    (!w.seg_has_any_water(p0, wp) && !w.seg_has_any_water(wp, p1)).then(|| (s0, e1, vec![p0, wp, p1]))
}
