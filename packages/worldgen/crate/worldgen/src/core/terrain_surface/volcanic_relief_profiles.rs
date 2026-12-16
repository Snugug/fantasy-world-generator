//! Relief profiles of each volcano kind: stratovolcano, caldera, shield and rift fissure.

use crate::core::VolcanoKind;
use std::f64::consts::PI;

#[derive(Clone, Debug)]
pub struct VolcanoReliefSpec {
    pub id: u32,
    pub kind: VolcanoKind,
    pub active: bool,
    pub cx: f64,
    pub cy: f64,
    pub outer_radius: f64,
    pub min_lon: f64,
    pub max_lon: f64,
    pub min_lat: f64,
    pub max_lat: f64,
    pub base_radius: f64,
    pub inner_radius: f64,
    pub rim_height_meters: f64,
    pub depression_depth_meters: f64,
    pub aspect: f64,
    pub cos_rot: f64,
    pub sin_rot: f64,
    pub wobble_phase2: f64,
    pub wobble_phase3: f64,
    pub wobble_phase5: f64,
    pub barranco_count: f64,
    pub barranco_phase: f64,
    pub barranco_amp: f64,
    pub has_breach: bool,
    pub breach_angle: f64,
    pub breach_depth_frac: f64,
    pub dome_enabled: bool,
    pub dome_off_x: f64,
    pub dome_off_y: f64,
    pub dome_radius: f64,
    pub dome_height_meters: f64,
    pub para_count: u8,
    pub para1_x: f64,
    pub para1_y: f64,
    pub para1_r: f64,
    pub para1_h: f64,
    pub para2_x: f64,
    pub para2_y: f64,
    pub para2_r: f64,
    pub para2_h: f64,
    pub arm_count: u8,
    pub arm_angle1: f64,
    pub arm_angle2: f64,
    pub curve_amp: f64,
    pub vent_count: u32,
}

#[inline]
fn clamp01(t: f64) -> f64 {
    if t <= 0.0 {
        0.0
    } else if t >= 1.0 {
        1.0
    } else {
        t
    }
}

#[inline]
fn smoothstep(edge0: f64, edge1: f64, x: f64) -> f64 {
    let t = clamp01((x - edge0) / (edge1 - edge0));
    t * t * (3.0 - 2.0 * t)
}

#[inline]
fn wrap_angle_diff(a: f64, b: f64) -> f64 {
    let mut d = a - b;
    let two_pi = PI * 2.0;
    while d > PI {
        d -= two_pi;
    }
    while d < -PI {
        d += two_pi;
    }
    d
}

fn cinder_cone_with_crater(dx: f64, dy: f64, radius: f64, height: f64) -> f64 {
    let r = crate::math::len2(dx, dy);
    if r >= radius {
        return 0.0;
    }
    let crater_r = radius * 0.24;
    if r > crater_r {
        let u = (r - crater_r) / (radius - crater_r);
        return height * f64::powf(1.0 - u, 1.65);
    }
    let t = r / crater_r;
    let bowl = smoothstep(0.25, 0.96, t);
    height * (1.0 - 0.38 * (1.0 - bowl))
}

fn eval_stratovolcano(s: &VolcanoReliefSpec, rx: f64, ry: f64) -> f64 {
    let ex = rx;
    let ey = ry / s.aspect;
    let raw_r = crate::math::len2(ex, ey);
    let theta = if raw_r > 1e-12 { f64::atan2(ey, ex) } else { 0.0 };
    let wobble =
        1.0 + 0.075 * f64::cos(2.0 * theta + s.wobble_phase2) + 0.045 * f64::cos(3.0 * theta + s.wobble_phase3);
    let r_eff = raw_r / wobble;
    let r_crater = s.inner_radius;
    let r_base = s.base_radius;

    let mut h = 0.0;
    if r_eff < r_base {
        let rim_mod =
            1.0 + 0.06 * f64::cos(2.0 * theta + s.wobble_phase3) + 0.04 * f64::cos(3.0 * theta + s.wobble_phase5);
        let rim_h = s.rim_height_meters * rim_mod;
        if r_eff > r_crater {
            let u = (r_eff - r_crater) / (r_base - r_crater);
            let cone = rim_h * f64::powf(1.0 - u, 1.62);
            let gully_env = f64::sin(PI * u) * (1.0 - u);
            let gully = s.barranco_amp
                * rim_h
                * gully_env
                * (0.68 * f64::sin(s.barranco_count * theta + s.barranco_phase + 0.55 * u)
                    + 0.32 * f64::cos((s.barranco_count * 2.0 - 1.0) * theta - s.barranco_phase * 0.7 + 0.9 * u));
            h = f64::max(0.0, cone + gully);
            if s.has_breach && u < 0.52 {
                let d_ang = wrap_angle_diff(theta, s.breach_angle);
                let chute = f64::exp(-(d_ang * d_ang) / (0.42 * 0.42)) * f64::powf(1.0 - u / 0.52, 1.5);
                h = f64::max(0.0, h - s.depression_depth_meters * s.breach_depth_frac * chute);
            }
        } else {
            let t = r_eff / r_crater;
            let bowl = smoothstep(0.28, 0.96, t);
            let floor_h = f64::max(40.0, s.rim_height_meters - s.depression_depth_meters);
            h = floor_h + (rim_h - floor_h) * bowl;
            if s.has_breach {
                let d_ang = wrap_angle_diff(theta, s.breach_angle);
                let notch = f64::exp(-(d_ang * d_ang) / (0.42 * 0.42)) * smoothstep(0.35, 0.95, t);
                h -= s.depression_depth_meters * s.breach_depth_frac * notch;
            }
            if s.dome_enabled && t < 0.44 {
                let du = t / 0.44;
                h += s.dome_height_meters * f64::powf(1.0 - du * du, 1.5);
            }
            if h < 40.0 {
                h = 40.0;
            }
        }
    }

    if s.para_count >= 1 {
        h += cinder_cone_with_crater(rx - s.para1_x, ry - s.para1_y, s.para1_r, s.para1_h);
    }
    if s.para_count >= 2 {
        h += cinder_cone_with_crater(rx - s.para2_x, ry - s.para2_y, s.para2_r, s.para2_h);
    }
    h
}

