//! Volcanic island orchestrator, ocean framing, seismicity halos, and volcano anchor resolution (#62).

use super::build_warp_grid::{clamp, generate_initial_volcano_name, smoothstep};
use super::find_nearest_cell::TectonicTopologyFindNearestCell;
use super::sculpt_volcano_modes::{sculpt_caldera_complex, sculpt_shield_rift_massif, sculpt_twin_stratovolcano};
use super::sculpt_volcano_rift_chain::{sculpt_hotspot_chain, sculpt_rift_zone_island};
use super::volcano_plates::{VolcanoIslandMode, VolcanoRegime};
use crate::core::{Volcano, VolcanoActivity, VolcanoKind, VolcanoTectonicSetting};
use rustc_hash::FxHashSet;
use std::f64::consts::PI;

/// A sculpted volcanic edifice center waiting to snap onto its exact post-detail peak or rim cell.
#[derive(Clone, Copy, Debug)]
pub struct VolcanoAnchor {
    pub x: f64,
    pub y: f64,
    pub search_radius: f64,
    pub kind: VolcanoKind,
    pub setting: VolcanoTectonicSetting,
    pub activity: VolcanoActivity,
    pub priority: f64,
}

#[inline]
pub(super) fn smooth_max(a: f64, b: f64, k: f64) -> f64 {
    let h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
    a * (1.0 - h) + b * h + k * h * (1.0 - h)
}

#[inline]
pub(super) fn wrap_angle(a: f64, b: f64) -> f64 {
    let mut d = a - b;
    while d > PI {
        d -= PI * 2.0;
    }
    while d < -PI {
        d += PI * 2.0;
    }
    d
}

/// Linear size scale matching the 16:9 baseline so land fraction stays in `[0.12, 0.28]` on
/// landscape, square, and portrait sheets alike.
#[inline]
pub(super) fn volcano_area_scale(span_x: f64, span_y: f64) -> f64 {
    ((span_x * span_y) / (16.0 / 9.0)).sqrt().clamp(0.72, 1.08)
}

/// Domain-warped cell position for organic basalt coastlines and radial lava-flow lobes.
#[inline]
pub(super) fn warped_xy(ctx: &TectonicTopologyFindNearestCell<'_, '_>, c: usize, amp: f64) -> (f64, f64) {
    let x = ctx.cell_x[c] as f64;
    let y = ctx.cell_y[c] as f64;
    let wx = x
        + amp * 1.25 * ctx.noise.fbm(x * 3.4 + 2.7, y * 3.4 - 1.9, 3)
        + amp * 0.48 * ctx.detail_noise.fbm(x * 8.2 - 4.1, y * 8.2 + 3.6, 2);
    let wy = y
        + amp * 1.25 * ctx.noise.fbm(x * 3.4 - 5.3, y * 3.4 + 4.4, 3)
        + amp * 0.48 * ctx.detail_noise.fbm(x * 8.2 + 6.2, y * 8.2 - 2.8, 2);
    (wx, wy)
}

/// Fades outer map margins cleanly to deep ocean so volcanic islands never touch map edges.
fn apply_ocean_frame(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>) {
    for c in 0..ctx.n {
        let u = ctx.cell_u[c] as f64;
        let v = ctx.cell_v[c] as f64;
        let raw_edge = u.min(1.0 - u).min(v).min(1.0 - v);
        let warp = 0.024 * ctx.noise.fbm(ctx.cell_x[c] as f64 * 2.8 + 1.1, ctx.cell_y[c] as f64 * 2.8 - 2.3, 2);
        let eff_edge = raw_edge + warp;
        let abyss = 3.0 + 1.5 * (0.5 + 0.5 * ctx.detail_noise.fbm(ctx.cell_x[c] as f64 * 4.0, ctx.cell_y[c] as f64 * 4.0, 2));
        if ctx.mesh.cell_boundary_flags[c] == 1 || raw_edge < 0.055 {
            ctx.args.gen.h[c] = f64::min(ctx.args.gen.h[c] as f64, abyss) as f32;
        } else if eff_edge < 0.125 {
            let t = smoothstep(0.055, 0.125, eff_edge);
            let cur = ctx.args.gen.h[c] as f64;
            ctx.args.gen.h[c] = f64::min(cur, abyss + (cur - abyss) * t) as f32;
        }
    }
}

