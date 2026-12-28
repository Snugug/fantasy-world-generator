//! Implements `tectonic_topology_plate_counts` for tectonics.

use super::boundary_relief::sculpt_boundary_relief;
use super::build_warp_grid::smoothstep;
use super::extract_tectonic_boundaries::extract_tectonic_boundaries;
use super::select_volcanoes::{select_volcanoes, VolcanoFields};
use super::find_nearest_cell::TectonicTopologyFindNearestCell;
use super::sculpt_archipelago::sink_archipelago_rim;
use super::sculpt_belt_ranges::TectonicTopologySculptBeltRanges;
use super::sculpt_mediterranean_islands::guard_mediterranean_margins;
use super::sculpt_old_world::guard_old_world_margins;
use super::sculpt_shattered::sink_shattered_rim;
use super::sculpt_volcano::resolve_volcano_anchors;
use crate::core::{LandmassTemplate as T, TectonicPlate};

type Ctx<'a, 'g, 'm> = &'a mut TectonicTopologyFindNearestCell<'g, 'm>;

/// Sinks the rim of a Pangea world to the abyss, along a noise-warped ellipse.
fn sink_pangea_rim(ctx: Ctx<'_, '_, '_>) {
    let n = ctx.n;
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
}

/// Sinks the map edge of a sea-ringed world, and keeps its blocked straits under water.
fn sink_sea_ringed_rim(ctx: Ctx<'_, '_, '_>) {
    let n = ctx.n;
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

/// Sync per-cell crust type from sculpted terrain.
fn sync_crust_type(ctx: Ctx<'_, '_, '_>) {
    let n = ctx.n;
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
}

/// 6. Populate lean `TectonicPlate[]` metadata.
fn plate_metadata(ctx: &TectonicTopologyFindNearestCell<'_, '_>) -> Vec<TectonicPlate> {
    let n = ctx.n;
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
    out_plates
}

/// Coastal noise amplitude and smoothing factor for each tectonic template.
fn coastal_detail_params(tpl: T) -> (f64, f64) {
    match tpl {
        T::Archipelago => (6.2, 2.5),
        T::Continents | T::Continent => (11.0, 2.0),
        T::Volcano => (8.6, 1.55),
        _ => (10.0, 2.0),
    }
}

/// Sculpts boundary relief, applies coastal detail/smoothing, and writes final plates, boundaries, and volcanoes.
pub fn tectonic_topology_plate_counts(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>, belt: TectonicTopologySculptBeltRanges) {
    let tpl = ctx.tpl;
    let regime = ctx.regime;
    let mut volcano_candidate_score = belt.volcano_candidate_score;
    let mut volcano_candidate_setting = belt.volcano_candidate_setting;
    sculpt_boundary_relief(ctx, belt.arc_scale, &mut volcano_candidate_score, &mut volcano_candidate_setting);
    // 5. Authentic FMG coastal detail & smooth!
    let (detail_amp, smooth_fr) = coastal_detail_params(tpl);
    ctx.args.gen.apply_coastal_detail(detail_amp);
    ctx.args.gen.smooth(smooth_fr);
    if tpl == T::Pangea {
        sink_pangea_rim(ctx);
    } else if tpl == T::OldWorld {
        guard_old_world_margins(ctx);
    } else if tpl == T::Archipelago {
        sink_archipelago_rim(ctx);
    } else if tpl == T::Mediterranean || tpl == T::InlandSea {
        guard_mediterranean_margins(ctx);
    } else if tpl == T::Shattered {
        sink_shattered_rim(ctx);
    } else if regime.sea_ringed {
        sink_sea_ringed_rim(ctx);
    }
    sync_crust_type(ctx);
    *ctx.args.tectonic_plates = plate_metadata(ctx);
    // 7. Extract smoothed `TectonicBoundary[]` polylines
    *ctx.args.tectonic_boundaries = extract_tectonic_boundaries(ctx.mesh, &ctx.fields.boundary_edge_segs);
    // 8. Place well-spaced, named `Volcano[]`
    let volcanoes = if tpl == T::Volcano {
        resolve_volcano_anchors(ctx)
    } else {
        select_volcanoes(
            ctx.mesh,
            VolcanoFields {
                cell_x: &ctx.cell_x, cell_y: &ctx.cell_y, h: &ctx.args.gen.h, plate_id_arr: &ctx.args.cells.plate_id,
                crust_type_arr: &ctx.args.cells.crust_type, scores: &volcano_candidate_score,
                settings: &volcano_candidate_setting,
            },
            regime.volcano_count, &mut ctx.name_rng,
        )
    };
    *ctx.args.volcanoes = volcanoes;
}
