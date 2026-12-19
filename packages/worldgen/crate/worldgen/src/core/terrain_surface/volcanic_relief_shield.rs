//! The relief profile of a shield volcano: a broad dome with a summit pit, rift arms and pit craters.

use super::volcanic_relief_profiles::{clamp01, smoothstep, VolcanoReliefSpec};

/// The dome outside the summit pit, and inside it the pit's stepped walls and floor (never below 60 m).
fn shield_body_height(s: &VolcanoReliefSpec, rx: f64, ry: f64, raw_r: f64) -> f64 {
    let r_base = s.base_radius;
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
    h
}

/// The low ridge of one rift arm running out from the summit pit at `arm_ang`.
fn rift_arm_height(s: &VolcanoReliefSpec, rx: f64, ry: f64, arm_ang: f64) -> f64 {
    let r_base = s.base_radius;
    let r_pit = s.inner_radius;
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
}

pub(super) fn eval_shield(s: &VolcanoReliefSpec, rx: f64, ry: f64) -> f64 {
    let raw_r = crate::math::len2(rx, ry);
    let r_base = s.base_radius;
    if raw_r >= r_base * 1.06 {
        return 0.0;
    }

    let mut h = shield_body_height(s, rx, ry, raw_r);

    h += rift_arm_height(s, rx, ry, 0.0);
    h += rift_arm_height(s, rx, ry, s.arm_angle1);
    if s.arm_count >= 3 {
        h += rift_arm_height(s, rx, ry, s.arm_angle2);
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
