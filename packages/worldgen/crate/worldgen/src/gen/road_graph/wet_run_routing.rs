//! The road's way past each stretch of river water on its line: along the bank where it would
//! run down the river, square across where it crosses.

use super::river_bridge_probes::{compute_wet_run_alignment, deflect_out_of_water, push_pt_dedup, snap_perpendicular_crossing};
use super::river_crossing_index::{RiverCrossingIndex, RiverWaterHit};
use super::route_bridge_cleanup::smooth_deflected_bank_run;
use super::square_crossing::{emit_crossing, CrossingCtx};
use super::terminal_wet_bridge::{emit_terminal_wet_run, TerminalWetRun, BridgeLimits};
use crate::core::WorldState;
use crate::core::geo::haversine_meters;
use crate::gen::spline::Point2D;

const DEG_TO_RAD: f64 = std::f64::consts::PI / 180.0;

/// Whether the path leaves the water of the wet run `run_start..=run_end` on the bank it entered
/// from. Its offset from the river's centreline (the nearest centreline point to the path point)
/// turns with the river round a bend, and reverses only where the path crosses the centreline: an
/// even count of reversals from the dry point before the run to the dry point after it is one bank.
fn wet_run_stays_on_one_bank(
    dense: &[Point2D],
    wet_hits: &[Option<RiverWaterHit>],
    run_start: usize,
    run_end: usize,
    m_lon: f64,
    m_lat: f64,
) -> bool {
    let offset = |p: Point2D, k: usize| {
        let axis = wet_hits[k].unwrap().axis_pt;
        [(p[0] - axis[0]) * m_lon, (p[1] - axis[1]) * m_lat]
    };
    let ends = [offset(dense[run_start - 1], run_start), offset(dense[run_end + 1], run_end)];
    let offsets = std::iter::once(ends[0]).chain((run_start..=run_end).map(|k| offset(dense[k], k))).chain([ends[1]]);
    let mut last: Option<[f64; 2]> = None;
    let mut crossings = 0;
    for d in offsets.filter(|d| crate::math::len2(d[0], d[1]) > 0.5) {
        if last.is_some_and(|l| l[0] * d[0] + l[1] * d[1] < 0.0) {
            crossings += 1;
        }
        last = Some(d);
    }
    crossings % 2 == 0
}

/// A stretch of consecutive in-water points of the road, `start..=end` in `dense`.
struct WetRun {
    start: usize,
    end: usize,
    /// The widest river width met along it.
    max_w: f64,
    /// Its length along the road.
    len_m: f64,
}

/// One deflect-and-snap pass over a densified road: the road, which of its points are in river
/// water, and the measures the pass works with.
struct WetRunRouter<'a> {
    state: &'a WorldState,
    idx: &'a RiverCrossingIndex,
    dense: &'a [Point2D],
    wet_hits: &'a [Option<RiverWaterHit>],
    min_bridge_w: f64,
    r: f64,
    m_per_deg: f64,
}

