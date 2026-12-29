//! Draws a laid stretch as a smooth line: each bend rounded on a curve no tighter than the minimum
//! radius, kept inside the two cells either side of the bend, clear of tunnel portals, and no
//! higher or steeper on the ground than the corner it replaces.

use std::cmp::Ordering;
use std::f64::consts::PI;

use crate::core::geo::haversine_meters;
use crate::core::WorldState;
use crate::gen::rail::lay_cand_key::{turn_at, Cand, Layers};
use crate::gen::rail::lay_draw_curve::{bezier_by_angle_into, tightest_radius, CurveSpan};
use crate::gen::rail::lay_layers::JunctionEnds;
use crate::gen::rail::lay_rules::{Chord, LaidStretch, LayRules, ThroatStem, MAX_RADIUS_METERS, MIN_RADIUS_METERS, PLATFORM_METERS};
use crate::gen::rail::rail_water::{lerp, round_f32};
use crate::gen::terrain_ground::{ground_sampler, GroundSampler, TerrainGround};
use crate::gen::voronoi_geom::find_nearest_cell;

/// A stretch as laid: its points, the chords between them and which run in tunnel.
pub(crate) struct LaidLine<'l> {
    pub(crate) pts: &'l [Cand],
    pub(crate) chords: &'l [Chord],
    pub(crate) tunnel_on: &'l [bool],
    pub(crate) layers: &'l Layers,
    pub(crate) junction_ends: JunctionEnds,
    /// Whether the line holds every rule.
    pub(crate) holds: bool,
}

struct Draw<'d> {
    state: &'d WorldState,
    rules: &'d LayRules,
    line: &'d LaidLine<'d>,
    sampler: GroundSampler<'d>,
    /// The bend at each point (0 at the ends).
    bend: Vec<f64>,
    /// Points closer than this to the one before are dropped (stored as float32, they would make false corners), degrees.
    min_step_deg: f64,
    out: Vec<[f64; 2]>,
    spans: Vec<[u32; 2]>,
    /// Whether the last tunnel drawn runs to the end of its chord.
    open_tunnel: bool,
    cand_pts: Vec<[f64; 2]>,
    curve_buf: Vec<[f64; 2]>,
}

/// Drawn points closer than this to the one before are dropped: stored as float32 they would make
/// false corners, m.
pub(crate) const MIN_STEP_M: f64 = 5.0;

/// Draws the laid line.
pub(crate) fn draw_laid(state: &WorldState, tg: &TerrainGround, rules: &LayRules, line: &LaidLine<'_>) -> LaidStretch {
    let pts = line.pts;
    let n = pts.len();
    let bend = (0..n).map(|k| if k == 0 || k == n - 1 { 0.0 } else { turn_at(&pts[k - 1], &pts[k], &pts[k + 1]) }).collect();
    let mut d = Draw {
        state,
        rules,
        line,
        sampler: ground_sampler(tg, state),
        bend,
        min_step_deg: MIN_STEP_M / ((PI / 180.0) * state.meta.planet_radius_meters),
        out: Vec::with_capacity(n * 4),
        spans: Vec::new(),
        open_tunnel: false,
        cand_pts: Vec::with_capacity(16),
        curve_buf: Vec::with_capacity(18),
    };
    d.push(pts[0].ll(), false);
    let mut start_frac = 0.0;
    // Where the line leaves the straight out of its first station, and where it joins the one into its last.
    let (mut first_off, mut last_on) = (None, None);
    for i in 0..n - 1 {
        let (a, b) = (&pts[i], &pts[i + 1]);
        let curve = if i + 2 < n { d.bend_curve(i) } else { None };
        let (end_frac, next_start) = curve.map_or((1.0, 0.0), |c| (c.fa, c.fb));
        d.tunnel_part(i, start_frac, end_frac);
        if i + 1 == n - 1 {
            // The ends are the stations exactly.
            d.push(b.ll(), true);
        } else if end_frac < 1.0 {
            d.push(lerp(a.ll(), b.ll(), end_frac), false);
            first_off = first_off.or(Some(d.out.len()));
            if curve.is_some() {
                for idx in 0..d.cand_pts.len() {
                    let q = d.cand_pts[idx];
                    d.push(q, false);
                }
            }
            d.push(lerp(b.ll(), pts[i + 2].ll(), next_start), false);
        } else {
            d.push(b.ll(), false);
            first_off = first_off.or(Some(d.out.len()));
        }
        if i + 3 == n {
            last_on = Some(d.out.len() - 1);
        }
        start_frac = next_start;
    }
    let (layers, je) = (line.layers, line.junction_ends);
    let throat_of = |c: &Cand| [c.lon.to_bits(), c.lat.to_bits()];
    let stems = [
        (layers.throat_start && !je.start && n >= 3).then(|| ThroatStem { throat: throat_of(&pts[1]), pts: first_off.unwrap_or(1) }),
        (layers.throat_end && !je.end && n >= 3).then(|| ThroatStem { throat: throat_of(&pts[n - 2]), pts: d.out.len() - last_on.unwrap_or(0) }),
    ];
    let mut coords = Vec::with_capacity(d.out.len() * 2);
    for p in &d.out {
        coords.push(p[0] as f32);
        coords.push(p[1] as f32);
    }
    LaidStretch { coords: crate::jsb::Float32Array::from(coords), tunnel_spans: d.spans, holds: line.holds, stems }
}

