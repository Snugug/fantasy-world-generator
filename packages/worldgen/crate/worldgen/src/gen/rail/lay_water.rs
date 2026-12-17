//! The water along a chord of a stretch: each river it meets over its whole length, as a crossing
//! or as a run that follows the river, and the sea and lakes at its midpoint.

use std::cell::RefCell;

use crate::gen::rail::lay_layers::LaidWorld;
use crate::gen::rail::rail_river_runs::follows_river;
use crate::gen::rail::rail_water::{lerp, lon_scale, RAIL_MIN_BRIDGE_W_M};
use crate::gen::road_graph::river_crossing_index::{RiverCrossingIndex, GRID_RES};

/// River water closer together along a chord than this is one run, m (the rail clean-up probes a
/// segment for rivers this often).
const RUN_GAP_M: f64 = 12.0;

/// Bisection steps finding where a chord enters or leaves a river reach.
const EDGE_STEPS: usize = 24;

/// The water a chord runs over.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) struct Water {
    pub(crate) river_wet_meters: f64,
    /// Of that, the metres run nearly along the river.
    pub(crate) river_parallel_meters: f64,
    /// Rivers crossed.
    pub(crate) river_crossings: u16,
    /// Runs through a river that follow it rather than cross it.
    pub(crate) river_follows: u16,
    pub(crate) ocean_lake_meters: f64,
}

/// Where a chord is in the water of one river reach: from `t0` to `t1` along it (fractions), the
/// reach's width, its direction (east, north, unit) and its start, in metres from the chord's start.
#[derive(Clone, Copy)]
struct Wet {
    t0: f64,
    t1: f64,
    width_m: f64,
    tangent: [f64; 2],
    a: [f64; 2],
}

/// Distance from `p` to the segment `a -> b`, and how far along it the nearest point lies (0..1).
fn to_seg(p: [f64; 2], a: [f64; 2], b: [f64; 2]) -> (f64, f64) {
    let (abx, aby) = (b[0] - a[0], b[1] - a[1]);
    let ab2 = abx * abx + aby * aby;
    let s = if ab2 > 1e-9 { (((p[0] - a[0]) * abx + (p[1] - a[1]) * aby) / ab2).clamp(0.0, 1.0) } else { 0.0 };
    (crate::math::len2(p[0] - a[0] - abx * s, p[1] - a[1] - aby * s), s)
}

fn cross(u: [f64; 2], v: [f64; 2]) -> f64 {
    u[0] * v[1] - u[1] * v[0]
}

/// How far along the chord `0 -> d` it comes nearest the segment `a -> b` (0..1), and how near.
fn nearest_along(d: [f64; 2], a: [f64; 2], b: [f64; 2]) -> (f64, f64) {
    let e = [b[0] - a[0], b[1] - a[1]];
    let den = cross(d, e);
    if den.abs() > 1e-9 {
        let (t, s) = (cross(a, e) / den, cross(a, d) / den);
        if (0.0..=1.0).contains(&t) && (0.0..=1.0).contains(&s) {
            return (t, 0.0);
        }
    }
    let dd = d[0] * d[0] + d[1] * d[1];
    let along = |p: [f64; 2]| if dd > 1e-9 { ((p[0] * d[0] + p[1] * d[1]) / dd).clamp(0.0, 1.0) } else { 0.0 };
    let mut best = (0.0, to_seg([0.0, 0.0], a, b).0);
    for (t, dist) in [(1.0, to_seg(d, a, b).0), (along(a), to_seg(a, [0.0, 0.0], d).0), (along(b), to_seg(b, [0.0, 0.0], d).0)] {
        if dist < best.1 {
            best = (t, dist);
        }
    }
    best
}

