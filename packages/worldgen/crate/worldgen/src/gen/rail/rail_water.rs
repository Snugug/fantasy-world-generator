//! What the laid-out rail lines are checked against once the network is drawn: the rivers, lakes
//! and sea, and the polylines (points plus a tunnel flag per segment) the checks rewrite.

use crate::core::geo::haversine_meters;
use crate::core::WorldState;
use crate::gen::polities::rendered_dry_land_index::RenderedDryLandIndex;
use crate::gen::road_graph::lake_dry_index::LakePolygonIndex;
use crate::gen::road_graph::river_crossing_index::{RiverCrossingIndex, RiverWaterHit};
use crate::gen::spline::Point2D;

pub(super) const DEG_TO_RAD: f64 = std::f64::consts::PI / 180.0;
/// Rivers narrower than this are stepped over, not bridged.
pub(super) const RAIL_MIN_BRIDGE_W_M: f64 = 10.0;

/// How much shorter a degree of longitude is than a degree of latitude at `lat` (floored).
pub(super) fn lon_scale(lat: f64) -> f64 {
    f64::cos(lat * DEG_TO_RAD).max(0.15)
}

/// The point a fraction `t` of the way from `a` to `b`.
pub(super) fn lerp(a: Point2D, b: Point2D, t: f64) -> Point2D {
    [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
}

/// The point halfway between `a` and `b`.
pub(super) fn midpoint(a: Point2D, b: Point2D) -> Point2D {
    [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5]
}

/// `p` rounded to the `f32` precision routes are stored in.
pub(super) fn round_f32(p: Point2D) -> Point2D {
    [p[0] as f32 as f64, p[1] as f32 as f64]
}

/// The probes `1..probes` evenly spaced along `a -> b`, each with its index.
pub(super) fn probe_points(a: Point2D, b: Point2D, probes: usize) -> impl Iterator<Item = (usize, Point2D)> {
    (1..probes).map(move |s| (s, lerp(a, b, s as f64 / probes as f64)))
}

/// The first and last of the probes along `a -> b` at which `wet` holds.
pub(super) fn wet_probe_span(a: Point2D, b: Point2D, probes: usize, mut wet: impl FnMut(Point2D) -> bool) -> Option<(usize, usize)> {
    let mut span: Option<(usize, usize)> = None;
    for (s, p) in probe_points(a, b, probes) {
        if wet(p) {
            span = Some((span.map_or(s, |(first, _)| first), s));
        }
    }
    span
}

/// A polyline in lon/lat with one tunnel flag per segment.
#[derive(Clone, Default)]
pub(super) struct TrackLine {
    pub pts: Vec<Point2D>,
    pub tun: Vec<bool>,
}

impl TrackLine {
    pub fn with_capacity(points: usize) -> Self {
        TrackLine { pts: Vec::with_capacity(points), tun: Vec::with_capacity(points) }
    }

    /// Appends `pt` (rounded to `f32`) unless it repeats the last point; whether a segment was added.
    pub fn push(&mut self, pt: Point2D, tun: bool) -> bool {
        let p = round_f32(pt);
        let Some(&last) = self.pts.last() else {
            self.pts.push(p);
            return false;
        };
        if (last[0] - p[0]).abs() < 1e-6 && (last[1] - p[1]).abs() < 1e-6 {
            return false;
        }
        self.tun.push(tun);
        self.pts.push(p);
        true
    }

    /// This line with the points strictly between `lo` and `hi` replaced by `mid` (each point with
    /// the tunnel flag of the segment ending at it).
    pub fn splice(&self, lo: usize, mid: impl IntoIterator<Item = (Point2D, bool)>, hi: usize) -> TrackLine {
        let mut out = TrackLine::with_capacity(self.pts.len());
        for k in 0..=lo {
            out.push(self.pts[k], k > 0 && self.tun[k - 1]);
        }
        for (p, tun) in mid {
            out.push(p, tun);
        }
        for k in hi + 1..self.pts.len() {
            out.push(self.pts[k], self.tun[k - 1]);
        }
        out
    }
}

/// Which kinds of water a segment may meet (from cheap bounding-box tests).
#[derive(Clone, Copy)]
pub(super) struct SegmentWater {
    pub rivers: bool,
    pub sea: bool,
    pub lakes: bool,
}

impl SegmentWater {
    /// How many probes to test a segment of `len_m` metres with (at least `min`).
    pub fn probes(self, len_m: f64, min: usize) -> usize {
        let step_m = if self.rivers { 12.0 } else { 24.0 };
        ((len_m / step_m).ceil() as usize).clamp(min, if self.rivers { 256 } else { 128 })
    }
}

/// The world's water as the rail checks read it, with the planet's scale.
pub(super) struct Waters<'a> {
    pub state: &'a WorldState,
    pub rivers: &'a RiverCrossingIndex,
    pub dry: &'a RenderedDryLandIndex,
    pub lakes: &'a LakePolygonIndex,
    /// Planet radius in metres.
    pub r: f64,
    /// Metres per degree of latitude.
    pub m_per_deg: f64,
}

