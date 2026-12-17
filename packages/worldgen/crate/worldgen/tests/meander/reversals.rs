//! Heading reversals along a river stem: the unwrapped heading per segment, the reversal events
//! found with hysteresis, and their densest 15 km windows.

use super::analyze::Stem;

/// Each kept segment's mid arc length, its first vertex, and its unwrapped heading in degrees.
pub(super) struct Headings {
    seg_s: Vec<f64>,
    seg_idx: Vec<usize>,
    unwrapped: Vec<f64>,
}

pub(super) fn unwrapped_headings(s: &Stem) -> Headings {
    let (pts, cum_s, end_i, m_lat) = (&s.pts, &s.cum_s, s.end_i, s.m_lat);
    let mut seg_s = Vec::with_capacity(end_i);
    let mut seg_idx = Vec::with_capacity(end_i);
    let mut unwrapped = Vec::with_capacity(end_i);
    let mut prev_a: Option<f64> = None;
    let mut acc_a = 0.0_f64;
    for i in 0..end_i {
        let mid_lat = (pts[i][1] + pts[i + 1][1]) * 0.5;
        let m_lon = m_lat * (mid_lat * std::f64::consts::PI / 180.0).cos().max(0.15);
        let dx = (pts[i + 1][0] - pts[i][0]) * m_lon;
        let dy = (pts[i + 1][1] - pts[i][1]) * m_lat;
        if fmg_worldgen::math::len2(dx, dy) < 5.0 {
            continue;
        }
        let a = dy.atan2(dx).to_degrees();
        if let Some(pa) = prev_a {
            let mut d = a - pa;
            while d > 180.0 {
                d -= 360.0;
            }
            while d <= -180.0 {
                d += 360.0;
            }
            acc_a += d;
        } else {
            acc_a = a;
        }
        prev_a = Some(a);
        seg_s.push(0.5 * (cum_s[i] + cum_s[i + 1]));
        seg_idx.push(i);
        unwrapped.push(acc_a);
    }
    Headings { seg_s, seg_idx, unwrapped }
}

/// The hysteresis tracker: the current turn direction, the running extremes before one is set,
/// the extreme heading of the current turn (and where), and the heading the turn started from.
struct Tracker {
    dir: i8,
    min_v: f64,
    max_v: f64,
    ext: f64,
    ext_s: f64,
    ext_idx: usize,
    start_ext: f64,
}

impl Tracker {
    fn set_ext(&mut self, h: &Headings, k: usize) {
        self.ext = h.unwrapped[k];
        self.ext_s = h.seg_s[k];
        self.ext_idx = h.seg_idx[k];
    }

    /// Before a direction is set: the first `min_bend_deg` swing from the running extremes sets it.
    fn start(&mut self, h: &Headings, k: usize, min_bend_deg: f64) {
        let v = h.unwrapped[k];
        if v < self.min_v {
            self.min_v = v;
        }
        if v > self.max_v {
            self.max_v = v;
        }
        if v - self.min_v >= min_bend_deg {
            self.dir = 1;
            self.start_ext = self.min_v;
            self.set_ext(h, k);
        } else if self.max_v - v >= min_bend_deg {
            self.dir = -1;
            self.start_ext = self.max_v;
            self.set_ext(h, k);
        }
    }

    /// Turning in direction `dir`: extends the extreme, or on a `min_bend_deg` swing back records a
    /// reversal at the extreme and turns the other way.
    fn turn(&mut self, h: &Headings, k: usize, min_bend_deg: f64, events: &mut Vec<(f64, usize, f64)>) {
        let v = h.unwrapped[k];
        let sgn = self.dir as f64;
        if (v - self.ext) * sgn > 0.0 {
            self.set_ext(h, k);
        } else if (self.ext - v) * sgn >= min_bend_deg {
            let excursion = if self.dir == 1 { (self.ext - self.start_ext).abs() } else { (self.start_ext - self.ext).abs() };
            events.push((self.ext_s, self.ext_idx, excursion));
            self.start_ext = self.ext;
            self.dir = -self.dir;
            self.set_ext(h, k);
        }
    }
}

/// Heading reversal events `(arc_s, vert_idx, excursion_deg)` with `min_bend_deg` hysteresis.
pub(super) fn heading_reversals(h: &Headings, min_bend_deg: f64) -> Vec<(f64, usize, f64)> {
    let mut rev_events: Vec<(f64, usize, f64)> = Vec::new(); // (arc_s, vert_idx, excursion_deg)
    if h.unwrapped.len() >= 3 {
        let u0 = h.unwrapped[0];
        let mut t = Tracker { dir: 0, min_v: u0, max_v: u0, ext: u0, ext_s: h.seg_s[0], ext_idx: h.seg_idx[0], start_ext: u0 };
        for k in 1..h.unwrapped.len() {
            if t.dir == 0 {
                t.start(h, k, min_bend_deg);
            } else {
                t.turn(h, k, min_bend_deg, &mut rev_events);
            }
        }
    }
    rev_events
}

/// Worst 15 km sliding window reversal counts (>= 15 deg and >= 30 deg), and the events of the
/// worst >= 15 deg window.
pub(super) fn max_events_in_15km(rev_events: &[(f64, usize, f64)]) -> (usize, usize, Vec<(f64, usize, f64)>) {
    let mut max_reversals_in_15km = 0usize;
    let mut best_win = (0usize, 0usize);
    let mut r_left = 0usize;
    for r_right in 0..rev_events.len() {
        while r_left < r_right && rev_events[r_right].0 - rev_events[r_left].0 > 15_000.0 {
            r_left += 1;
        }
        let cnt = r_right - r_left + 1;
        if cnt > max_reversals_in_15km {
            max_reversals_in_15km = cnt;
            best_win = (r_left, r_right + 1);
        }
    }
    let worst_window_events = if best_win.1 > best_win.0 { rev_events[best_win.0..best_win.1].to_vec() } else { Vec::new() };
    let sharp_events: Vec<f64> = rev_events.iter().filter(|e| e.2 >= 30.0).map(|e| e.0).collect();
    let mut max_sharp_reversals_in_15km = 0usize;
    let mut s_left = 0usize;
    for s_right in 0..sharp_events.len() {
        while s_left < s_right && sharp_events[s_right] - sharp_events[s_left] > 15_000.0 {
            s_left += 1;
        }
        max_sharp_reversals_in_15km = max_sharp_reversals_in_15km.max(s_right - s_left + 1);
    }
    (max_reversals_in_15km, max_sharp_reversals_in_15km, worst_window_events)
}
