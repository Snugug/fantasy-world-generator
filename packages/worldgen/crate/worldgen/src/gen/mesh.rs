//! Port of packages/generator/src/mesh.ts.

use crate::core::{
    create_prng, decompose_aspect_id, derive_seed, get_format_landscape_ratio, lon_lat_to_mercator_normalized,
    mercator_normalized_to_lon_lat, GeoBounds, LandmassTemplate, MapAspectId, MapOrientation, MeshGraph, WorldMeta,
};
use crate::gen::vendor::d3_delaunay::Delaunay;
use fmg_js::jsb::Typed;
use fmg_js::math::{exp, hypot2, pow};
use fmg_js::{max, min, round, JsMap};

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

pub fn evaluate_template_mask(nx: f64, ny: f64, template: LandmassTemplate, fbm_val: f64) -> f64 {
    use fmg_js::math::{cos, sin};
    let dx = (nx - 0.5) * 2.0;
    let dy = (ny - 0.5) * 2.0;
    let dist = hypot2(dx, dy);

    match template {
        LandmassTemplate::Continents | LandmassTemplate::Continent => 0.52 - 0.82 * dist * dist + 0.65 * fbm_val,
        LandmassTemplate::OldWorld => 0.48 + 0.28 * dx - 0.32 * dy * dy + 0.6 * fbm_val,
        LandmassTemplate::Pangea => 0.68 - 0.72 * dist * dist + 0.55 * fbm_val,
        LandmassTemplate::Archipelago => 0.12 - 0.55 * dist * dist + 0.95 * fbm_val,
        LandmassTemplate::Shattered => {
            0.34 - 0.62 * dist * dist + 0.85 * fbm_val - 0.35 * sin(dx * 3.1 + dy * 2.4).abs()
        }
        LandmassTemplate::Fractious => 0.44 - 0.35 * dist * dist + 0.8 * fbm_val - 0.28 * cos(dx * 4.0 - dy * 3.2),
        LandmassTemplate::Mediterranean | LandmassTemplate::InlandSea => {
            0.42 - 0.95 * exp(-dist * dist * 4.5) - 0.35 * pow(max(dx.abs(), dy.abs()), 4.0) + 0.55 * fbm_val
        }
        LandmassTemplate::Peninsula => 0.45 - 0.7 * (dy + 0.25 * dx).abs() - 0.35 * max(0.0, dx - 0.3) + 0.55 * fbm_val,
        LandmassTemplate::Isthmus => {
            let band = (dy - 0.35 * sin(dx * 2.2)).abs();
            0.38 - 1.15 * band + 0.5 * fbm_val
        }
        LandmassTemplate::HighIsland => 0.42 - 1.05 * dist * dist + 0.6 * fbm_val,
        LandmassTemplate::LowIsland => 0.38 - 0.98 * dist * dist + 0.55 * fbm_val,
        LandmassTemplate::Volcano => 0.32 - 1.25 * dist * dist + 0.5 * fbm_val,
        LandmassTemplate::Atoll => {
            let ring = exp(-pow(dist - 0.52, 2.0) * 18.0);
            -0.22 + 0.68 * ring + 0.45 * fbm_val
        }
        LandmassTemplate::Taklamakan => 0.62 - 0.38 * exp(-dist * dist * 5.0) + 0.45 * fbm_val,
    }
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
pub fn format_id_of(meta: &WorldMeta) -> crate::core::MapFormatId {
    meta.params
        .format_id
        .unwrap_or_else(|| decompose_aspect_id(meta.params.aspect_preset.unwrap_or(MapAspectId::R16x9)).0)
}

pub fn build_mesh(meta: &WorldMeta) -> MeshGraph {
    let mut rng = create_prng(derive_seed(meta.world_seed as f64, "stage:mesh"));
    let r = get_format_landscape_ratio(format_id_of(meta));

    // Uniform jittered grid in canonical landscape sheet space [0, R] x [0, 1]
    let target = max(400.0, round(meta.params.target_cell_count as f64));
    let ny_count = max(16.0, round((target / r).sqrt()));
    let nx_count = max(16.0, round(target / ny_count));
    let step_x = r / nx_count;
    let step_y = 1.0 / ny_count;

    let nx_count = nx_count as usize;
    let ny_count = ny_count as usize;
    let cell_count = nx_count * ny_count;
    let mut pts = vec![0.0f64; cell_count * 2];
    let mut next_pts = vec![0.0f64; cell_count * 2];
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
    let min_clamp_x = r * 1e-4;
    let max_clamp_x = r * (1.0 - 1e-4);
    let min_clamp_y = 1e-4;
    let max_clamp_y = 1.0 - 1e-4;

    for _pass in 0..relax_passes {
        let delaunay = Delaunay::new(pts.clone());
        let voronoi = delaunay.voronoi([0.0, 0.0, r, 1.0]);
        for c in 0..cell_count {
            let poly = voronoi.cell_polygon(c);
            let poly = match poly {
                Some(p) if p.len() >= 4 => p,
                _ => {
                    next_pts[c * 2] = pts[c * 2];
                    next_pts[c * 2 + 1] = pts[c * 2 + 1];
                    continue;
                }
            };
            let n = poly.len() - 1;
            let mut area2 = 0.0;
            let mut cx = 0.0;
            let mut cy = 0.0;
            for i in 0..n {
                let [x0, y0] = poly[i];
                let [x1, y1] = poly[i + 1];
                let cross = x0 * y1 - x1 * y0;
                area2 += cross;
                cx += (x0 + x1) * cross;
                cy += (y0 + y1) * cross;
            }
            let out_x;
            let out_y;
            if area2.abs() > 1e-12 {
                let inv = 1.0 / (3.0 * area2);
                out_x = cx * inv;
                out_y = cy * inv;
            } else {
                let mut sx = 0.0;
                let mut sy = 0.0;
                for p in poly.iter().take(n) {
                    sx += p[0];
                    sy += p[1];
                }
                out_x = sx / n as f64;
                out_y = sy / n as f64;
            }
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
        std::mem::swap(&mut pts, &mut next_pts);
    }

    let delaunay = Delaunay::new(pts.clone());
    let voronoi = delaunay.voronoi([0.0, 0.0, r, 1.0]);

    let rot = sheet_rotation(meta);

    let bounds = &meta.bounds;
    let [nx_min, ny_south] = lon_lat_to_mercator_normalized(bounds.min_lon, bounds.min_lat);
    let [nx_max, ny_north] = lon_lat_to_mercator_normalized(bounds.max_lon, bounds.max_lat);
    let span_nx = nx_max - nx_min;
    let span_ny = ny_north - ny_south;

    let mut cell_lon: Typed<f32> = Typed::zeros(cell_count);
    let mut cell_lat: Typed<f32> = Typed::zeros(cell_count);
    let mut canonical_cell_u: Typed<f32> = Typed::zeros(cell_count);
    let mut canonical_cell_v: Typed<f32> = Typed::zeros(cell_count);
    let mut cell_boundary_flags: Typed<u8> = Typed::zeros(cell_count);

    // Deduplicate vertices in canonical [0, 1]^2 quantized space so vertexCount and CSR topology
    // are 100% identical across mapWidthKm, climateBand, temperatureOffsetC, and rotationQuarterTurns
    // (keys are exact integers below 2^53: qx * KEY_STRIDE + qy, so an i64 key is the same key).
    let mut vertex_key_map: JsMap<i64, u32> = JsMap::default();
    let quant_scale = 16_777_216.0;
    let key_stride: i64 = 33_554_432;
    let inv_r = 1.0 / r;

    let mut v_lons: Vec<f64> = Vec::new();
    let mut v_lats: Vec<f64> = Vec::new();
    let mut cell_vertex_offsets: Typed<u32> = Typed::zeros(cell_count + 1);
    let mut cell_vertex_list: Vec<u32> = Vec::with_capacity(cell_count * 6);

    let mut cell_neighbor_offsets: Typed<u32> = Typed::zeros(cell_count + 1);
    let mut cell_neighbor_list: Vec<u32> = Vec::with_capacity(cell_count * 6);

    for c in 0..cell_count {
        let cu = pts[c * 2] * inv_r;
        let cv = pts[c * 2 + 1];
        canonical_cell_u[c] = cu as f32;
        canonical_cell_v[c] = cv as f32;

        let [c_su, c_sv] = rotate_sheet_uv_cw(cu, cv, rot);
        let [c_lon, c_lat] = project_sheet_uv_to_bounds(c_su, c_sv, bounds, nx_min, ny_south, span_nx, span_ny);
        cell_lon[c] = c_lon as f32;
        cell_lat[c] = c_lat as f32;

        cell_vertex_offsets[c] = cell_vertex_list.len() as u32;
        if let Some(poly) = voronoi.cell_polygon(c) {
            let ring_len = poly.len() - 1;
            for p in poly.iter().take(ring_len) {
                let u = max(0.0, min(1.0, p[0] * inv_r));
                let v = max(0.0, min(1.0, p[1]));
                if u <= 1e-5 || u >= 1.0 - 1e-5 || v <= 1e-5 || v >= 1.0 - 1e-5 {
                    cell_boundary_flags[c] = 1;
                }
                let qx = round(u * quant_scale) as i64;
                let qy = round(v * quant_scale) as i64;
                let key = qx * key_stride + qy;
                let vid = match vertex_key_map.get(&key) {
                    Some(&vid) => vid,
                    None => {
                        let vid = v_lons.len() as u32;
                        vertex_key_map.insert(key, vid);
                        let [v_su, v_sv] = rotate_sheet_uv_cw(u, v, rot);
                        let [v_lon, v_lat] = project_sheet_uv_to_bounds(v_su, v_sv, bounds, nx_min, ny_south, span_nx, span_ny);
                        v_lons.push(v_lon);
                        v_lats.push(v_lat);
                        vid
                    }
                };
                cell_vertex_list.push(vid);
            }
        }

        cell_neighbor_offsets[c] = cell_neighbor_list.len() as u32;
        delaunay.for_each_neighbor(c, |nb| cell_neighbor_list.push(nb as u32));
    }
    cell_vertex_offsets[cell_count] = cell_vertex_list.len() as u32;
    cell_neighbor_offsets[cell_count] = cell_neighbor_list.len() as u32;

    MeshGraph {
        cell_count: cell_count as u32,
        vertex_count: v_lons.len() as u32,
        cell_lon,
        cell_lat,
        vertex_lon: Typed(v_lons.iter().map(|&x| x as f32).collect()),
        vertex_lat: Typed(v_lats.iter().map(|&x| x as f32).collect()),
        cell_vertex_offsets,
        cell_vertex_ids: Typed(cell_vertex_list),
        cell_neighbor_offsets,
        cell_neighbor_ids: Typed(cell_neighbor_list),
        cell_boundary_flags,
        canonical_cell_u: Some(canonical_cell_u),
        canonical_cell_v: Some(canonical_cell_v),
    }
}
