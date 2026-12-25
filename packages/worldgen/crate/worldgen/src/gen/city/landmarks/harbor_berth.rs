//! Shoreline berth sampling and waterfront placement for harbors, boathouses, and naval yards.

use super::landmark_placement::LandmarkItem;
use super::place_city_landmarks::LandmarkPlacer;
use super::street_segment_index::scale_size_meters;
use crate::core::InstitutionScale;
use crate::gen::city::geom_helpers::{rotate_translate, Pt};
use crate::gen::city::site_context::get_world_water_index::HarborWaterfront;
use crate::gen::city::station_layout::on_station_footprint;
use std::f64::consts::PI;


struct ShoreBerth {
    p: Pt,
    ang: f64,
    nx: f64,
    ny: f64,
}

/// Next smaller scale step when stepping down a harbor footprint to fit a berth.
fn smaller_harbor(sc: InstitutionScale) -> Option<InstitutionScale> {
    match sc {
        InstitutionScale::Monumental => Some(InstitutionScale::Major),
        InstitutionScale::Major => Some(InstitutionScale::Standard),
        InstitutionScale::Standard => Some(InstitutionScale::Minor),
        InstitutionScale::Minor => None,
    }
}

/// Berths right along the real shoreline: along the tangent at the anchor point (closest to the
/// harbor center first), then following the curved segments of the shore arc.
fn sample_shore_berths(wf: &HarborWaterfront, s: f64) -> Vec<ShoreBerth> {
    let arc = &wf.shore_arc;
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
    let step = crate::math::clamp_nan_lo(s * 1.1, 22.0, 60.0);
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
        let seg_l = crate::math::len2(dx, dy);
        if seg_l < 8.0 {
            continue;
        }
        let mut nx = -dy / seg_l;
        let mut ny = dx / seg_l;
        if nx * wf.water_normal[0] + ny * wf.water_normal[1] < 0.0 {
            nx = -nx;
            ny = -ny;
        }
        let seg_ang = orient(f64::atan2(-nx, ny), nx, ny);
        let steps = crate::math::clamp_nan_hi((seg_l / 35.0).ceil(), 1.0, 6.0);
        let mut k = 0.0;
        while k <= steps {
            let t = k / steps;
            out.push(ShoreBerth { p: [a[0] + dx * t, a[1] + dy * t], ang: seg_ang, nx, ny });
            k += 1.0;
        }
    }
    out
}

impl<'s, 'a: 's> LandmarkPlacer<'s, 'a> {
    /// Places a harbor or naval yard strictly along the water's edge.
    /// Returns `true` if no berth fits and the landmark should be dropped.
    pub(super) fn place_on_waterfront(&mut self, it: &mut LandmarkItem<'s>) -> bool {
        let i = it.i;
        let ctx = self.ctx;
        let center = ctx.center;
        // A harbor quay, boathouse, or naval yard belongs strictly on the waterfront (never inland in the
        // middle of town). Sample berths right along the real shoreline (waterward of the 16 m promenade
        // road) following shoreArc so curved coasts and riverbanks stay hugging the water's edge.
        if let Some(wf) = ctx.harbor_waterfront.as_ref() {
            self.berth_on_harbor_shore(it, wf);
        } else if !ctx.shoreline_points.is_empty() {
            let sp = ctx.shoreline_points[i % ctx.shoreline_points.len()];
            let wx = f64::cos(ctx.water_bearing_rad.unwrap_or_else(|| f64::atan2(sp[1] - center[1], sp[0] - center[0])));
            let wy = f64::sin(ctx.water_bearing_rad.unwrap_or_else(|| f64::atan2(sp[1] - center[1], sp[0] - center[0])));
            let cand_ang = f64::atan2(-wx, wy);
            if self.clear_of_streets(it.item.kind, it.item.scale, sp[0], sp[1], cand_ang, it.lm_style, it.lm_spec) {
                it.pos = Some(sp);
                it.angle = cand_ang;
            }
        }
        // Never place a harbor quay or naval yard inland away from water.
        it.pos.is_none()
    }

    /// Takes the first usable berth, trying the landmark's scale and then each smaller one, and at
    /// each scale every nudge off the shoreline over every berth.
    fn berth_on_harbor_shore(&mut self, it: &mut LandmarkItem<'s>, wf: &HarborWaterfront) {
        let i = it.i;
        let berths = sample_shore_berths(wf, it.s);
        let mut found = false;
        let nudges: &[f64] = if wf.is_ocean { &[1.0, 3.0, -1.0, 5.0, -3.0] } else { &[0.0, 2.0, -2.0, 4.0] };
        let mut sc_opt = Some(it.item.scale);
        while let Some(sc) = sc_opt {
            if found {
                break;
            }
            for &nudge in nudges {
                for b in &berths {
                    let px = b.p[0] + b.nx * nudge;
                    let py = b.p[1] + b.ny * nudge;
                    if !self.berth_is_usable(it, wf, sc, b, [px, py]) {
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
    }

    /// Whether a landmark of scale `sc` can berth at `p`: clear of river mouths, the station, other
    /// landmarks and streets, with dry ground behind it and water in front.
    fn berth_is_usable(&mut self, it: &LandmarkItem<'s>, wf: &HarborWaterfront, sc: InstitutionScale, b: &ShoreBerth, p: Pt) -> bool {
        let ctx = self.ctx;
        let [px, py] = p;
        let sc_size = scale_size_meters(sc, it.lm_spec.tile_anchor.footprint_scale_multiplier);
        // Keep ocean harbor quays clear of river mouths and rail station footprints
        if wf.is_ocean && !ctx.local_river_runs.is_empty() && ctx.is_in_river(px, py, 14.0) {
            return false;
        }
        if on_station_footprint(ctx.station.as_ref(), px, py, sc_size * 0.65, false) {
            return false;
        }
        if self.occupancy.overlaps(px, py, sc_size * 0.45, 2.0) {
            return false;
        }
        if !self.clear_of_streets(it.item.kind, sc, px, py, b.ang, it.lm_style, it.lm_spec) {
            return false;
        }
        // Verify berth actually sits on the water's edge (waterward side near water, landward side dry)
        if !ctx.is_dry(px - b.nx * 6.0, py - b.ny * 6.0, 0.0) {
            return false;
        }
        ctx.is_in_water(px + b.nx * 18.0, py + b.ny * 18.0, 0.0)
    }
}
