//! Port of packages/generator/src/city/walls-and-water/is-near-road-or-rail-corridor.ts.

use super::build_wall_circuit_ring::{always_unwalled_styles_has, build_wall_circuit_ring, WaterAreaMask};
use super::fort_nodes::{emit_wall_anchored_fort_nodes, CircuitSpec, GateState, WallRun};
use super::generate_walls_and_water_args::GenerateWallsAndWaterArgs;
use crate::core::{
    AdministrativeTier, ArchitecturalStyle, ArchitectureLayeringMode, Biome, CityFortNode, CityStreetTier, CityWallSegment,
    CityWaterArea, CityWaterLine, ManmadeWaterFeature, Settlement, SettlementScaleBand, SettlementTerrainFeature,
    WallMaterial, WallTopology,
};
use crate::gen::city::geom_helpers::{dist_point_to_segment_sq, segment_intersection, Pt};
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::station_layout::on_station_footprint;
use crate::gen::city::street_networks::RawStreetLine;
use crate::gen::city::style_profiles::WallShape;
use fmg_js::math;

/// What `wallsAndWaterIsNearRoadOrRailCorridor` returns: the locals of `generateWallsAndWater` the
/// later parts share (the `now` boxes are plain fields).
pub struct WallsAndWaterIsNearRoadOrRailCorridor<'a, 'c> {
    pub ctx: &'a CitySiteContext<'c>,
    pub allow_walls: bool,
    pub base_radius_m: f64,
    pub biome: Biome,
    pub cx: f64,
    pub cy: f64,
    pub fort_nodes: Vec<CityFortNode>,
    pub outer_wall_scale: f64,
    pub outer_wall_thickness: f64,
    pub outer_wall_ring: Vec<Pt>,
    pub primary_axis_rad: f64,
    pub scale_band: SettlementScaleBand,
    pub settlement: &'c Settlement,
    pub style: ArchitecturalStyle,
    pub terrain_features: &'c [SettlementTerrainFeature],
    pub wall_radii: Vec<f64>,
    pub walls: Vec<CityWallSegment>,
    pub water_area_id: u32,
    pub water_area_rings: Vec<WaterAreaMask>,
    pub water_areas: Vec<CityWaterArea>,
    pub water_features: &'c [ManmadeWaterFeature],
    pub water_line_id: u32,
    pub water_lines: Vec<CityWaterLine>,
    /// [ax, ay, bx, by, minX, minY, maxX, maxY, extraClearanceM]
    major_segs: Vec<[f64; 9]>,
}

impl WallsAndWaterIsNearRoadOrRailCorridor<'_, '_> {
    pub fn is_near_road_or_rail_corridor(&self, x: f64, y: f64, clearance_m: f64) -> bool {
        if on_station_footprint(self.ctx.station.as_ref(), x, y, clearance_m, false) {
            return true;
        }
        for s in &self.major_segs {
            let eff_clear = clearance_m + s[8];
            if x < s[4] - eff_clear || x > s[6] + eff_clear || y < s[5] - eff_clear || y > s[7] + eff_clear {
                continue;
            }
            if dist_point_to_segment_sq(x, y, s[0], s[1], s[2], s[3]) <= eff_clear * eff_clear {
                return true;
            }
        }
        false
    }
}

fn seg_entry(ax: f64, ay: f64, bx: f64, by: f64, extra: f64) -> [f64; 9] {
    [
        ax,
        ay,
        bx,
        by,
        if ax < bx { ax } else { bx },
        if ay < by { ay } else { by },
        if ax > bx { ax } else { bx },
        if ay > by { ay } else { by },
        extra,
    ]
}

