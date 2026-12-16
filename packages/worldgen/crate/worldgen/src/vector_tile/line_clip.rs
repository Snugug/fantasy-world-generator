//! The static line layers (`coastlines`, `borders`, `map-frame`): lines projected once to normalized
//! Mercator, then per tile cut to the tile and its buffer and extruded (`tile_lines.rs`).

use super::coastlines::StaticLineRaw;
use super::poly_clip::VECTOR_CLIP;
use crate::math::len2;
use crate::tile_clip::TileFrame;
use crate::tile_lines::{cut_runs, LineMesh, LinePt};
use crate::core::geo::lon_lat_to_mercator_normalized;

const MAX_MITER_LENGTH: f64 = 2.5;

pub struct PreprojectedStaticLine {
    pub fid: f32,
    pub cat: f32,
    pub scalar_a: f32,
    pub scalar_b: f32,
    pub min_nx: f64,
    pub min_ny: f64,
    pub max_nx: f64,
    pub max_ny: f64,
    pub nx: Vec<f64>,
    pub ny: Vec<f64>,
}

pub fn preproject_static_lines(raws: &[StaticLineRaw]) -> Vec<PreprojectedStaticLine> {
    let mut out = Vec::with_capacity(raws.len());
    for raw in raws {
        if raw.pts.len() < 2 {
            continue;
        }
        let n = raw.pts.len();
        let mut nx = Vec::with_capacity(n);
        let mut ny = Vec::with_capacity(n);
        let (mut min_nx, mut min_ny, mut max_nx, mut max_ny) =
            (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
        for &[lon, lat] in &raw.pts {
            let [mx, my] = lon_lat_to_mercator_normalized(lon, lat);
            nx.push(mx);
            ny.push(my);
            min_nx = min_nx.min(mx);
            min_ny = min_ny.min(my);
            max_nx = max_nx.max(mx);
            max_ny = max_ny.max(my);
        }
        out.push(PreprojectedStaticLine {
            fid: raw.fid,
            cat: raw.cat,
            scalar_a: raw.scalar_a,
            scalar_b: raw.scalar_b,
            min_nx,
            min_ny,
            max_nx,
            max_ny,
            nx,
            ny,
        });
    }
    out
}

/// The static lines of tile `(z, x, y)`, cut to it and extruded. Distances along each run start at 0.
pub fn compile_static_lines_for_tile(lines: &[PreprojectedStaticLine], z: u32, x: u32, y: u32) -> LineMesh {
    let frame = TileFrame::new(z, x, y);
    let mut mesh = LineMesh::default();
    let (mut run, mut measured) = (Vec::with_capacity(256), Vec::with_capacity(256));
    for line in lines.iter().filter(|l| frame.touches(VECTOR_CLIP, [l.min_nx, l.min_ny], [l.max_nx, l.max_ny])) {
        let ends = |i: usize| [frame.to_tile([line.nx[i], line.ny[i]]), frame.to_tile([line.nx[i + 1], line.ny[i + 1]])];
        let (a, b) = (f64::from(line.scalar_a), f64::from(line.scalar_b));
        let point_along = |_, [p, q]: [[f64; 2]; 2], t: f64| LinePt { x: p[0] + (q[0] - p[0]) * t, y: p[1] + (q[1] - p[1]) * t, d: 0.0, a, b };
        cut_runs(line.nx.len() - 1, VECTOR_CLIP, ends, |_| false, point_along, &mut run, |pts, _| {
            measured.clear();
            let mut d = 0.0;
            for (k, p) in pts.iter().enumerate() {
                if k > 0 {
                    d += len2(p.x - pts[k - 1].x, p.y - pts[k - 1].y);
                }
                measured.push(LinePt { d, ..*p });
            }
            mesh.push_run(&measured, [line.fid, line.cat], MAX_MITER_LENGTH);
        });
    }
    mesh
}
