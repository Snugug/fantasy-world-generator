//! Landmark site clearance checks: water masks, city walls, incoming roads, rail corridors,
//! station footprints, street-outline clearance, ocean harbor margins, and river-bank distance.

use super::build_landmark_parts::{build_landmark_parts, LandmarkStyle, LandmarkSpot};
use super::place_city_landmarks::{LandmarkPlacer, LocalRings, WaterRingEntry};
use super::street_segment_index::{landmark_part_ring, LANDMARK_STREET_MARGIN_M};
use crate::core::{ArchitecturalStyle, InstitutionKind, InstitutionScale};
use crate::gen::architectural_styles::ArchitecturalStyleSpec;
use crate::gen::city::geom_helpers::{dist_point_to_segment_sq, point_in_poly, Pt};
use crate::gen::city::station_layout::on_station_footprint;
use crate::gen::city::street_networks::RailAnchorMode;

#[inline]
fn is_in_water_area_mask(x: f64, y: f64, e: &WaterRingEntry) -> bool {
    point_in_poly(x, y, e.ring) && !e.hole.is_some_and(|h| point_in_poly(x, y, h))
}

impl<'s, 'a> LandmarkPlacer<'s, 'a> {
    /// Returns whether `(x, y)` with footprint radius `r` is blocked by banks, rivers,
    /// spring sanctuary, water areas, walls, incoming roads, rail corridors, or the station.
    pub(super) fn is_blocked_spot(&self, x: f64, y: f64, r: f64) -> bool {
        let ctx = self.ctx;
        if !ctx.is_on_allowed_bank(x, y) {
            return true;
        }
        if ctx.has_rivers() && ctx.is_in_river(x, y, r * 0.65) {
            return true;
        }
        if let Some(sp) = ctx.spring_sanctuary {
            if crate::math::len2(x - sp.center[0], y - sp.center[1]) < sp.exclusion_radius_m + r {
                return true;
            }
        }
        if self.touches_water_area(x, y, r) {
            return true;
        }
        let wall_reach = r * 0.55;
        for s in &self.wall_segs {
            let reach = wall_reach + s[4];
            if dist_point_to_segment_sq(x, y, s[0], s[1], s[2], s[3]) <= reach * reach {
                return true;
            }
        }
        for road in &ctx.incoming_roads {
            let reach = road.width_m * 0.65 + r * 0.5;
            let reach_sq = reach * reach;
            for pi in 0..road.pts.len().saturating_sub(1) {
                let a = road.pts[pi];
                let b = road.pts[pi + 1];
                if dist_point_to_segment_sq(x, y, a[0], a[1], b[0], b[1]) <= reach_sq {
                    return true;
                }
            }
        }
        if self.near_rail_corridor(x, y, r) {
            return true;
        }
        // The station: its tracks, platforms, throats and goods yard.
        // r is 0.72 × the landmark's size; its parts reach up to about 0.95 × size from the centre.
        if on_station_footprint(ctx.station.as_ref(), x, y, r * 1.35 + 4.0, false) {
            return true;
        }
        false
    }

    /// Whether the spot or a point 0.75 r to any side of it lies in a water area.
    fn touches_water_area(&self, x: f64, y: f64, r: f64) -> bool {
        for e in &self.water_ring_entries {
            if x < e.bbox[0] - r || x > e.bbox[2] + r || y < e.bbox[1] - r || y > e.bbox[3] + r {
                continue;
            }
            if is_in_water_area_mask(x, y, e)
                || is_in_water_area_mask(x + r * 0.75, y, e)
                || is_in_water_area_mask(x - r * 0.75, y, e)
                || is_in_water_area_mask(x, y + r * 0.75, e)
                || is_in_water_area_mask(x, y - r * 0.75, e)
            {
                return true;
            }
        }
        false
    }

    /// Whether the spot is within the clearance of a railway line through the town.
    fn near_rail_corridor(&self, x: f64, y: f64, r: f64) -> bool {
        let ctx = self.ctx;
        let rail_clear_base = 20.0;
        for rail_pts in &ctx.deflected_rail_corridors {
            let reach = rail_clear_base + r * 0.65;
            let reach_sq = reach * reach;
            for pi in 0..rail_pts.len().saturating_sub(1) {
                let a = rail_pts[pi];
                let b = rail_pts[pi + 1];
                let min_x = if a[0] < b[0] { a[0] } else { b[0] };
                let max_x = if a[0] > b[0] { a[0] } else { b[0] };
                let min_y = if a[1] < b[1] { a[1] } else { b[1] };
                let max_y = if a[1] > b[1] { a[1] } else { b[1] };
                if x < min_x - reach || x > max_x + reach || y < min_y - reach || y > max_y + reach {
                    continue;
                }
                if dist_point_to_segment_sq(x, y, a[0], a[1], b[0], b[1]) <= reach_sq {
                    return true;
                }
            }
        }
        false
    }

