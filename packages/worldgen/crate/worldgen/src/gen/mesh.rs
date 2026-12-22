//! Mesh helpers (`rotate_sheet_uv_cw`, `invert_sheet_uv_rotation`, `project_sheet_uv_to_bounds`) for gen.

use crate::core::{
    create_prng, decompose_aspect_id, derive_seed, get_format_landscape_ratio, lon_lat_to_mercator_normalized,
    mercator_normalized_to_lon_lat, GeoBounds, MapAspectId, MapFormatId, MapOrientation, MeshGraph, WorldMeta,
};
use crate::gen::voronoi_cells::VoronoiCells;
use crate::jsb::Typed;
use rustc_hash::FxHashMap;

/// `rotateSheetUvCw(u, v, rot)`.
pub fn rotate_sheet_uv_cw(u: f64, v: f64, rot: u8) -> [f64; 2] {
    match rot {
        0 => [u, v],
        1 => [v, 1.0 - u],
        2 => [1.0 - u, 1.0 - v],
        _ => [1.0 - v, u],
    }
}

/// `invertSheetUvRotation(su, sv, rot)`.
pub fn invert_sheet_uv_rotation(su: f64, sv: f64, rot: u8) -> [f64; 2] {
    match rot {
        0 => [su, sv],
        1 => [1.0 - sv, su],
        2 => [1.0 - su, 1.0 - sv],
        _ => [sv, 1.0 - su],
    }
}

#[allow(clippy::too_many_arguments)]
pub fn project_sheet_uv_to_bounds(su: f64, sv: f64, bounds: &GeoBounds, nx_min: f64, ny_south: f64, span_nx: f64, span_ny: f64) -> [f64; 2] {
    let nx = nx_min + su * span_nx;
    let ny = ny_south + sv * span_ny;
    let [mut lon, mut lat] = mercator_normalized_to_lon_lat(nx, ny);
    if su <= 1e-6 {
        lon = bounds.min_lon;
    } else if su >= 1.0 - 1e-6 {
        lon = bounds.max_lon;
    }
    if sv <= 1e-6 {
        lat = bounds.min_lat;
    } else if sv >= 1.0 - 1e-6 {
        lat = bounds.max_lat;
    }
    [lon, lat]
}

/// The sheet rotation of `meta.params`: `rotationQuarterTurns ?? (orientation === 'portrait' ? 1 : 0)`,
/// normalised to `0..3`.
pub fn sheet_rotation(meta: &WorldMeta) -> u8 {
    let raw_rot = match meta.params.rotation_quarter_turns {
        Some(r) => r as f64,
        None => {
            if meta.params.orientation == Some(MapOrientation::Portrait) {
                1.0
            } else {
                0.0
            }
        }
    };
    (((raw_rot % 4.0) + 4.0) % 4.0) as u8
}

/// `meta.params.formatId ?? decomposeAspectId(meta.params.aspectPreset ?? '16:9').format`.
pub fn format_id_of(meta: &WorldMeta) -> MapFormatId {
    meta.params
        .format_id
        .unwrap_or_else(|| decompose_aspect_id(meta.params.aspect_preset.unwrap_or(MapAspectId::R16x9)).0)
}

/// Resolved landmass birth orientation: explicit `landmass_orientation` when locked, otherwise the
/// active sheet orientation derived from `sheet_rotation(meta)`.
pub fn landmass_orientation(meta: &WorldMeta) -> MapOrientation {
    meta.params.landmass_orientation.unwrap_or_else(|| {
        if sheet_rotation(meta) % 2 == 1 {
            MapOrientation::Portrait
        } else {
            MapOrientation::Landscape
        }
    })
}

/// Frame spans `(span_x, span_y)` for the landmass's native orientation (`span_x * span_y = r`).
pub fn sheet_spans(format_id: MapFormatId, orientation: MapOrientation) -> (f64, f64) {
    let r = get_format_landscape_ratio(format_id);
    match orientation {
        MapOrientation::Landscape => (r, 1.0),
        MapOrientation::Portrait => (1.0, r),
    }
}

/// Clockwise 90° turns (`0..=3`) from the landmass's native frame to the active sheet frame.
pub fn relative_sheet_rotation(meta: &WorldMeta) -> u8 {
    let sheet_rot = sheet_rotation(meta);
    let base_rot = if landmass_orientation(meta) == MapOrientation::Portrait { 1 } else { 0 };
    (sheet_rot + 4 - base_rot) % 4
}

