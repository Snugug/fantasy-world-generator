//! The wall circuits of a settlement: each ring trimmed into wall runs clear of water and
//! corridors, with its towers or bastions and the gatehouses of the outer circuit.

use super::build_wall_circuit_ring::{always_unwalled_styles_has, build_wall_circuit_ring};
use super::fort_nodes::{emit_wall_anchored_fort_nodes, CircuitSpec, GateState, WallRun};
use super::generate_walls_and_water_args::GenerateWallsAndWaterArgs;
use super::is_near_road_or_rail_corridor::{WallPolicy, WallsAndWaterIsNearRoadOrRailCorridor};
use crate::core::{ArchitecturalStyle, CityStreetTier, Prng, SettlementScaleBand, WallMaterial, WallTopology};
use crate::gen::city::geom_helpers::{segment_intersection, Pt};
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::street_networks::{RawStreetLine, StreetNetworkResult};
use crate::gen::city::style_profiles::{CityStyleProfile, WallShape};

/// What every wall circuit of the settlement is built with, and the running wall and fort ids.
struct WallCircuitBuilder<'b, 'c> {
    ctx: &'b CitySiteContext<'c>,
    profile: &'b CityStyleProfile,
    streets: &'b StreetNetworkResult,
    major_street_lines: &'b [&'b RawStreetLine],
    material: WallMaterial,
    wall_style_index: u32,
    is_ruined_circuit: bool,
    ruin_only_circuit: bool,
    is_bastion_style: bool,
    wall_id: u32,
    fort_id: u32,
}

/// The circuits to build, innermost first, by wall topology and ruin state.
fn circuit_specs(ruin_only_circuit: bool, scale_band: SettlementScaleBand, wall_topology: WallTopology, is_reoccupied_ruin: bool) -> Vec<CircuitSpec> {
    let cs = |scale: f64, rank: u32, thickness: f64| CircuitSpec { scale, rank, thickness };
    if ruin_only_circuit {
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
    }
}

