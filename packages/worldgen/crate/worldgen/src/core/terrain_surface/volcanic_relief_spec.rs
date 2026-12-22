//! The size, shape and orientation of one volcano's relief, seeded from the volcano.

use super::volcanic_relief_profiles::VolcanoReliefSpec;
use crate::core::{
    mercator_normalized_to_lon_lat, Volcano, VolcanoActivity, VolcanoKind, VolcanoTectonicSetting,
};

use std::f64::consts::PI;

pub fn hash_volcano_01(seed: u32, id: u32, salt: u32) -> f64 {
    let mut h: i32 = (seed as i32)
        .wrapping_mul(0x9e3779b1u32 as i32)
        ^ (id as i32).wrapping_mul(0x85ebca77u32 as i32)
        ^ (salt as i32).wrapping_mul(0xc2b2ae3du32 as i32);
    h = (h ^ ((h as u32) >> 15) as i32).wrapping_mul(0x85ebca6bu32 as i32);
    h = (h ^ ((h as u32) >> 13) as i32).wrapping_mul(0xc2b2ae35u32 as i32);
    let u = (h as u32) ^ ((h as u32) >> 16);
    u as f64 / 4294967296.0
}

fn h_range(seed: u32, id: u32, salt: u32, lo: f64, hi: f64) -> f64 {
    lo + (hi - lo) * hash_volcano_01(seed, id, salt)
}

pub fn rotate_volcano_uv_cw(u: f64, v: f64, rot_flags: u8) -> (f64, f64) {
    let (mut su, mut sv) = match rot_flags & 3 {
        0 => (u, v),
        1 => (v, 1.0 - u),
        2 => (1.0 - u, 1.0 - v),
        _ => (1.0 - v, u),
    };
    if (rot_flags & 4) != 0 {
        su = 1.0 - su;
    }
    if (rot_flags & 8) != 0 {
        sv = 1.0 - sv;
    }
    (su, sv)
}

pub fn unrotate_volcano_uv_cw(su: f64, sv: f64, rot_flags: u8) -> (f64, f64) {
    let su = if (rot_flags & 4) != 0 { 1.0 - su } else { su };
    let sv = if (rot_flags & 8) != 0 { 1.0 - sv } else { sv };
    match rot_flags & 3 {
        0 => (su, sv),
        1 => (1.0 - sv, su),
        2 => (1.0 - su, 1.0 - sv),
        _ => (sv, 1.0 - su),
    }
}

#[allow(clippy::too_many_arguments)]
fn canonical_box_to_lon_lat_bounds(
    min_x: f64,
    max_x: f64,
    min_y: f64,
    max_y: f64,
    aspect_ratio: f64,
    rot: u8,
    nx_min: f64,
    ny_south: f64,
    span_nx: f64,
    span_ny: f64,
) -> (f64, f64, f64, f64) {
    let inv_r = 1.0 / aspect_ratio;
    let corners = [
        (min_x * inv_r, min_y),
        (max_x * inv_r, min_y),
        (min_x * inv_r, max_y),
        (max_x * inv_r, max_y),
    ];
    let mut min_lon = f64::INFINITY;
    let mut max_lon = f64::NEG_INFINITY;
    let mut min_lat = f64::INFINITY;
    let mut max_lat = f64::NEG_INFINITY;
    for (cu, cv) in corners {
        let (su, sv) = rotate_volcano_uv_cw(cu, cv, rot);
        let nx = nx_min + su * span_nx;
        let ny = ny_south + sv * span_ny;
        let [lon, lat] = mercator_normalized_to_lon_lat(nx, ny);
        if lon < min_lon {
            min_lon = lon;
        }
        if lon > max_lon {
            max_lon = lon;
        }
        if lat < min_lat {
            min_lat = lat;
        }
        if lat > max_lat {
            max_lat = lat;
        }
    }
    (min_lon, max_lon, min_lat, max_lat)
}