/// Sculpts the selected volcanic island archetype and populates `ctx.volcano_anchors`.
pub fn sculpt_volcano_island(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>) {
    let reg = ctx.volcano_regime.unwrap_or(VolcanoRegime {
        mode: VolcanoIslandMode::CalderaComplex,
        axis_angle: 0.4,
        center_x: 0.5 * ctx.span_x,
        center_y: 0.5 * ctx.span_y,
    });
    let scale = volcano_area_scale(ctx.span_x, ctx.span_y);
    let anchors = match reg.mode {
        VolcanoIslandMode::CalderaComplex => sculpt_caldera_complex(ctx, reg, scale),
        VolcanoIslandMode::ShieldRiftMassif => sculpt_shield_rift_massif(ctx, reg, scale),
        VolcanoIslandMode::TwinStratovolcano => sculpt_twin_stratovolcano(ctx, reg, scale),
        VolcanoIslandMode::RiftZoneIsland => sculpt_rift_zone_island(ctx, reg, scale),
        VolcanoIslandMode::HotspotChain => sculpt_hotspot_chain(ctx, reg, scale),
    };
    apply_ocean_frame(ctx);
    ctx.volcano_anchors = anchors;
}

/// Computes localized volcanic seismic hazard at `(x, y)` from all sculpted volcano anchors.
pub fn volcanic_anchor_seismicity(ctx: &TectonicTopologyFindNearestCell<'_, '_>, x: f64, y: f64) -> f64 {
    if ctx.volcano_anchors.is_empty() {
        return 0.0;
    }
    let scale = volcano_area_scale(ctx.span_x, ctx.span_y);
    let mut best = 0.0_f64;
    for a in &ctx.volcano_anchors {
        let d = crate::math::len2(x - a.x, y - a.y);
        let (peak, decay) = if a.activity == VolcanoActivity::Active {
            (232.0, 0.120 * scale)
        } else {
            (168.0, 0.105 * scale)
        };
        let s = peak * f64::exp(-d / decay);
        if s > best {
            best = s;
        }
    }
    best
}

fn is_solid_inland_cell(ctx: &TectonicTopologyFindNearestCell<'_, '_>, c: usize, min_h: f64) -> bool {
    if ctx.mesh.cell_boundary_flags[c] == 1 || (ctx.args.gen.h[c] as f64) < min_h {
        return false;
    }
    let s = ctx.mesh.cell_neighbor_offsets[c] as usize;
    let e = ctx.mesh.cell_neighbor_offsets[c + 1] as usize;
    ctx.mesh.cell_neighbor_ids[s..e]
        .iter()
        .filter(|&&nb| ctx.args.gen.h[nb as usize] as f64 >= 20.0)
        .count()
        >= 2
}

fn pick_anchor_cell(
    ctx: &TectonicTopologyFindNearestCell<'_, '_>,
    anchor: &VolcanoAnchor,
    chosen: &[usize],
    min_dist_sq: f64,
    radius_mult: f64,
    min_h: f64,
) -> Option<usize> {
    let r_max_sq = (anchor.search_radius * radius_mult).powi(2);
    let mut best: Option<(usize, f64)> = None;
    for c in 0..ctx.n {
        if !is_solid_inland_cell(ctx, c, min_h) {
            continue;
        }
        let cx = ctx.cell_x[c] as f64;
        let cy = ctx.cell_y[c] as f64;
        let d_sq = (cx - anchor.x).powi(2) + (cy - anchor.y).powi(2);
        if d_sq > r_max_sq {
            continue;
        }
        let too_close = chosen
            .iter()
            .any(|&o| (cx - ctx.cell_x[o] as f64).powi(2) + (cy - ctx.cell_y[o] as f64).powi(2) < min_dist_sq);
        if too_close {
            continue;
        }
        let score = ctx.args.gen.h[c] as f64 - d_sq.sqrt() * 22.0;
        if best.is_none_or(|(_, bs)| score > bs) {
            best = Some((c, score));
        }
    }
    best.map(|(c, _)| c)
}

fn build_volcano_record(
    ctx: &mut TectonicTopologyFindNearestCell<'_, '_>,
    id: u32,
    c: usize,
    kind: VolcanoKind,
    activity: VolcanoActivity,
    setting: VolcanoTectonicSetting,
    used_names: &mut FxHashSet<String>,
) -> Volcano {
    let name = generate_initial_volcano_name(&mut ctx.name_rng, kind, used_names);
    Volcano {
        id,
        name,
        cell_id: c as u32,
        lon: ctx.mesh.cell_lon[c] as f64,
        lat: ctx.mesh.cell_lat[c] as f64,
        kind,
        activity,
        tectonic_setting: setting,
        elevation_meters: f64::max(500.0, (ctx.args.gen.h[c] as f64 * 45.0).round()),
        plate_id: ctx.args.cells.plate_id[c] as u32,
    }
}

