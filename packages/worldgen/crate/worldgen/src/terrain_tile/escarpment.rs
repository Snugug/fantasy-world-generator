//! Pure-incision waterfall knickpoint escarpment relief for zoom >= 7 terrain tiles
//! (exact Rust port of `packages/core/src/terrain-surface/build-waterfall-escarpment-records.ts`
//! and `waterfall-escarpment.ts`).

use crate::core::terrain_surface::compute_cell_elevation_gradients::{smoothstep01, GroundField};
use crate::core::terrain_surface::ground_candidates_of::{
    ground_candidates_of_with_elev, smooth_ground_elevation_with_candidates, GroundCandidatesTable,
};
use crate::core::{Waterfall, WorldState};
use crate::gen::voronoi_geom::find_nearest_cell;

const DEFAULT_LONG_ENV_M: f64 = 1_400.0;
const MIN_LAT_HALF_W_M: f64 = 55.0;
const MAX_LAT_HALF_W_M: f64 = 220.0;
const ESCARPMENT_PROFILE_INTERVALS: usize = 32;
const END_SLOPE_POWER: f64 = 12.0;

#[derive(Clone, Debug)]
pub struct WaterfallEscarpmentRecord {
    pub lon: f64,
    pub lat: f64,
    pub m_per_deg_lon: f64,
    pub m_per_deg_lat: f64,
    pub fx: f64,
    pub fy: f64,
    pub px: f64,
    pub py: f64,
    pub cliff_half_len_m: f64,
    pub long_env_m: f64,
    pub span_m: f64,
    pub u_cliff: f64,
    pub lip_curve_m: f64,
    pub lat_half_w: f64,
    pub min_lon: f64,
    pub max_lon: f64,
    pub min_lat: f64,
    pub max_lat: f64,
    pub active: bool,
    pub h_lip: f64,
    pub a_tail: f64,
    pub a_up: f64,
    pub a_down: f64,
    pub a_mid: f64,
    pub a_cliff: f64,
    pub base_profile: [f32; ESCARPMENT_PROFILE_INTERVALS + 1],
}

/// The tile cache's ground: field, candidate table and the cell elevations both were built from.
struct TileGround<'a> {
    field: &'a GroundField,
    table: &'a GroundCandidatesTable,
    elev: &'a [f32],
}

/// The straight line a waterfall's ground profile is sampled along, from `start_m` metres along its
/// flow direction for `span_m` metres.
struct ProfileAxis {
    lon: f64,
    lat: f64,
    fx: f64,
    fy: f64,
    m_per_deg_lon: f64,
    m_per_deg_lat: f64,
    start_m: f64,
    span_m: f64,
}

/// The ground elevation at `ESCARPMENT_PROFILE_INTERVALS + 1` even steps along `axis`.
fn sample_base_profile(state: &WorldState, ground: &TileGround<'_>, axis: &ProfileAxis) -> [f32; ESCARPMENT_PROFILE_INTERVALS + 1] {
    let mut base_profile = [0.0_f32; ESCARPMENT_PROFILE_INTERVALS + 1];
    let mesh = &state.mesh;
    if mesh.cell_count == 0 {
        return base_profile;
    }
    let mut near = find_nearest_cell(mesh, axis.lon, axis.lat, 0.0);
    for (k, h) in base_profile.iter_mut().enumerate() {
        let s = axis.start_m + (axis.span_m * k as f64) / ESCARPMENT_PROFILE_INTERVALS as f64;
        let s_lon = axis.lon + (s * axis.fx) / axis.m_per_deg_lon;
        let s_lat = axis.lat + (s * axis.fy) / axis.m_per_deg_lat;
        near = find_nearest_cell(mesh, s_lon, s_lat, near as f64);
        let cands = ground_candidates_of_with_elev(state, ground.field, near as u32, ground.table, ground.elev);
        let (c_lon, c_lat) = (mesh.cell_lon[near] as f64, mesh.cell_lat[near] as f64);
        *h = smooth_ground_elevation_with_candidates(cands, c_lon, c_lat, ground.elev[near] as f64, s_lon, s_lat) as f32;
    }
    base_profile
}

/// How an escarpment's drop splits into tail, upstream, downstream, middle and cliff parts.
#[derive(Default)]
struct Amplitudes {
    active: bool,
    a_tail: f64,
    a_up: f64,
    a_down: f64,
    a_mid: f64,
    a_cliff: f64,
}