impl WetRunRouter<'_> {
    /// The wet run beginning at in-water point `i`.
    fn wet_run_from(&self, i: usize) -> WetRun {
        let (dense, wet_hits) = (self.dense, self.wet_hits);
        let mut run_end = i;
        let mut max_w = wet_hits[i].unwrap().width_m;
        let mut run_len_m = 0.0;
        while run_end + 1 < dense.len() && wet_hits[run_end + 1].is_some() {
            run_len_m += haversine_meters(
                dense[run_end][0],
                dense[run_end][1],
                dense[run_end + 1][0],
                dense[run_end + 1][1],
                self.r,
            );
            run_end += 1;
            max_w = max_w.max(wet_hits[run_end].unwrap().width_m);
        }
        WetRun { start: i, end: run_end, max_w, len_m: run_len_m }
    }

    /// Moves point `k` of the road out of the water onto the bank `bank_ref` is on.
    fn deflect_point(&self, k: usize, bank_ref: Point2D) -> Option<Point2D> {
        let h = self.wet_hits[k].unwrap();
        deflect_out_of_water(self.state, self.idx, self.dense[k], &h, bank_ref, self.m_per_deg, false)
    }

    /// Moves the points `ks` of a wet run onto one bank, each following the one before
    /// (`bank_ref` first), collecting those that could be moved.
    fn deflect_onto_bank(&self, ks: impl Iterator<Item = usize>, bank_ref: Point2D, deflected_pts: &mut Vec<Point2D>) {
        let mut cur_ref = bank_ref;
        for k in ks {
            if let Some(moved) = self.deflect_point(k, cur_ref) {
                deflected_pts.push(moved);
                cur_ref = moved;
            }
        }
    }

    /// Pick the tightest perpendicular crossing near the exit end using that point's OWN local
    /// tangent! Returns its two bank points, its span and how far along the deflected run it
    /// leaves from.
    fn tightest_crossing_near_exit(&self, run: &WetRun, deflected_pts: &[Point2D]) -> Option<(Point2D, Point2D, f64, usize)> {
        let entry_dry = self.dense[run.start - 1];
        let exit_dry = self.dense[run.end + 1];
        let mut best_cross: Option<(Point2D, Point2D, f64, usize)> = None;
        for pk in (run.start..=run.end).rev() {
            let ph = self.wet_hits[pk].unwrap();
            let approach_pt = deflected_pts
                .get(pk - run.start)
                .copied()
                .or_else(|| deflected_pts.last().copied())
                .unwrap_or(entry_dry);
            if let Some((b0, b1, span)) = snap_perpendicular_crossing(self.state, self.idx, [approach_pt, self.dense[pk], exit_dry], ph.tangent, ph.width_m, self.m_per_deg) {
                if best_cross.is_none_or(|(_, _, bs, _)| span < bs) {
                    best_cross = Some((b0, b1, span, pk - run.start));
                }
                if span <= ph.width_m * 1.35 + 40.0 {
                    break;
                }
            }
        }
        best_cross
    }

    /// Lays a run that follows the river along one bank, crossing at the end when the road
    /// leaves on the other bank.
    fn emit_along_bank(&self, run: &WetRun, same_bank: bool, clean: &mut Vec<Point2D>) {
        let entry_dry = self.dense[run.start - 1];
        let exit_dry = self.dense[run.end + 1];
        let entry_to_exit_m = haversine_meters(entry_dry[0], entry_dry[1], exit_dry[0], exit_dry[1], self.r);
        // Strictly stay on ONE consistent bank (entry_dry's side) — never flip sides mid-run!
        let mut deflected_pts: Vec<Point2D> = Vec::new();
        self.deflect_onto_bank(run.start..=run.end, entry_dry, &mut deflected_pts);
        // If entry_dry's bank was completely blocked (e.g. coastal/lake flank), try exit_dry's bank
        // consistently for the entire run instead of ping-ponging!
        if deflected_pts.is_empty() && !same_bank {
            self.deflect_onto_bank((run.start..=run.end).rev(), exit_dry, &mut deflected_pts);
            deflected_pts.reverse();
        }
        smooth_deflected_bank_run(self.state, self.idx, &mut deflected_pts, self.min_bridge_w);
        if !same_bank && entry_to_exit_m > 25.0 {
            if let Some((b0, b1, _, cut_k)) = self.tightest_crossing_near_exit(run, &deflected_pts) {
                // Trim deflected_pts at `cut_k` so we NEVER overshoot past `b0` and fold backwards
                // into a confluence triangle loop (`Route #446` class)!
                for pt in deflected_pts.into_iter().take(cut_k + 1) {
                    push_pt_dedup(clean, pt);
                }
                push_pt_dedup(clean, b0);
                push_pt_dedup(clean, b1);
                // When the tightest crossing lies upstream of `run.end`, continue along the far
                // bank (`b1` -> `exit_dry`) instead of jumping straight across the river to `exit_dry`.
                let after_start = run.start + cut_k + 1;
                if after_start <= run.end {
                    let mut after_pts: Vec<Point2D> = Vec::new();
                    self.deflect_onto_bank(after_start..=run.end, b1, &mut after_pts);
                    smooth_deflected_bank_run(self.state, self.idx, &mut after_pts, self.min_bridge_w);
                    for pt in after_pts {
                        push_pt_dedup(clean, pt);
                    }
                }
            } else {
                for pt in deflected_pts {
                    push_pt_dedup(clean, pt);
                }
            }
        } else {
            for pt in deflected_pts {
                push_pt_dedup(clean, pt);
            }
        }
    }

    /// Lays a run with no square crossing to be had: each point moved out of the water where it
    /// can be, and left where it is otherwise.
    fn emit_point_by_point(&self, run: &WetRun, clean: &mut Vec<Point2D>) {
        let mut cur_ref = self.dense[run.start - 1];
        for k in run.start..=run.end {
            if let Some(moved) = self.deflect_point(k, cur_ref) {
                push_pt_dedup(clean, moved);
                cur_ref = moved;
            } else {
                push_pt_dedup(clean, self.dense[k]);
            }
        }
    }

    /// Lays a wet run that has dry road on both sides. `floor` is where the road laid since the
    /// last crossing begins in `clean`. Returns the index in `dense` the road goes on from.
    fn emit_interior_run(&self, run: &WetRun, floor: usize, clean: &mut Vec<Point2D>) -> usize {
        let (dense, wet_hits, m_per_deg) = (self.dense, self.wet_hits, self.m_per_deg);
        let (run_start, run_end, run_len_m, max_w) = (run.start, run.end, run.len_m, run.max_w);
        let mut next_i = run_end + 1;
        let entry_dry = dense[run_start - 1];
        let exit_dry = dense[run_end + 1];
        let mid_idx = (run_start + run_end) / 2;
        let mid_hit = wet_hits[mid_idx].unwrap();

        let cos_lat = f64::cos(mid_hit.axis_pt[1] * DEG_TO_RAD).max(0.15);
        let m_lon = m_per_deg * cos_lat;
        let same_bank = wet_run_stays_on_one_bank(dense, wet_hits, run_start, run_end, m_lon, m_per_deg);
        let mean_align = compute_wet_run_alignment(dense, wet_hits, run_start, run_end, m_per_deg);
        let is_longitudinal = same_bank
            || (run_len_m > (max_w * 3.5).max(450.0) && mean_align > 0.86)
            || run_len_m > (max_w * 6.0).max(750.0);

        if is_longitudinal {
            self.emit_along_bank(run, same_bank, clean);
        } else if let Some((b0, b1, _)) = snap_perpendicular_crossing(self.state, self.idx, [entry_dry, dense[mid_idx], exit_dry], mid_hit.tangent, max_w, m_per_deg) {
            let cx = CrossingCtx {
                state: self.state,
                idx: self.idx,
                dense,
                wet_hits,
                min_bridge_w: self.min_bridge_w,
                r: self.r,
                m_per_deg,
                m_lon,
                max_w,
            };
            next_i = emit_crossing(&cx, clean, floor, (run_start, run_end), (b0, b1));
        } else {
            self.emit_point_by_point(run, clean);
        }
        next_i
    }
}

