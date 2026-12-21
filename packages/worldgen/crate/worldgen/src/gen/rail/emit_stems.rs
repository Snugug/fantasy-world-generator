//! Lines leaving a station by the same throat run out on one track: the same points from the
//! station to where each curves away, so the track is the same track by its points, not merely
//! lying close by. Where a line parts inside the straight, every line on that piece of track gains
//! the parting point, the junction.

use super::emit::Emit;
use super::lay_draw::MIN_STEP_M;
use super::lay_rules::ThroatStem;
use crate::core::geo::haversine_meters;
use crate::core::Route;

/// A route leaving a station by a throat: whether by the route's first end, and the point where it
/// leaves the straight (f32 bits).
#[derive(Clone, Copy, Debug)]
pub struct StemMember {
    pub route: usize,
    pub at_start: bool,
    pub part: [u32; 2],
}

/// The station and its throat point (f64 bits): the routes leaving by it share its straight.
pub type StemKey = (u32, [u64; 2]);

type Pt = [f32; 2];

fn bits(p: Pt) -> [u32; 2] {
    [p[0].to_bits(), p[1].to_bits()]
}

fn ll(p: Pt) -> [f64; 2] {
    [p[0] as f64, p[1] as f64]
}

/// A line's points from one end, with whether each piece runs in tunnel.
#[derive(Clone, Debug, Default)]
pub(super) struct Flagged {
    pub pts: Vec<Pt>,
    pub tun: Vec<bool>,
}

impl Flagged {
    /// From stored coordinates and tunnel spans (point index ranges), read from the start or the end.
    pub fn read(coords: &[f32], spans: &[[i64; 2]], from_start: bool) -> Self {
        let pts: Vec<Pt> = coords.as_chunks::<2>().0.to_vec();
        let tun: Vec<bool> = (0..pts.len().saturating_sub(1)).map(|s| spans.iter().any(|&[a, b]| a <= s as i64 && (s as i64) < b)).collect();
        let mut f = Flagged { pts, tun };
        if !from_start {
            f.pts.reverse();
            f.tun.reverse();
        }
        f
    }

    /// Stored coordinates and tunnel spans, written to the start or the end as read.
    pub fn write(mut self, from_start: bool) -> (Vec<f32>, Vec<[i64; 2]>) {
        if !from_start {
            self.pts.reverse();
            self.tun.reverse();
        }
        let mut spans: Vec<[i64; 2]> = Vec::new();
        for (s, &t) in self.tun.iter().enumerate() {
            match spans.last_mut() {
                Some(last) if t && last[1] == s as i64 => last[1] = s as i64 + 1,
                _ if t => spans.push([s as i64, s as i64 + 1]),
                _ => {}
            }
        }
        (self.pts.iter().flatten().copied().collect(), spans)
    }

    /// The first `n` points (and their pieces).
    fn head(&self, n: usize) -> Flagged {
        Flagged { pts: self.pts[..n].to_vec(), tun: self.tun[..n - 1].to_vec() }
    }

    fn push(&mut self, p: Pt, tun: bool) {
        self.pts.push(p);
        self.tun.push(tun);
    }
}

/// A member's stretch of straight from the station, read off its route.
fn member_stem(r: &Route, m: &StemMember) -> Option<Flagged> {
    let spans: Vec<[i64; 2]> = r.tunnel_spans.iter().flatten().map(|&[a, b]| [a as i64, b as i64]).collect();
    let f = Flagged::read(&r.coordinates, &spans, m.at_start);
    let k = f.pts.iter().position(|&p| bits(p) == m.part)?;
    Some(f.head(k + 1))
}

