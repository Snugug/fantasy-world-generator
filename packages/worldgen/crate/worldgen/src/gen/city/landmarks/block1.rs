//! Port of packages/generator/src/city/landmarks/block1.ts.

use super::base_radius_m::LandmarkItem;
use super::place_city_landmarks_args::PlaceCityLandmarks;
use super::street_segment_index::scale_size_meters;
use crate::core::InstitutionScale;
use crate::gen::city::geom_helpers::{rotate_translate, Pt};
use crate::gen::city::station_layout::on_station_footprint;
use fmg_js::math;
use std::f64::consts::PI;

struct ShoreBerth {
    p: Pt,
    ang: f64,
    nx: f64,
    ny: f64,
}

/// `SMALLER_HARBOR[scale]`.
fn smaller_harbor(sc: InstitutionScale) -> Option<InstitutionScale> {
    match sc {
        InstitutionScale::Monumental => Some(InstitutionScale::Major),
        InstitutionScale::Major => Some(InstitutionScale::Standard),
        InstitutionScale::Standard => Some(InstitutionScale::Minor),
        InstitutionScale::Minor => None,
    }
}

impl<'s, 'a: 's> PlaceCityLandmarks<'s, 'a> {
    /// Part of `placeCityLandmarksParts`: the block at Set-up. Returns `true` for `'return'`.
    pub fn place_city_landmarks_parts_block1(&mut self, it: &mut LandmarkItem<'s>) -> bool {
        let i = it.i;
        let ctx = self.ctx;
        let center = ctx.center;
        let s = it.s;
        // A harbor quay, boathouse, or naval yard belongs strictly on the waterfront (never inland in the
        // middle of town). Sample berths right along the real shoreline (waterward of the 16 m promenade
        // road) following shoreArc so curved coasts and riverbanks stay hugging the water's edge.
        if let Some(wf) = ctx.harbor_waterfront.as_ref() {
            let arc = &wf.shore_arc;
            let sample_shore_berths = || -> Vec<ShoreBerth> {
                let mut out: Vec<ShoreBerth> = Vec::new();
                let orient = |raw_ang: f64, nx: f64, ny: f64| -> f64 {
                    let w_dir = rotate_translate(&[[0.0, 1.0]], raw_ang, 0.0, 0.0)[0];
                    if w_dir[0] * nx + w_dir[1] * ny < 0.0 {
                        raw_ang + PI
                    } else {
                        raw_ang
                    }
                };
                // 1. Primary berths along the tangent at anchorPoint (closest to harbor center first)
                let tx0 = -wf.water_normal[1];
                let ty0 = wf.water_normal[0];
                let ang0 = orient(wf.tangent_angle_rad, wf.water_normal[0], wf.water_normal[1]);
                let step = fmg_js::min(60.0, fmg_js::max(22.0, s * 1.1));
                let offsets = [0.0, 0.5, -0.5, 1.0, -1.0, 1.5, -1.5, 2.0, -2.0, 3.0, -3.0];
                for k in offsets {
                    let off = k * step;
                    out.push(ShoreBerth {
                        p: [wf.anchor_point[0] + tx0 * off, wf.anchor_point[1] + ty0 * off],
                        ang: ang0,
                        nx: wf.water_normal[0],
                        ny: wf.water_normal[1],
                    });
                }
                // 2. Follow the actual curved shoreline segments of shoreArc
                let mut ai = 0;
                while ai + 1 < arc.len() {
                    let a = arc[ai];
                    let b = arc[ai + 1];
                    ai += 1;
                    let dx = b[0] - a[0];
                    let dy = b[1] - a[1];
                    let seg_l = math::hypot2(dx, dy);
                    if seg_l < 8.0 {
                        continue;
                    }
                    let mut nx = -dy / seg_l;
                    let mut ny = dx / seg_l;
                    if nx * wf.water_normal[0] + ny * wf.water_normal[1] < 0.0 {
                        nx = -nx;
                        ny = -ny;
                    }
                    let seg_ang = orient(math::atan2(-nx, ny), nx, ny);
                    let steps = fmg_js::max(1.0, fmg_js::min(6.0, (seg_l / 35.0).ceil()));
                    let mut k = 0.0;
                    while k <= steps {
                        let t = k / steps;
                        out.push(ShoreBerth { p: [a[0] + dx * t, a[1] + dy * t], ang: seg_ang, nx, ny });
                        k += 1.0;
                    }
                }
                out
            };
            let berths = sample_shore_berths();
            let mut found = false;
            let nudges: &[f64] = if wf.is_ocean { &[1.0, 3.0, -1.0, 5.0, -3.0] } else { &[0.0, 2.0, -2.0, 4.0] };
            let mut sc_opt = Some(it.item.scale);
            while let Some(sc) = sc_opt {
                if found {
                    break;
                }
                let sc_size = scale_size_meters(sc, it.lm_spec.tile_anchor.footprint_scale_multiplier);
                for &nudge in nudges {
                    for b in &berths {
                        let px = b.p[0] + b.nx * nudge;
                        let py = b.p[1] + b.ny * nudge;
                        // Keep ocean harbor quays clear of river mouths and rail station footprints
                        if wf.is_ocean && !ctx.local_river_runs.is_empty() && ctx.is_in_river(px, py, 14.0) {
                            continue;
                        }
                        if on_station_footprint(ctx.station.as_ref(), px, py, sc_size * 0.65, false) {
                            continue;
                        }
                        if self.occupancy.overlaps(px, py, sc_size * 0.45, 2.0) {
                            continue;
                        }
                        if !self.clear_of_streets(it.item.kind, sc, px, py, b.ang, it.lm_style, it.lm_spec) {
                            continue;
                        }
                        // Verify berth actually sits on the water's edge (waterward side near water, landward side dry)
                        if !ctx.is_dry(px - b.nx * 6.0, py - b.ny * 6.0, 0.0) {
                            continue;
                        }
                        if !ctx.is_in_water(px + b.nx * 18.0, py + b.ny * 18.0, 0.0) {
                            continue;
                        }
                        it.pos = Some([px, py]);
                        it.angle = b.ang;
                        it.item.scale = sc;
                        self.pending[i].scale = sc;
                        found = true;
                        break;
                    }
                    if found {
                        break;
                    }
                }
                sc_opt = smaller_harbor(sc);
            }
        } else if !ctx.shoreline_points.is_empty() {
            let sp = ctx.shoreline_points[i % ctx.shoreline_points.len()];
            let wx = math::cos(ctx.water_bearing_rad.unwrap_or_else(|| math::atan2(sp[1] - center[1], sp[0] - center[0])));
            let wy = math::sin(ctx.water_bearing_rad.unwrap_or_else(|| math::atan2(sp[1] - center[1], sp[0] - center[0])));
            let cand_ang = math::atan2(-wx, wy);
            if self.clear_of_streets(it.item.kind, it.item.scale, sp[0], sp[1], cand_ang, it.lm_style, it.lm_spec) {
                it.pos = Some(sp);
                it.angle = cand_ang;
            }
        }
        // Never place a harbor quay or naval yard inland away from water.
        it.pos.is_none()
    }
}