    /// Origin-centered outline rings for a landmark style/kind/scale, cached across candidate checks.
    pub(super) fn local_of(
        &mut self,
        kind: InstitutionKind,
        scale: InstitutionScale,
        lm_style: ArchitecturalStyle,
        lm_spec: &'static ArchitecturalStyleSpec,
    ) -> &LocalRings {
        let ctx = self.ctx;
        self.local_rings.entry((lm_style, kind, scale)).or_insert_with(|| {
            let rings: Vec<Vec<Pt>> =
                build_landmark_parts(
                    kind, scale, ctx, LandmarkSpot { cx: 0.0, cy: 0.0, angle_rad: 0.0 }, RailAnchorMode::Terminus,
                    None, LandmarkStyle { style_override: Some(lm_style), style_spec_override: Some(lm_spec) },
                )
                    .iter()
                    .map(landmark_part_ring)
                    .collect();
            let mut reach = 0.0;
            for r in &rings {
                for p in r {
                    reach = f64::max(reach, crate::math::len2(p[0], p[1]));
                }
            }
            LocalRings { rings, reach }
        })
    }

    /// Maximum distance in meters that a landmark's parts reach from its center.
    pub(super) fn reach_of(
        &mut self,
        kind: InstitutionKind,
        scale: InstitutionScale,
        lm_style: ArchitecturalStyle,
        lm_spec: &'static ArchitecturalStyleSpec,
    ) -> f64 {
        self.local_of(kind, scale, lm_style, lm_spec).reach
    }

    /// Whether a landmark of this kind and scale placed at `(x, y)` with rotation `angle_rad`
    /// stands clear of every surface street.
    pub(super) fn clear_of_streets(
        &mut self,
        kind: InstitutionKind,
        scale: InstitutionScale,
        [x, y]: [f64; 2],
        angle_rad: f64,
        lm_style: ArchitecturalStyle,
        lm_spec: &'static ArchitecturalStyleSpec,
    ) -> bool {
        let reach = self.local_of(kind, scale, lm_style, lm_spec).reach;
        // Nothing within reach of any part: clear.
        if !self.street_index.near(x, y, reach + LANDMARK_STREET_MARGIN_M) {
            return true;
        }
        let c = f64::cos(angle_rad);
        let sn = f64::sin(angle_rad);
        let moved: Vec<Vec<Pt>> = self.local_rings[&(lm_style, kind, scale)]
            .rings
            .iter()
            .map(|r| r.iter().map(|p| [x + p[0] * c - p[1] * sn, y + p[0] * sn + p[1] * c]).collect())
            .collect();
        self.street_index.clear(&moved, LANDMARK_STREET_MARGIN_M)
    }

    /// Distance check to ocean waterfront so dry grain-processing landmarks (mill, granary, bakery)
    /// avoid damp salt-air ocean harbor blocks when inland ground is available.
    pub(super) fn is_near_ocean_harbor(&self, x: f64, y: f64, margin_m: f64) -> bool {
        let Some(wf) = self.ctx.harbor_waterfront.as_ref() else { return false };
        if !wf.is_ocean {
            return false;
        }
        let m_sq = margin_m * margin_m;
        if f64::powf(x - wf.anchor_point[0], 2.0) + f64::powf(y - wf.anchor_point[1], 2.0) < m_sq {
            return true;
        }
        let arc = &wf.shore_arc;
        let mut ai = 0;
        while ai + 1 < arc.len() {
            let a = arc[ai];
            let b = arc[ai + 1];
            if dist_point_to_segment_sq(x, y, a[0], a[1], b[0], b[1]) < m_sq {
                return true;
            }
            ai += 1;
        }
        false
    }

    /// Distance in meters from `(x, y)` to the nearest freshwater river bank (excluding ocean).
    pub(super) fn dist_to_freshwater_river_bank(&self, x: f64, y: f64) -> f64 {
        let ctx = self.ctx;
        if ctx.local_river_runs.is_empty() {
            return f64::INFINITY;
        }
        let mut best = f64::INFINITY;
        for run in &ctx.local_river_runs {
            let half_w = run.half_width_m;
            let mut pi = 0;
            while pi + 1 < run.pts.len() {
                let a = run.pts[pi];
                let b = run.pts[pi + 1];
                let d = dist_point_to_segment_sq(x, y, a[0], a[1], b[0], b[1]).sqrt() - half_w;
                if d < best {
                    best = d;
                }
                pi += 1;
            }
        }
        f64::max(0.0, best)
    }
}