/// Part of `generateWallsAndWater`: `settlement`, `scaleBand`, `center`, `baseRadiusM`, `primaryAxisRad`, `biome` and what goes with them.
pub fn walls_and_water_is_near_road_or_rail_corridor<'a, 'c>(
    args: &mut GenerateWallsAndWaterArgs<'a, 'c>,
) -> WallsAndWaterIsNearRoadOrRailCorridor<'a, 'c> {
    let ctx: &'a CitySiteContext<'c> = args.ctx;
    let profile = args.profile;
    let streets = args.streets;
    let settlement: &'c Settlement = ctx.settlement;
    let scale_band = ctx.scale_band;
    let center = ctx.center;
    let base_radius_m = ctx.base_radius_m;
    let primary_axis_rad = ctx.primary_axis_rad;
    let biome = ctx.biome;
    let style = ctx.palimpsest.wall_style();
    let style_spec = ctx.palimpsest.wall_style_spec();
    let wall_style_index = ctx.palimpsest.wall_style_index();
    let wall_topology = settlement.physical_form.wall_topology;
    let terrain_features: &'c [SettlementTerrainFeature] = &settlement.physical_form.terrain_features;
    let water_features: &'c [ManmadeWaterFeature] = &settlement.physical_form.water_features;
    let [cx, cy] = center;
    // 1. Fortifications obeying scale, style, river channels, and road/rail gate corridors
    let nomadic_can_wall = style != ArchitecturalStyle::Nomadic
        || (settlement.administrative_tier == AdministrativeTier::Capital
            && (scale_band == SettlementScaleBand::City || scale_band == SettlementScaleBand::Metropolis));
    let is_reoccupied_ruin =
        ctx.palimpsest.layering_mode == ArchitectureLayeringMode::ReoccupiedRuin && ctx.palimpsest.substrate_style.is_some();
    let allow_walls = (scale_band != SettlementScaleBand::Village
        && !always_unwalled_styles_has(style)
        && wall_topology != WallTopology::Unwalled
        && nomadic_can_wall)
        || is_reoccupied_ruin;
    let mut wall_id: u32 = 1;
    let mut fort_id: u32 = 1;
    let outer_wall_scale = 0.78;
    let major_street_lines: Vec<&RawStreetLine> = streets
        .raw_lines
        .iter()
        .filter(|l| {
            l.rail_crossing.is_none()
                && (l.tier == CityStreetTier::Arterial || l.tier == CityStreetTier::Causeway || l.tier == CityStreetTier::RailSpur)
        })
        .collect();
    let mut major_segs: Vec<[f64; 9]> = Vec::new();
    for l in &major_street_lines {
        let extra_clear = if l.tier == CityStreetTier::RailSpur { 7.0 } else { 0.0 };
        for i in 0..l.pts.len().saturating_sub(1) {
            major_segs.push(seg_entry(l.pts[i][0], l.pts[i][1], l.pts[i + 1][0], l.pts[i + 1][1], extra_clear));
        }
    }
    for r_pts in &ctx.deflected_rail_corridors {
        for i in 0..r_pts.len().saturating_sub(1) {
            major_segs.push(seg_entry(r_pts[i][0], r_pts[i][1], r_pts[i + 1][0], r_pts[i + 1][1], 9.0));
        }
    }
    let mut part = WallsAndWaterIsNearRoadOrRailCorridor {
        ctx,
        allow_walls,
        base_radius_m,
        biome,
        cx,
        cy,
        fort_nodes: Vec::new(),
        outer_wall_scale,
        outer_wall_thickness: 8.0,
        outer_wall_ring: Vec::new(),
        primary_axis_rad,
        scale_band,
        settlement,
        style,
        terrain_features,
        wall_radii: Vec::new(),
        walls: Vec::new(),
        // 2. City Waterworks (harbors, quays, moats, baray, stepwell, chinampa, aguada, tidal, aqueduct)
        water_area_id: 1,
        water_area_rings: Vec::new(),
        water_areas: Vec::new(),
        water_features,
        water_line_id: 1,
        water_lines: Vec::new(),
        major_segs,
    };
    if allow_walls {
        let material = if style_spec.wall_material == WallMaterial::None {
            WallMaterial::AshlarMasonry
        } else {
            style_spec.wall_material
        };
        let ruin_only_circuit = is_reoccupied_ruin
            && (scale_band == SettlementScaleBand::Village
                || always_unwalled_styles_has(style)
                || wall_topology == WallTopology::Unwalled
                || !nomadic_can_wall);
        let cs = |scale: f64, rank: u32, thickness: f64| CircuitSpec { scale, rank, thickness };
        let circuit_scales: Vec<CircuitSpec> = if ruin_only_circuit {
            if scale_band == SettlementScaleBand::Village {
                vec![cs(0.68, 1, 6.2)]
            } else {
                vec![cs(0.42, 2, 7.5), cs(0.76, 1, 8.5)]
            }
        } else if wall_topology == WallTopology::ConcentricRings {
            vec![cs(0.38, 3, 6.5), cs(0.60, 2, 7.5), cs(0.80, 1, 9.0)]
        } else if wall_topology == WallTopology::WardWalls {
            vec![cs(0.45, 2, 6.5), cs(0.78, 1, 8.5)]
        } else if is_reoccupied_ruin {
            vec![cs(0.44, 2, 7.2), cs(0.78, 1, 8.5)]
        } else {
            vec![cs(0.78, 1, 8.0)]
        };
        part.outer_wall_scale = circuit_scales[circuit_scales.len() - 1].scale;

        let is_bastion_style = style == ArchitecturalStyle::MedievalEuropean
            || style == ArchitecturalStyle::ClockworkAutomaton
            || style == ArchitecturalStyle::SubterraneanHold;

        for &c_spec in &circuit_scales {
            let pts = build_wall_circuit_ring(ctx, profile, c_spec.scale, args.rng);
            if pts.len() < 3 {
                continue;
            }
            if c_spec.rank == 1 {
                part.outer_wall_ring = pts.clone();
                part.outer_wall_thickness = c_spec.thickness;
            }
            part.wall_radii.push(base_radius_m * c_spec.scale);

            let is_closed_loop = profile.wall_shape != WallShape::Semicircle;
            let mut raw_loop: Vec<Pt> = pts.clone();
            if is_closed_loop {
                raw_loop.push(pts[0]);
            }

            let walls_start_idx = part.walls.len();
            // Trim wall runs cleanly across rivers, ocean, lakes, unbridged banks, and road/rail corridors
            let mut wr = WallRun { run: Vec::new(), was_ok: false, last_x: 0.0, last_y: 0.0 };
            let is_ruined_circuit = is_reoccupied_ruin;
            for seg in 0..raw_loop.len() - 1 {
                if is_ruined_circuit && (seg % 3 == 1 || (ruin_only_circuit && seg % 5 == 3)) {
                    wr.flush_wall_run(&mut part.walls, &mut wall_id, material, c_spec, wall_style_index, is_ruined_circuit);
                    continue;
                }
                let a = raw_loop[seg];
                let b = raw_loop[seg + 1];
                let dx = b[0] - a[0];
                let dy = b[1] - a[1];
                let seg_len = math::hypot2(dx, dy);
                let steps = fmg_js::max(1.0, (seg_len / 22.0).ceil());
                let mut s = if seg == 0 { 0.0 } else { 1.0 };
                while s <= steps {
                    let t = s / steps;
                    let px = a[0] + dx * t;
                    let py = a[1] + dy * t;
                    let ok = !ctx.is_in_water(px, py, 7.0)
                        && ctx.is_on_allowed_bank(px, py)
                        && !part.is_near_road_or_rail_corridor(px, py, 13.0);
                    if ok {
                        if !wr.was_ok || s == steps {
                            wr.run.push([px, py]);
                        }
                        wr.was_ok = true;
                        wr.last_x = px;
                        wr.last_y = py;
                    } else {
                        wr.flush_wall_run(&mut part.walls, &mut wall_id, material, c_spec, wall_style_index, is_ruined_circuit);
                    }
                    s += 1.0;
                }
            }
            wr.flush_wall_run(&mut part.walls, &mut wall_id, material, c_spec, wall_style_index, is_ruined_circuit);

            // Anchor EVERY Bastion/Tower strictly onto realized CityWallSegment vertices (0 floating pentagons!)
            emit_wall_anchored_fort_nodes(
                &part.walls,
                walls_start_idx,
                &mut part.fort_nodes,
                &mut fort_id,
                cx,
                cy,
                c_spec.thickness,
                c_spec.rank,
                material,
                wall_style_index,
                is_bastion_style,
                is_ruined_circuit,
                ruin_only_circuit,
            );

            // Gatehouses at exact intersections of incoming highways & major axes with outer wall circuit
            if c_spec.rank == 1 && !ruin_only_circuit {
                let mut gs = GateState { placed_gates: Vec::new(), material, thickness: c_spec.thickness, wall_style_index };

                for l in &major_street_lines {
                    if l.tier != CityStreetTier::Arterial && l.tier != CityStreetTier::Causeway {
                        continue;
                    }
                    for wi in 0..raw_loop.len() - 1 {
                        let wa = raw_loop[wi];
                        let wb = raw_loop[wi + 1];
                        for ri in 0..l.pts.len().saturating_sub(1) {
                            let hit = segment_intersection(
                                wa[0],
                                wa[1],
                                wb[0],
                                wb[1],
                                l.pts[ri][0],
                                l.pts[ri][1],
                                l.pts[ri + 1][0],
                                l.pts[ri + 1][1],
                            );
                            if let Some(hit) = hit {
                                let seg_ang = math::atan2(l.pts[ri + 1][1] - l.pts[ri][1], l.pts[ri + 1][0] - l.pts[ri][0]);
                                gs.add_gate(
                                    ctx,
                                    &part.walls[walls_start_idx..],
                                    &mut part.fort_nodes,
                                    &mut fort_id,
                                    hit.x,
                                    hit.y,
                                    seg_ang,
                                );
                            }
                        }
                    }
                }
                if gs.placed_gates.is_empty() {
                    for g in streets.gate_points.iter().take(4) {
                        gs.add_gate(
                            ctx,
                            &part.walls[walls_start_idx..],
                            &mut part.fort_nodes,
                            &mut fort_id,
                            cx + math::cos(g.angle_rad) * base_radius_m * c_spec.scale * 0.94,
                            cy + math::sin(g.angle_rad) * base_radius_m * c_spec.scale * 0.94,
                            g.angle_rad,
                        );
                    }
                }
            }
        }
    }
    part
}