/// Deflects the road's runs down a river onto the bank and snaps its crossings square to the
/// river, returning the road so laid.
pub(super) fn deflect_and_snap_pass(
    state: &WorldState,
    idx: &RiverCrossingIndex,
    dense: &[Point2D],
    min_bridge_w: f64,
    r: f64,
    m_per_deg: f64,
) -> Vec<Point2D> {
    let wet_hits: Vec<Option<RiverWaterHit>> = dense
        .iter()
        .map(|p| idx.query_river_water(p[0], p[1], 0.0, min_bridge_w))
        .collect();
    let router = WetRunRouter { state, idx, dense, wet_hits: &wet_hits, min_bridge_w, r, m_per_deg };

    let mut clean: Vec<Point2D> = Vec::with_capacity(dense.len() + 16);
    let mut i = 0usize;
    // The road laid before this index belongs to an earlier crossing: an approach never takes it back.
    let mut floor_after_crossing = 0usize;
    while i < dense.len() {
        if wet_hits[i].is_none() {
            push_pt_dedup(&mut clean, dense[i]);
            i += 1;
            continue;
        }
        let floor = floor_after_crossing;
        let run = router.wet_run_from(i);
        if run.start == 0 || run.end + 1 == dense.len() {
            emit_terminal_wet_run(
                state, idx,
                TerminalWetRun {
                    dense, wet_hits: &wet_hits, run_start: run.start, run_end: run.end, run_len_m: run.len_m,
                },
                BridgeLimits { max_w: run.max_w, min_bridge_w, m_per_deg }, &mut clean,
            );
            i = run.end + 1;
            continue;
        }
        i = router.emit_interior_run(&run, floor, &mut clean);
        floor_after_crossing = clean.len();
    }
    clean
}
