//! Port of packages/generator/src/city/peri-urban/clip-voronoi-cell.ts.

use super::build_peri_urban_belt_args::{ExtractiveKind, IndustrialRole, PeriUrbanBelt};
use super::collect_passing_routes::min_dist_to_segs;
use super::populate_orchard_canopies::{poly_perimeter, ClippedParcel};
use super::split_poly_across_segments::{clearance_boxes_of, push_poly_box, split_poly_across_segments};
use crate::core::{SettlementScaleBand, SettlementTerrainFeature};
use crate::gen::city::cadastral_fields::{
    clip_poly_outside_wall_segment, clip_polygon_half_plane, inset_convex_poly, polygon_stats,
};
use crate::gen::city::geom_helpers::Pt;
use crate::gen::city::station_layout::on_station_footprint;
use fmg_js::math;
use std::f64::consts::PI;

impl PeriUrbanBelt<'_, '_> {
    /// Gently trims wet shoreline corners inward toward dry ground; returns empty if still wet.
    /// (`trimPolyToDryLand(poly, marginM = 6)`.)
    pub fn trim_poly_to_dry_land(&self, poly: Vec<Pt>, margin_m: f64) -> Vec<Pt> {
        if poly.len() < 3 {
            return Vec::new();
        }
        let ctx = self.ctx;
        let mut cur = poly;
        for _pass in 0..3 {
            let st = polygon_stats(&cur);
            if !ctx.is_dry(st.cx, st.cy, margin_m) {
                return Vec::new();
            }
            let mut wet_idx: Option<usize> = None;
            for (i, v) in cur.iter().enumerate() {
                if !ctx.is_dry(v[0], v[1], margin_m) {
                    wet_idx = Some(i);
                    break;
                }
            }
            let Some(wet_idx) = wet_idx else { break };
            let wv = cur[wet_idx];
            // Binary-search the shoreline point between dry centroid and wet vertex, then clip cleanly inland!
            let mut lo = 0.0;
            let mut hi = 1.0;
            for _b in 0..7 {
                let mid = (lo + hi) * 0.5;
                let px = st.cx + (wv[0] - st.cx) * mid;
                let py = st.cy + (wv[1] - st.cy) * mid;
                if ctx.is_dry(px, py, margin_m + 2.0) {
                    lo = mid;
                } else {
                    hi = mid;
                }
            }
            let dx = st.cx - wv[0];
            let dy = st.cy - wv[1];
            let dl = math::hypot2(dx, dy);
            if dl < 1e-4 || lo < 0.15 {
                return Vec::new();
            }
            let clip_x = st.cx + (wv[0] - st.cx) * lo;
            let clip_y = st.cy + (wv[1] - st.cy) * lo;
            cur = clip_polygon_half_plane(&cur, clip_x, clip_y, dx / dl, dy / dl);
            if cur.len() < 3 {
                return Vec::new();
            }
        }
        if self.is_poly_strictly_dry(&cur, margin_m) {
            cur
        } else {
            Vec::new()
        }
    }

    pub fn poly_crosses_corridor(&self, poly: &[Pt]) -> bool {
        let n = poly.len();
        for i in 0..n {
            let a = poly[i];
            let b = poly[(i + 1) % n];
            if self.segment_crosses_corridor(a[0], a[1], b[0], b[1]) {
                return true;
            }
        }
        false
    }

