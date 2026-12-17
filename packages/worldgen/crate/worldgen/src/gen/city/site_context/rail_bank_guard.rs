//! Bank-preserving railway deflection guard: validates deflected rail approach polylines against
//! rivers, oceans, and lakes so same-bank station approaches NEVER bow out into river channels
//! (`Ancon` class).

use super::site_queries::SiteQueries;
use crate::gen::city::geom_helpers::Pt;

#[inline]
fn is_rail_wet(q: &SiteQueries, x: f64, y: f64, margin_m: f64) -> bool {
    q.is_in_river(x, y, margin_m) || q.is_in_ocean_or_lake(x, y)
}

fn segment_hits_water(q: &SiteQueries, a: Pt, b: Pt, margin_m: f64) -> bool {
    let d = crate::math::len2(b[0] - a[0], b[1] - a[1]);
    let steps = ((d / 16.0).ceil() as usize).clamp(1, 32);
    for s in 0..=steps {
        let t = s as f64 / steps as f64;
        if is_rail_wet(q, a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, margin_m) {
            return true;
        }
    }
    false
}

/// Checks whether two dry points lie on the same bank of all local rivers.
fn points_on_same_bank(q: &SiteQueries, a: Pt, b: Pt) -> bool {
    if let Some(ref bg) = q.bank_grid {
        let ca = bg.component_at(a[0], a[1]);
        let cb = bg.component_at(b[0], b[1]);
        if ca > 0 && cb > 0 {
            return ca == cb;
        }
    }
    let mid = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
    let mut best: Option<(f64, Pt, Pt)> = None;
    for run in &q.local_river_runs {
        for w in run.pts.windows(2) {
            let mx = (w[0][0] + w[1][0]) * 0.5;
            let my = (w[0][1] + w[1][1]) * 0.5;
            let d2 = (mid[0] - mx).powi(2) + (mid[1] - my).powi(2);
            if best.is_none_or(|(bd, _, _)| d2 < bd) {
                best = Some((d2, w[0], w[1]));
            }
        }
    }
    let Some((_, r0, r1)) = best else { return true };
    let nx = -(r1[1] - r0[1]);
    let ny = r1[0] - r0[0];
    let sa = (a[0] - r0[0]) * nx + (a[1] - r0[1]) * ny;
    let sb = (b[0] - r0[0]) * nx + (b[1] - r0[1]) * ny;
    sa * sb > 0.0
}

/// Projects a single river-wet point smoothly back onto the dry approach bank (`ref_dry`'s side).
fn project_onto_dry_bank(q: &SiteQueries, p: Pt, ref_dry: Pt, target_comp: u16) -> Option<Pt> {
    let mut best: Option<(f64, Pt, Pt)> = None;
    for run in &q.local_river_runs {
        for w in run.pts.windows(2) {
            let dx = w[1][0] - w[0][0];
            let dy = w[1][1] - w[0][1];
            let l2 = dx * dx + dy * dy;
            let u = if l2 > 1e-6 { (((p[0] - w[0][0]) * dx + (p[1] - w[0][1]) * dy) / l2).clamp(0.0, 1.0) } else { 0.0 };
            let cx = w[0][0] + u * dx;
            let cy = w[0][1] + u * dy;
            let d2 = (p[0] - cx).powi(2) + (p[1] - cy).powi(2);
            if best.is_none_or(|(bd, _, _)| d2 < bd) {
                best = Some((d2, [cx, cy], [dx, dy]));
            }
        }
    }
    let is_ok = |cand: Pt| -> bool {
        if is_rail_wet(q, cand[0], cand[1], 7.5) {
            return false;
        }
        target_comp == 0
            || q.bank_grid.as_ref().is_none_or(|bg| {
                let c = bg.component_at(cand[0], cand[1]);
                c == 0 || c == target_comp
            })
    };
    if let Some((_, axis_pt, dir)) = best {
        let l = crate::math::len2(dir[0], dir[1]).max(1e-6);
        let mut nx = -dir[1] / l;
        let mut ny = dir[0] / l;
        if (ref_dry[0] - axis_pt[0]) * nx + (ref_dry[1] - axis_pt[1]) * ny < 0.0 {
            nx = -nx;
            ny = -ny;
        }
        for &sgn in &[1.0_f64, -1.0] {
            for step in 1..=80 {
                let d = step as f64 * 6.0 * sgn;
                let cand = [p[0] + nx * d, p[1] + ny * d];
                if is_ok(cand) {
                    return Some(cand);
                }
            }
        }
    }
    // Spiral search fallback around `p` when curving riverbanks, river polygons, or coves block
    // the single normal ray (up to 960 m to clear wide estuaries).
    for step in 1..=80 {
        let rad = step as f64 * 12.0;
        for k in 0..16 {
            let a = (k as f64) * std::f64::consts::TAU / 16.0;
            let cand = [p[0] + a.cos() * rad, p[1] + a.sin() * rad];
            if is_ok(cand) {
                return Some(cand);
            }
        }
    }
    None
}

