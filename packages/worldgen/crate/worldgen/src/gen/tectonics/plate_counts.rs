//! Port of packages/generator/src/tectonics/plate-counts.ts.

use super::build_warp_grid::{clamp, plate_velocity_at, smoothstep};
use super::extract_tectonic_boundaries::extract_tectonic_boundaries;
use super::finalize_tectonic_volcanoes::select_volcanoes;
use super::find_nearest_cell::TectonicTopologyFindNearestCell;
use super::sculpt_belt_ranges::TectonicTopologySculptBeltRanges;
use crate::core::{LandmassTemplate as T, TectonicPlate};


/// Part of `generateTectonicTopology`: `plateCounts`.
pub fn tectonic_topology_plate_counts(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>, belt: TectonicTopologySculptBeltRanges) {
    let n = ctx.n;
    let tpl = ctx.tpl;
    let regime = ctx.regime;
    let is_cont = tpl == T::Continents || tpl == T::Continent;
    let arc_scale = belt.arc_scale;
    let mut volcano_candidate_score = belt.volcano_candidate_score;
    let mut volcano_candidate_setting = belt.volcano_candidate_setting;
    let hotspot_dirs: Vec<[f64; 2]> = ctx
        .hotspots
        .iter()
        .map(|hs| plate_velocity_at(&ctx.plates[hs.plate_idx], hs.x, hs.y))
        .collect();
    for c in 0..n {
        let x = ctx.cell_x[c] as f64;
        let y = ctx.cell_y[c] as f64;
        let u = ctx.cell_u[c] as f64;
        let v = ctx.cell_v[c] as f64;
        let mut h = ctx.args.gen.h[c] as f64;
        let is_ocean = h < 19.5;
        let fbm_med = ctx.detail_noise.fbm(x * 7.6 - 2.1, y * 7.6 + 5.7, 2);
        let ridge_n = ctx.detail_noise.ridge(x * 8.4 + 1.5, y * 8.4 - 6.2, 3);
        let arc_bead = ctx.detail_noise.fbm(x * 12.0 - 4.2, y * 12.0 + 8.6, 2) * 0.5 + 0.5;

        let mut seis: f64 = 0.0;
        let mut volc_score = volcano_candidate_score[c] as f64;
        let mut volc_setting = volcano_candidate_setting[c];

        // Mid-ocean ridge bathymetry (stays cleanly underwater)
        let d_ridge = ctx.fields.ridge_field.dist[c] as f64;
        if is_ocean && d_ridge < 0.22 {
            let i_ridge = ctx.fields.ridge_field.intensity[c] as f64;
            let thermal = f64::exp(-d_ridge / 0.09);
            let axial_notch = if d_ridge < 0.014 { -1.6 * (1.0 - d_ridge / 0.014) } else { 0.0 };
            h = f64::min(16.5, h + (5.8 * thermal + axial_notch) * (0.65 + 0.35 * i_ridge));
            seis = f64::max(seis, (64.0 + 38.0 * i_ridge) * f64::exp(-d_ridge / 0.03));
        }

        // Divergent spreading clearance ONLY on non-`continents` regimes
        if !is_cont && regime.rift_clearance > 0.02 {
            let d_clear = ctx.fields.rift_clear_field.dist[c] as f64;
            let pid = ctx.args.cells.plate_id[c] as f64;
            let bank_mod = clamp(0.98 + 0.56 * ctx.noise.fbm(x * 2.8 + pid * 3.7, y * 2.8 - pid * 2.9, 3), 0.48, 1.55);
            let eff_clear = regime.rift_clearance * bank_mod;
            if d_clear < eff_clear {
                let t_clear = smoothstep(eff_clear, eff_clear * 0.08, d_clear);
                let ocean_floor = 5.0 + f64::max(0.0, fbm_med) * 3.8;
                h = h * (1.0 - t_clear) + f64::min(h, ocean_floor) * t_clear;
            }
        }

        // Offshore subduction trench
        let d_sub_ocean = ctx.fields.sub_ocean_field.dist[c] as f64;
        if is_ocean && d_sub_ocean < 0.095 {
            let i_sub = ctx.fields.sub_ocean_field.intensity[c] as f64;
            let trench = f64::exp(-f64::powf((d_sub_ocean - 0.026) / 0.024, 2.0));
            h -= 3.8 * trench * i_sub;
            seis = f64::max(seis, (182.0 + 70.0 * i_sub) * f64::exp(-d_sub_ocean / 0.04));
        }

        // Subduction zone seismicity & volcanic arc score on overriding continental plate
        let d_sub_cont = ctx.fields.sub_cont_field.dist[c] as f64;
        if d_sub_cont < 0.20 && !is_ocean {
            let i_sub = f64::max(0.45, ctx.fields.sub_cont_field.intensity[c] as f64);
            seis = f64::max(seis, (175.0 + 78.0 * i_sub) * f64::exp(-d_sub_cont / 0.072));
            let arc_band = f64::exp(-f64::powf((d_sub_cont - 0.068) / 0.036, 2.0));
            let v_sub = arc_band * i_sub * (0.45 + 0.55 * ridge_n);
            if v_sub > volc_score {
                volc_score = v_sub;
                volc_setting = 1;
            }
        }

        // Beaded oceanic volcanic island arc
        let d_arc = ctx.fields.sub_arc_field.dist[c] as f64;
        let arc_rim_ok = (!regime.sea_ringed || [u, 1.0 - u, v, 1.0 - v].iter().copied().fold(f64::INFINITY, f64::min) > 0.11)
            && match &ctx.continents_strait_block {
                None => true,
                Some(sb) => sb[c] == 0,
            };
        if is_ocean && d_arc < 0.11 && arc_rim_ok {
            let i_arc = f64::max(0.40, ctx.fields.sub_arc_field.intensity[c] as f64);
            let arc_band = f64::exp(-f64::powf((d_arc - 0.040) / 0.016, 2.0));
            let submerged_ridge = 6.5 * arc_band * i_arc;
            let island_cone = smoothstep(0.62, 0.88, arc_bead * 0.68 + ridge_n * 0.36);
            let emergent_peak = 20.0 * island_cone * arc_band * i_arc * arc_scale;
            h += submerged_ridge + emergent_peak;
            seis = f64::max(seis, (152.0 + 70.0 * i_arc) * f64::exp(-d_arc / 0.045));
            let v_arc = arc_band * i_arc * island_cone;
            if v_arc > volc_score {
                volc_score = v_arc;
                volc_setting = 2;
            }
        }

        // Collision belt seismicity
        let d_coll = ctx.fields.collision_field.dist[c] as f64;
        if d_coll < 0.18 && !is_ocean {
            let i_coll = f64::max(0.45, ctx.fields.collision_field.intensity[c] as f64);
            seis = f64::max(seis, (150.0 + 82.0 * i_coll) * f64::exp(-d_coll / 0.072));
        }

        // Continental rift valley
        let d_rift = ctx.fields.rift_field.dist[c] as f64;
        if d_rift < 0.095 && !is_ocean {
            let i_rift = ctx.fields.rift_field.intensity[c] as f64;
            let valley = f64::exp(-d_rift / 0.018);
            let shoulder = f64::exp(-f64::powf((d_rift - 0.040) / 0.022, 2.0));
            h = f64::max(21.2, h - 6.5 * valley * i_rift) + 5.5 * shoulder * i_rift;
            seis = f64::max(seis, (108.0 + 52.0 * i_rift) * f64::exp(-d_rift / 0.045));
            let v_rift = (0.72 * valley + 0.48 * shoulder) * i_rift;
            if v_rift > volc_score {
                volc_score = v_rift;
                volc_setting = 3;
            }
        }

        // Transform fault scarp & linear seismic zone
        let d_trans = ctx.fields.transform_field.dist[c] as f64;
        if d_trans < 0.065 {
            let i_trans = ctx.fields.transform_field.intensity[c] as f64;
            let scarp = f64::exp(-d_trans / 0.018);
            h += (if fbm_med > 0.0 { 3.2 } else { -2.8 }) * scarp * i_trans;
            seis = f64::max(seis, (136.0 + 68.0 * i_trans) * f64::exp(-d_trans / 0.032));
        }

        // Mantle hotspot volcanic chains
        if arc_rim_ok {
            for (hi, hs) in ctx.hotspots.iter().enumerate() {
                let [pvx, pvy] = hotspot_dirs[hi];
                let p_len = {
                    let l = crate::math::len2(pvx, pvy);
                    if l == 0.0 || l.is_nan() {
                        1.0
                    } else {
                        l
                    }
                };
                let dir_x = pvx / p_len;
                let dir_y = pvy / p_len;
                let dx = x - hs.x;
                let dy = y - hs.y;
                let along = dx * dir_x + dy * dir_y;
                let across = (-dx * dir_y + dy * dir_x).abs();
                if along >= -0.04 && along <= hs.trail_len && across < 0.055 {
                    let age = clamp(along / hs.trail_len, 0.0, 1.0);
                    let pulse = 0.52 + 0.48 * f64::cos(along * 74.0 + hi as f64 * 2.1);
                    let swell = f64::exp(-(across * across) / 0.00048) * (1.0 - age * 0.72) * pulse;
                    let head_bonus = f64::exp(-(dx * dx + dy * dy) / 0.00072);
                    let boost = (15.5 * swell + 20.0 * head_bonus) * hs.strength;
                    h += boost;
                    if head_bonus > 0.35 || (swell > 0.45 && age < 0.55) {
                        let v_hs = f64::max(head_bonus, swell * 0.85) * hs.strength;
                        if v_hs > volc_score {
                            volc_score = v_hs;
                            volc_setting = 4;
                        }
                    }
                    seis = f64::max(seis, 68.0 * head_bonus * hs.strength);
                }
            }
        }

        ctx.args.gen.h[c] = clamp(h, 0.0, 97.0) as f32;
        let seis_noise = 0.88 + 0.24 * ctx.detail_noise.noise_2d(x * 9.0 + 3.1, y * 9.0 - 2.7);
        ctx.args.cells.seismic_hazard[c] = (clamp(seis * seis_noise, 0.0, 255.0)).round() as u8;
        volcano_candidate_score[c] = volc_score as f32;
        volcano_candidate_setting[c] = volc_setting;
    }
    // 5. Authentic FMG coastal detail & smooth!
    ctx.args.gen.apply_coastal_detail(if is_cont { 11.0 } else { 10.0 });
    ctx.args.gen.smooth(2.0);
    if tpl == T::Pangea {
        let mesh = ctx.mesh;
        for c in 0..n {
            let cu = ctx.cell_u[c] as f64;
            let cv = ctx.cell_v[c] as f64;
            let raw_edge = [cu, 1.0 - cu, cv, 1.0 - cv].iter().copied().fold(f64::INFINITY, f64::min);
            let dx_e = (cu - 0.5) * 2.0;
            let dy_e = (cv - 0.5) * 2.0;
            let ellip_clear = (1.0 - crate::math::len2(dx_e, dy_e)) * 0.5;
            let edge_warp = 0.065 * ctx.noise.fbm(ctx.cell_x[c] as f64 * 2.1 + 1.9, ctx.cell_y[c] as f64 * 2.1 - 2.3, 3);
            let eff_clear = ellip_clear + edge_warp;
            let abyss = 2.6 + 1.6 * (0.5 + 0.5 * ctx.detail_noise.fbm(ctx.cell_x[c] as f64 * 3.8 - 1.3, ctx.cell_y[c] as f64 * 3.8 + 2.7, 2));
            let h = &mut ctx.args.gen.h;
            if mesh.cell_boundary_flags[c] == 1 || raw_edge < 0.052 {
                h[c] = f64::min(h[c] as f64, abyss) as f32;
            } else if eff_clear < 0.095 {
                let t = smoothstep(0.0, 0.095, eff_clear);
                h[c] = f64::min(h[c] as f64, abyss + (h[c] as f64 - abyss) * t) as f32;
            }
        }
    } else if tpl == T::Shattered {
        ctx.args.gen.mask(1.12);
    } else if regime.sea_ringed {
        let mesh = ctx.mesh;
        for c in 0..n {
            let cu = ctx.cell_u[c] as f64;
            let cv = ctx.cell_v[c] as f64;
            let raw_edge = [cu, 1.0 - cu, cv, 1.0 - cv].iter().copied().fold(f64::INFINITY, f64::min);
            let h = &mut ctx.args.gen.h;
            if mesh.cell_boundary_flags[c] == 1 || raw_edge < 0.018 {
                h[c] = f64::min(h[c] as f64, 6.0) as f32;
            } else if raw_edge < 0.055 {
                let t = smoothstep(0.018, 0.055, raw_edge);
                h[c] = (5.0 + (h[c] as f64 - 5.0) * t) as f32;
            }
            if let Some(sb) = &ctx.continents_strait_block {
                if sb[c] == 1 && h[c] as f64 >= 15.8 {
                    h[c] = 15.0;
                }
            }
        }
    }
    // Sync per-cell crust type from sculpted terrain
    for c in 0..n {
        let h = ctx.args.gen.h[c] as f64;
        ctx.args.cells.crust_type[c] = if h >= 20.0 {
            2
        } else if h >= 12.0 {
            1
        } else {
            0
        };
    }
    // 6. Populate lean `TectonicPlate[]` metadata
    let mut plate_counts = vec![0u32; ctx.plates.len() + 1];
    for c in 0..n {
        plate_counts[ctx.args.cells.plate_id[c] as usize] += 1;
    }
    let mut out_plates: Vec<TectonicPlate> = Vec::new();
    for p in &ctx.plates {
        let cnt = plate_counts[p.id as usize];
        if cnt == 0 {
            continue;
        }
        let speed = {
            let s = crate::math::len2(p.vx, p.vy);
            if s == 0.0 || s.is_nan() {
                1.0
            } else {
                s
            }
        };
        let norm_scale = f64::min(1.0, speed);
        let out_vx = (if ctx.flip_x { -p.vx } else { p.vx }) * (norm_scale / speed);
        let out_vy = (if ctx.flip_y { -p.vy } else { p.vy }) * (norm_scale / speed);
        out_plates.push(TectonicPlate {
            id: p.id,
            name: p.name.clone(),
            crust_kind: p.crust_kind,
            velocity_x: (out_vx * 1000.0).round() / 1000.0,
            velocity_y: (out_vy * 1000.0).round() / 1000.0,
            cell_fraction: cnt as f64 / n as f64,
        });
    }
    *ctx.args.tectonic_plates = out_plates;
    // 7. Extract smoothed `TectonicBoundary[]` polylines
    *ctx.args.tectonic_boundaries = extract_tectonic_boundaries(ctx.mesh, &ctx.fields.boundary_edge_segs);
    // 8. Place well-spaced, named `Volcano[]`
    let volcanoes = select_volcanoes(
        ctx.mesh,
        &ctx.cell_x,
        &ctx.cell_y,
        &ctx.args.gen.h,
        &ctx.args.cells.plate_id,
        &ctx.args.cells.crust_type,
        &volcano_candidate_score,
        &volcano_candidate_setting,
        regime.volcano_count,
        &mut ctx.name_rng,
    );
    *ctx.args.volcanoes = volcanoes;
}
