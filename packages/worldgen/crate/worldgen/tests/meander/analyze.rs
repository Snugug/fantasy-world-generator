//! Per-river meander metrics: curvature, roughness, turn density, heading reversals and bends.

use super::reversals::{heading_reversals, max_events_in_15km, unwrapped_headings};
use super::{dist_m, unpack_pts};
use fmg_worldgen::core::{river_vertex_width_meters, River, WorldState};
use fmg_worldgen::gen::spline::Point2D;
use fmg_worldgen::gen::terrain_ground::{ground_elevation_at, TerrainGround};

pub struct BendSample {
    pub half_wave_m: f64,
    pub excursion_deg: f64,
    pub mean_width_m: f64,
    pub mean_ds_m: f64,
    pub mean_slope: f64,
}

pub struct RiverMeanderMetrics {
    pub river_id: u32,
    pub length_m: f64,
    pub mean_width_m: f64,
    pub mean_ds_m: f64,
    pub sinuosity: f64,
    /// RMS(kappa - smooth5(kappa)) / RMS(kappa): high-frequency curvature roughness ratio.
    pub hf_curvature_roughness: f64,
    /// Fraction of interior vertices where signed curvature flips sign across consecutive vertices (|turn| >= 2.5 deg).
    pub curv_sign_flip_rate: f64,
    /// Heading reversals (>= 15 deg excursion) per 10 km across the full stem.
    pub reversals_per_10km: f64,
    /// Worst heading-reversal count (>= 15 deg) in any 15 km sliding window along the stem.
    pub max_reversals_in_15km: usize,
    /// Worst sharp heading-reversal count (>= 30 deg) in any 15 km sliding window along the stem.
    pub max_sharp_reversals_in_15km: usize,
    /// Worst local turn density (sum of |turn_deg| per km) in any 10 km sliding window.
    pub max_turn_deg_per_km_10km: f64,
    pub worst_window_events: Vec<(f64, usize, f64)>,
    pub bends: Vec<BendSample>,
    pub reaches: Vec<ReachSample>,
}

/// A stretch of river whose local slope stays in one class, and its sinuosity. Sinuosity is a
/// property of a reach, not a whole river: a mountain-fed river has a steep head and a lowland
/// course, and each is judged as what it is.
pub struct ReachSample {
    pub upland: bool,
    pub sinuosity: f64,
}

/// Half-length of the window a vertex's local slope is read over (m).
const SLOPE_HALF_WINDOW_M: f64 = 5_000.0;
/// Shortest reach whose sinuosity is counted (m): the shortest river the audit measures.
const MIN_REACH_M: f64 = 12_000.0;
/// Floodplain lowland: local slope at most this.
pub const LOWLAND_SLOPE: f64 = 0.0028;
/// Steep upland: local slope at least this.
const UPLAND_SLOPE: f64 = 0.0075;

/// The stem measured: its points, cumulative arc length, widths and ground elevations, and the
/// last vertex counted (`end_i`, short of a trimmed mouth).
pub(super) struct Stem {
    pub pts: Vec<Point2D>,
    pub cum_s: Vec<f64>,
    pub widths: Vec<f64>,
    pub elevs: Vec<f64>,
    pub end_i: usize,
    pub span_len: f64,
    pub m_lat: f64,
}

fn stem_of(state: &WorldState, tg: &TerrainGround, r: &River) -> Option<Stem> {
    let pts = unpack_pts(&r.coordinates);
    let n = pts.len();
    if n < 10 {
        return None;
    }
    let map_w_km = state.meta.params.map_width_km.unwrap_or(3200.0);
    let m_lat = state.meta.planet_radius_meters * std::f64::consts::PI / 180.0;

    let mut cum_s = vec![0.0_f64; n];
    for i in 1..n {
        cum_s[i] = cum_s[i - 1] + dist_m(state, pts[i - 1], pts[i]);
    }
    let total_len = cum_s[n - 1];
    if total_len < 12_000.0 {
        return None;
    }

    let widths: Vec<f64> = (0..n).map(|k| river_vertex_width_meters(r, k, map_w_km)).collect();
    let elevs: Vec<f64> = pts.iter().map(|&p| ground_elevation_at(tg, state, p[0], p[1])).collect();

    // Trim final 3 km near ocean/lake mouth so shoreline alignment doesn't skew fluvial bend stats.
    let mut end_i = n - 1;
    if r.mouth_waterbody_id >= 0 {
        while end_i > 8 && total_len - cum_s[end_i] < 3_000.0 {
            end_i -= 1;
        }
    }
    let span_len = cum_s[end_i] - cum_s[0];
    if end_i < 8 || span_len < 10_000.0 {
        return None;
    }
    Some(Stem { pts, cum_s, widths, elevs, end_i, span_len, m_lat })
}