fn append_fallback_peaks(
    ctx: &mut TectonicTopologyFindNearestCell<'_, '_>,
    chosen_cells: &mut Vec<usize>,
    volcanoes: &mut Vec<Volcano>,
    used_names: &mut FxHashSet<String>,
    min_dist_sq: f64,
) {
    let mut peaks: Vec<usize> = (0..ctx.n).filter(|&c| is_solid_inland_cell(ctx, c, 22.0)).collect();
    peaks.sort_by(|&a, &b| ctx.args.gen.h[b].total_cmp(&ctx.args.gen.h[a]));
    for c in peaks {
        if volcanoes.len() >= 3 {
            break;
        }
        let cx = ctx.cell_x[c] as f64;
        let cy = ctx.cell_y[c] as f64;
        let too_close = chosen_cells
            .iter()
            .any(|&o| (cx - ctx.cell_x[o] as f64).powi(2) + (cy - ctx.cell_y[o] as f64).powi(2) < min_dist_sq);
        if too_close {
            continue;
        }
        chosen_cells.push(c);
        let kind = if volcanoes.is_empty() { VolcanoKind::Caldera } else { VolcanoKind::Stratovolcano };
        let act = if volcanoes.is_empty() { VolcanoActivity::Active } else { VolcanoActivity::Dormant };
        let id = volcanoes.len() as u32 + 1;
        volcanoes.push(build_volcano_record(ctx, id, c, kind, act, VolcanoTectonicSetting::IslandArc, used_names));
    }
}

/// Snaps sculpted `VolcanoAnchor`s onto their exact post-detail peak/rim cells and builds `Volcano[]`.
pub fn resolve_volcano_anchors(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>) -> Vec<Volcano> {
    let scale = volcano_area_scale(ctx.span_x, ctx.span_y);
    let mut anchors = ctx.volcano_anchors.clone();
    anchors.sort_by(|a, b| b.priority.total_cmp(&a.priority));

    let mut chosen_cells: Vec<usize> = Vec::new();
    let mut volcanoes: Vec<Volcano> = Vec::new();
    let mut used_names: FxHashSet<String> = FxHashSet::default();
    let min_dist_primary = (0.088 * scale).powi(2);
    let min_dist_relaxed = (0.052 * scale).powi(2);

    for anchor in &anchors {
        let picked = pick_anchor_cell(ctx, anchor, &chosen_cells, min_dist_primary, 1.0, 24.0)
            .or_else(|| pick_anchor_cell(ctx, anchor, &chosen_cells, min_dist_relaxed, 1.45, 22.0));
        let Some(c) = picked else {
            continue;
        };
        chosen_cells.push(c);
        let id = volcanoes.len() as u32 + 1;
        volcanoes.push(build_volcano_record(ctx, id, c, anchor.kind, anchor.activity, anchor.setting, &mut used_names));
    }
    if volcanoes.len() < 2 {
        append_fallback_peaks(ctx, &mut chosen_cells, &mut volcanoes, &mut used_names, min_dist_relaxed);
    }
    stamp_placed_volcano_seismicity(ctx, &volcanoes, scale);
    volcanoes
}

/// Ensures every placed volcano cell and its surrounding edifice carry authentic seismic hazard
/// matching its activity (Active -> Severe/High, Dormant -> High/Moderate) even after peak snapping.
fn stamp_placed_volcano_seismicity(
    ctx: &mut TectonicTopologyFindNearestCell<'_, '_>,
    volcanoes: &[Volcano],
    scale: f64,
) {
    for v in volcanoes {
        let vc = v.cell_id as usize;
        let (vx, vy) = (ctx.cell_x[vc] as f64, ctx.cell_y[vc] as f64);
        let (peak, decay, cutoff) = if v.activity == VolcanoActivity::Active {
            (228.0, 0.115 * scale, 0.24 * scale)
        } else {
            (158.0, 0.095 * scale, 0.18 * scale)
        };
        let cut_sq = cutoff * cutoff;
        for c in 0..ctx.n {
            let dx = ctx.cell_x[c] as f64 - vx;
            let dy = ctx.cell_y[c] as f64 - vy;
            let d_sq = dx * dx + dy * dy;
            if d_sq > cut_sq {
                continue;
            }
            let raw = peak * f64::exp(-d_sq.sqrt() / decay);
            let haz = clamp(raw, 0.0, 255.0).round() as u8;
            if haz > ctx.args.cells.seismic_hazard[c] {
                ctx.args.cells.seismic_hazard[c] = haz;
            }
        }
    }
}