/// The parts of the reach's drop along `base_profile`, the cliff taking up to `drop_meters`.
fn fit_amplitudes(base_profile: &[f32; ESCARPMENT_PROFILE_INTERVALS + 1], drop_meters: f64) -> Amplitudes {
    let last = ESCARPMENT_PROFILE_INTERVALS;
    let reach_drop = base_profile[0] as f64 - base_profile[last] as f64;
    if reach_drop <= 0.25 {
        return Amplitudes::default();
    }
    let du = 1.0 / last as f64;
    let g_up = ((base_profile[0] as f64 - base_profile[1] as f64) / du).max(0.0);
    let g_down = ((base_profile[last - 1] as f64 - base_profile[last] as f64) / du).max(0.0);
    let g_up_capped = g_up.min(1.44 * reach_drop);
    let g_down_capped = g_down.min(1.44 * reach_drop);
    let a_up_max = g_up_capped / END_SLOPE_POWER;
    let a_down_max = g_down_capped / END_SLOPE_POWER;
    let max_cliff = (reach_drop - a_up_max - a_down_max).max(0.0);
    let a_cliff = drop_meters.min(max_cliff);
    let rem = reach_drop - a_cliff;
    let a_tail_ideal = (END_SLOPE_POWER * rem - g_up_capped - g_down_capped) / (END_SLOPE_POWER - 2.0);
    let a_tail = rem.min(g_up_capped).min(g_down_capped).min(a_tail_ideal).max(0.0);
    let a_up = ((g_up_capped - a_tail) / END_SLOPE_POWER).max(0.0);
    let a_down = ((g_down_capped - a_tail) / END_SLOPE_POWER).max(0.0);
    let a_mid = (rem - a_tail - a_up - a_down).max(0.0);
    Amplitudes { active: true, a_tail, a_up, a_down, a_mid, a_cliff }
}

fn build_record(
    state: &WorldState,
    wf: &Waterfall,
    m_per_deg_lat: f64,
    max_long_env_m: f64,
    ground: &TileGround<'_>,
) -> WaterfallEscarpmentRecord {
    let cos_lat = (wf.lat * std::f64::consts::PI / 180.0).cos().max(0.15);
    let m_per_deg_lon = m_per_deg_lat * cos_lat;
    let fx = wf.bearing_rad.cos();
    let fy = wf.bearing_rad.sin();
    let cliff_half_len_m = (45.0 + wf.width_meters * 0.42).clamp(48.0, 115.0);
    let long_env_m = max_long_env_m.min(DEFAULT_LONG_ENV_M).max(cliff_half_len_m * 2.2);
    let span_m = long_env_m + cliff_half_len_m;
    let lat_half_w = (wf.width_meters * 1.65).clamp(MIN_LAT_HALF_W_M, MAX_LAT_HALF_W_M);
    let pad_m = crate::math::len2(long_env_m, lat_half_w);
    let (pad_lat, pad_lon) = (pad_m / m_per_deg_lat, pad_m / m_per_deg_lon);
    let axis = ProfileAxis { lon: wf.lon, lat: wf.lat, fx, fy, m_per_deg_lon, m_per_deg_lat, start_m: -cliff_half_len_m, span_m };
    let base_profile = sample_base_profile(state, ground, &axis);
    let Amplitudes { active, a_tail, a_up, a_down, a_mid, a_cliff } = fit_amplitudes(&base_profile, wf.drop_meters.clamp(10.0, 180.0));
    WaterfallEscarpmentRecord {
        lon: wf.lon,
        lat: wf.lat,
        m_per_deg_lon,
        m_per_deg_lat,
        fx,
        fy,
        px: -fy,
        py: fx,
        cliff_half_len_m,
        long_env_m,
        span_m,
        u_cliff: (2.0 * cliff_half_len_m) / span_m,
        lip_curve_m: (cliff_half_len_m * 0.22).min(16.0),
        lat_half_w,
        min_lon: wf.lon - pad_lon,
        max_lon: wf.lon + pad_lon,
        min_lat: wf.lat - pad_lat,
        max_lat: wf.lat + pad_lat,
        active,
        h_lip: base_profile[0] as f64,
        a_tail,
        a_up,
        a_down,
        a_mid,
        a_cliff,
        base_profile,
    }
}