    /// One parcel per call (`clipVoronoiCell(ci)`).
    fn clip_voronoi_cell(&mut self, ci: usize) {
        let ctx = self.ctx;
        let center = self.center;
        let seed = self.voronoi_cells[ci].seed.clone();
        let seed_ang = math::atan2(seed.y - center[1], seed.x - center[0]);
        let cos_r = math::cos(seed_ang);
        let sin_r = math::sin(seed_ang);

        let in_r = self.inner_r_at(seed_ang);
        let mut initial = clip_polygon_half_plane(
            &self.voronoi_cells[ci].poly,
            center[0] + cos_r * in_r,
            center[1] + sin_r * in_r,
            cos_r,
            sin_r,
        );
        if initial.len() < 3 {
            return;
        }

        // Strictly clip OUTSIDE every wall curtain segment so NO exterior parcel EVER has a wall running through it!
        if !self.wall_segs.is_empty() {
            let mut bx: Vec<f64> = Vec::with_capacity(4);
            push_poly_box(&initial, &mut bx);
            for wi in 0..self.wall_segs.len() {
                let o = wi * 4;
                let boxes = &self.wall_clip_boxes;
                // Same box test the clip opens with: a rejected wall segment leaves the parcel untouched.
                if bx[2] < boxes[o] || bx[0] > boxes[o + 1] || bx[3] < boxes[o + 2] || bx[1] > boxes[o + 3] {
                    continue;
                }
                let ws = self.wall_segs[wi];
                initial = clip_poly_outside_wall_segment(&initial, center[0], center[1], ws[0], ws[1], ws[2], ws[3], ws[4]);
                if initial.len() < 3 {
                    break;
                }
                bx.clear();
                push_poly_box(&initial, &mut bx);
            }
        }
        if initial.len() < 3 {
            return;
        }

        // Split across ALL roads, rivers, and rails preserving BOTH abutting halves!
        let pieces = split_poly_across_segments(initial, &self.corridor_segs, &self.corridor_split_boxes, 1200.0);

        for (pi, piece) in pieces.into_iter().enumerate() {
            let dry_raw = self.trim_poly_to_dry_land(piece, 6.0);
            if dry_raw.len() < 3 {
                continue;
            }
            let poly = inset_convex_poly(&dry_raw, 2.5);
            if poly.len() < 3 {
                continue;
            }
            if !self.is_poly_strictly_dry(&poly, 5.0) {
                continue;
            }
            if self.poly_crosses_corridor(&poly) {
                continue;
            }

            let stats = polygon_stats(&poly);
            if stats.area < 1800.0 {
                continue;
            }
            if stats.area / fmg_js::max(1.0, poly_perimeter(&poly)) < 8.5 {
                continue;
            }
            if on_station_footprint(ctx.station.as_ref(), stats.cx, stats.cy, 12.0, false) {
                continue;
            }

            // Belt-and-suspenders check: centroid and vertices must stay outside any outer wall curtain!
            let p_ang = math::atan2(stats.cy - center[1], stats.cx - center[0]);
            let p_rad = math::hypot2(stats.cx - center[0], stats.cy - center[1]);
            let p_wall_r = self.wall_r_at(p_ang);
            if p_wall_r > 0.0 && p_rad < p_wall_r + 4.0 {
                continue;
            }

            // Realistic railway geography: reject cramped trackside slivers and flag tight wedges between 2 rail lines!
            let rail_info = self.rail_proximity_info(stats.cx, stats.cy);
            if rail_info.min_dist < 42.0
                && (stats.area < 2600.0 || stats.area / fmg_js::max(1.0, poly_perimeter(&poly)) < 10.5)
            {
                continue;
            }

            let dist_river = min_dist_to_segs(stats.cx, stats.cy, &self.river_segs);
            let dist_road = min_dist_to_segs(stats.cx, stats.cy, &self.road_segs);
            self.clipped_cells.push(ClippedParcel {
                ci: ci * 8 + pi,
                seed: seed.clone(),
                raw_clipped: dry_raw,
                poly,
                stats,
                ang: p_ang,
                dist_river,
                dist_road,
                squeezed_between_rails: rail_info.squeezed_between_two_rails,
                orchard_cluster: None,
            });
        }
    }