/// Where along `0 -> d`, between `inside` (within `hw` of `a -> b`) and `outside`, it comes to `hw`
/// from the segment (the distance is convex along the chord, so there is one such place).
fn edge_along(d: [f64; 2], (a, b): ([f64; 2], [f64; 2]), hw: f64, mut inside: f64, mut outside: f64) -> f64 {
    for _ in 0..EDGE_STEPS {
        let mid = 0.5 * (inside + outside);
        if to_seg([d[0] * mid, d[1] * mid], a, b).0 <= hw {
            inside = mid;
        } else {
            outside = mid;
        }
    }
    0.5 * (inside + outside)
}

/// The chord `p0 -> p1` in metres from `p0`: lon and lat scaled.
struct Frame {
    p0: [f64; 2],
    m_lon: f64,
    m_lat: f64,
    d: [f64; 2],
}

impl Frame {
    fn local(&self, p: [f64; 2]) -> [f64; 2] {
        [(p[0] - self.p0[0]) * self.m_lon, (p[1] - self.p0[1]) * self.m_lat]
    }
}

/// This worker's room for one chord's river segments and reaches (kept between chords).
#[derive(Default)]
struct ChordScratch {
    near: Vec<u32>,
    wets: Vec<Wet>,
}

thread_local! {
    static CHORD_SCRATCH: RefCell<ChordScratch> = RefCell::new(ChordScratch::default());
}

/// The reaches of bridgeable rivers (by their centre lines and widths) the chord comes into, into
/// `wets` (`near` holds the river segments in the grid cells the chord's box covers).
fn river_wets(idx: &RiverCrossingIndex, p0: [f64; 2], p1: [f64; 2], f: &Frame, near: &mut Vec<u32>, wets: &mut Vec<Wet>) {
    let cell = |v: f64, lo: f64, inv: f64| ((v - lo) * inv).floor().clamp(0.0, (GRID_RES - 1) as f64) as usize;
    let (gx0, gx1) = (cell(p0[0].min(p1[0]), idx.min_lon, idx.inv_dx), cell(p0[0].max(p1[0]), idx.min_lon, idx.inv_dx));
    let (gy0, gy1) = (cell(p0[1].min(p1[1]), idx.min_lat, idx.inv_dy), cell(p0[1].max(p1[1]), idx.min_lat, idx.inv_dy));
    near.clear();
    for gy in gy0..=gy1 {
        for gx in gx0..=gx1 {
            let ci = gy * GRID_RES + gx;
            if idx.has_hydro_cell[ci] != 0 {
                near.extend_from_slice(idx.seg_bucket(ci));
            }
        }
    }
    near.sort_unstable();
    near.dedup();
    wets.clear();
    wets.extend(near.iter().filter_map(|&si| {
            let seg = &idx.segs[si as usize];
            if seg.width_m < RAIL_MIN_BRIDGE_W_M {
                return None;
            }
            let (a, b, hw) = (f.local(seg.a), f.local(seg.b), seg.width_m * 0.5);
            let (t, dist) = nearest_along(f.d, a, b);
            if dist > hw {
                return None;
            }
            let near_0 = to_seg([0.0, 0.0], a, b).0 <= hw;
            let near_1 = to_seg(f.d, a, b).0 <= hw;
            let t0 = if near_0 { 0.0 } else { edge_along(f.d, (a, b), hw, t, 0.0) };
            let t1 = if near_1 { 1.0 } else { edge_along(f.d, (a, b), hw, t, 1.0) };
            Some(Wet { t0, t1, width_m: seg.width_m, tangent: seg.tangent, a })
    }));
}