/// The escarpment of every waterfall, profiled on the ground the tiles render: `field`, `table` and
/// `elev` are the tile cache's ground, candidate table and the cell elevations both were built from.
/// The candidates this builds are kept in `table` and reused by the tiles, so they must come from
/// the same elevations or every tile near a waterfall renders a different ground.
pub fn build_world_escarpments(
    state: &WorldState,
    field: &GroundField,
    table: &GroundCandidatesTable,
    elev: &[f32],
) -> Vec<WaterfallEscarpmentRecord> {
    let Some(ref wfs) = state.waterfalls else {
        return Vec::new();
    };
    if wfs.is_empty() {
        return Vec::new();
    }
    let m_per_deg_lat = state.meta.planet_radius_meters * std::f64::consts::PI / 180.0;
    let ground = TileGround { field, table, elev };
    wfs.iter()
        .enumerate()
        .map(|(idx, wf)| {
            let mut max_long = DEFAULT_LONG_ENV_M;
            let cos_lat = (wf.lat * std::f64::consts::PI / 180.0).cos().max(0.15);
            let m_per_deg_lon = m_per_deg_lat * cos_lat;
            for (j, other) in wfs.iter().enumerate() {
                if j == idx || other.river_id != wf.river_id {
                    continue;
                }
                let dist_m = crate::math::len2((other.lon - wf.lon) * m_per_deg_lon, (other.lat - wf.lat) * m_per_deg_lat);
                if dist_m * 0.48 < max_long {
                    max_long = dist_m * 0.48;
                }
            }
            build_record(state, wf, m_per_deg_lat, max_long, &ground)
        })
        .collect()
}

#[inline]
pub fn apply_waterfall_escarpment_elevation(
    base_elev: f64,
    escarpments: &[&WaterfallEscarpmentRecord],
    lon: f64,
    lat: f64,
) -> f64 {
    if escarpments.is_empty() || base_elev < 0.0 {
        return base_elev;
    }
    let mut delta = 0.0;
    for e in escarpments {
        if !e.active || lon < e.min_lon || lon > e.max_lon || lat < e.min_lat || lat > e.max_lat {
            continue;
        }
        let dx = (lon - e.lon) * e.m_per_deg_lon;
        let dy = (lat - e.lat) * e.m_per_deg_lat;
        let s = dx * e.fx + dy * e.fy;
        if s <= -e.cliff_half_len_m || s >= e.long_env_m {
            continue;
        }
        let t = dx * e.px + dy * e.py;
        let abs_t = t.abs();
        if abs_t >= e.lat_half_w {
            continue;
        }
        let u = (s + e.cliff_half_len_m) / e.span_m;
        let one_minus_u = 1.0 - u;
        let u2 = u * u;
        let u4 = u2 * u2;
        let u12 = u4 * u4 * u4;
        let m2 = one_minus_u * one_minus_u;
        let m4 = m2 * m2;
        let m12 = m4 * m4 * m4;

        let lat_norm = abs_t / e.lat_half_w;
        let lat_fade = 1.0 - smoothstep01(lat_norm);
        let u_start = (e.lip_curve_m * lat_norm * lat_norm) / e.span_m;
        let step_t = smoothstep01((u - u_start) / e.u_cliff);
        let mid_t = smoothstep01(u);

        let h_target = e.h_lip
            - e.a_tail * u
            - e.a_up * (1.0 - m12)
            - e.a_down * u12
            - e.a_mid * mid_t
            - e.a_cliff * step_t;

        let u_idx = u * ESCARPMENT_PROFILE_INTERVALS as f64;
        let k = if u_idx >= ESCARPMENT_PROFILE_INTERVALS as f64 {
            ESCARPMENT_PROFILE_INTERVALS - 1
        } else if u_idx < 0.0 {
            0
        } else {
            u_idx as usize
        };
        let frac = u_idx - k as f64;
        let base_ref = e.base_profile[k] as f64 + (e.base_profile[k + 1] as f64 - e.base_profile[k] as f64) * frac;
        let incision = h_target - base_ref;
        if incision < 0.0 {
            delta += incision * lat_fade;
        }
    }
    if delta == 0.0 {
        return base_elev;
    }
    let adjusted = base_elev + delta;
    if base_elev >= 0.5 { adjusted.max(0.5) } else { adjusted }
}