/// 1. Signed curvature & consecutive sign flips at interior vertices: (kappa, |turn| in degrees,
///    sign-flip rate).
fn curvature(s: &Stem) -> (Vec<f64>, Vec<f64>, f64) {
    let (pts, end_i, m_lat) = (&s.pts, s.end_i, s.m_lat);
    let mut kappa = vec![0.0_f64; end_i + 1];
    let mut abs_turn_deg = vec![0.0_f64; end_i + 1];
    let mut sign_flips = 0usize;
    let mut active_verts = 0usize;
    let mut prev_sign = 0i8;
    for i in 1..end_i {
        let a = pts[i - 1];
        let b = pts[i];
        let c = pts[i + 1];
        let m_lon = m_lat * (b[1] * std::f64::consts::PI / 180.0).cos().max(0.15);
        let ax = (b[0] - a[0]) * m_lon;
        let ay = (b[1] - a[1]) * m_lat;
        let bx = (c[0] - b[0]) * m_lon;
        let by = (c[1] - b[1]) * m_lat;
        let la = fmg_worldgen::math::len2(ax, ay);
        let lb = fmg_worldgen::math::len2(bx, by);
        if la < 5.0 || lb < 5.0 {
            continue;
        }
        let cross = ax * by - ay * bx;
        let dot = ax * bx + ay * by;
        let ang_rad = cross.atan2(dot);
        let ds_loc = 0.5 * (la + lb);
        kappa[i] = ang_rad / ds_loc;
        let deg = ang_rad.abs().to_degrees();
        abs_turn_deg[i] = deg;
        if deg >= 2.5 {
            active_verts += 1;
            let sgn = if ang_rad > 0.0 { 1 } else { -1 };
            if prev_sign != 0 && sgn != prev_sign {
                sign_flips += 1;
            }
            prev_sign = sgn;
        }
    }
    let curv_sign_flip_rate = if active_verts >= 6 { sign_flips as f64 / active_verts as f64 } else { 0.0 };
    (kappa, abs_turn_deg, curv_sign_flip_rate)
}

/// High-frequency curvature roughness: residual after 5-point binomial smooth [1, 4, 6, 4, 1]/16,
/// regularized with a tiny 2°/ds curvature floor so dead-straight reaches don't divide 0/0.
fn hf_roughness(kappa: &[f64], end_i: usize, mean_ds_m: f64) -> f64 {
    let mut energy_total = 0.0_f64;
    let mut energy_hf = 0.0_f64;
    let mut energy_cnt = 0usize;
    for i in 2..end_i.saturating_sub(1) {
        let k_low = (kappa[i - 2] + 4.0 * kappa[i - 1] + 6.0 * kappa[i] + 4.0 * kappa[i + 1] + kappa[i + 2]) / 16.0;
        let diff = kappa[i] - k_low;
        energy_total += kappa[i] * kappa[i];
        energy_hf += diff * diff;
        energy_cnt += 1;
    }
    let k_floor = 2.0_f64.to_radians() / mean_ds_m.max(100.0);
    if energy_cnt > 0 {
        let rms_total = (energy_total / energy_cnt as f64).sqrt();
        let rms_hf = (energy_hf / energy_cnt as f64).sqrt();
        rms_hf / fmg_worldgen::math::len2(rms_total, k_floor)
    } else {
        0.0
    }
}

/// Worst 10 km sliding-window turn density (deg / km).
fn max_turn_density(abs_turn_deg: &[f64], cum_s: &[f64], end_i: usize) -> f64 {
    let mut max_turn_deg_per_km_10km = 0.0_f64;
    let mut win_sum = 0.0_f64;
    let mut left = 1usize;
    for right in 1..end_i {
        win_sum += abs_turn_deg[right];
        while left < right && cum_s[right] - cum_s[left] > 10_000.0 {
            win_sum -= abs_turn_deg[left];
            left += 1;
        }
        let wlen = cum_s[right] - cum_s[left];
        if wlen >= 8_000.0 {
            max_turn_deg_per_km_10km = max_turn_deg_per_km_10km.max(win_sum / (wlen / 1000.0));
        }
    }
    max_turn_deg_per_km_10km
}

/// Collect bend half-wavelengths between consecutive inflection/reversal events.
fn bend_samples(s: &Stem, rev_events: &[(f64, usize, f64)]) -> Vec<BendSample> {
    let mut bends = Vec::new();
    for pair in rev_events.windows(2) {
        let (s0, i0, _) = pair[0];
        let (s1, i1, exc) = pair[1];
        let hw = s1 - s0;
        if hw < 100.0 || i1 <= i0 {
            continue;
        }
        let cnt = (i1 - i0 + 1) as f64;
        let mw = s.widths[i0..=i1].iter().sum::<f64>() / cnt;
        let mds = hw / (i1 - i0) as f64;
        let mslope = ((s.elevs[i0] - s.elevs[i1]).max(0.0)) / hw;
        bends.push(BendSample {
            half_wave_m: hw,
            excursion_deg: exc,
            mean_width_m: mw,
            mean_ds_m: mds,
            mean_slope: mslope,
        });
    }
    bends
}