fn polygon_centroid(poly: &[[f64; 2]]) -> (f64, f64) {
    let n = poly.len();
    let mut area2 = 0.0;
    let mut cx = 0.0;
    let mut cy = 0.0;
    for i in 0..n {
        let [x0, y0] = poly[i];
        let [x1, y1] = poly[(i + 1) % n];
        let cross = x0 * y1 - x1 * y0;
        area2 += cross;
        cx += (x0 + x1) * cross;
        cy += (y0 + y1) * cross;
    }
    if area2.abs() > 1e-12 {
        let inv = 1.0 / (3.0 * area2);
        (cx * inv, cy * inv)
    } else {
        let mut sx = 0.0;
        let mut sy = 0.0;
        for p in poly.iter().take(n) {
            sx += p[0];
            sy += p[1];
        }
        (sx / n as f64, sy / n as f64)
    }
}

fn relax_voronoi_sites(pts: &mut Vec<f64>, span_x: f64, span_y: f64, cell_count: usize, relax_passes: usize) {
    let mut next_pts = vec![0.0f64; cell_count * 2];
    let min_clamp_x = span_x * 1e-4;
    let max_clamp_x = span_x * (1.0 - 1e-4);
    let min_clamp_y = span_y * 1e-4;
    let max_clamp_y = span_y * (1.0 - 1e-4);

    let mut poly = Vec::with_capacity(12);
    let mut scratch = Vec::with_capacity(12);
    for _pass in 0..relax_passes {
        let cells = VoronoiCells::new(pts.as_chunks::<2>().0, [0.0, 0.0, span_x, span_y]);
        for c in 0..cell_count {
            if !cells.cell_into(c, &mut poly, &mut scratch) {
                next_pts[c * 2] = pts[c * 2];
                next_pts[c * 2 + 1] = pts[c * 2 + 1];
                continue;
            }
            let (out_x, out_y) = polygon_centroid(&poly);
            next_pts[c * 2] = if out_x < min_clamp_x {
                min_clamp_x
            } else if out_x > max_clamp_x {
                max_clamp_x
            } else {
                out_x
            };
            next_pts[c * 2 + 1] = if out_y < min_clamp_y {
                min_clamp_y
            } else if out_y > max_clamp_y {
                max_clamp_y
            } else {
                out_y
            };
        }
        std::mem::swap(pts, &mut next_pts);
    }
}

struct VertexProjector<'a> {
    bounds: &'a GeoBounds,
    rot: u8,
    nx_min: f64,
    ny_south: f64,
    span_nx: f64,
    span_ny: f64,
    vertex_key_map: FxHashMap<i64, u32>,
    v_lons: Vec<f64>,
    v_lats: Vec<f64>,
}

impl<'a> VertexProjector<'a> {
    fn new(bounds: &'a GeoBounds, rot: u8, cell_count: usize) -> Self {
        let [nx_min, ny_south] = lon_lat_to_mercator_normalized(bounds.min_lon, bounds.min_lat);
        let [nx_max, ny_north] = lon_lat_to_mercator_normalized(bounds.max_lon, bounds.max_lat);
        let cap = cell_count * 2 + 16;
        VertexProjector {
            bounds,
            rot,
            nx_min,
            ny_south,
            span_nx: nx_max - nx_min,
            span_ny: ny_north - ny_south,
            vertex_key_map: FxHashMap::with_capacity_and_hasher(cap, Default::default()),
            v_lons: Vec::with_capacity(cap),
            v_lats: Vec::with_capacity(cap),
        }
    }

    fn project_uv(&self, u: f64, v: f64) -> [f64; 2] {
        let [su, sv] = rotate_sheet_uv_cw(u, v, self.rot);
        project_sheet_uv_to_bounds(su, sv, self.bounds, self.nx_min, self.ny_south, self.span_nx, self.span_ny)
    }

    fn intern_vertex(&mut self, u: f64, v: f64) -> u32 {
        // Deduplicate vertices in canonical [0, 1]^2 quantized space so vertexCount and CSR topology
        // are 100% identical across mapWidthKm, climateBand, temperatureOffsetC, and rotationQuarterTurns
        // (keys are exact integers below 2^53: qx * KEY_STRIDE + qy, so an i64 key is the same key).
        const QUANT_SCALE: f64 = 16_777_216.0;
        const KEY_STRIDE: i64 = 33_554_432;
        let key = (u * QUANT_SCALE).round() as i64 * KEY_STRIDE + (v * QUANT_SCALE).round() as i64;
        if let Some(&vid) = self.vertex_key_map.get(&key) {
            return vid;
        }
        let vid = self.v_lons.len() as u32;
        self.vertex_key_map.insert(key, vid);
        let [v_lon, v_lat] = self.project_uv(u, v);
        self.v_lons.push(v_lon);
        self.v_lats.push(v_lat);
        vid
    }
}

