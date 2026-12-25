//! Post-Phase-3 global river-crossing guard & post-finalization global oxbow sweeping helpers
//! for `finalize_rivers.rs`.

use super::confluence_hydraulics::enforce_tributary_confluence_widths;
use super::confluence_join::{attach_acute_confluence_to_parent, ConfluenceResult};
use super::meander_resample::compute_slopes_and_widths_capped;
use super::oxbow_validate::{build_world_oxbow_context, OxbowSetting};
use super::river_grid::{prune_local_self_crossings, relax_sharp_bends, ExcisedOxbow, RiverSpatialGrid};
use super::finalize_rivers::EvolvedMainStem;
use super::terrain_surface::HydroSurface;
use crate::core::{River, RiverChannel, RiverMouthKind, RiverWaterPolygon};
use crate::gen::spline::Point2D;
use crate::jsb::Float32Array;
use rayon::prelude::*;
use rustc_hash::{FxHashMap, FxHashSet};

pub(super) struct PendingOxbows {
    pub(super) r_slot: usize,
    pub(super) oxbows: Vec<ExcisedOxbow>,
    pub(super) mouth_wid: i32,
    pub(super) estuary_lb: f64,
}

pub(super) fn unpack_river_pts(rv: &River) -> Vec<Point2D> {
    (0..rv.coordinates.len() / 2)
        .map(|k| [rv.coordinates[k * 2] as f64, rv.coordinates[k * 2 + 1] as f64])
        .collect()
}

/// What the post-Phase-3 crossing guard checks a stem against: the rivers finalized so far, the
/// grid they are registered in, and where each of their deltas starts.
pub(super) struct CrossingGuard<'a> {
    pub(super) surf: &'a HydroSurface<'a>,
    pub(super) finalized_grid: &'a RiverSpatialGrid,
    pub(super) rivers: &'a [River],
    pub(super) delta_apex_by_id: &'a FxHashMap<u32, usize>,
}