/// Slope class of each stem vertex from the ground drop across a 10 km window: `Some(false)`
/// lowland, `Some(true)` upland, `None` in between or where the window is cut short.
fn slope_classes(s: &Stem) -> Vec<Option<bool>> {
    let (mut lo, mut hi) = (0usize, 0usize);
    (0..=s.end_i)
        .map(|i| {
            while s.cum_s[i] - s.cum_s[lo] > SLOPE_HALF_WINDOW_M {
                lo += 1;
            }
            hi = hi.max(i);
            while hi < s.end_i && s.cum_s[hi + 1] - s.cum_s[i] <= SLOPE_HALF_WINDOW_M {
                hi += 1;
            }
            let span = s.cum_s[hi] - s.cum_s[lo];
            if span < SLOPE_HALF_WINDOW_M {
                return None;
            }
            let slope = (s.elevs[lo] - s.elevs[hi]).max(0.0) / span;
            if slope <= LOWLAND_SLOPE {
                Some(false)
            } else if slope >= UPLAND_SLOPE {
                Some(true)
            } else {
                None
            }
        })
        .collect()
}

/// The mean distance between neighbouring cell centres (m): the square root of the map's area per cell.
fn mean_cell_spacing_m(state: &WorldState) -> f64 {
    let b = &state.meta.bounds;
    let width = dist_m(state, [b.min_lon, (b.min_lat + b.max_lat) * 0.5], [b.max_lon, (b.min_lat + b.max_lat) * 0.5]);
    let height = dist_m(state, [b.min_lon, b.min_lat], [b.min_lon, b.max_lat]);
    (width * height / state.mesh.cell_count as f64).sqrt()
}

/// The stem's runs of one slope class at least `MIN_REACH_M` long (a steep run, longer than a
/// cell too), with their sinuosity.
fn reach_samples(state: &WorldState, s: &Stem) -> Vec<ReachSample> {
    let classes = slope_classes(s);
    let cell_spacing = mean_cell_spacing_m(state);
    let mut out = Vec::new();
    let mut start = 0usize;
    for i in 1..=s.end_i + 1 {
        if i <= s.end_i && classes[i] == classes[start] {
            continue;
        }
        let arc = s.cum_s[i - 1] - s.cum_s[start];
        // A steep reach no longer than a cell lies on one smooth slope of the drawn ground, with
        // nothing in it to bend around: its straightness says nothing about the river.
        let long_enough = |upland: &bool| arc >= MIN_REACH_M && (!upland || arc > cell_spacing);
        if let Some(upland) = classes[start].filter(long_enough) {
            let chord = dist_m(state, s.pts[start], s.pts[i - 1]).max(1.0);
            out.push(ReachSample { upland, sinuosity: arc / chord });
        }
        start = i;
    }
    out
}

/// Computes cumulative arc length, local curvature, heading reversals (>= min_bend_deg), and roughness.
pub fn analyze_river(state: &WorldState, tg: &TerrainGround, r: &River) -> Option<RiverMeanderMetrics> {
    let s = stem_of(state, tg, r)?;
    let (end_i, span_len) = (s.end_i, s.span_len);
    let chord = dist_m(state, s.pts[0], s.pts[end_i]).max(1.0);
    let sinuosity = span_len / chord;
    let mean_width_m = s.widths[..=end_i].iter().sum::<f64>() / (end_i + 1) as f64;
    let mean_ds_m = span_len / end_i as f64;

    let (kappa, abs_turn_deg, curv_sign_flip_rate) = curvature(&s);
    let hf_curvature_roughness = hf_roughness(&kappa, end_i, mean_ds_m);
    let max_turn_deg_per_km_10km = max_turn_density(&abs_turn_deg, &s.cum_s, end_i);

    // 2. Unwrapped heading reversals (>= 15 deg hysteresis) & bend half-wavelengths.
    let headings = unwrapped_headings(&s);
    let rev_events = heading_reversals(&headings, 15.0_f64);
    let reversals_per_10km = (rev_events.len() as f64) * 10_000.0 / span_len;
    let (max_reversals_in_15km, max_sharp_reversals_in_15km, worst_window_events) = max_events_in_15km(&rev_events);
    let bends = bend_samples(&s, &rev_events);
    let reaches = reach_samples(state, &s);

    Some(RiverMeanderMetrics {
        river_id: r.id,
        length_m: span_len,
        mean_width_m,
        mean_ds_m,
        sinuosity,
        hf_curvature_roughness,
        curv_sign_flip_rate,
        reversals_per_10km,
        max_reversals_in_15km,
        max_sharp_reversals_in_15km,
        max_turn_deg_per_km_10km,
        worst_window_events,
        bends,
        reaches,
    })
}