fn project_mesh_graph(pts: &[f64], span_x: f64, span_y: f64, rot_rel: u8, bounds: &GeoBounds) -> MeshGraph {
    let cell_count = pts.len() / 2;
    let cells = VoronoiCells::new(pts.as_chunks::<2>().0, [0.0, 0.0, span_x, span_y]);
    let neighbors = cells.neighbors();

    let mut cell_lon: Typed<f32> = Typed::zeros(cell_count);
    let mut cell_lat: Typed<f32> = Typed::zeros(cell_count);
    let mut canonical_cell_u: Typed<f32> = Typed::zeros(cell_count);
    let mut canonical_cell_v: Typed<f32> = Typed::zeros(cell_count);
    let mut cell_boundary_flags: Typed<u8> = Typed::zeros(cell_count);
    let mut cell_vertex_offsets: Typed<u32> = Typed::zeros(cell_count + 1);
    let mut cell_vertex_list: Vec<u32> = Vec::with_capacity(cell_count * 6);

    let inv_x = 1.0 / span_x;
    let inv_y = 1.0 / span_y;
    let mut projector = VertexProjector::new(bounds, rot_rel, cell_count);
    let mut poly = Vec::with_capacity(12);
    let mut scratch = Vec::with_capacity(12);

    for c in 0..cell_count {
        let cu = pts[c * 2] * inv_x;
        let cv = pts[c * 2 + 1] * inv_y;
        canonical_cell_u[c] = cu as f32;
        canonical_cell_v[c] = cv as f32;

        let [c_lon, c_lat] = projector.project_uv(cu, cv);
        cell_lon[c] = c_lon as f32;
        cell_lat[c] = c_lat as f32;

        cell_vertex_offsets[c] = cell_vertex_list.len() as u32;
        if cells.cell_into(c, &mut poly, &mut scratch) {
            for p in &poly {
                let u = f64::max(0.0, f64::min(1.0, p[0] * inv_x));
                let v = f64::max(0.0, f64::min(1.0, p[1] * inv_y));
                if u <= 1e-5 || u >= 1.0 - 1e-5 || v <= 1e-5 || v >= 1.0 - 1e-5 {
                    cell_boundary_flags[c] = 1;
                }
                cell_vertex_list.push(projector.intern_vertex(u, v));
            }
        }
    }
    cell_vertex_offsets[cell_count] = cell_vertex_list.len() as u32;

    MeshGraph {
        cell_count: cell_count as u32,
        vertex_count: projector.v_lons.len() as u32,
        cell_lon,
        cell_lat,
        vertex_lon: Typed(projector.v_lons.iter().map(|&x| x as f32).collect()),
        vertex_lat: Typed(projector.v_lats.iter().map(|&x| x as f32).collect()),
        cell_vertex_offsets,
        cell_vertex_ids: Typed(cell_vertex_list),
        cell_neighbor_offsets: Typed(neighbors.offsets),
        cell_neighbor_ids: Typed(neighbors.list),
        cell_boundary_flags,
        canonical_cell_u: Some(canonical_cell_u),
        canonical_cell_v: Some(canonical_cell_v),
        sites: Default::default(),
    }
}

pub fn build_mesh(meta: &WorldMeta) -> MeshGraph {
    let mut rng = create_prng(derive_seed(meta.world_seed as f64, "stage:mesh"));
    let (span_x, span_y) = sheet_spans(format_id_of(meta), landmass_orientation(meta));
    let rot_rel = relative_sheet_rotation(meta);

    // Uniform jittered grid in native landmass frame space [0, span_x] x [0, span_y]
    let target = f64::max(400.0, (meta.params.target_cell_count as f64).round());
    let ny_count = f64::max(16.0, ((target * span_y / span_x).sqrt()).round());
    let nx_count = f64::max(16.0, (target / ny_count).round());
    let step_x = span_x / nx_count;
    let step_y = span_y / ny_count;

    let nx_count = nx_count as usize;
    let ny_count = ny_count as usize;
    let cell_count = nx_count * ny_count;
    let mut pts = vec![0.0f64; cell_count * 2];
    let mut write_idx = 0;
    for iy in 0..ny_count {
        for ix in 0..nx_count {
            pts[write_idx] = (ix as f64 + 0.12 + rng.next() * 0.76) * step_x;
            write_idx += 1;
            pts[write_idx] = (iy as f64 + 0.12 + rng.next() * 0.76) * step_y;
            write_idx += 1;
        }
    }

    // 1 pass at 18k+ cells preserves organic blue-noise irregularity in half the time; 2 passes below 18k
    let relax_passes = if target >= 18_000.0 { 1 } else { 2 };
    relax_voronoi_sites(&mut pts, span_x, span_y, cell_count, relax_passes);
    project_mesh_graph(&pts, span_x, span_y, rot_rel, &meta.bounds)
}
