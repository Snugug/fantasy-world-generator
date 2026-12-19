//! Port of packages/generator/src/city/wards-and-blocks/step2.ts: the railway right-of-way greenway
//! with its trackside trees, and the station's platform ground.

use super::partition_city_wards_args::PartitionCityWardsArgs;
use super::seeds::{plain_ground_area, PartitionCityWardsSeeds};
use crate::core::{encode_meter_ring, ArchitecturalStyle, CityGroundArea, CityGroundKind, Prng};
use crate::gen::city::geom_helpers::{ensure_closed_unique_ring, point_in_poly, regular_poly, Pt};
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::station_layout::{on_station_footprint, StationPlatformKind};

const HALF_W: f64 = 21.0;
const MAX_RAIL_TREES: u32 = 40;

/// The state `pushRibbon` closes over.
struct RibbonState<'a, 'b, 'c> {
    ctx: &'a CitySiteContext<'c>,
    rng: &'b mut Prng,
    base_poly: &'b [Pt],
    ground_areas: &'b mut Vec<CityGroundArea>,
    ground_id: &'b mut u32,
    primary_ward_id: String,
    lush_vegetation: bool,
    rail_tree_count: u32,
}

impl RibbonState<'_, '_, '_> {
    /// The grassed embankment strip along `run`, then the trees along its edges.
    fn push_ribbon(&mut self, run: &[Pt]) {
        let ctx = self.ctx;
        if run.len() < 2 {
            return;
        }
        let Some(ribbon) = self.embankment_outline(run) else { return };
        let valid_ribbon = ensure_closed_unique_ring(&ribbon, 30.0);
        if let Some(valid_ribbon) = valid_ribbon {
            self.ground_areas.push(plain_ground_area(
                *self.ground_id,
                CityGroundKind::Park,
                self.primary_ward_id.clone(),
                encode_meter_ring(&valid_ribbon),
                2,
                9,
                Some(ctx.style_index),
            ));
            *self.ground_id += 1;
        }

        // Organic trackside hedgerow/tree clusters along the cleared embankment edges (capped to keep tile polygon fills fast)
        if self.lush_vegetation && self.rail_tree_count < MAX_RAIL_TREES {
            self.push_trackside_trees(run);
        }
    }

    /// The outline of the embankment strip: the left edge out and the right edge back, or `None`
    /// when the run has fewer than two usable points.
    fn embankment_outline(&self, run: &[Pt]) -> Option<Vec<Pt>> {
        let ctx = self.ctx;
        let half_w = HALF_W;
        let mut left_pts: Vec<Pt> = Vec::with_capacity(run.len());
        let mut right_pts: Vec<Pt> = Vec::with_capacity(run.len());
        for i in 0..run.len() {
            let prev = run[i.saturating_sub(1)];
            let curr = run[i];
            let next = run[(run.len() - 1).min(i + 1)];
            let mut tx = next[0] - prev[0];
            let mut ty = next[1] - prev[1];
            let t_len = crate::math::len2(tx, ty);
            if t_len < 1e-4 {
                continue;
            }
            tx /= t_len;
            ty /= t_len;
            let nx = -ty;
            let ny = tx;

            // Pull embankment edge back slightly if it would touch water
            let mut l_w = half_w;
            let mut r_w = half_w;
            if ctx.is_in_water(curr[0] + nx * l_w, curr[1] + ny * l_w, 2.0) {
                l_w = if ctx.is_in_water(curr[0] + nx * (half_w * 0.5), curr[1] + ny * (half_w * 0.5), 2.0) {
                    4.0
                } else {
                    half_w * 0.5
                };
            }
            if ctx.is_in_water(curr[0] - nx * r_w, curr[1] - ny * r_w, 2.0) {
                r_w = if ctx.is_in_water(curr[0] - nx * (half_w * 0.5), curr[1] - ny * (half_w * 0.5), 2.0) {
                    4.0
                } else {
                    half_w * 0.5
                };
            }
            left_pts.push([curr[0] + nx * l_w, curr[1] + ny * l_w]);
            right_pts.push([curr[0] - nx * r_w, curr[1] - ny * r_w]);
        }
        if left_pts.len() < 2 {
            return None;
        }
        let mut ribbon: Vec<Pt> = left_pts;
        ribbon.extend(right_pts.iter().rev());
        Some(ribbon)
    }

    /// Tree crowns every 68 m along `run`, on alternating edges of the embankment and clear of the
    /// station.
    fn push_trackside_trees(&mut self, run: &[Pt]) {
        let ctx = self.ctx;
        let half_w = HALF_W;
        let mut accum = 24.0;
        let mut side_step: u32 = 0;
        let mut i = 0;
        while i + 1 < run.len() && self.rail_tree_count < MAX_RAIL_TREES {
            let a = run[i];
            let b = run[i + 1];
            let dx = b[0] - a[0];
            let dy = b[1] - a[1];
            let seg_len = crate::math::len2(dx, dy);
            if seg_len < 1e-3 {
                i += 1;
                continue;
            }
            let ux = dx / seg_len;
            let uy = dy / seg_len;
            let nx = -uy;
            let ny = ux;
            let mut pos_along = accum;
            while pos_along <= seg_len && self.rail_tree_count < MAX_RAIL_TREES {
                let mx = a[0] + ux * pos_along;
                let my = a[1] + uy * pos_along;
                let near_station = on_station_footprint(ctx.station.as_ref(), mx, my, half_w + 16.0, false);
                if !near_station {
                    let side = if side_step % 2 == 0 { 1.0 } else { -1.0 };
                    side_step += 1;
                    let edge_off = half_w - 6.5 + self.rng.range(-2.5, 2.5);
                    let tx = mx + nx * edge_off * side;
                    let ty = my + ny * edge_off * side;
                    if point_in_poly(tx, ty, self.base_poly) && ctx.is_dry(tx, ty, 7.0) {
                        let crown_r = self.rng.range(9.5, 14.5);
                        let rot = self.rng.range(0.0, 1.5);
                        self.ground_areas.push(plain_ground_area(
                            *self.ground_id,
                            CityGroundKind::CanopyZone,
                            self.primary_ward_id.clone(),
                            encode_meter_ring(&regular_poly(6.0, crown_r, rot, tx, ty)),
                            3,
                            10,
                            None,
                        ));
                        *self.ground_id += 1;
                        self.rail_tree_count += 1;
                    }
                }
                pos_along += 68.0;
            }
            accum = pos_along - seg_len;
            i += 1;
        }
    }
}

