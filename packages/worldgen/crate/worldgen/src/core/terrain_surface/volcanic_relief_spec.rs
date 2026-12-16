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

pub fn rotate_volcano_uv_cw(u: f64, v: f64, rot: u8) -> (f64, f64) {
    match rot {
        0 => (u, v),
        1 => (v, 1.0 - u),
        2 => (1.0 - u, 1.0 - v),
        _ => (1.0 - v, u),
    }
}

pub fn unrotate_volcano_uv_cw(su: f64, sv: f64, rot: u8) -> (f64, f64) {
    match rot {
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
    let id = v.id;
    let active = v.activity == VolcanoActivity::Active;
    let km_to_canon = 1.0 / f64::max(200.0, template_height_km);
    let angle = h_range(seed, id, 1, 0.0, PI * 2.0);
    let cos_rot = f64::cos(angle);
    let sin_rot = f64::sin(angle);
    let wobble_phase2 = h_range(seed, id, 2, 0.0, PI * 2.0);
    let wobble_phase3 = h_range(seed, id, 3, 0.0, PI * 2.0);
    let wobble_phase5 = h_range(seed, id, 4, 0.0, PI * 2.0);

    let base_radius: f64;
    let inner_radius: f64;
    let rim_height_meters: f64;
    let depression_depth_meters: f64;
    let aspect: f64;
    let outer_radius: f64;
    let mut barranco_count = 9.0;
    let barranco_phase = h_range(seed, id, 5, 0.0, PI * 2.0);
    let mut barranco_amp = 0.07;
    let mut has_breach = false;
    let breach_angle = h_range(seed, id, 6, -PI, PI);
    let mut breach_depth_frac = 0.42;
    let mut dome_enabled = false;
    let mut dome_off_x = 0.0;
    let mut dome_off_y = 0.0;
    let mut dome_radius = 0.0;
    let mut dome_height_meters = 0.0;
    let mut para_count = 0u8;
    let mut para1_x = 0.0;
    let mut para1_y = 0.0;
    let mut para1_r = 0.0;
    let mut para1_h = 0.0;
    let mut para2_x = 0.0;
    let mut para2_y = 0.0;
    let mut para2_r = 0.0;
    let mut para2_h = 0.0;
    let mut arm_count = 0u8;
    let mut arm_angle1 = 0.0;
    let mut arm_angle2 = 0.0;
    let mut curve_amp = 0.0;
    let mut vent_count = 0u32;

    match v.kind {
        VolcanoKind::Stratovolcano => {
            base_radius = h_range(seed, id, 10, 7.0, 16.0) * km_to_canon;
            inner_radius = f64::min(base_radius * 0.19, h_range(seed, id, 11, 0.6, 1.5) * km_to_canon);
            rim_height_meters = h_range(seed, id, 12, 800.0, 1320.0);
            depression_depth_meters = rim_height_meters * h_range(seed, id, 13, 0.28, 0.4);
            aspect = h_range(seed, id, 14, 0.86, 1.0);
            outer_radius = base_radius * 1.18;
            barranco_count = h_range(seed, id, 15, 7.0, 13.0).floor();
            barranco_amp = h_range(seed, id, 16, 0.065, 0.105);
            has_breach = hash_volcano_01(seed, id, 17) < 0.5;
            breach_depth_frac = h_range(seed, id, 18, 0.36, 0.54);
            dome_enabled = active || hash_volcano_01(seed, id, 19) < 0.35;
            dome_height_meters = depression_depth_meters * h_range(seed, id, 20, 0.18, 0.32);

            let p_roll = hash_volcano_01(seed, id, 21);
            para_count = if p_roll < 0.3 { 0 } else if p_roll < 0.72 { 1 } else { 2 };
            if para_count >= 1 {
                let a1 = h_range(seed, id, 22, 0.0, PI * 2.0);
                let d1 = base_radius * h_range(seed, id, 23, 0.45, 0.66);
                para1_x = f64::cos(a1) * d1;
                para1_y = f64::sin(a1) * d1;
                para1_r = base_radius * h_range(seed, id, 24, 0.16, 0.23);
                para1_h = rim_height_meters * h_range(seed, id, 25, 0.15, 0.23);
            }
            if para_count >= 2 {
                let a2 = h_range(seed, id, 22, 0.0, PI * 2.0) + h_range(seed, id, 26, 1.7, 4.4);
                let d2 = base_radius * h_range(seed, id, 27, 0.46, 0.68);
                para2_x = f64::cos(a2) * d2;
                para2_y = f64::sin(a2) * d2;
                para2_r = base_radius * h_range(seed, id, 28, 0.14, 0.2);
                para2_h = rim_height_meters * h_range(seed, id, 29, 0.12, 0.19);
            }
        }
        VolcanoKind::Caldera => {
            let is_supervolcano_setting =
                v.tectonic_setting == VolcanoTectonicSetting::Hotspot || v.tectonic_setting == VolcanoTectonicSetting::Rift;
            let cal_radius_km = if is_supervolcano_setting {
                h_range(seed, id, 11, 8.0, 16.0)
            } else {
                h_range(seed, id, 11, 2.5, 5.5)
            };
            inner_radius = cal_radius_km * km_to_canon;
            base_radius = cal_radius_km * h_range(seed, id, 10, 2.25, 2.85) * km_to_canon;
            rim_height_meters = if is_supervolcano_setting {
                h_range(seed, id, 12, 580.0, 940.0)
            } else {
                h_range(seed, id, 12, 620.0, 1000.0)
            };
            depression_depth_meters = rim_height_meters * h_range(seed, id, 13, 0.72, 0.84);
            aspect = h_range(seed, id, 14, 0.76, 0.96);
            outer_radius = base_radius * 1.22;
            barranco_count = h_range(seed, id, 15, 6.0, 11.0).floor();
            barranco_amp = h_range(seed, id, 16, 0.045, 0.075);
            dome_enabled = hash_volcano_01(seed, id, 17) < 0.85;
            if dome_enabled {
                let is_off_center = hash_volcano_01(seed, id, 18) < 0.55;
                let d_ang = h_range(seed, id, 19, 0.0, PI * 2.0);
                let d_dist = if is_off_center { inner_radius * h_range(seed, id, 20, 0.18, 0.3) } else { 0.0 };
                dome_off_x = f64::cos(d_ang) * d_dist;
                dome_off_y = f64::sin(d_ang) * d_dist * aspect;
                dome_radius = inner_radius
                    * h_range(seed, id, 21, if is_off_center { 0.26 } else { 0.36 }, if is_off_center { 0.36 } else { 0.48 });
                dome_height_meters = depression_depth_meters * h_range(seed, id, 22, 0.36, 0.56);
            }
        }
        VolcanoKind::Shield => {
            base_radius = h_range(seed, id, 10, 17.0, 38.0) * km_to_canon;
            inner_radius = f64::min(base_radius * 0.18, h_range(seed, id, 11, 1.3, 2.9) * km_to_canon);
            rim_height_meters = h_range(seed, id, 12, 620.0, 1040.0);
            depression_depth_meters = rim_height_meters * h_range(seed, id, 13, 0.32, 0.46);
            aspect = h_range(seed, id, 14, 0.58, 0.76);
            outer_radius = base_radius * 1.08;
            let p_ang = h_range(seed, id, 15, 0.0, PI * 2.0);
            dome_off_x = f64::cos(p_ang) * inner_radius * 0.22;
            dome_off_y = f64::sin(p_ang) * inner_radius * 0.22 * aspect;
            dome_radius = inner_radius * h_range(seed, id, 16, 0.25, 0.34);
            dome_height_meters = h_range(seed, id, 17, 100.0, 190.0);
            arm_count = if hash_volcano_01(seed, id, 18) < 0.55 { 2 } else { 3 };
            if arm_count == 2 {
                arm_angle1 = h_range(seed, id, 19, 2.4, 3.0);
            } else {
                arm_angle1 = h_range(seed, id, 19, 1.95, 2.3);
                arm_angle2 = h_range(seed, id, 20, 4.05, 4.4);
            }
            para_count = 2;
            let d1 = base_radius * h_range(seed, id, 21, 0.36, 0.58);
            para1_x = d1;
            para1_y = 0.0;
            para1_r = f64::min(base_radius * 0.08, 1.4 * km_to_canon);
            para1_h = h_range(seed, id, 22, 120.0, 210.0);
            let d2 = base_radius * h_range(seed, id, 23, 0.38, 0.62);
            para2_x = f64::cos(arm_angle1) * d2;
            para2_y = f64::sin(arm_angle1) * d2;
            para2_r = f64::min(base_radius * 0.075, 1.3 * km_to_canon);
            para2_h = h_range(seed, id, 24, 110.0, 190.0);
        }
        VolcanoKind::RiftFissure => {
            let half_len_km = h_range(seed, id, 10, 11.0, 23.0);
            let half_apron_km = h_range(seed, id, 11, 3.5, 7.0);
            base_radius = half_len_km * km_to_canon;
            aspect = half_apron_km / half_len_km;
            inner_radius = h_range(seed, id, 12, 0.45, 1.1) * km_to_canon;
            rim_height_meters = h_range(seed, id, 13, 380.0, 650.0);
            depression_depth_meters = rim_height_meters * h_range(seed, id, 14, 0.44, 0.58);
            curve_amp = h_range(seed, id, 15, -1.6, 1.6) * km_to_canon;
            vent_count = h_range(seed, id, 16, 3.0, 6.0).floor() as u32;
            outer_radius = crate::math::len2(base_radius, base_radius * aspect + curve_amp.abs()) * 1.04;
        }
    }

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

    VolcanoReliefSpec {
        id,
        kind: v.kind,
        active,
        cx,
        cy,
        outer_radius,
        min_lon,
        max_lon,
        min_lat,
        max_lat,
        base_radius,
        inner_radius,
        rim_height_meters,
        depression_depth_meters,
        aspect,
        cos_rot,
        sin_rot,
        wobble_phase2,
        wobble_phase3,
        wobble_phase5,
        barranco_count,
        barranco_phase,
        barranco_amp,
        has_breach,
        breach_angle,
        breach_depth_frac,
        dome_enabled,
        dome_off_x,
        dome_off_y,
        dome_radius,
        dome_height_meters,
        para_count,
        para1_x,
        para1_y,
        para1_r,
        para1_h,
        para2_x,
        para2_y,
        para2_r,
        para2_h,
        arm_count,
        arm_angle1,
        arm_angle2,
        curve_amp,
        vent_count,
    }
}
