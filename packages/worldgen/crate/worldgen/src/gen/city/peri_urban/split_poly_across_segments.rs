//! Per segment `[minX - clear, maxX + clear, minY - clear, maxY + clear]`: the exact box the corridor clip/split helpers reject against.

use crate::core::{dequantize_city_meters, ArchitecturalStyle, WallMaterial};
use crate::gen::city::cadastral_fields::split_poly_against_corridor_segment;
use crate::gen::city::geom_helpers::Pt;

pub fn fence_material_for_style(style: ArchitecturalStyle) -> WallMaterial {
    use ArchitecturalStyle as S;
    match style {
        S::GrecoRoman | S::Andean | S::EastSouthernAfrican | S::SubterraneanHold => WallMaterial::DryStone,
        S::IslamicPersianate | S::EgyptianMesopotamian | S::WestAfrican | S::Puebloan => WallMaterial::Mudbrick,
        _ => WallMaterial::LivingThorn,
    }
}

pub fn expand_bounds(buf: &[i16], pad_m: f64, bounds: &mut [f64; 4]) {
    if buf.len() < 2 {
        return;
    }
    // Dequantizing and padding never reorder two values, so the extremes of the stored integers give the extremes in meters.
    let mut min_qx = 32767i16;
    let mut min_qy = 32767i16;
    let mut max_qx = -32768i16;
    let mut max_qy = -32768i16;
    let mut i = 0;
    while i + 1 < buf.len() {
        let qx = buf[i];
        let qy = buf[i + 1];
        if qx < min_qx {
            min_qx = qx;
        }
        if qx > max_qx {
            max_qx = qx;
        }
        if qy < min_qy {
            min_qy = qy;
        }
        if qy > max_qy {
            max_qy = qy;
        }
        i += 2;
    }
    let min_x = dequantize_city_meters(min_qx as f64) - pad_m;
    let min_y = dequantize_city_meters(min_qy as f64) - pad_m;
    let max_x = dequantize_city_meters(max_qx as f64) + pad_m;
    let max_y = dequantize_city_meters(max_qy as f64) + pad_m;
    if min_x < bounds[0] {
        bounds[0] = min_x;
    }
    if min_y < bounds[1] {
        bounds[1] = min_y;
    }
    if max_x > bounds[2] {
        bounds[2] = max_x;
    }
    if max_y > bounds[3] {
        bounds[3] = max_y;
    }
}

pub type CorridorSeg = [f64; 5];

/// Slack (m) covering float round-off when a clipped piece's vertices are bounded by its parent's box.
const HULL_PAD_M: f64 = 1e-3;

/// Per segment `[minX - clear, maxX + clear, minY - clear, maxY + clear]`: the exact box the corridor clip/split helpers reject against.
pub fn clearance_boxes_of(segs: &[CorridorSeg]) -> Vec<f64> {
    let mut out = vec![0.0; segs.len() * 4];
    for (i, s) in segs.iter().enumerate() {
        out[i * 4] = f64::min(s[0], s[2]) - s[4];
        out[i * 4 + 1] = f64::max(s[0], s[2]) + s[4];
        out[i * 4 + 2] = f64::min(s[1], s[3]) - s[4];
        out[i * 4 + 3] = f64::max(s[1], s[3]) + s[4];
    }
    out
}

pub fn push_poly_box(poly: &[Pt], out: &mut Vec<f64>) {
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for p in poly {
        if p[0] < min_x {
            min_x = p[0];
        }
        if p[1] < min_y {
            min_y = p[1];
        }
        if p[0] > max_x {
            max_x = p[0];
        }
        if p[1] > max_y {
            max_y = p[1];
        }
    }
    out.extend_from_slice(&[min_x, min_y, max_x, max_y]);
}

/// Splits `initial` across every segment in order, exactly as calling `splitPolyAgainstCorridorSegment`
/// on every piece for every segment would, but skips the calls whose box test is known to reject:
/// a rejected piece passes through untouched, so only its copy is saved.
pub fn split_poly_across_segments(initial: Vec<Pt>, segs: &[CorridorSeg], boxes: &[f64], min_area: f64) -> Vec<Vec<Pt>> {
    let mut piece_boxes: Vec<f64> = Vec::with_capacity(4);
    push_poly_box(&initial, &mut piece_boxes);
    let mut pieces: Vec<Vec<Pt>> = vec![initial];
    // Every later piece is a convex clip of `initial`, so it stays inside this padded box.
    let hull_min_x = piece_boxes[0] - HULL_PAD_M;
    let hull_min_y = piece_boxes[1] - HULL_PAD_M;
    let hull_max_x = piece_boxes[2] + HULL_PAD_M;
    let hull_max_y = piece_boxes[3] + HULL_PAD_M;
    let mut si = 0;
    while si < segs.len() && !pieces.is_empty() {
        let lo_x = boxes[si * 4];
        let hi_x = boxes[si * 4 + 1];
        let lo_y = boxes[si * 4 + 2];
        let hi_y = boxes[si * 4 + 3];
        if hull_max_x < lo_x || hull_min_x > hi_x || hull_max_y < lo_y || hull_min_y > hi_y {
            si += 1;
            continue;
        }
        let seg = &segs[si];
        // Whether any piece's box meets this segment's box: only then does the TS build `nextPieces`.
        let mut touched = false;
        for pi in 0..pieces.len() {
            let b = pi * 4;
            if !(piece_boxes[b + 2] < lo_x || piece_boxes[b] > hi_x || piece_boxes[b + 3] < lo_y || piece_boxes[b + 1] > hi_y) {
                touched = true;
                break;
            }
        }
        if touched {
            let old_pieces = std::mem::take(&mut pieces);
            let old_boxes = std::mem::take(&mut piece_boxes);
            for (pi, piece) in old_pieces.into_iter().enumerate() {
                let b = pi * 4;
                if old_boxes[b + 2] < lo_x || old_boxes[b] > hi_x || old_boxes[b + 3] < lo_y || old_boxes[b + 1] > hi_y {
                    pieces.push(piece);
                    piece_boxes.extend_from_slice(&old_boxes[b..b + 4]);
                    continue;
                }
                let sub = split_poly_against_corridor_segment(&piece, seg[0], seg[1], seg[2], seg[3], seg[4], min_area);
                for s in sub {
                    push_poly_box(&s, &mut piece_boxes);
                    pieces.push(s);
                }
            }
        }
        si += 1;
    }
    pieces
}

/// Whether segments AB and CD properly cross (each strictly straddles the other's line).
#[allow(clippy::too_many_arguments)]
pub fn segs_intersect(ax: f64, ay: f64, bx: f64, by: f64, cx: f64, cy: f64, dx: f64, dy: f64) -> bool {
    let d1 = (cy - ay) * (bx - ax) - (by - ay) * (cx - ax);
    let d2 = (dy - ay) * (bx - ax) - (by - ay) * (dx - ax);
    if !((d1 > 0.0 && d2 < 0.0) || (d1 < 0.0 && d2 > 0.0)) {
        return false;
    }
    let d3 = (ay - cy) * (dx - cx) - (dy - cy) * (ax - cx);
    let d4 = (by - cy) * (dx - cx) - (dy - cy) * (bx - cx);
    (d3 > 0.0 && d4 < 0.0) || (d3 < 0.0 && d4 > 0.0)
}