/// Part of `partitionCityWards`: the ground along the railway and under the station.
pub fn push_rail_and_station_ground(args: &mut PartitionCityWardsArgs, seeds_part: &mut PartitionCityWardsSeeds) {
    push_rail_greenways(args, seeds_part);
    push_station_platform_ground(args.ctx, seeds_part);
}

/// Eminent-domain railway right-of-way greenway & trackside vegetation along deflected rail corridors
fn push_rail_greenways(args: &mut PartitionCityWardsArgs, seeds_part: &mut PartitionCityWardsSeeds) {
    let ctx = args.ctx;
    let source_wards = &ctx.settlement.wards;
    if ctx.deflected_rail_corridors.is_empty() || ctx.style == ArchitecturalStyle::SubterraneanHold {
        return;
    }
    let primary_ward_id = source_wards.first().map(|w| w.id.clone()).unwrap_or_else(|| "ward-0".to_string());
    let half_w = HALF_W;
    let biome_str = ctx.biome.as_str();
    let lush_vegetation = !biome_str.contains("desert")
        && !biome_str.contains("tundra")
        && !biome_str.contains("ice")
        && !biome_str.contains("glacier")
        && !biome_str.contains("barren")
        && !biome_str.contains("snow");

    let mut st = RibbonState {
        ctx,
        rng: &mut *args.rng,
        base_poly: &seeds_part.base_poly,
        ground_areas: &mut seeds_part.ground_areas,
        ground_id: &mut seeds_part.ground_id,
        primary_ward_id,
        lush_vegetation,
        rail_tree_count: 0,
    };

    for corr_pts in &ctx.deflected_rail_corridors {
        let mut current_run: Vec<Pt> = Vec::new();
        for &p in corr_pts.iter() {
            // The embankment greenway stops where the station (platforms, throats, yard) begins.
            let inside_dry = point_in_poly(p[0], p[1], st.base_poly)
                && ctx.is_dry(p[0], p[1], 6.0)
                && !on_station_footprint(ctx.station.as_ref(), p[0], p[1], half_w + 6.0, false);
            if inside_dry {
                if let Some(&prev) = current_run.last() {
                    let mid_x = (prev[0] + p[0]) * 0.5;
                    let mid_y = (prev[1] + p[1]) * 0.5;
                    if !ctx.is_dry(mid_x, mid_y, 5.0) {
                        st.push_ribbon(&current_run);
                        current_run.clear();
                    }
                }
                current_run.push(p);
            } else if !current_run.is_empty() {
                st.push_ribbon(&current_run);
                current_run.clear();
            }
        }
        if !current_run.is_empty() {
            st.push_ribbon(&current_run);
        }
    }
}

/// Station platforms, the terminus concourse, loading banks and cattle docks, and the engine
/// turntable's pit (tone 3) (station-layout.ts).
fn push_station_platform_ground(ctx: &CitySiteContext, seeds_part: &mut PartitionCityWardsSeeds) {
    let source_wards = &ctx.settlement.wards;
    let Some(station) = ctx.station.as_ref() else { return };
    let ward_id = source_wards.first().map(|w| w.id.as_str()).unwrap_or("ward-0");
    for p in &station.platforms {
        let Some(ring) = ensure_closed_unique_ring(&p.ring, 2.0) else { continue };
        let tone = match p.kind {
            StationPlatformKind::Side | StationPlatformKind::Island => 0,
            StationPlatformKind::Concourse => 1,
            StationPlatformKind::TurntablePit => 3,
            _ => 2,
        };
        seeds_part.ground_areas.push(plain_ground_area(
            seeds_part.ground_id,
            CityGroundKind::Platform,
            ward_id.to_string(),
            encode_meter_ring(&ring),
            tone,
            7,
            Some(ctx.style_index),
        ));
        seeds_part.ground_id += 1;
    }
}