impl WallCircuitBuilder<'_, '_> {
    /// Trim wall runs cleanly across rivers, ocean, lakes, unbridged banks, and road/rail corridors
    fn trace_wall_runs(&mut self, part: &mut WallsAndWaterIsNearRoadOrRailCorridor, c_spec: CircuitSpec, raw_loop: &[Pt]) {
        let (ctx, material, wall_style_index, is_ruined_circuit, ruin_only_circuit) =
            (self.ctx, self.material, self.wall_style_index, self.is_ruined_circuit, self.ruin_only_circuit);
        let wall_id = &mut self.wall_id;
        let mut wr = WallRun { run: Vec::new(), was_ok: false, last_x: 0.0, last_y: 0.0 };
        for seg in 0..raw_loop.len() - 1 {
            if is_ruined_circuit && (seg % 3 == 1 || (ruin_only_circuit && seg % 5 == 3)) {
                wr.flush_wall_run(&mut part.walls, wall_id, material, c_spec, wall_style_index, is_ruined_circuit);
                continue;
            }
            let a = raw_loop[seg];
            let b = raw_loop[seg + 1];
            let dx = b[0] - a[0];
            let dy = b[1] - a[1];
            let seg_len = crate::math::len2(dx, dy);
            let steps = f64::max(1.0, (seg_len / 22.0).ceil());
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
                    wr.flush_wall_run(&mut part.walls, wall_id, material, c_spec, wall_style_index, is_ruined_circuit);
                }
                s += 1.0;
            }
        }
        wr.flush_wall_run(&mut part.walls, wall_id, material, c_spec, wall_style_index, is_ruined_circuit);
    }

    /// A gatehouse wherever `l` crosses the wall loop.
    fn add_gates_at_crossings(&mut self, gs: &mut GateState, part: &mut WallsAndWaterIsNearRoadOrRailCorridor, l: &RawStreetLine, raw_loop: &[Pt], walls_start_idx: usize) {
        let ctx = self.ctx;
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
                    let seg_ang = f64::atan2(l.pts[ri + 1][1] - l.pts[ri][1], l.pts[ri + 1][0] - l.pts[ri][0]);
                    gs.add_gate(
                        ctx,
                        &part.walls[walls_start_idx..],
                        &mut part.fort_nodes,
                        &mut self.fort_id,
                        hit.x,
                        hit.y,
                        seg_ang,
                    );
                }
            }
        }
    }

    /// Gatehouses at exact intersections of incoming highways & major axes with outer wall circuit
    fn emit_gatehouses(&mut self, part: &mut WallsAndWaterIsNearRoadOrRailCorridor, c_spec: CircuitSpec, raw_loop: &[Pt], walls_start_idx: usize) {
        let (ctx, streets, major_street_lines) = (self.ctx, self.streets, self.major_street_lines);
        let (cx, cy, base_radius_m) = (part.cx, part.cy, part.base_radius_m);
        let mut gs = GateState { placed_gates: Vec::new(), material: self.material, thickness: c_spec.thickness, wall_style_index: self.wall_style_index };

        for l in major_street_lines {
            if l.tier != CityStreetTier::Arterial && l.tier != CityStreetTier::Causeway {
                continue;
            }
            self.add_gates_at_crossings(&mut gs, part, l, raw_loop, walls_start_idx);
        }
        if gs.placed_gates.is_empty() {
            for g in streets.gate_points.iter().take(4) {
                gs.add_gate(
                    ctx,
                    &part.walls[walls_start_idx..],
                    &mut part.fort_nodes,
                    &mut self.fort_id,
                    cx + f64::cos(g.angle_rad) * base_radius_m * c_spec.scale * 0.94,
                    cy + f64::sin(g.angle_rad) * base_radius_m * c_spec.scale * 0.94,
                    g.angle_rad,
                );
            }
        }
    }

    /// One circuit: its ring, its wall runs, its towers or bastions, and (outermost) its gatehouses.
    fn build_circuit(&mut self, part: &mut WallsAndWaterIsNearRoadOrRailCorridor, c_spec: CircuitSpec, rng: &mut Prng) {
        let (ctx, profile) = (self.ctx, self.profile);
        let pts = build_wall_circuit_ring(ctx, profile, c_spec.scale, rng);
        if pts.len() < 3 {
            return;
        }
        if c_spec.rank == 1 {
            part.outer_wall_ring = pts.clone();
            part.outer_wall_thickness = c_spec.thickness;
        }
        part.wall_radii.push(part.base_radius_m * c_spec.scale);

        let is_closed_loop = profile.wall_shape != WallShape::Semicircle;
        let mut raw_loop: Vec<Pt> = pts.clone();
        if is_closed_loop {
            raw_loop.push(pts[0]);
        }

        let walls_start_idx = part.walls.len();
        // Trim wall runs cleanly across rivers, ocean, lakes, unbridged banks, and road/rail corridors
        self.trace_wall_runs(part, c_spec, &raw_loop);

        // Anchor EVERY Bastion/Tower strictly onto realized CityWallSegment vertices (0 floating pentagons!)
        emit_wall_anchored_fort_nodes(
            &part.walls,
            walls_start_idx,
            &mut part.fort_nodes,
            &mut self.fort_id,
            part.cx,
            part.cy,
            c_spec.thickness,
            c_spec.rank,
            self.material,
            self.wall_style_index,
            self.is_bastion_style,
            self.is_ruined_circuit,
            self.ruin_only_circuit,
        );

        if c_spec.rank == 1 && !self.ruin_only_circuit {
            self.emit_gatehouses(part, c_spec, &raw_loop, walls_start_idx);
        }
    }
}

/// Builds every wall circuit the settlement's topology calls for, innermost first.
pub(super) fn build_wall_circuits(
    args: &mut GenerateWallsAndWaterArgs,
    part: &mut WallsAndWaterIsNearRoadOrRailCorridor,
    major_street_lines: &[&RawStreetLine],
    policy: WallPolicy,
) {
    let ctx = args.ctx;
    let (style, scale_band) = (part.style, part.scale_band);
    let style_spec = ctx.palimpsest.wall_style_spec();
    let wall_topology = part.settlement.physical_form.wall_topology;
    let WallPolicy { nomadic_can_wall, is_reoccupied_ruin, .. } = policy;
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
    let circuit_scales: Vec<CircuitSpec> = circuit_specs(ruin_only_circuit, scale_band, wall_topology, is_reoccupied_ruin);
    part.outer_wall_scale = circuit_scales[circuit_scales.len() - 1].scale;

    let is_bastion_style = style == ArchitecturalStyle::MedievalEuropean
        || style == ArchitecturalStyle::ClockworkAutomaton
        || style == ArchitecturalStyle::SubterraneanHold;

    let mut builder = WallCircuitBuilder {
        ctx,
        profile: args.profile,
        streets: args.streets,
        major_street_lines,
        material,
        wall_style_index: ctx.palimpsest.wall_style_index(),
        is_ruined_circuit: is_reoccupied_ruin,
        ruin_only_circuit,
        is_bastion_style,
        wall_id: 1,
        fort_id: 1,
    };
    for &c_spec in &circuit_scales {
        builder.build_circuit(part, c_spec, args.rng);
    }
}