fn eval_caldera(s: &VolcanoReliefSpec, rx: f64, ry: f64) -> f64 {
    let ex = rx;
    let ey = ry / s.aspect;
    let raw_r = crate::math::len2(ex, ey);
    let theta = if raw_r > 1e-12 { f64::atan2(ey, ex) } else { 0.0 };
    let scallop = 1.0
        + 0.065 * f64::cos(2.0 * theta + s.wobble_phase2)
        + 0.055 * f64::cos(3.0 * theta + s.wobble_phase3)
        + 0.032 * f64::cos(5.0 * theta + s.wobble_phase5);
    let r_eff = raw_r / scallop;
    let r_cal = s.inner_radius;
    let r_base = s.base_radius;
    if r_eff >= r_base {
        return 0.0;
    }

    let rim_mod =
        1.0 + 0.11 * f64::cos(2.0 * theta + s.wobble_phase3) + 0.07 * f64::cos(3.0 * theta + s.wobble_phase5);
    let rim_h = s.rim_height_meters * rim_mod;
    let floor_h = f64::max(90.0, s.rim_height_meters - s.depression_depth_meters);

    if r_eff > r_cal {
        let u = (r_eff - r_cal) / (r_base - r_cal);
        let apron = rim_h * f64::powf(1.0 - u, 1.42);
        let gully_env = f64::sin(PI * u) * (1.0 - u);
        let gully = s.barranco_amp * rim_h * gully_env * f64::sin(s.barranco_count * theta + s.barranco_phase + 0.4 * u);
        f64::max(0.0, apron + gully)
    } else {
        let t = r_eff / r_cal;
        let cliff = smoothstep(0.74, 0.98, t);
        let talus = 0.08 * smoothstep(0.62, 0.76, t) * (1.0 - smoothstep(0.76, 0.92, t));
        let wall_blend = clamp01(cliff + talus);
        let mut h = floor_h + (rim_h - floor_h) * wall_blend;

        if s.dome_enabled {
            let dome_h = cinder_cone_with_crater(rx - s.dome_off_x, ry - s.dome_off_y, s.dome_radius, s.dome_height_meters);
            h += dome_h * (1.0 - smoothstep(0.78, 0.94, t));
        }
        h
    }
}

