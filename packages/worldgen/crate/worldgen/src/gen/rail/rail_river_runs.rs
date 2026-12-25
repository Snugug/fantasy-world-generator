//! Track that runs along a river instead of across it: moved onto the bank, and where it has to
//! change banks, taken across square on.

use super::rail_bridge_spans::bridge_elbow_ok;
use super::rail_water::{TrackLine, Waters, RAIL_MIN_BRIDGE_W_M};
use crate::gen::road_graph::river_bridge_probes::{compute_wet_run_alignment, deflect_out_of_water, snap_perpendicular_crossing};
use crate::gen::road_graph::river_crossing_index::RiverWaterHit;
use crate::gen::road_graph::route_bridge_cleanup::smooth_deflected_bank_run;
use crate::gen::spline::Point2D;

/// `line` with each run of points in a river that follows the river (rather than crossing it)
/// moved onto the bank.
pub(super) fn deflect_longitudinal_river_pass(w: &Waters, line: &TrackLine) -> TrackLine {
    let pts = &line.pts;
    let hits: Vec<Option<RiverWaterHit>> = (0..pts.len())
        .map(|i| {
            let in_tun = (i > 0 && line.tun[i - 1]) || (i < line.tun.len() && line.tun[i]);
            if in_tun || !w.rivers.bbox_has_hydro(pts[i], pts[i], 0.0) {
                None
            } else {
                w.river_at(pts[i], 0.0)
            }
        })
        .collect();
    let mut out = TrackLine::with_capacity(pts.len() + 16);
    let mut i = 0usize;
    while i < pts.len() {
        if hits[i].is_none() || i == 0 || i + 1 == pts.len() {
            out.push(pts[i], i > 0 && line.tun[i - 1]);
            i += 1;
            continue;
        }
        let run = WetRun::starting_at(w, pts, &hits, i);
        run.lay(&mut out);
        i = run.end + 1;
    }
    out
}

/// Whether a run of track `len_m` metres through river water (the widest `max_w` metres), run at
/// `align` to the river (1: along it) and leaving it on the bank it entered from or not, follows
/// the river rather than crossing it.
pub(super) fn follows_river(len_m: f64, max_w: f64, align: f64, same_bank: bool) -> bool {
    same_bank || (len_m > (max_w * 1.8).max(135.0) && align > 0.60) || len_m > (max_w * 3.0).max(260.0)
}

/// Consecutive interior points of a line that are in a river, with the dry points either side.
struct WetRun<'r> {
    w: &'r Waters<'r>,
    pts: &'r [Point2D],
    hits: &'r [Option<RiverWaterHit>],
    start: usize,
    end: usize,
    /// The widest river water met.
    max_w: f64,
    /// Metres of track from the first wet point to the last.
    len_m: f64,
}

impl<'r> WetRun<'r> {
    fn starting_at(w: &'r Waters<'r>, pts: &'r [Point2D], hits: &'r [Option<RiverWaterHit>], start: usize) -> Self {
        let mut end = start;
        let mut max_w = hits[start].unwrap().width_m;
        let mut len_m = 0.0;
        while end + 1 < pts.len() - 1 && hits[end + 1].is_some() {
            len_m += w.meters(pts[end], pts[end + 1]);
            end += 1;
            max_w = max_w.max(hits[end].unwrap().width_m);
        }
        WetRun { w, pts, hits, start, end, max_w, len_m }
    }

    fn hit(&self, k: usize) -> RiverWaterHit {
        self.hits[k].unwrap()
    }

    fn entry_dry(&self) -> Point2D {
        self.pts[self.start - 1]
    }

    fn exit_dry(&self) -> Point2D {
        self.pts[self.end + 1]
    }

    /// Pushes the run onto `out`: moved onto the bank if it follows the river, as it is if it crosses.
    fn lay(&self, out: &mut TrackLine) {
        let mid_hit = self.hit((self.start + self.end) / 2);
        let same_bank = self.w.bank_side(&mid_hit, self.entry_dry()) * self.w.bank_side(&mid_hit, self.exit_dry()) > 0.0;
        let align = compute_wet_run_alignment(self.pts, self.hits, self.start, self.end, self.w.m_per_deg);
        if !follows_river(self.len_m, self.max_w, align, same_bank) {
            for &pt in &self.pts[self.start..=self.end] {
                out.push(pt, false);
            }
            return;
        }
        let bank = self.bank_points(same_bank);
        let cut = if same_bank { None } else { self.square_crossing(&bank) };
        match cut {
            Some((b0, b1, cut_k)) => {
                for &p in bank.iter().take(cut_k + 1) {
                    out.push(p, false);
                }
                out.push(b0, false);
                out.push(b1, false);
            }
            None => {
                for &p in &bank {
                    out.push(p, false);
                }
            }
        }
    }

    /// The run's points moved onto the bank on the entry side (or, failing that when the run
    /// changes banks, the exit side), smoothed.
    fn bank_points(&self, same_bank: bool) -> Vec<Point2D> {
        let mut bank = self.moved_onto_bank(self.start..=self.end, self.entry_dry());
        if bank.is_empty() && !same_bank {
            bank = self.moved_onto_bank((self.start..=self.end).rev(), self.exit_dry());
            bank.reverse();
        }
        smooth_deflected_bank_run(self.w.state, self.w.rivers, &mut bank, RAIL_MIN_BRIDGE_W_M);
        bank
    }

    /// The points `ks` moved out of the river, each onto the bank of the last point placed
    /// (starting from `from`); points that cannot be moved are left out.
    fn moved_onto_bank(&self, ks: impl Iterator<Item = usize>, from: Point2D) -> Vec<Point2D> {
        let mut last = from;
        let mut out = Vec::new();
        for k in ks {
            let h = self.hit(k);
            if let Some(m) = deflect_out_of_water(self.w.state, self.w.rivers, self.pts[k], h.axis_pt, h.tangent, h.width_m, last, self.w.m_per_deg, false) {
                out.push(m);
                last = m;
            }
        }
        out
    }

    /// Where the bank-side track should cross the river square on: the bridge ends and how many
    /// bank points to keep before them. The shortest acceptable bridge from the far end back,
    /// stopping at the first one close to the river's width.
    fn square_crossing(&self, bank: &[Point2D]) -> Option<(Point2D, Point2D, usize)> {
        let (rs, entry_dry, exit_dry) = (self.start, self.entry_dry(), self.exit_dry());
        let mut best: Option<(Point2D, Point2D, f64, usize)> = None;
        for pk in (rs..=self.end).rev() {
            let ph = self.hit(pk);
            let app = bank.get(pk - rs).copied().or_else(|| bank.last().copied()).unwrap_or(entry_dry);
            let Some((b0, b1, sp)) = snap_perpendicular_crossing(self.w.state, self.w.rivers, app, self.pts[pk], exit_dry, ph.tangent, ph.width_m, self.w.m_per_deg) else {
                continue;
            };
            let app_prev = if pk > rs { bank.get(pk - rs - 1).copied().unwrap_or(entry_dry) } else { entry_dry };
            if !bridge_elbow_ok(app_prev, b0, b1, exit_dry) {
                continue;
            }
            if best.is_none_or(|(_, _, bs, _)| sp < bs) {
                best = Some((b0, b1, sp, pk - rs));
            }
            if sp <= ph.width_m * 1.4 + 40.0 {
                break;
            }
        }
        best.map(|(b0, b1, _, cut_k)| (b0, b1, cut_k))
    }
}