impl CrossingGuard<'_> {
    /// Guarantees ZERO post-Phase-3 interior crossings against `finalized_grid` (re-attaching
    /// tributaries if bend relaxation introduced a crossing, or converting any crossing ocean/lake
    /// stem cleanly into an acute confluence on the intercepted finalized river).
    /// Returns `false` if the river must be dropped because no crossing-free join exists.
    pub(super) fn enforce(
        &self,
        ev: &mut EvolvedMainStem,
        mouth_blends: &mut Vec<f64>,
        parent_slot_opt: Option<usize>,
        first_conf: Option<usize>,
    ) -> bool {
        if let (Some(p_slot), Some(cvi)) = (parent_slot_opt, ev.confluence_vertex_index) {
            self.reattach_if_crossing_parent(ev, mouth_blends, p_slot, cvi, first_conf)
        } else if let Some((_, hit_r, hit_v, is_stem)) = self.finalized_grid.find_first_crossing(&ev.pts) {
            self.join_intercepted_river(ev, mouth_blends, (hit_r, hit_v, is_stem), first_conf)
        } else {
            true
        }
    }

    /// Locks a tributary's last vertex onto its parent's confluence vertex `cvi` and, if bend
    /// relaxation left it crossing a finalized river, re-attaches it to the parent. Returns
    /// `false` if no crossing-free join exists.
    fn reattach_if_crossing_parent(
        &self,
        ev: &mut EvolvedMainStem,
        mouth_blends: &mut Vec<f64>,
        p_slot: usize,
        cvi: u32,
        first_conf: Option<usize>,
    ) -> bool {
        let (surf, finalized_grid, rivers) = (self.surf, self.finalized_grid, self.rivers);
        let p = &rivers[p_slot];
        let pv = (cvi as usize).min((p.coordinates.len() / 2).saturating_sub(1));
        if let Some(last) = ev.pts.last_mut() {
            *last = [p.coordinates[pv * 2] as f64, p.coordinates[pv * 2 + 1] as f64];
        }
        if finalized_grid.find_first_crossing_except(&ev.pts, Some(p_slot), pv).is_some() {
            let max_pv = self.delta_apex_by_id.get(&p.id).map(|a| a.saturating_sub(2));
            let Some(res) = attach_acute_confluence_to_parent(
                surf,
                finalized_grid,
                rivers,
                p_slot,
                pv,
                max_pv,
                &mut ev.pts,
                &mut ev.flux,
            ) else {
                return false;
            };
            ev.parent_river_id = Some(res.parent_river_id);
            ev.confluence_vertex_index = Some(res.confluence_vertex_index);
            self.resize_tributary_to_parent(ev, &res, first_conf);
            mouth_blends.resize(ev.pts.len(), 0.0);
            self.relax_reattached_tributary(ev, mouth_blends, &res);
        }
        true
    }

    /// Converts an ocean/lake stem that crosses a finalized river (`hit` = river slot, vertex,
    /// whether the main stem was hit) into an acute confluence on that river. Returns `false`
    /// if no crossing-free join exists.
    fn join_intercepted_river(
        &self,
        ev: &mut EvolvedMainStem,
        mouth_blends: &mut Vec<f64>,
        hit: (usize, usize, bool),
        first_conf: Option<usize>,
    ) -> bool {
        let (hit_r, hit_v, is_stem) = hit;
        let tr_id = self.rivers[hit_r].id;
        let max_pv = self.delta_apex_by_id.get(&tr_id).map(|a| a.saturating_sub(2));
        let hint = if is_stem { hit_v } else { max_pv.unwrap_or(1) };
        let Some(res) = attach_acute_confluence_to_parent(
            self.surf,
            self.finalized_grid,
            self.rivers,
            hit_r,
            hint,
            max_pv,
            &mut ev.pts,
            &mut ev.flux,
        ) else {
            return false;
        };
        ev.mouth_wid = -1;
        ev.mouth_kind = RiverMouthKind::Confluence;
        ev.parent_river_id = Some(res.parent_river_id);
        ev.confluence_vertex_index = Some(res.confluence_vertex_index);
        clamp_tributary_tail_flux(&mut ev.flux);
        self.resize_tributary_to_parent(ev, &res, first_conf);
        *mouth_blends = vec![0.0_f64; ev.pts.len()];
        self.relax_reattached_tributary(ev, mouth_blends, &res);
        true
    }

    /// Recomputes a re-attached tributary's slopes and widths, capping the widths at its new parent.
    fn resize_tributary_to_parent(&self, ev: &mut EvolvedMainStem, res: &ConfluenceResult, first_conf: Option<usize>) {
        let surf = self.surf;
        let (_, sl, mut wd) = compute_slopes_and_widths_capped(
            surf,
            &ev.pts,
            &ev.flux,
            ev.source_lake_wid.is_some(),
            first_conf,
        );
        enforce_tributary_confluence_widths(
            &self.rivers[res.parent_slot],
            res.confluence_vertex_index as usize,
            &mut wd,
            surf.map_width_km,
        );
        ev.slopes = sl;
        ev.widths = wd;
    }

    /// Prunes self-crossings and relaxes sharp bends on a re-attached tributary with its end
    /// locked on the parent, undoing both if they make it cross a finalized river.
    fn relax_reattached_tributary(&self, ev: &mut EvolvedMainStem, mouth_blends: &mut Vec<f64>, res: &ConfluenceResult) {
        let pre_pts = ev.pts.clone();
        let pre_f = ev.flux.clone();
        let pre_w = ev.widths.clone();
        let pre_b = mouth_blends.clone();
        prune_local_self_crossings(&mut ev.pts, &mut ev.flux, &mut ev.widths, mouth_blends);
        relax_sharp_bends(self.surf, &mut ev.pts, &mut ev.flux, &mut ev.widths, mouth_blends, 66.0);
        let pr = &self.rivers[res.parent_slot];
        let pv2 = (res.confluence_vertex_index as usize).min((pr.coordinates.len() / 2).saturating_sub(1));
        if let Some(last) = ev.pts.last_mut() {
            *last = [pr.coordinates[pv2 * 2] as f64, pr.coordinates[pv2 * 2 + 1] as f64];
        }
        if self.finalized_grid.find_first_crossing_except(&ev.pts, Some(res.parent_slot), pv2).is_some() {
            ev.pts = pre_pts;
            ev.flux = pre_f;
            ev.widths = pre_w;
            *mouth_blends = pre_b;
        }
        ev.slopes.resize(ev.pts.len(), 0.0005);
    }
}

fn clamp_tributary_tail_flux(flux: &mut [f64]) {
    let n = flux.len();
    if n < 3 {
        return;
    }
    let ref_i = n.saturating_sub(26);
    let cap = flux[ref_i] * 1.14;
    for k in (ref_i + 1)..n {
        if flux[k] > cap {
            flux[k] = cap;
        }
        if flux[k] < flux[k - 1] {
            flux[k] = flux[k - 1];
        }
    }
}

/// Sweeps all pending excised oxbows globally AFTER every river stem, channel, and water polygon
/// in the world is finalized so oxbows are 100% disjoint regardless of finalization order.
/// Each river's newest loops are worked into crescents together, as no crescent depends on
/// another; which of them are kept is then settled river by river, in order.
pub(super) fn sweep_all_pending_oxbows(
    surf: &HydroSurface<'_>,
    finalized_grid: &RiverSpatialGrid,
    rivers: &mut [River],
    dropped_slots: &FxHashSet<usize>,
    mut pending_oxbows: Vec<PendingOxbows>,
) {
    let (mut existing_polys, ocean_mouths, confluences) = build_world_oxbow_context(rivers);
    pending_oxbows.retain(|po| !dropped_slots.contains(&po.r_slot));
    let live_pts: Vec<Vec<Point2D>> = pending_oxbows.iter().map(|po| unpack_river_pts(&rivers[po.r_slot])).collect();
    let world = (&ocean_mouths[..], &confluences[..]);
    let settings: Vec<OxbowSetting<'_>> = pending_oxbows
        .iter()
        .zip(&live_pts)
        .map(|(po, live)| OxbowSetting::new(surf, live, finalized_grid, world, po.mouth_wid, po.estuary_lb))
        .collect();
    let newest: Vec<_> =
        settings.par_iter().zip(&pending_oxbows).map(|(setting, po)| setting.newest_crescents(&po.oxbows)).collect();
    for ((po, setting), newest) in pending_oxbows.iter().zip(&settings).zip(newest) {
        let ox_polys = setting.keep_disjoint(&po.oxbows, newest, &mut existing_polys);
        if !ox_polys.is_empty() {
            rivers[po.r_slot].water_polygons.get_or_insert_with(Vec::new).extend(ox_polys);
        }
    }
}