fn eval_shield(s: &VolcanoReliefSpec, rx: f64, ry: f64) -> f64 {
    let raw_r = crate::math::len2(rx, ry);
    let r_base = s.base_radius;
    if raw_r >= r_base * 1.06 {
        return 0.0;
    }

    let ex = rx;
    let ey = ry / s.aspect;
    let pit_r = crate::math::len2(ex, ey);
    let r_pit = s.inner_radius;

    let mut h;
    if pit_r > r_pit {
        let u = clamp01((raw_r - r_pit * s.aspect) / f64::max(1e-9, r_base - r_pit * s.aspect));
        h = s.rim_height_meters * f64::powf(1.0 - u * u, 1.45);
    } else {
        let t = pit_r / r_pit;
        let outer_step = smoothstep(0.76, 0.98, t);
        let inner_step = smoothstep(0.42, 0.64, t);
        let wall_frac = 0.56 * outer_step + 0.44 * inner_step;
        h = s.rim_height_meters - s.depression_depth_meters * (1.0 - wall_frac);
        let pd = crate::math::len2(rx - s.dome_off_x, ry - s.dome_off_y);
        if pd < s.dome_radius {
            let pt = pd / s.dome_radius;
            h -= s.dome_height_meters * (1.0 - smoothstep(0.55, 0.98, pt));
        }
        if h < 60.0 {
            h = 60.0;
        }
    }

    let eval_rift_arm = |arm_ang: f64| -> f64 {
        let ca = f64::cos(arm_ang);
        let sa = f64::sin(arm_ang);
        let along = rx * ca + ry * sa;
        let across = (-rx * sa + ry * ca).abs();
        let start_a = r_pit * 1.15;
        let end_a = r_base * 0.88;
        if along <= start_a || along >= end_a {
            return 0.0;
        }
        let w_arm = r_base * 0.14;
        if across >= w_arm * 2.6 {
            return 0.0;
        }
        let u_a = (along - start_a) / (end_a - start_a);
        let env = smoothstep(0.0, 0.16, u_a) * f64::powf(1.0 - u_a, 1.35);
        s.rim_height_meters * 0.14 * env * f64::exp(-(across * across) / (w_arm * w_arm))
    };

    h += eval_rift_arm(0.0);
    h += eval_rift_arm(s.arm_angle1);
    if s.arm_count >= 3 {
        h += eval_rift_arm(s.arm_angle2);
    }

    if s.para_count >= 1 {
        let d1 = crate::math::len2(rx - s.para1_x, ry - s.para1_y);
        if d1 < s.para1_r {
            let t = d1 / s.para1_r;
            let rim = f64::exp(-f64::powf((t - 0.82) / 0.18, 2.0)) * s.para1_h * 0.35;
            let pit = s.para1_h * (1.0 - smoothstep(0.45, 0.85, t));
            h = f64::max(40.0, h + rim - pit);
        }
    }
    if s.para_count >= 2 {
        let d2 = crate::math::len2(rx - s.para2_x, ry - s.para2_y);
        if d2 < s.para2_r {
            let t = d2 / s.para2_r;
            let rim = f64::exp(-f64::powf((t - 0.82) / 0.18, 2.0)) * s.para2_h * 0.35;
            let pit = s.para2_h * (1.0 - smoothstep(0.45, 0.85, t));
            h = f64::max(40.0, h + rim - pit);
        }
    }
    h
}

fn eval_rift_fissure(s: &VolcanoReliefSpec, rx: f64, ry: f64) -> f64 {
    let half_len = s.base_radius;
    let abs_along = rx.abs();
    if abs_along >= half_len {
        return 0.0;
    }

    let u_l = abs_along / half_len;
    let env_l = f64::powf(1.0 - u_l * u_l, 1.45);
    let center_y = s.curve_amp * f64::sin((PI * rx) / half_len);
    let dy = ry - center_y;
    let abs_across = dy.abs();
    let half_apron = half_len * s.aspect;
    if abs_across >= half_apron {
        return 0.0;
    }

    let half_trench = s.inner_radius;
    let profile = if abs_across > half_trench {
        let u_w = (abs_across - half_trench) / (half_apron - half_trench);
        let apron = s.rim_height_meters * f64::powf(1.0 - u_w, 1.48);
        let rampart = s.rim_height_meters * 0.14 * f64::exp(-f64::powf(u_w / 0.14, 2.0));
        apron + rampart
    } else {
        let t = abs_across / half_trench;
        let scarp = smoothstep(0.42, 0.96, t);
        s.rim_height_meters * 1.14 - s.depression_depth_meters * (1.0 - scarp)
    };

    let mut h = f64::max(0.0, profile * env_l);

    let count = s.vent_count;
    let vent_r = half_trench * 1.08;
    for i in 0..count {
        let frac = if count > 1 {
            -0.58 + (1.16 * i as f64) / (count - 1) as f64
        } else {
            0.0
        };
        let vx = frac * half_len;
        let vy = s.curve_amp * f64::sin(PI * frac);
        let vd = crate::math::len2(rx - vx, ry - vy);
        if vd < vent_r {
            let vt = vd / vent_r;
            let cone_rim = f64::exp(-f64::powf((vt - 0.68) / 0.24, 2.0)) * s.rim_height_meters * 0.24;
            let vent_pit = s.depression_depth_meters * 0.42 * (1.0 - smoothstep(0.32, 0.68, vt));
            h = f64::max(30.0, h + (cone_rim - vent_pit) * env_l);
        }
    }
    h
}

/// Evaluates a single volcano's elevation contribution (meters, >= 0) at canonical (cx, cy).
pub fn sample_volcano_spec_canonical(spec: &VolcanoReliefSpec, cx: f64, cy: f64) -> f64 {
    let dx = cx - spec.cx;
    let dy = cy - spec.cy;
    if dx * dx + dy * dy >= spec.outer_radius * spec.outer_radius {
        return 0.0;
    }
    let rx = dx * spec.cos_rot + dy * spec.sin_rot;
    let ry = -dx * spec.sin_rot + dy * spec.cos_rot;
    match spec.kind {
        VolcanoKind::Stratovolcano => eval_stratovolcano(spec, rx, ry),
        VolcanoKind::Caldera => eval_caldera(spec, rx, ry),
        VolcanoKind::Shield => eval_shield(spec, rx, ry),
        VolcanoKind::RiftFissure => eval_rift_fissure(spec, rx, ry),
    }
}