    /// Part of `buildPeriUrbanBelt`: `trimPolyToDryLand`, `polyCrossesCorridor`, `wallClipBoxes`, `clippedCells`,
    /// `clipVoronoiCell`, `seismic` and what goes with them.
    pub fn clip_voronoi_cell_part(&mut self) {
        let ctx = self.ctx;
        let state = self.state;
        let settlement = self.settlement;
        self.wall_clip_boxes = clearance_boxes_of(&self.wall_segs);
        for ci in 0..self.voronoi_cells.len() {
            self.clip_voronoi_cell(ci);
        }
        // 5A. Reserve a realistic outer-uphill peri-urban Mine, Stone Quarry, or Saltworks for extractive settlements
        self.seismic = state.cells.seismic_hazard.get(self.cell_id).map_or(0.0, |v| *v as f64);
        self.has_tectonics = !state.tectonic_plates.is_empty();
        self.on_coast = settlement.physical_form.terrain_features.contains(&SettlementTerrainFeature::Harbor);
        let prod = &settlement.economy.production;
        let surplus = &settlement.economy.surplus_deficit;
        let sectors = &settlement.economy.sectors;
        let p = |k: &str| prod.get(k).copied().unwrap_or(0.0);
        let s = |k: &str| surplus.get(k).copied().unwrap_or(0.0);
        let sec = |k: &str| sectors.get(k).copied().unwrap_or(0.0);
        self.wants_gems = p("gems") > 0.04 || s("gems") > 0.02;
        self.wants_mine = self.wants_gems || s("ore") > 3.0 || p("ore") > 12.0 || sec("mining") >= 0.16;
        let wants_quarry =
            !self.wants_mine && (s("stone") > 10.0 || sec("quarrying") >= 0.14 || (self.elev >= 450.0 && self.has_bluffs));
        let wants_salt = !self.wants_mine && !wants_quarry && (s("salt") > 1.5 || p("salt") > 4.0);
        self.extractive_kind = if self.wants_mine {
            Some(ExtractiveKind::Mine)
        } else if wants_quarry {
            Some(ExtractiveKind::Quarry)
        } else if wants_salt {
            Some(ExtractiveKind::Salt)
        } else {
            None
        };
        self.extractive_cell_idx = -1;
        if let Some(extractive_kind) = self.extractive_kind {
            if !self.clipped_cells.is_empty() {
                let mut best_score = f64::NEG_INFINITY;
                let uphill_ang = ctx.contour_angle_rad + PI * 0.5;
                for (i, cell) in self.clipped_cells.iter().enumerate() {
                    if cell.squeezed_between_rails || cell.stats.area < 4200.0 {
                        continue;
                    }
                    // Strongly prefer outer rocky/uphill perimeter AWAY from the main inter-city highway!
                    let rf = cell.seed.ring_frac;
                    let outer_bonus = if rf >= 0.58 {
                        2.4
                    } else if rf >= 0.38 {
                        0.9
                    } else {
                        -1.2
                    };
                    let off_highway_bonus = if cell.dist_road >= 75.0 && cell.dist_road <= 280.0 {
                        1.1
                    } else if cell.dist_road < 50.0 {
                        -1.4
                    } else {
                        0.2
                    };
                    let river_pen = if cell.dist_river < 90.0 { -1.5 } else { 0.0 };
                    let slope_align = if extractive_kind == ExtractiveKind::Salt {
                        0.0
                    } else {
                        math::cos(cell.ang - uphill_ang) * 2.1
                    };
                    let area_bonus = fmg_js::min(1.0, cell.stats.area / 18_000.0);
                    let score = outer_bonus + off_highway_bonus + river_pen + slope_align + area_bonus;
                    if score > best_score {
                        best_score = score;
                        self.extractive_cell_idx = i as i64;
                    }
                }
            }
        }
        self.mine_center = if self.extractive_cell_idx >= 0 && self.extractive_kind == Some(ExtractiveKind::Mine) {
            let c = &self.clipped_cells[self.extractive_cell_idx as usize];
            Some([c.stats.cx, c.stats.cy])
        } else {
            None
        };
        // 5B. Reserve a dedicated Peri-Urban Industrial Quarter right outside city walls
        let n_cells = self.clipped_cells.len();
        let mut roles: Vec<Option<IndustrialRole>> = vec![None; n_cells];
        let wants_industrial_quarter = self.scale_band != SettlementScaleBand::Village
            || settlement.population >= 1800.0
            || p("metalware") > 2.0
            || p("leatherwork") > 2.0
            || p("pottery") > 3.0;
        let ext = self.extractive_cell_idx;
        // Tight wedges squeezed between two converging rail lines near town become Railside Timber & Coal Yards
        let mut rail_yard_placed = false;
        for (i, cell) in self.clipped_cells.iter().enumerate() {
            if !cell.squeezed_between_rails || i as i64 == ext {
                continue;
            }
            if !rail_yard_placed && cell.seed.ring_frac < 0.48 && cell.stats.area >= 2600.0 {
                roles[i] = Some(IndustrialRole::RailYard);
                rail_yard_placed = true;
            }
        }
        if wants_industrial_quarter && n_cells > 2 {
            // 1) Downstream riverbank tannery & dyeworks quarter (keeps foul runoff out of town)
            if !self.river_segs.is_empty() {
                let mut best_tan_idx: Option<usize> = None;
                let mut best_tan_score = f64::NEG_INFINITY;
                for (i, cell) in self.clipped_cells.iter().enumerate() {
                    if i as i64 == ext || roles[i].is_some() {
                        continue;
                    }
                    if cell.squeezed_between_rails || cell.seed.ring_frac >= 0.42 || cell.dist_river > 120.0 {
                        continue;
                    }
                    let score = (1.0 - cell.seed.ring_frac) * 2.0
                        + (120.0 - cell.dist_river) * 0.02
                        + if cell.dist_road < 140.0 { 0.6 } else { 0.0 };
                    if score > best_tan_score {
                        best_tan_score = score;
                        best_tan_idx = Some(i);
                    }
                }
                if let Some(i) = best_tan_idx {
                    roles[i] = Some(IndustrialRole::Tannery);
                }
            }
            // 2) Outer-wall kilns, foundry & sawmill quarter (fire/smoke hazard kept outside urban walls)
            let mut best_ind_idx: Option<usize> = None;
            let mut best_ind_score = f64::NEG_INFINITY;
            for (i, cell) in self.clipped_cells.iter().enumerate() {
                if i as i64 == ext || roles[i].is_some() {
                    continue;
                }
                if cell.squeezed_between_rails || cell.seed.ring_frac >= 0.42 || cell.stats.area < 3200.0 {
                    continue;
                }
                let score = (1.0 - cell.seed.ring_frac) * 2.0 + if cell.dist_road < 110.0 { 1.2 } else { 0.2 };
                if score > best_ind_score {
                    best_ind_score = score;
                    best_ind_idx = Some(i);
                }
            }
            if let Some(i) = best_ind_idx {
                roles[i] = Some(IndustrialRole::KilnFoundry);
            }
        }
        self.industrial_cell_roles = roles;
    }
}