/// Repairs a same-bank wet span `branch[lo..=hi]` via a dry cubic Hermite / straight chord
/// (Pass 1) or same-bank dry projection + spiral fallback + dry Laplacian smooth (Pass 2).
fn repair_same_bank_span(q: &SiteQueries, branch: &mut [Pt], lo: usize, hi: usize) {
    let m = branch.len();
    if hi <= lo + 1 {
        return;
    }
    let p0 = branch[lo];
    let p1 = branch[hi];
    if is_rail_wet(q, p0[0], p0[1], 5.0) || is_rail_wet(q, p1[0], p1[1], 5.0) || !points_on_same_bank(q, p0, p1) {
        return;
    }
    let steps = hi - lo;
    let chord = crate::math::len2(p1[0] - p0[0], p1[1] - p0[1]).max(1.0);
    let t0_vec = if lo > 0 { [p0[0] - branch[lo - 1][0], p0[1] - branch[lo - 1][1]] } else { [p1[0] - p0[0], p1[1] - p0[1]] };
    let t1_vec = if hi + 1 < m { [branch[hi + 1][0] - p1[0], branch[hi + 1][1] - p1[1]] } else { [p1[0] - p0[0], p1[1] - p0[1]] };
    let l0 = crate::math::len2(t0_vec[0], t0_vec[1]).max(1e-6);
    let l1 = crate::math::len2(t1_vec[0], t1_vec[1]).max(1e-6);

    for &scale in &[0.35_f64, 0.22, 0.12, 0.0] {
        let m0 = [(t0_vec[0] / l0) * chord * scale, (t0_vec[1] / l0) * chord * scale];
        let m1 = [(t1_vec[0] / l1) * chord * scale, (t1_vec[1] / l1) * chord * scale];
        let mut cand: Vec<Pt> = Vec::with_capacity(steps + 1);
        cand.push(p0);
        let mut all_dry = true;
        for s in 1..steps {
            let u = s as f64 / steps as f64;
            let u2 = u * u;
            let u3 = u2 * u;
            let pt = if scale == 0.0 {
                [p0[0] + (p1[0] - p0[0]) * u, p0[1] + (p1[1] - p0[1]) * u]
            } else {
                let h00 = 2.0 * u3 - 3.0 * u2 + 1.0;
                let h10 = u3 - 2.0 * u2 + u;
                let h01 = -2.0 * u3 + 3.0 * u2;
                let h11 = u3 - u2;
                [
                    h00 * p0[0] + h10 * m0[0] + h01 * p1[0] + h11 * m1[0],
                    h00 * p0[1] + h10 * m0[1] + h01 * p1[1] + h11 * m1[1],
                ]
            };
            if segment_hits_water(q, *cand.last().unwrap(), pt, 5.5) {
                all_dry = false;
                break;
            }
            cand.push(pt);
        }
        if all_dry && !segment_hits_water(q, *cand.last().unwrap(), p1, 5.5) {
            cand.push(p1);
            for (k, pt) in cand.into_iter().enumerate() {
                branch[lo + k] = pt;
            }
            return;
        }
    }

    let target_comp = q.bank_grid.as_ref().map_or(0, |bg| bg.component_at(p0[0], p0[1]));
    for k in (lo + 1)..hi {
        let wrong_bank = target_comp > 0
            && q.bank_grid.as_ref().is_some_and(|bg| {
                let c = bg.component_at(branch[k][0], branch[k][1]);
                c > 0 && c != target_comp
            });
        if is_rail_wet(q, branch[k][0], branch[k][1], 5.5) || wrong_bank {
            if let Some(moved) = project_onto_dry_bank(q, branch[k], p0, target_comp) {
                branch[k] = moved;
            } else {
                let u = (k - lo) as f64 / steps as f64;
                let lin = [p0[0] + (p1[0] - p0[0]) * u, p0[1] + (p1[1] - p0[1]) * u];
                if !is_rail_wet(q, lin[0], lin[1], 5.5) {
                    branch[k] = lin;
                } else if let Some(moved) = project_onto_dry_bank(q, lin, p0, target_comp) {
                    branch[k] = moved;
                } else {
                    branch[k] = if u < 0.5 { p0 } else { p1 };
                }
            }
        }
    }
    for _ in 0..4 {
        let prev = branch[lo..=hi].to_vec();
        for s in 1..steps {
            let a = prev[s - 1];
            let b = prev[s];
            let c = prev[s + 1];
            let cand = [0.25 * a[0] + 0.5 * b[0] + 0.25 * c[0], 0.25 * a[1] + 0.5 * b[1] + 0.25 * c[1]];
            if !is_rail_wet(q, cand[0], cand[1], 7.0) {
                branch[lo + s] = cand;
            }
        }
    }
}