/// The spec of a volcano before its kind has shaped it: where it stands, how it is turned, and the
/// seeded phases every kind shares. Radii, heights and bounds are still zero.
fn unshaped_relief_spec(v: &Volcano, cx: f64, cy: f64, seed: u32) -> VolcanoReliefSpec {
    let id = v.id;
    let angle = h_range(seed, id, 1, 0.0, PI * 2.0);
    VolcanoReliefSpec {
        id,
        kind: v.kind,
        active: v.activity == VolcanoActivity::Active,
        cx,
        cy,
        outer_radius: 0.0,
        min_lon: 0.0,
        max_lon: 0.0,
        min_lat: 0.0,
        max_lat: 0.0,
        base_radius: 0.0,
        inner_radius: 0.0,
        rim_height_meters: 0.0,
        depression_depth_meters: 0.0,
        aspect: 0.0,
        cos_rot: f64::cos(angle),
        sin_rot: f64::sin(angle),
        wobble_phase2: h_range(seed, id, 2, 0.0, PI * 2.0),
        wobble_phase3: h_range(seed, id, 3, 0.0, PI * 2.0),
        wobble_phase5: h_range(seed, id, 4, 0.0, PI * 2.0),
        barranco_count: 9.0,
        barranco_phase: h_range(seed, id, 5, 0.0, PI * 2.0),
        barranco_amp: 0.07,
        has_breach: false,
        breach_angle: h_range(seed, id, 6, -PI, PI),
        breach_depth_frac: 0.42,
        dome_enabled: false,
        dome_off_x: 0.0,
        dome_off_y: 0.0,
        dome_radius: 0.0,
        dome_height_meters: 0.0,
        para_count: 0u8,
        para1_x: 0.0,
        para1_y: 0.0,
        para1_r: 0.0,
        para1_h: 0.0,
        para2_x: 0.0,
        para2_y: 0.0,
        para2_r: 0.0,
        para2_h: 0.0,
        arm_count: 0u8,
        arm_angle1: 0.0,
        arm_angle2: 0.0,
        curve_amp: 0.0,
        vent_count: 0u32,
    }
}

/// A steep cone with a small summit crater, gullied flanks, sometimes a breach, a dome and parasitic cones.
fn shape_stratovolcano(spec: &mut VolcanoReliefSpec, seed: u32, km_to_canon: f64) {
    let id = spec.id;
    spec.base_radius = h_range(seed, id, 10, 7.0, 16.0) * km_to_canon;
    spec.inner_radius = f64::min(spec.base_radius * 0.19, h_range(seed, id, 11, 0.6, 1.5) * km_to_canon);
    spec.rim_height_meters = h_range(seed, id, 12, 800.0, 1320.0);
    spec.depression_depth_meters = spec.rim_height_meters * h_range(seed, id, 13, 0.28, 0.4);
    spec.aspect = h_range(seed, id, 14, 0.86, 1.0);
    spec.outer_radius = spec.base_radius * 1.18;
    spec.barranco_count = h_range(seed, id, 15, 7.0, 13.0).floor();
    spec.barranco_amp = h_range(seed, id, 16, 0.065, 0.105);
    spec.has_breach = hash_volcano_01(seed, id, 17) < 0.5;
    spec.breach_depth_frac = h_range(seed, id, 18, 0.36, 0.54);
    spec.dome_enabled = spec.active || hash_volcano_01(seed, id, 19) < 0.35;
    spec.dome_height_meters = spec.depression_depth_meters * h_range(seed, id, 20, 0.18, 0.32);

    let p_roll = hash_volcano_01(seed, id, 21);
    spec.para_count = if p_roll < 0.3 { 0 } else if p_roll < 0.72 { 1 } else { 2 };
    if spec.para_count >= 1 {
        let a1 = h_range(seed, id, 22, 0.0, PI * 2.0);
        let d1 = spec.base_radius * h_range(seed, id, 23, 0.45, 0.66);
        spec.para1_x = f64::cos(a1) * d1;
        spec.para1_y = f64::sin(a1) * d1;
        spec.para1_r = spec.base_radius * h_range(seed, id, 24, 0.16, 0.23);
        spec.para1_h = spec.rim_height_meters * h_range(seed, id, 25, 0.15, 0.23);
    }
    if spec.para_count >= 2 {
        let a2 = h_range(seed, id, 22, 0.0, PI * 2.0) + h_range(seed, id, 26, 1.7, 4.4);
        let d2 = spec.base_radius * h_range(seed, id, 27, 0.46, 0.68);
        spec.para2_x = f64::cos(a2) * d2;
        spec.para2_y = f64::sin(a2) * d2;
        spec.para2_r = spec.base_radius * h_range(seed, id, 28, 0.14, 0.2);
        spec.para2_h = spec.rim_height_meters * h_range(seed, id, 29, 0.12, 0.19);
    }
}

