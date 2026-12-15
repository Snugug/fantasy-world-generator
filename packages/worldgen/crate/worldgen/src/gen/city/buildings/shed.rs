//! Port of packages/generator/src/city/buildings/shed.ts.

use super::build_footprint_geometry::find_ward_id_at;
use super::generate_city_buildings_args::GenerateCityBuildingsArgs;
use super::try_place_building::{CityBuildingsTryPlaceBuilding, StreetSeg};
use crate::core::{encode_meter_ring, CityBuildingFootprint, CityBuildingKind, CityStreetTier, SettlementScaleBand};
use crate::gen::city::geom_helpers::{ensure_closed_unique_ring, ensure_winding, polygon_centroid};
use crate::gen::city::style_profiles::BuildingArchetype;
use fmg_js::math;
use std::f64::consts::PI;

/// Part of `generateCityBuildings`: `perSegCapPass1`, `goldenAngle`, `avgFootprint`, `maxAttempts`, `envelopeR`, `coreSpan` and what goes with them.
pub fn city_buildings_shed(args: &mut GenerateCityBuildingsArgs, part: &mut CityBuildingsTryPlaceBuilding) {
    let ctx = args.ctx;
    let profile = args.profile;
    let streets = args.streets;
    let rng = &mut *args.rng;
    let occupancy = &mut *args.occupancy;
    let band_size_mult = part.band_size_mult;
    let base_radius_m = part.base_radius_m;
    let contour_angle_rad = part.contour_angle_rad;
    let cx = part.cx;
    let cy = part.cy;
    let frontage_gap = part.frontage_gap;
    let frontage_step_mult = part.frontage_step_mult;
    let frontage_target = part.frontage_target;
    let ideal_target = part.ideal_target;
    let is_radial_pattern = part.is_radial_pattern;
    let max_clamped_d = part.max_clamped_d;
    let max_clamped_w = part.max_clamped_w;
    let max_core_frontage_r = part.max_core_frontage_r;
    let max_target = part.max_target;
    let min_target = part.min_target;
    let primary_axis_rad = part.primary_axis_rad;
    let scale_band = part.scale_band;
    let setback = part.setback;
    for line in &streets.raw_lines {
        if line.tier == CityStreetTier::Subterranean
            || line.tier == CityStreetTier::Bridge
            || line.tier == CityStreetTier::RailSpur
            || line.rail_crossing.is_some()
        {
            continue;
        }
        let half_line_w = line.width_m * 0.5;
        for pi in 0..line.pts.len().saturating_sub(1) {
            let a = line.pts[pi];
            let b = line.pts[pi + 1];
            let dx = b[0] - a[0];
            let dy = b[1] - a[1];
            let seg_len = math::hypot2(dx, dy);
            if seg_len < 16.0 {
                continue;
            }
            let mx = (a[0] + b[0]) * 0.5;
            let my = (a[1] + b[1]) * 0.5;
            part.street_segs.push(StreetSeg {
                ax: a[0],
                ay: a[1],
                ux: dx / seg_len,
                uy: dy / seg_len,
                seg_len,
                seg_ang: math::atan2(dy, dx),
                half_line_w,
                mid_dist: math::hypot2(mx - cx, my - cy),
            });
        }
    }
    fmg_js::sort::sort_by(&mut part.street_segs, |s1, s2| s1.mid_dist - s2.mid_dist);
    // Two balanced passes so no single long highway eats the entire frontage budget
    let per_seg_cap_pass1 = match scale_band {
        SettlementScaleBand::Village => 4.0,
        SettlementScaleBand::Town => 6.0,
        _ => 10.0,
    };
    let blen = |p: &CityBuildingsTryPlaceBuilding| p.buildings.len() as f64;
    let mut fp = 0;
    while fp < 2 && blen(part) < frontage_target {
        let cap = if fp == 0 { per_seg_cap_pass1 } else { 40.0 };
        let rad_limit = if fp == 0 { max_core_frontage_r } else { base_radius_m * 0.90 };
        let mut si = 0;
        while si < part.street_segs.len() && blen(part) < frontage_target {
            let seg_ax = part.street_segs[si].ax;
            let seg_ay = part.street_segs[si].ay;
            let seg_ux = part.street_segs[si].ux;
            let seg_uy = part.street_segs[si].uy;
            let seg_len = part.street_segs[si].seg_len;
            let seg_ang = part.street_segs[si].seg_ang;
            let seg_half_line_w = part.street_segs[si].half_line_w;
            if part.street_segs[si].mid_dist > rad_limit {
                break;
            }
            let nx = -seg_uy;
            let ny = seg_ux;
            let mut dist = if fp == 0 { 10.0 } else { 18.0 };
            let mut placed_here = 0.0;
            let mut side_toggle = si;
            let stride_mult = if fp == 0 && seg_len > 180.0 { fmg_js::max(1.0, seg_len / (cap * 26.0)) } else { 1.0 };
            while dist < seg_len - 8.0 && blen(part) < frontage_target && placed_here < cap {
                let base_x = seg_ax + seg_ux * dist;
                let base_y = seg_ay + seg_uy * dist;
                let dist_c = math::hypot2(base_x - cx, base_y - cy);
                if dist_c > rad_limit {
                    dist += 28.0 * stride_mult;
                    continue;
                }
                let core_size_boost = if dist_c < base_radius_m * 0.48 { 1.12 } else { 0.94 };
                let probe_ward_id = find_ward_id_at(base_x, base_y, &part.ward_entries);
                let probe_style = part.resolve_plot_style(probe_ward_id, base_x, base_y, part.bldg_id as f64);
                let ward_setback = if probe_style.profile.archetype == BuildingArchetype::CanopyDeck { 4.5 } else { setback };
                let w = fmg_js::min(
                    max_clamped_w,
                    rng.range(probe_style.profile.bldg_min_w, probe_style.profile.bldg_max_w) * band_size_mult * core_size_boost,
                );
                let d = fmg_js::min(
                    max_clamped_d,
                    rng.range(probe_style.profile.bldg_min_d, probe_style.profile.bldg_max_d) * band_size_mult * core_size_boost,
                );
                let side = if side_toggle % 2 == 0 { 1.0 } else { -1.0 };
                side_toggle += 1;
                for sgn in [side, -side] {
                    if blen(part) >= frontage_target || placed_here >= cap {
                        break;
                    }
                    let off = seg_half_line_w + d * 0.5 + ward_setback + rng.range(0.0, 2.2);
                    let px = base_x + nx * off * sgn;
                    let py = base_y + ny * off * sgn;
                    let final_ward_id = find_ward_id_at(px, py, &part.ward_entries).to_string();
                    let final_style = part.resolve_plot_style(&final_ward_id, px, py, part.bldg_id as f64);
                    let ang = seg_ang + rng.range(-0.14, 0.14) * final_style.profile.jitter;
                    if part.try_place_building(
                        rng,
                        occupancy,
                        px,
                        py,
                        w,
                        d,
                        ang,
                        frontage_gap,
                        0.55,
                        Some(final_style),
                        Some(final_ward_id),
                    ) {
                        placed_here += 1.0;
                    }
                }
                dist += (w * frontage_step_mult + rng.range(2.0, 6.0)) * stride_mult;
            }
            si += 1;
        }
        fp += 1;
    }
    // Phase B & C: Dense interior block infill focused in the urban core (0.08..0.72R) tapering naturally to the margins
    let golden_angle = 2.399963229728653;
    // ~137.508 deg
    let avg_footprint = (profile.bldg_min_w + profile.bldg_max_w + profile.bldg_min_d + profile.bldg_max_d) * 0.25 * band_size_mult;
    let max_attempts = fmg_js::min(1800.0, fmg_js::max((ideal_target - blen(part)) * 3.0, 280.0));
    let envelope_r = fmg_js::max(base_radius_m * 0.86, avg_footprint * 5.0);
    let core_span = fmg_js::min(envelope_r * 0.88, fmg_js::max(220.0, base_radius_m * 0.72));
    let mut pass = 0;
    while pass < 2 && blen(part) < ideal_target {
        if pass == 1 && blen(part) >= min_target {
            break;
        }
        let spacing_mult = if pass == 0 { 1.0 } else { 0.72 };
        let gap = (match scale_band {
            SettlementScaleBand::Village => 3.2,
            SettlementScaleBand::Town => 2.0,
            _ => 1.3,
        }) * spacing_mult;
        let pass_attempts = if pass == 0 { max_attempts } else { fmg_js::min(3600.0, max_target * 3.0) };

        let mut k: u32 = 0;
        while (k as f64) < pass_attempts && blen(part) < max_target {
            let kf = k as f64;
            if pass == 0 && blen(part) >= ideal_target {
                break;
            }
            if pass == 1 && blen(part) >= min_target + 25.0 {
                break;
            }

            let in_inner_core = pass == 0 && kf < pass_attempts * 0.78;
            let active_r = if in_inner_core { core_span } else { envelope_r };

            let px: f64;
            let py: f64;
            let angle_rad: f64;

            if is_radial_pattern || pass == 1 || k % 3 == 0 {
                let min_r = fmg_js::min(active_r * 0.18, fmg_js::max(24.0, base_radius_m * 0.08));
                let raw_t = (kf + 0.5) / pass_attempts;
                let frac = if in_inner_core { math::pow(raw_t, 0.66) } else { raw_t.sqrt() };
                let r = min_r + frac * (active_r - min_r);
                let theta = kf * golden_angle + rng.range(-0.18, 0.18) * profile.jitter;
                px = cx + math::cos(theta) * r;
                py = cy + math::sin(theta) * r;
                angle_rad = if profile.archetype == BuildingArchetype::FloraPod || profile.archetype == BuildingArchetype::ClockworkGear {
                    theta
                } else {
                    primary_axis_rad + rng.range(-0.35, 0.35) * profile.jitter
                };
            } else {
                let step = fmg_js::max(12.0, avg_footprint * (1.12 * spacing_mult));
                let grid_half = fmg_js::max(2.0, (active_r / step).floor());
                let gx = rng.int(-grid_half, grid_half);
                let gy = rng.int(-grid_half, grid_half);
                let base_ang = if profile.archetype == BuildingArchetype::TerracedRoomblock
                    || profile.archetype == BuildingArchetype::TurfSmial
                {
                    contour_angle_rad
                } else {
                    primary_axis_rad
                };
                let jx = rng.range(-step * 0.22, step * 0.22) * profile.jitter;
                let jy = rng.range(-step * 0.22, step * 0.22) * profile.jitter;
                let lx = gx * step + jx;
                let ly = gy * step + jy;
                let cos_a = math::cos(base_ang);
                let sin_a = math::sin(base_ang);
                px = cx + lx * cos_a - ly * sin_a;
                py = cy + lx * sin_a + ly * cos_a;
                angle_rad = base_ang + (if rng.next() < 0.5 { 0.0 } else { PI * 0.5 }) + rng.range(-0.2, 0.2) * profile.jitter;
            }

            let size_mult = (if pass == 0 {
                if in_inner_core {
                    1.04
                } else {
                    0.88
                }
            } else {
                0.78
            }) * band_size_mult;
            let cand_ward_id = find_ward_id_at(px, py, &part.ward_entries).to_string();
            let cand_style = part.resolve_plot_style(&cand_ward_id, px, py, part.bldg_id as f64);
            let w = fmg_js::min(max_clamped_w, rng.range(cand_style.profile.bldg_min_w, cand_style.profile.bldg_max_w) * size_mult);
            let d = fmg_js::min(max_clamped_d, rng.range(cand_style.profile.bldg_min_d, cand_style.profile.bldg_max_d) * size_mult);
            part.try_place_building(
                rng,
                occupancy,
                px,
                py,
                w,
                d,
                angle_rad,
                gap,
                if pass == 0 { 0.62 } else { 0.42 },
                Some(cand_style),
                Some(cand_ward_id),
            );
            k += 1;
        }
        pass += 1;
    }
    // The goods shed straddles its siding (station-layout.ts), so it is placed here, not by the
    // clearance rules above.
    let shed = ctx.station.as_ref().and_then(|s| s.goods_shed.as_ref());
    if let Some(shed) = shed {
        let ring = ensure_closed_unique_ring(&ensure_winding(shed, true), 4.0);
        if let Some(ring) = ring {
            let c = polygon_centroid(&ring);
            let shed_ok = ctx.is_dry(c[0], c[1], 1.5)
                && ring.iter().all(|p| ctx.is_dry(p[0], p[1], 0.5));
            if shed_ok {
                let id = part.bldg_id;
                part.bldg_id += 1;
                part.buildings.push(CityBuildingFootprint {
                    id,
                    ward_id: find_ward_id_at(c[0], c[1], &part.ward_entries).to_string(),
                    kind: CityBuildingKind::Warehouse,
                    ring: encode_meter_ring(&ring),
                    holes: None,
                    roof_tone: 2,
                    height_class: 2,
                    min_zoom: 10,
                    style_index: Some(ctx.style_index),
                });
            }
        }
    }
}