/// Validates a deflected rail approach polyline against rivers/ocean/lakes: repairs BOTH global
/// same-bank bow-outs (`Bank A -> Water [-> Bank B -> Water] -> Bank A` across the deflection zone)
/// AND every local same-bank wet excursion (`dry_before .. wet_run .. dry_after`) so same-bank
/// station approaches stay 100% on dry land.
pub(crate) fn guard_same_bank_rail_branch(
    q: &SiteQueries,
    mut branch: Vec<Pt>,
    hub: Pt,
    reach: f64,
) -> Vec<Pt> {
    let m = branch.len();
    if m < 3 || (q.local_river_runs.is_empty() && q.local_river_polys.is_empty() && q.full_box_dry_land) {
        return branch;
    }
    let zone_r = reach + 360.0;
    let d_first = crate::math::len2(branch[0][0] - hub[0], branch[0][1] - hub[1]);
    let d_last = crate::math::len2(branch[m - 1][0] - hub[0], branch[m - 1][1] - hub[1]);
    let throat_is_start = d_first <= d_last;
    let throat_idx = if throat_is_start { 0 } else { m - 1 };

    // 0. If `onto_axis` swung the station throat endpoint itself into coastal ocean/lake/river water,
    //    project it cleanly back onto dry land on the station's bank before repairing the approach.
    if is_rail_wet(q, branch[throat_idx][0], branch[throat_idx][1], 5.0) {
        let hub_comp = q.bank_grid.as_ref().map_or(0, |bg| bg.component_at(hub[0], hub[1]));
        if let Some(dry_pt) = project_onto_dry_bank(q, branch[throat_idx], hub, hub_comp) {
            branch[throat_idx] = dry_pt;
        } else if !is_rail_wet(q, hub[0], hub[1], 5.0) {
            branch[throat_idx] = hub;
        }
    }

    // 1. Global same-bank span repair from the station throat end to the furthest same-bank dry
    //    vertex within the deflection zone (eliminates both single-dip and double-crossing bow-outs
    //    regardless of where intermediate river crossings occur).
    let anchor_opt = if throat_is_start {
        (0..m - 2).find(|&k| !is_rail_wet(q, branch[k][0], branch[k][1], 5.0))
    } else {
        (2..m).rev().find(|&k| !is_rail_wet(q, branch[k][0], branch[k][1], 5.0))
    };
    if let Some(anchor) = anchor_opt {
        let anchor_pt = branch[anchor];
        let far_opt = if throat_is_start {
            let first_beyond = (anchor + 2..m)
                .find(|&k| crate::math::len2(branch[k][0] - hub[0], branch[k][1] - hub[1]) >= reach && !is_rail_wet(q, branch[k][0], branch[k][1], 5.0));
            let hi_cap = first_beyond.unwrap_or(m - 1);
            (anchor + 2..=hi_cap).rev().find(|&k| {
                (crate::math::len2(branch[k][0] - hub[0], branch[k][1] - hub[1]) <= zone_r || Some(k) == first_beyond)
                    && !is_rail_wet(q, branch[k][0], branch[k][1], 5.0)
                    && points_on_same_bank(q, anchor_pt, branch[k])
            })
        } else {
            let first_beyond = (0..anchor.saturating_sub(1))
                .rev()
                .find(|&k| crate::math::len2(branch[k][0] - hub[0], branch[k][1] - hub[1]) >= reach && !is_rail_wet(q, branch[k][0], branch[k][1], 5.0));
            let lo_cap = first_beyond.unwrap_or(0);
            (lo_cap..anchor.saturating_sub(1)).find(|&k| {
                (crate::math::len2(branch[k][0] - hub[0], branch[k][1] - hub[1]) <= zone_r || Some(k) == first_beyond)
                    && !is_rail_wet(q, branch[k][0], branch[k][1], 5.0)
                    && points_on_same_bank(q, anchor_pt, branch[k])
            })
        };
        if let Some(far) = far_opt {
            let (lo, hi) = if anchor < far { (anchor, far) } else { (far, anchor) };
            if hi > lo + 1
                && (lo..hi).any(|k| is_rail_wet(q, branch[k][0], branch[k][1], 5.5) || segment_hits_water(q, branch[k], branch[k + 1], 5.5))
            {
                repair_same_bank_span(q, &mut branch, lo, hi);
            }
        }
    }

    // 2. Local per-wet-excursion repair for any residual same-bank dip within the deflection zone.
    let mut i = 1usize;
    while i + 1 < m {
        if crate::math::len2(branch[i][0] - hub[0], branch[i][1] - hub[1]) > zone_r
            || !is_rail_wet(q, branch[i][0], branch[i][1], 5.5)
        {
            i += 1;
            continue;
        }
        let w_start = i;
        let mut w_end = i;
        while w_end + 1 < m - 1 && is_rail_wet(q, branch[w_end + 1][0], branch[w_end + 1][1], 5.5) {
            w_end += 1;
        }
        if !is_rail_wet(q, branch[w_end + 1][0], branch[w_end + 1][1], 5.0) {
            repair_same_bank_span(q, &mut branch, w_start - 1, w_end + 1);
        } else if !is_rail_wet(q, branch[w_start - 1][0], branch[w_start - 1][1], 5.0) {
            let ref_dry = branch[w_start - 1];
            let target_comp = q.bank_grid.as_ref().map_or(0, |bg| bg.component_at(ref_dry[0], ref_dry[1]));
            for k in w_start..=w_end {
                if crate::math::len2(branch[k][0] - hub[0], branch[k][1] - hub[1]) <= zone_r {
                    if let Some(moved) = project_onto_dry_bank(q, branch[k], ref_dry, target_comp) {
                        branch[k] = moved;
                    } else {
                        branch[k] = ref_dry;
                    }
                }
            }
        }
        i = w_end + 2;
    }
    branch
}
