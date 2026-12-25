//! Wall-run flushing, gatehouse placement, and wall-anchored bastion/tower fort-node emission
//! ensuring ZERO floating detached fort nodes.

use crate::core::{
    dequantize_city_meters, encode_meter_polyline, encode_meter_ring, CityFortNode, CityFortNodeKind, CityWallSegment,
    WallMaterial,
};
use crate::gen::city::geom_helpers::{
    dist_point_to_segment_sq, ensure_closed_unique_ring, polyline_length, rect_poly, regular_poly, Pt,
};
use crate::gen::city::site_context::CitySiteContext;

#[derive(Clone, Copy)]
pub(crate) struct CircuitSpec {
    pub scale: f64,
    pub rank: u32,
    pub thickness: f64,
}

pub(crate) struct WallRun {
    pub run: Vec<Pt>,
    pub was_ok: bool,
    pub last_x: f64,
    pub last_y: f64,
}

impl WallRun {
    pub(crate) fn flush_wall_run(
        &mut self,
        walls: &mut Vec<CityWallSegment>,
        wall_id: &mut u32,
        material: WallMaterial,
        c_spec: CircuitSpec,
        wall_style_index: u32,
        is_ruined_circuit: bool,
    ) {
        if self.was_ok && !self.run.is_empty() {
            let tail = self.run[self.run.len() - 1];
            if crate::math::len2(self.last_x - tail[0], self.last_y - tail[1]) >= 1.0 {
                self.run.push([self.last_x, self.last_y]);
            }
        }
        if self.run.len() >= 2 {
            walls.push(CityWallSegment {
                id: *wall_id,
                coords: encode_meter_polyline(&self.run),
                material,
                thickness_meters: c_spec.thickness,
                enclosure_rank: c_spec.rank,
                min_zoom: if c_spec.rank == 1 { 8 } else { 9 },
                style_index: Some(wall_style_index),
                ruined: if is_ruined_circuit { Some(true) } else { None },
            });
            *wall_id += 1;
        }
        self.run = Vec::new();
        self.was_ok = false;
    }
}

pub(crate) struct GateState {
    pub placed_gates: Vec<Pt>,
    pub material: WallMaterial,
    pub thickness: f64,
    pub wall_style_index: u32,
}

impl GateState {
    pub(crate) fn add_gate(
        &mut self,
        ctx: &CitySiteContext,
        walls: &[CityWallSegment],
        fort_nodes: &mut Vec<CityFortNode>,
        fort_id: &mut u32,
        [gx, gy]: [f64; 2],
        g_ang: f64,
    ) {
        if ctx.is_in_water(gx, gy, 5.0) || !ctx.is_on_allowed_bank(gx, gy) {
            return;
        }
        if self.placed_gates.iter().any(|pg| crate::math::len2(pg[0] - gx, pg[1] - gy) < 35.0) {
            return;
        }
        // A gatehouse MUST flank a realized wall opening (within 18 m of an actual wall segment),
        // NEVER floating detached over a river/coastal/clipped gap where no wall was built!
        let max_d2 = 18.0 * 18.0;
        let mut anchored = false;
        'wall_check: for seg in walls {
            let vc = seg.coords.len() >> 1;
            for k in 0..vc.saturating_sub(1) {
                let ax = dequantize_city_meters(seg.coords[k * 2] as f64);
                let ay = dequantize_city_meters(seg.coords[k * 2 + 1] as f64);
                let bx = dequantize_city_meters(seg.coords[(k + 1) * 2] as f64);
                let by = dequantize_city_meters(seg.coords[(k + 1) * 2 + 1] as f64);
                if dist_point_to_segment_sq(gx, gy, ax, ay, bx, by) <= max_d2 {
                    anchored = true;
                    break 'wall_check;
                }
            }
        }
        if !anchored {
            return;
        }
        self.placed_gates.push([gx, gy]);
        let gate_poly = rect_poly(self.thickness * 2.4, self.thickness * 1.8, g_ang, gx, gy);
        if let Some(clean_gate) = ensure_closed_unique_ring(&gate_poly, 2.0) {
            fort_nodes.push(CityFortNode {
                id: *fort_id,
                kind: CityFortNodeKind::Gatehouse,
                material: self.material,
                ring: encode_meter_ring(&clean_gate),
                min_zoom: 11,
                style_index: Some(self.wall_style_index),
                ruined: None,
            });
            *fort_id += 1;
        }
    }
}