/// Adds to `water` one run through river water made of the reaches `run` (in order along the chord).
fn add_run(water: &mut Water, run: &[Wet], f: &Frame, length_meters: f64) {
    let (t0, t1) = (run[0].t0, run.iter().map(|w| w.t1).fold(0.0, f64::max));
    let wet_m = (t1 - t0) * length_meters;
    let u = [f.d[0] / length_meters, f.d[1] / length_meters];
    let (mut par, mut sum, mut max_w) = (0.0, 0.0, 0.0f64);
    for w in run {
        let l = w.t1 - w.t0;
        par += l * (u[0] * w.tangent[0] + u[1] * w.tangent[1]).abs();
        sum += l;
        max_w = max_w.max(w.width_m);
    }
    let align = if sum > 0.0 { par / sum } else { 0.0 };
    // The bank each end of the run lies on, by the reach at its middle (none at a chord end).
    let mid_t = 0.5 * (t0 + t1);
    let mid = run.iter().find(|w| w.t0 <= mid_t && mid_t <= w.t1).unwrap_or(&run[0]);
    let side = |t: f64| cross(mid.tangent, [f.d[0] * t - mid.a[0], f.d[1] * t - mid.a[1]]);
    let step = RUN_GAP_M / length_meters;
    let same_bank = t0 > 0.0 && t1 < 1.0 && side((t0 - step).max(0.0)) * side((t1 + step).min(1.0)) > 0.0;
    water.river_wet_meters += wet_m;
    if align > 0.65 {
        water.river_parallel_meters += wet_m;
    }
    if follows_river(wet_m, max_w, align, same_bank) {
        water.river_follows += 1;
    } else {
        water.river_crossings += 1;
    }
}

/// Adds to `water` every run of river water along the chord `p0 -> p1`, its reaches read into `sc`.
fn river_runs(water: &mut Water, idx: &RiverCrossingIndex, (p0, p1): ([f64; 2], [f64; 2]), f: &Frame, length_meters: f64, sc: &mut ChordScratch) {
    let ChordScratch { near, wets } = sc;
    river_wets(idx, p0, p1, f, near, wets);
    wets.sort_unstable_by(|x, y| x.t0.total_cmp(&y.t0));
    let gap = RUN_GAP_M / length_meters;
    let mut start = 0;
    let mut reach_to = f64::NEG_INFINITY;
    for i in 0..wets.len() {
        if i > start && wets[i].t0 > reach_to + gap {
            add_run(water, &wets[start..i], f, length_meters);
            start = i;
        }
        reach_to = if i == start { wets[i].t1 } else { reach_to.max(wets[i].t1) };
    }
    if !wets.is_empty() {
        add_run(water, &wets[start..], f, length_meters);
    }
}

/// The water along the chord `p0 -> p1` (`length_meters` long, its lowest ground `lowest_meters`;
/// the sea is only looked for where the ground is low): every river reach it comes into, joined
/// into runs, and the sea or a lake at its midpoint, standing for its second half.
pub(crate) fn water_along(w: &LaidWorld, p0: [f64; 2], p1: [f64; 2], length_meters: f64, lowest_meters: f64, m_per_deg: f64) -> Water {
    let mut water = Water::default();
    if length_meters < 1e-6 {
        return water;
    }
    let m_lon = m_per_deg * lon_scale((p0[1] + p1[1]) * 0.5);
    let f = Frame { p0, m_lon, m_lat: m_per_deg, d: [(p1[0] - p0[0]) * m_lon, (p1[1] - p0[1]) * m_per_deg] };
    if w.river_idx.seg_bbox_hits_hydro(p0, p1, 0.0, RAIL_MIN_BRIDGE_W_M) {
        CHORD_SCRATCH.with_borrow_mut(|sc| river_runs(&mut water, &w.river_idx, (p0, p1), &f, length_meters, sc));
    }
    let [lon, lat] = lerp(p0, p1, 0.5);
    let lake = w.lake_idx.bbox_hits_any_lake(p0, p1) && w.lake_idx.point_in_any_lake(lon, lat);
    let sea = lowest_meters <= 15.0 && w.dry_idx.bbox_may_have_water(p0, p1) && !w.dry_idx.is_dry_land(lon, lat);
    if (lake || sea) && w.river_idx.query_river_water(lon, lat, 0.0, RAIL_MIN_BRIDGE_W_M).is_none() {
        water.ocean_lake_meters = length_meters * 0.5;
    }
    water
}