/// The search for dry ground beside track in sea or lake: steps out to either side of the line.
const LINE_STEPS: u32 = 64;
const LINE_STEP_M: f64 = 22.0;
/// And, failing that, rings around the point.
const RING_STEPS: u32 = 36;
const RING_STEP_M: f64 = 40.0;
/// Added to the search's reach in degrees, well over what rounding a point to `f32` moves it.
const REACH_PAD_DEG: f64 = 1e-3;

impl Waters<'_> {
    pub fn meters(&self, a: Point2D, b: Point2D) -> f64 {
        haversine_meters(a[0], a[1], b[0], b[1], self.r)
    }

    /// The river (wide enough to bridge) at `p`, within `margin` metres.
    pub fn river_at(&self, p: Point2D, margin: f64) -> Option<RiverWaterHit> {
        self.rivers.query_river_water(p[0], p[1], margin, RAIL_MIN_BRIDGE_W_M)
    }

    /// Whether a bridgeable river may lie within `pad` metres of the box around `a -> b`.
    pub fn river_near(&self, a: Point2D, b: Point2D, pad: f64) -> bool {
        self.rivers.seg_bbox_hits_hydro(a, b, pad, RAIL_MIN_BRIDGE_W_M)
    }

    /// The water a segment `a -> b` may meet: (bridgeable rivers, sea or lake, lakes).
    pub fn water_near(&self, a: Point2D, b: Point2D) -> SegmentWater {
        let rivers = self.river_near(a, b, 0.0);
        let sea = self.dry.bbox_may_have_water(a, b);
        SegmentWater { rivers, sea, lakes: false }
    }

    /// Whether `p` is in any of the water `near` says may be there.
    pub fn water_at(&self, p: Point2D, near: SegmentWater) -> bool {
        (near.rivers && self.river_at(p, 0.0).is_some())
            || (near.sea && !self.dry.is_dry_land(p[0], p[1]))
            || (near.lakes && self.lakes.point_in_any_lake(p[0], p[1]))
    }

    /// Which side of river `h` the point `p` is on (the sign), in metres from its axis.
    pub fn bank_side(&self, h: &RiverWaterHit, p: Point2D) -> f64 {
        let m_lon = self.m_per_deg * lon_scale(h.axis_pt[1]);
        let (nx, ny) = (-h.tangent[1], h.tangent[0]);
        (p[0] - h.axis_pt[0]) * m_lon * nx + (p[1] - h.axis_pt[1]) * self.m_per_deg * ny
    }

    /// Whether `a -> b` crosses a lake, the sea or a bridgeable river.
    pub fn seg_has_any_water(&self, a: Point2D, b: Point2D) -> bool {
        let has_hydro = self.river_near(a, b, 0.0);
        let may_water = self.dry.bbox_may_have_water(a, b);
        if !has_hydro && !may_water {
            return false;
        }
        if may_water && self.lakes.segment_crosses_any_lake(a, b) {
            return true;
        }
        let probes = ((self.meters(a, b) / 12.0).ceil() as usize).clamp(3, 256);
        probe_points(a, b, probes).any(|(_, p)| {
            (has_hydro && self.river_at(p, 0.0).is_some()) || (may_water && !self.dry.is_dry_land(p[0], p[1]))
        })
    }

    /// Whether `a -> b` touches the sea, a lake, or any non-bridgeable water polygon (`!is_dry_land`
    /// outside bridgeable river centerlines), ends included.
    pub fn seg_ocean_or_lake(&self, a: Point2D, b: Point2D) -> bool {
        if !self.dry.bbox_may_have_water(a, b) {
            return false;
        }
        let has_lake = self.lakes.bbox_hits_any_lake(a, b);
        let has_hydro = self.river_near(a, b, 14.0);
        let steps = ((self.meters(a, b) / 12.0).ceil() as usize).clamp(3, 96);
        (0..=steps).any(|s| {
            let p = lerp(a, b, s as f64 / steps as f64);
            !self.dry.is_land_not_ocean_or_lake(p[0], p[1])
                || (has_lake && self.lakes.point_in_any_lake(p[0], p[1]))
                || (!self.dry.is_dry_land(p[0], p[1]) && (!has_hydro || self.river_at(p, 14.0).is_none()))
        })
    }

    /// About how many metres of `a -> b` lie over a bridgeable river.
    pub fn seg_river_wet_m(&self, a: Point2D, b: Point2D) -> f64 {
        if !self.river_near(a, b, 0.0) {
            return 0.0;
        }
        let len_m = self.meters(a, b);
        let steps = ((len_m / 18.0).ceil() as usize).clamp(2, 64);
        let wet = (0..=steps).filter(|&s| self.river_at(lerp(a, b, s as f64 / steps as f64), 0.0).is_some()).count();
        len_m * (wet as f64 / (steps + 1) as f64)
    }

    /// Whether a straightened chord `a -> b` may replace the track: never over sea or lake, and over
    /// rivers only as a short bridge when `allow_bridge`.
    pub fn chord_fair_ok(&self, a: Point2D, b: Point2D, allow_bridge: bool) -> bool {
        if self.seg_ocean_or_lake(a, b) {
            return false;
        }
        if !allow_bridge {
            return !self.seg_has_any_water(a, b);
        }
        self.seg_river_wet_m(a, b) <= 135.0
    }

    /// Whether the run of track `arc` may replace the track: `chord_fair_ok` of each piece, and the
    /// river water under the whole run no more than one short bridge's.
    pub fn arc_fair_ok(&self, arc: &[Point2D], allow_bridge: bool) -> bool {
        arc.windows(2).all(|s| self.chord_fair_ok(s[0], s[1], allow_bridge))
            && (!allow_bridge || arc.windows(2).map(|s| self.seg_river_wet_m(s[0], s[1])).sum::<f64>() <= 135.0)
    }

    /// Whether `cand` is dry land clear of lakes and of rivers within `river_margin` metres.
    fn is_clear_ground(&self, cand: Point2D, river_margin: f64) -> bool {
        self.dry.is_dry_land(cand[0], cand[1])
            && (!self.lakes.bbox_hits_any_lake(cand, cand) || !self.lakes.point_in_any_lake(cand[0], cand[1]))
            && (!self.rivers.seg_bbox_hits_hydro(cand, cand, river_margin, RAIL_MIN_BRIDGE_W_M)
                || self.river_at(cand, river_margin).is_none())
    }

    /// The nearest clear dry ground to `p` (a point in sea or lake water): first straight out to either
    /// side of the line `prev -> next`, then in rings around `p`.
    pub fn project_out_of_ocean_or_lake(&self, p: Point2D, prev: Point2D, next: Point2D) -> Option<Point2D> {
        let m_per_deg = self.m_per_deg;
        let m_lon = m_per_deg * lon_scale(p[1]);
        let dx = (next[0] - prev[0]) * m_lon;
        let dy = (next[1] - prev[1]) * m_per_deg;
        let dl = crate::math::len2(dx, dy).max(1e-6);
        let (nx, ny) = (-dy / dl, dx / dl);
        // Sea or lake with no shore within the search's reach has no ground to find.
        let reach_m = f64::max(LINE_STEPS as f64 * LINE_STEP_M, RING_STEPS as f64 * RING_STEP_M);
        if self.dry.in_water_with_no_shore_within(p, [reach_m / m_lon + REACH_PAD_DEG, reach_m / m_per_deg + REACH_PAD_DEG]) {
            return None;
        }
        let offset = |ex: f64, ey: f64| round_f32([p[0] + ex / m_lon, p[1] + ey / m_per_deg]);
        for &rv_m in &[12.0, 2.0] {
            for step in 1..=LINE_STEPS {
                let d = step as f64 * LINE_STEP_M;
                for sgn in [1.0, -1.0] {
                    let cand = offset(nx * d * sgn, ny * d * sgn);
                    if self.is_clear_ground(cand, rv_m) {
                        return Some(cand);
                    }
                }
            }
            for step in 1..=RING_STEPS {
                let rad = step as f64 * RING_STEP_M;
                for k in 0..12 {
                    let a = (k as f64) * std::f64::consts::TAU / 12.0;
                    let cand = offset(a.cos() * rad, a.sin() * rad);
                    if self.is_clear_ground(cand, rv_m) {
                        return Some(cand);
                    }
                }
            }
        }
        None
    }
}
