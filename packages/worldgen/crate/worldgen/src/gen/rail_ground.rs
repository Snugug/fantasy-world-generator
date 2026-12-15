//! Port of packages/generator/src/rail-ground.ts.

use crate::core::WorldState;
use crate::gen::det_geo::haversine_meters;
use crate::gen::terrain_ground::{ground_sampler, TerrainGround};

/// What the ground itself does along a piece of line, measured on the surface the map draws.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct GroundProfile {
    pub length_meters: f64,
    /// Sum of |rise| between successive samples.
    pub climb_meters: f64,
    /// Steepest (|Δh| − 2·earthworksMeters) / run over windows of 2–30 km; 0 when shorter than 2 km.
    pub sustained_grade: f64,
    pub highest_meters: f64,
    /// Metres where the ground stands above what approaches from either end can reach at `tunnelGrade`.
    pub tunnel_meters: f64,
    /// The ground at the samples, evenly spaced from the first end to the second; only when asked for.
    pub samples: Option<Vec<f64>>,
}

/// `opts` of `groundProfileOfPiece`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct GroundProfileOpts {
    pub step_meters: Option<f64>,
    pub earthworks_meters: f64,
    pub tunnel_grade: f64,
    pub samples: bool,
}

const WINDOW_MIN_METERS: f64 = 2000.0;
const WINDOW_MAX_METERS: f64 = 30000.0;

/// `groundProfileOfPiece(state, lon0, lat0, lon1, lat1, opts)`. `tg` is the world's ground cache;
/// the sample array is a scratch buffer inside it (allocation only for `samples`).
#[allow(clippy::too_many_arguments)]
pub fn ground_profile_of_piece(
    tg: &TerrainGround,
    state: &WorldState,
    lon0: f64,
    lat0: f64,
    lon1: f64,
    lat1: f64,
    opts: &GroundProfileOpts,
) -> GroundProfile {
    let step = opts.step_meters.unwrap_or(1000.0);
    let length_meters = haversine_meters(lon0, lat0, lon1, lat1, state.meta.planet_radius_meters);
    let n_f = fmg_js::max(1.0, (length_meters / step).ceil());
    let spacing = length_meters / n_f;
    let n = n_f as usize;
    let mut sampler = ground_sampler(tg, state);
    thread_local! {
        static PROFILE_H_SCRATCH: std::cell::RefCell<Vec<f64>> = const { std::cell::RefCell::new(Vec::new()) };
    }
    PROFILE_H_SCRATCH.with(|cell| {
    let mut h_buf = cell.borrow_mut();
    let h = &mut *h_buf;
    h.clear();
    h.resize(n + 1, 0.0);
    let d_lon = lon1 - lon0;
    let d_lat = lat1 - lat0;
    for (i, hi) in h.iter_mut().enumerate() {
        let t = i as f64 / n_f;
        *hi = fmg_js::max(0.0, sampler.sample(lon0 + d_lon * t, lat0 + d_lat * t));
    }

    let mut climb_meters = 0.0;
    let mut highest_meters = h[0];
    let mut lowest_meters = h[0];
    for i in 1..=n {
        let hi = h[i];
        climb_meters += (hi - h[i - 1]).abs();
        if hi > highest_meters {
            highest_meters = hi;
        } else if hi < lowest_meters {
            lowest_meters = hi;
        }
    }

    let mut sustained_grade = 0.0;
    let two_earth = 2.0 * opts.earthworks_meters;
    if highest_meters - lowest_meters > two_earth {
        // Step counts stay f64 (spacing may make them non-finite); every index used is an integer.
        let min_steps = (WINDOW_MIN_METERS / spacing).ceil();
        let max_steps = (WINDOW_MAX_METERS / spacing).floor();
        let mut i = 0.0f64;
        while i + min_steps <= n_f {
            let hi = h[i as usize];
            let max_diff = fmg_js::max(highest_meters - hi, hi - lowest_meters) - two_earth;
            if max_diff <= 0.0 {
                i += 1.0;
                continue;
            }
            let j_end = fmg_js::min(n_f, i + max_steps);
            let mut j = i + min_steps;
            while j <= j_end {
                let run = (j - i) * spacing;
                if sustained_grade > 0.0 && run * sustained_grade >= max_diff {
                    break;
                }
                let grade = ((h[j as usize] - hi).abs() - two_earth) / run;
                if grade > sustained_grade {
                    sustained_grade = grade;
                }
                j += 1.0;
            }
            i += 1.0;
        }
    }

    // The track climbs at the tunnel grade from each end; it is as high as the lower of the two reaches.
    let mut underground_samples = 0u32;
    let h0 = h[0];
    let hn = h[n];
    let tgr = opts.tunnel_grade;
    for (i, &hi) in h.iter().enumerate() {
        let i = i as f64;
        let track = fmg_js::min(h0 + tgr * i * spacing, hn + tgr * (n_f - i) * spacing);
        if hi > track {
            underground_samples += 1;
        }
    }

    GroundProfile {
        length_meters,
        climb_meters,
        sustained_grade,
        highest_meters,
        tunnel_meters: underground_samples as f64 * spacing,
        samples: if opts.samples { Some(h.clone()) } else { None },
    }
    })
}