/// A wide collapse basin inside a low rim, usually with a resurgent dome; far wider at hotspots and rifts.
fn shape_caldera(spec: &mut VolcanoReliefSpec, v: &Volcano, seed: u32, km_to_canon: f64) {
    let id = spec.id;
    let is_supervolcano_setting =
        v.tectonic_setting == VolcanoTectonicSetting::Hotspot || v.tectonic_setting == VolcanoTectonicSetting::Rift;
    let cal_radius_km = if is_supervolcano_setting {
        h_range(seed, id, 11, 8.0, 16.0)
    } else {
        h_range(seed, id, 11, 2.5, 5.5)
    };
    spec.inner_radius = cal_radius_km * km_to_canon;
    spec.base_radius = cal_radius_km * h_range(seed, id, 10, 2.25, 2.85) * km_to_canon;
    spec.rim_height_meters = if is_supervolcano_setting {
        h_range(seed, id, 12, 580.0, 940.0)
    } else {
        h_range(seed, id, 12, 620.0, 1000.0)
    };
    spec.depression_depth_meters = spec.rim_height_meters * h_range(seed, id, 13, 0.72, 0.84);
    spec.aspect = h_range(seed, id, 14, 0.76, 0.96);
    spec.outer_radius = spec.base_radius * 1.22;
    spec.barranco_count = h_range(seed, id, 15, 6.0, 11.0).floor();
    spec.barranco_amp = h_range(seed, id, 16, 0.045, 0.075);
    spec.dome_enabled = hash_volcano_01(seed, id, 17) < 0.85;
    if spec.dome_enabled {
        let is_off_center = hash_volcano_01(seed, id, 18) < 0.55;
        let d_ang = h_range(seed, id, 19, 0.0, PI * 2.0);
        let d_dist = if is_off_center { spec.inner_radius * h_range(seed, id, 20, 0.18, 0.3) } else { 0.0 };
        spec.dome_off_x = f64::cos(d_ang) * d_dist;
        spec.dome_off_y = f64::sin(d_ang) * d_dist * spec.aspect;
        spec.dome_radius = spec.inner_radius
            * h_range(seed, id, 21, if is_off_center { 0.26 } else { 0.36 }, if is_off_center { 0.36 } else { 0.48 });
        spec.dome_height_meters = spec.depression_depth_meters * h_range(seed, id, 22, 0.36, 0.56);
    }
}