/// The wall segment's vertices in metres.
fn wall_segment_points(seg: &CityWallSegment) -> Vec<Pt> {
    let vc = seg.coords.len() >> 1;
    let mut pts: Vec<Pt> = Vec::with_capacity(vc);
    for k in 0..vc {
        pts.push([
            dequantize_city_meters(seg.coords[k * 2] as f64),
            dequantize_city_meters(seg.coords[k * 2 + 1] as f64),
        ]);
    }
    pts
}

/// How a wall circuit is built: its thickness, rank, material and style, whether it is bastioned,
/// and whether it is ruined in part or in whole.
#[derive(Clone, Copy)]
pub(crate) struct CircuitStyle {
    pub(crate) thickness: f64,
    pub(crate) rank: u32,
    pub(crate) material: WallMaterial,
    pub(crate) wall_style_index: u32,
    pub(crate) is_bastion_style: bool,
    pub(crate) is_ruined_circuit: bool,
    pub(crate) ruin_only_circuit: bool,
}

/// Emits bastions/towers anchored strictly onto realized wall segments starting at `walls_start_idx`.
pub(crate) fn emit_wall_anchored_fort_nodes(
    walls: &[CityWallSegment],
    walls_start_idx: usize,
    fort_nodes: &mut Vec<CityFortNode>,
    fort_id: &mut u32,
    [cx, cy]: [f64; 2],
    style: CircuitStyle,
) {
    let CircuitStyle {
        thickness, rank, material, wall_style_index, is_bastion_style, is_ruined_circuit, ruin_only_circuit,
    } = style;
    let tower_radius = thickness * if is_bastion_style { 1.15 } else { 0.9 };
    let min_node_gap = if ruin_only_circuit {
        110.0
    } else if rank == 1 {
        72.0
    } else {
        90.0
    };
    let mut placed: Vec<Pt> = Vec::new();

    for seg in &walls[walls_start_idx..] {
        let vc = seg.coords.len() >> 1;
        if vc < 2 {
            continue;
        }
        let pts = wall_segment_points(seg);
        if polyline_length(&pts) < 20.0 {
            continue;
        }
        let mut acc = 0.0;
        let mut last_emit_acc = -min_node_gap;
        for i in 0..pts.len() {
            if i > 0 {
                acc += crate::math::len2(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
            }
            let is_end = i == 0 || i + 1 == pts.len();
            if !is_end && (acc - last_emit_acc) < min_node_gap {
                continue;
            }
            if is_ruined_circuit && i % 2 == 1 && !is_end {
                continue;
            }
            let p = pts[i];
            if placed.iter().any(|q| crate::math::len2(q[0] - p[0], q[1] - p[1]) < min_node_gap * 0.65) {
                continue;
            }
            let ang = f64::atan2(p[1] - cy, p[0] - cx);
            let node_poly = if is_bastion_style {
                regular_poly(5.0, tower_radius, ang, p[0], p[1])
            } else {
                regular_poly(8.0, tower_radius, ang, p[0], p[1])
            };
            if let Some(clean) = ensure_closed_unique_ring(&node_poly, 1.5) {
                fort_nodes.push(CityFortNode {
                    id: *fort_id,
                    kind: if is_bastion_style { CityFortNodeKind::Bastion } else { CityFortNodeKind::Tower },
                    material,
                    ring: encode_meter_ring(&clean),
                    min_zoom: 11,
                    style_index: Some(wall_style_index),
                    ruined: if is_ruined_circuit { Some(true) } else { None },
                });
                *fort_id += 1;
                placed.push(p);
                last_emit_acc = acc;
            }
        }
    }
}