/// The new line's straight `own` (station first, parting point last) on the shared straight `reference`:
/// the stem it runs out on, its parting point, and the point (and the piece it falls in) every
/// line on that piece gains, where it parts inside the shared straight.
fn merge(reference: &Flagged, own: &Flagged, r: f64) -> (Flagged, Pt, Option<(usize, Pt)>) {
    let at = |p: Pt| haversine_meters(reference.pts[0][0] as f64, reference.pts[0][1] as f64, p[0] as f64, p[1] as f64, r);
    let apart = |p: Pt, q: Pt| haversine_meters(p[0] as f64, p[1] as f64, q[0] as f64, q[1] as f64, r);
    let part = *own.pts.last().unwrap();
    // Two drawn points closer than a step are one point (as the drawing has them).
    if let Some(j) = reference.pts.iter().position(|&v| apart(v, part) < MIN_STEP_M) {
        return (reference.head(j + 1), reference.pts[j], None);
    }
    let far = *reference.pts.last().unwrap();
    if at(part) < at(far) {
        let j = reference.pts.iter().rposition(|&v| at(v) < at(part)).unwrap_or(0);
        let mut stem = reference.head(j + 1);
        stem.push(part, reference.tun[j]);
        return (stem, part, Some((j, part)));
    }
    let mut stem = reference.clone();
    for (i, &p) in own.pts.iter().enumerate().skip(1) {
        if at(p) > at(far) && apart(p, far) >= MIN_STEP_M {
            stem.push(p, own.tun[i - 1]);
        }
    }
    (stem, part, None)
}

impl Emit<'_, '_> {
    /// Runs the new stretch (`coords`, `spans`) out of `station` on the track of the lines already
    /// leaving by the same throat; returns the member to record once its route is made.
    pub(super) fn share_stem(&mut self, coords: &mut Vec<f32>, spans: &mut Vec<[i64; 2]>, station: u32, stem: ThroatStem, at_start: bool) -> Option<(StemKey, Pt)> {
        let key: StemKey = (station, stem.throat);
        let n_pts = coords.len() / 2;
        if stem.pts < 2 || stem.pts > n_pts {
            return None;
        }
        if !self.trunks.stems.contains_key(&key) {
            let pi = if at_start { stem.pts - 1 } else { n_pts - stem.pts };
            return Some((key, [coords[2 * pi], coords[2 * pi + 1]]));
        }
        let line = Flagged::read(coords, spans, at_start);
        let own = line.head(stem.pts);
        let r = self.args.state.meta.planet_radius_meters;
        let reference = self.trunks.stems.get(&key).into_iter().flatten().filter_map(|m| member_stem(&self.trunks.out[m.route], m)).max_by(|a, b| {
            let len = |f: &Flagged| haversine_meters(f.pts[0][0] as f64, f.pts[0][1] as f64, f.pts.last().unwrap()[0] as f64, f.pts.last().unwrap()[1] as f64, r);
            len(a).total_cmp(&len(b))
        });
        let Some(reference) = reference.filter(|rf| bits(rf.pts[0]) == bits(own.pts[0])) else {
            return Some((key, *own.pts.last().unwrap()));
        };
        let (mut out, part, gain) = merge(&reference, &own, r);
        if let Some((j, p)) = gain {
            insert_on_track(&mut self.trunks.out, bits(reference.pts[j]), bits(reference.pts[j + 1]), ll(p));
        }
        for i in stem.pts..line.pts.len() {
            out.push(line.pts[i], line.tun[i - 1]);
        }
        (*coords, *spans) = out.write(at_start);
        Some((key, part))
    }

    /// Records route `route` (the last made) as leaving by the throat of `key`.
    pub(super) fn record_stem(&mut self, key: StemKey, part: Pt, at_start: bool) {
        let route = self.trunks.out.len() - 1;
        self.trunks.stems.entry(key).or_default().push(StemMember { route, at_start, part: bits(part) });
    }
}

/// Gives every route running over the piece of track from `a` to `b` (either way, by its points)
/// the point `p` between them, so lines sharing that track go on sharing every point of it.
pub(super) fn insert_on_track(out: &mut [Route], a: [u32; 2], b: [u32; 2], p: [f64; 2]) {
    for r in out.iter_mut() {
        let c: &[f32] = &r.coordinates;
        let at = |i: usize| [c[2 * i].to_bits(), c[2 * i + 1].to_bits()];
        let ks: Vec<usize> = (1..c.len() / 2).filter(|&i| (at(i - 1) == a && at(i) == b) || (at(i - 1) == b && at(i) == a)).collect();
        for k in ks.into_iter().rev() {
            super::emit_routes::add_point(r, k, p);
        }
    }
}