/// A very broad low dome with a summit pit, two or three rift arms and two pit craters along them.
fn shape_shield(spec: &mut VolcanoReliefSpec, seed: u32, km_to_canon: f64) {
    let id = spec.id;
    spec.base_radius = h_range(seed, id, 10, 17.0, 38.0) * km_to_canon;
    spec.inner_radius = f64::min(spec.base_radius * 0.18, h_range(seed, id, 11, 1.3, 2.9) * km_to_canon);
    spec.rim_height_meters = h_range(seed, id, 12, 620.0, 1040.0);
    spec.depression_depth_meters = spec.rim_height_meters * h_range(seed, id, 13, 0.32, 0.46);
    spec.aspect = h_range(seed, id, 14, 0.58, 0.76);
    spec.outer_radius = spec.base_radius * 1.08;
    let p_ang = h_range(seed, id, 15, 0.0, PI * 2.0);
    spec.dome_off_x = f64::cos(p_ang) * spec.inner_radius * 0.22;
    spec.dome_off_y = f64::sin(p_ang) * spec.inner_radius * 0.22 * spec.aspect;
    spec.dome_radius = spec.inner_radius * h_range(seed, id, 16, 0.25, 0.34);
    spec.dome_height_meters = h_range(seed, id, 17, 100.0, 190.0);
    spec.arm_count = if hash_volcano_01(seed, id, 18) < 0.55 { 2 } else { 3 };
    if spec.arm_count == 2 {
        spec.arm_angle1 = h_range(seed, id, 19, 2.4, 3.0);
    } else {
        spec.arm_angle1 = h_range(seed, id, 19, 1.95, 2.3);
        spec.arm_angle2 = h_range(seed, id, 20, 4.05, 4.4);
    }
    spec.para_count = 2;
    let d1 = spec.base_radius * h_range(seed, id, 21, 0.36, 0.58);
    spec.para1_x = d1;
    spec.para1_y = 0.0;
    spec.para1_r = f64::min(spec.base_radius * 0.08, 1.4 * km_to_canon);
    spec.para1_h = h_range(seed, id, 22, 120.0, 210.0);
    let d2 = spec.base_radius * h_range(seed, id, 23, 0.38, 0.62);
    spec.para2_x = f64::cos(spec.arm_angle1) * d2;
    spec.para2_y = f64::sin(spec.arm_angle1) * d2;
    spec.para2_r = f64::min(spec.base_radius * 0.075, 1.3 * km_to_canon);
    spec.para2_h = h_range(seed, id, 24, 110.0, 190.0);
}

/// A long curved trench between lava aprons, with a row of vents along it.
fn shape_rift_fissure(spec: &mut VolcanoReliefSpec, seed: u32, km_to_canon: f64) {
    let id = spec.id;
    let half_len_km = h_range(seed, id, 10, 11.0, 23.0);
    let half_apron_km = h_range(seed, id, 11, 3.5, 7.0);
    spec.base_radius = half_len_km * km_to_canon;
    spec.aspect = half_apron_km / half_len_km;
    spec.inner_radius = h_range(seed, id, 12, 0.45, 1.1) * km_to_canon;
    spec.rim_height_meters = h_range(seed, id, 13, 380.0, 650.0);
    spec.depression_depth_meters = spec.rim_height_meters * h_range(seed, id, 14, 0.44, 0.58);
    spec.curve_amp = h_range(seed, id, 15, -1.6, 1.6) * km_to_canon;
    spec.vent_count = h_range(seed, id, 16, 3.0, 6.0).floor() as u32;
    spec.outer_radius = crate::math::len2(spec.base_radius, spec.base_radius * spec.aspect + spec.curve_amp.abs()) * 1.04;
}

#[allow(clippy::too_many_arguments)]
pub fn build_volcano_relief_spec(
    v: &Volcano,
    cx: f64,
    cy: f64,
    seed: u32,
    aspect_ratio: f64,
    template_height_km: f64,
    rot: u8,
    nx_min: f64,
    ny_south: f64,
    span_nx: f64,
    span_ny: f64,
) -> VolcanoReliefSpec {
    let km_to_canon = 1.0 / f64::max(200.0, template_height_km);
    let mut spec = unshaped_relief_spec(v, cx, cy, seed);
    match v.kind {
        VolcanoKind::Stratovolcano => shape_stratovolcano(&mut spec, seed, km_to_canon),
        VolcanoKind::Caldera => shape_caldera(&mut spec, v, seed, km_to_canon),
        VolcanoKind::Shield => shape_shield(&mut spec, seed, km_to_canon),
        VolcanoKind::RiftFissure => shape_rift_fissure(&mut spec, seed, km_to_canon),
    }
    let outer_radius = spec.outer_radius;

    let (min_lon, max_lon, min_lat, max_lat) = canonical_box_to_lon_lat_bounds(
        cx - outer_radius,
        cx + outer_radius,
        cy - outer_radius,
        cy + outer_radius,
        aspect_ratio,
        rot,
        nx_min,
        ny_south,
        span_nx,
        span_ny,
    );
    spec.min_lon = min_lon;
    spec.max_lon = max_lon;
    spec.min_lat = min_lat;
    spec.max_lat = max_lat;
    spec
}