impl Draw<'_> {
    /// Adds a point (rounded to float32), unless it is too close to the last; the station's own
    /// point (`keep`) is kept exactly and the one just before it gives way.
    fn push(&mut self, p: [f64; 2], keep: bool) {
        let [x, y] = round_f32(p);
        if let Some(&[px, py]) = self.out.last() {
            let dx = (x - px) * f64::cos((y * PI) / 180.0);
            let dy = y - py;
            if (dx * dx + dy * dy).sqrt() < self.min_step_deg {
                if keep && self.out.len() >= 2 {
                    *self.out.last_mut().unwrap() = [x, y];
                }
                return;
            }
        }
        self.out.push([x, y]);
    }

    /// Whether chord i is a station throat at a junction (first or last).
    fn junction_throat(&self, i: usize) -> bool {
        let (l, je) = (self.line.layers, self.line.junction_ends);
        (i == 0 && l.throat_start && je.start) || (i == self.line.chords.len() - 1 && l.throat_end && je.end)
    }

    /// Most of chord i a curve may take at either end (a station throat keeps its platform end straight).
    fn cap(&self, i: usize) -> f64 {
        let l = self.line.layers;
        if self.junction_throat(i) {
            1.0
        } else if (i == 0 && l.throat_start) || (i == self.line.chords.len() - 1 && l.throat_end) {
            1.0 - f64::min(PLATFORM_METERS / self.line.chords[i].length_meters, 1.0 / 3.0)
        } else {
            0.95
        }
    }

    /// Share of chord i the bend at its far end (`far`) or near end may take.
    fn share(&self, i: usize, far: bool) -> f64 {
        let (a, b) = (self.bend[i], self.bend[i + 1]);
        if a + b > 0.0 {
            f64::min(self.cap(i), (if far { b } else { a }) / (a + b))
        } else {
            0.0
        }
    }

    /// The curve from `ta0` before point i + 1 to `tb0` after it: a quadratic Bézier tangent to both
    /// chords, split by angle into `self.cand_pts`. A lopsided curve is tight at its short end: the
    /// arms differ by at most 3 to 1.
    fn curve_for(&mut self, i: usize, ta0: f64, tb0: f64) -> CurveSpan {
        let (a, b, c) = (&self.line.pts[i], &self.line.pts[i + 1], &self.line.pts[i + 2]);
        let ta = f64::min(ta0, 3.0 * tb0);
        let tb = f64::min(tb0, 3.0 * ta0);
        let fa = 1.0 - ta / self.line.chords[i].length_meters;
        let fb = tb / self.line.chords[i + 1].length_meters;
        bezier_by_angle_into(lerp(a.ll(), b.ll(), fa), b.ll(), lerp(b.ll(), c.ll(), fb), &mut self.cand_pts);
        CurveSpan { fa, fb }
    }

    /// The curve the bend at point i + 1 is drawn on, broadest first: inside the two cells either side
    /// of the bend, then allowed to clip a neighbouring cell's corner (a junction's throat runs beside
    /// the track it leaves, out of its own cell). A bend is never left as a corner: failing all, the
    /// track takes the tightest curve a line may, or as much as the chords allow. None: no bend.
    fn bend_curve(&mut self, i: usize) -> Option<CurveSpan> {
        let (ch, next) = (&self.line.chords[i], &self.line.chords[i + 1]);
        let theta = turn_at(&self.line.pts[i], &self.line.pts[i + 1], &self.line.pts[i + 2]);
        if theta.partial_cmp(&((0.5 * PI) / 180.0)) != Some(Ordering::Greater) {
            return None;
        }
        let half = theta / 2.0;
        let tan_half = f64::sin(half) / f64::cos(half);
        let mut room_a = self.share(i, true) * ch.length_meters;
        let mut room_b = self.share(i + 1, false) * next.length_meters;
        if self.line.tunnel_on[i] {
            room_a = f64::min(room_a, (1.0 - ch.tunnel_to) * ch.length_meters * 0.9);
        }
        if self.line.tunnel_on[i + 1] {
            room_b = f64::min(room_b, next.tunnel_from * next.length_meters * 0.9);
        }
        let (t_a0, t_b0) = (f64::min(room_a, MAX_RADIUS_METERS * tan_half), f64::min(room_b, MAX_RADIUS_METERS * tan_half));
        let (mut t_a, mut t_b) = (t_a0, t_b0);
        let mut tries = if self.junction_throat(i) || self.junction_throat(i + 1) { 5 } else { 0 };
        while tries < 10 && f64::min(t_a, t_b) / tan_half >= MIN_RADIUS_METERS {
            if tries == 5 {
                (t_a, t_b) = (t_a0, t_b0);
            }
            let cand = self.curve_for(i, t_a, t_b);
            if self.curve_fits(i, cand, tries < 5) {
                return Some(cand);
            }
            tries += 1;
            t_a /= 2.0;
            t_b /= 2.0;
        }
        // Symmetric, so its tightest point is the arc's own radius.
        let t = f64::max(1.0, [room_a, room_b, 2.0 * MIN_RADIUS_METERS * tan_half].iter().copied().fold(f64::INFINITY, f64::min));
        Some(self.curve_for(i, t, t))
    }

    /// Whether curve `cand` at point i + 1 keeps (`strict`) inside the two cells either side of the
    /// bend, to the minimum radius, and to the ground of the corner it cuts.
    fn curve_fits(&mut self, i: usize, cand: CurveSpan, strict: bool) -> bool {
        let (a, b, c) = (&self.line.pts[i], &self.line.pts[i + 1], &self.line.pts[i + 2]);
        let cell_of = &self.line.layers.cell_of;
        let mesh = &self.state.mesh;
        let outside = |&[lon, lat]: &[f64; 2]| {
            let cell = find_nearest_cell(mesh, lon, lat, cell_of[i + 1] as f64) as u32;
            cell != cell_of[i] && cell != cell_of[i + 1]
        };
        if strict && self.cand_pts.iter().any(outside) {
            return false;
        }
        let mut buf = std::mem::take(&mut self.curve_buf);
        buf.clear();
        buf.push(lerp(a.ll(), b.ll(), cand.fa));
        buf.extend_from_slice(&self.cand_pts);
        buf.push(lerp(b.ll(), c.ll(), cand.fb));
        let fits = tightest_radius(self.state.meta.planet_radius_meters, &buf).partial_cmp(&MIN_RADIUS_METERS) != Some(Ordering::Less) && self.keeps_to_corner(b.ll(), &buf);
        self.curve_buf = buf;
        fits
    }

    /// Whether the curve `buf` round corner `b` stands no higher than the corner's ground (with
    /// earthworks) and climbs no steeper than the ruling grade over each 2 km.
    fn keeps_to_corner(&mut self, b: [f64; 2], buf: &[[f64; 2]]) -> bool {
        let (p0, p2) = (buf[0], buf[buf.len() - 1]);
        let mut corner_hi = f64::NEG_INFINITY;
        for [x0, y0, x1, y1] in [[p0[0], p0[1], b[0], b[1]], [b[0], b[1], p2[0], p2[1]]] {
            for s in 0..=4 {
                let s = s as f64;
                corner_hi = f64::max(corner_hi, self.sampler.sample(x0 + ((x1 - x0) * s) / 4.0, y0 + ((y1 - y0) * s) / 4.0));
            }
        }
        let (earthworks, r) = (self.rules.earthworks_meters, self.state.meta.planet_radius_meters);
        let mut h_prev = f64::max(0.0, self.sampler.sample(p0[0], p0[1]));
        let mut run = 0.0;
        for w in buf.windows(2) {
            let h = f64::max(0.0, self.sampler.sample(w[1][0], w[1][1]));
            if h > corner_hi + earthworks {
                return false;
            }
            run += haversine_meters(w[0][0], w[0][1], w[1][0], w[1][1], r);
            if run >= 2000.0 {
                if ((h - h_prev).abs() - 2.0 * earthworks) / run > self.rules.ruling_gradient {
                    return false;
                }
                h_prev = h;
                run = 0.0;
            }
        }
        true
    }

    /// Chord i's own tunnel (between `start_frac` and `end_frac` of it), with its portals; a tunnel
    /// that runs on from the one before (back to back) is one tunnel.
    fn tunnel_part(&mut self, i: usize, start_frac: f64, end_frac: f64) {
        let ch = &self.line.chords[i];
        if !(self.line.tunnel_on[i] && ch.tunnel_to > ch.tunnel_from) {
            self.open_tunnel = false;
            return;
        }
        let f0 = f64::max(start_frac, ch.tunnel_from);
        let f1 = f64::min(end_frac, ch.tunnel_to);
        if f1.partial_cmp(&f0) != Some(Ordering::Greater) {
            return;
        }
        let (a, b) = (self.line.pts[i].ll(), self.line.pts[i + 1].ll());
        self.push(lerp(a, b, f0), false);
        let i0 = (self.out.len() - 1) as u32;
        self.push(lerp(a, b, f1), false);
        let i1 = (self.out.len() - 1) as u32;
        match self.spans.last_mut() {
            Some(last) if self.open_tunnel && last[1] == i0 => last[1] = i1,
            _ if i1 > i0 => self.spans.push([i0, i1]),
            _ => {}
        }
        self.open_tunnel = ch.tunnel_to >= 0.999;
    }
}