/// Smooths any post-branching/post-delta interior seam vertex that nudged `> 70°` while keeping
/// endpoints fixed and never introducing any crossing against `finalized_grid`.
pub(super) fn smooth_post_branching_seams(
    surf: &HydroSurface<'_>,
    finalized_grid: &RiverSpatialGrid,
    pts: &mut [Point2D],
) {
    for _ in 0..3 {
        for k in 1..pts.len().saturating_sub(1) {
            let (a, b, c) = (pts[k - 1], pts[k], pts[k + 1]);
            let m_lon = surf.m_per_deg_lon(b[1]);
            let (ax, ay) = ((b[0] - a[0]) * m_lon, (b[1] - a[1]) * surf.m_per_deg_lat);
            let (bx, by) = ((c[0] - b[0]) * m_lon, (c[1] - b[1]) * surf.m_per_deg_lat);
            let deg = ((ax * bx + ay * by) / (crate::math::len2(ax, ay).max(1.0) * crate::math::len2(bx, by).max(1.0)))
                .clamp(-1.0, 1.0)
                .acos()
                .to_degrees();
            if deg > 70.0 {
                let cand = [0.25 * a[0] + 0.50 * b[0] + 0.25 * c[0], 0.25 * a[1] + 0.50 * b[1] + 0.25 * c[1]];
                if !finalized_grid.crosses_any_river(a, cand, None, 0)
                    && !finalized_grid.crosses_any_river(cand, c, None, 0)
                {
                    pts[k] = cand;
                }
            }
        }
    }
}

/// Registers a finalized stem and ALL its finalized channels in `finalized_grid`, queues any
/// excised oxbows for global post-finalization sweeping, and packs the final `River` struct.
#[allow(clippy::too_many_arguments)]
pub(super) fn register_and_pack_river(
    ev: EvolvedMainStem,
    r_slot: usize,
    mouth_blends: Vec<f64>,
    mouth_opening_span: Option<[[f64; 2]; 2]>,
    source_opening_span: Option<[[f64; 2]; 2]>,
    all_channels: Vec<RiverChannel>,
    all_polys: Vec<RiverWaterPolygon>,
    finalized_grid: &mut RiverSpatialGrid,
    pending_oxbows: &mut Vec<PendingOxbows>,
) -> River {
    if !ev.excised_oxbows.is_empty() {
        let w_end = ev.widths.last().copied().unwrap_or(24.0);
        let estuary_lb = if ev.mouth_wid == 0 { (w_end * 40.0).clamp(4500.0, 14000.0) } else { 0.0 };
        pending_oxbows.push(PendingOxbows {
            r_slot,
            oxbows: ev.excised_oxbows,
            mouth_wid: ev.mouth_wid,
            estuary_lb,
        });
    }

    finalized_grid.insert_polyline(r_slot, &ev.pts);
    for ch in &all_channels {
        let ch_pts: Vec<Point2D> = (0..ch.coordinates.len() / 2)
            .map(|k| [ch.coordinates[k * 2] as f64, ch.coordinates[k * 2 + 1] as f64])
            .collect();
        finalized_grid.insert_channel_polyline(r_slot, &ch_pts);
    }

    let mut coords_f32 = Vec::with_capacity(ev.pts.len() * 2);
    for p in &ev.pts {
        coords_f32.push(p[0] as f32);
        coords_f32.push(p[1] as f32);
    }
    let emit_blends = ev.mouth_wid >= 0 || mouth_blends.iter().any(|&b| b > 0.005);

    River {
        id: ev.id,
        name: ev.name,
        coordinates: Float32Array::from(coords_f32),
        discharge_at_vertex: Float32Array::from(ev.flux.iter().map(|&v| v as f32).collect::<Vec<_>>()),
        width_meters_at_vertex: Some(Float32Array::from(ev.widths.iter().map(|&v| v as f32).collect::<Vec<_>>())),
        mouth_blend_at_vertex: if emit_blends {
            Some(Float32Array::from(mouth_blends.iter().map(|&v| v as f32).collect::<Vec<_>>()))
        } else {
            None
        },
        mouth_waterbody_id: ev.mouth_wid,
        mouth_kind: Some(ev.mouth_kind),
        mouth_opening_span,
        source_lake_waterbody_id: ev.source_lake_wid.map(|w| w as u32),
        source_opening_span,
        parent_river_id: ev.parent_river_id,
        confluence_vertex_index: ev.confluence_vertex_index,
        channels: if all_channels.is_empty() { None } else { Some(all_channels) },
        water_polygons: if all_polys.is_empty() { None } else { Some(all_polys) },
        pinned: false,
    }
}
