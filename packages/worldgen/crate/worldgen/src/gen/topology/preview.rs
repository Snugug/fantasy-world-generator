//! Hypsometric + hillshaded RGBA preview renderer for landmass templates.

use std::cell::RefCell;



use super::generate_topology::generate_topology;
use super::get_blob_power::clamp;
use crate::core::{
    create_empty_world_cells, create_world_meta, LandmassTemplate, MapFormatId, MapOrientation, MeshGraph,
    WorldGenerationOverrides, WorldGenerationOverridesKey, WorldState, EARTH_RADIUS_METERS,
};
use crate::gen::mesh::{build_mesh, rotate_sheet_uv_cw};
use crate::gen::triangulation::Triangulation;

struct PreviewCacheEntry {
    mesh: MeshGraph,
    orientation: MapOrientation,
    tri_c0: Vec<u16>,
    tri_c1: Vec<u16>,
    tri_c2: Vec<u16>,
    tri_w0: Vec<f32>,
    tri_w1: Vec<f32>,
}

thread_local! {
    static PREVIEW_CACHE: RefCell<Vec<((u32, usize, usize), PreviewCacheEntry)>> = const { RefCell::new(Vec::new()) };
}

fn build_preview_cache_entry(seed: u32, width: usize, height: usize) -> PreviewCacheEntry {
    let orientation = if height > width { MapOrientation::Portrait } else { MapOrientation::Landscape };
    let rot: u8 = if orientation == MapOrientation::Portrait { 1 } else { 0 };
    let overrides = WorldGenerationOverrides {
        target_cell_count: Some(1000),
        format_id: Some(MapFormatId::R16x9),
        orientation: Some(orientation),
        key_order: vec![
            WorldGenerationOverridesKey::target_cell_count,
            WorldGenerationOverridesKey::format_id,
            WorldGenerationOverridesKey::orientation,
        ],
        ..Default::default()
    };
    let meta = create_world_meta(seed as f64, &overrides, EARTH_RADIUS_METERS);
    let mesh = build_mesh(&meta);
    let n = mesh.cell_count as usize;

    let cu = mesh.canonical_cell_u.as_ref().expect("preview mesh has canonical_cell_u");
    let cv = mesh.canonical_cell_v.as_ref().expect("preview mesh has canonical_cell_v");
    let mut su_pts = vec![0.0_f64; n * 2];
    for c in 0..n {
        let [su, sv] = rotate_sheet_uv_cw(cu[c] as f64, cv[c] as f64, rot);
        su_pts[c * 2] = su;
        su_pts[c * 2 + 1] = sv;
    }

    let sites = su_pts.as_chunks::<2>().0;
    let delaunay = Triangulation::new(sites);
    let neighbors = delaunay.neighbors(n);
    let triangles = &delaunay.triangles;
    let tri_count = triangles.len() / 3;
    let bucket_dim = 16usize;
    let mut buckets: Vec<Vec<usize>> = vec![Vec::new(); bucket_dim * bucket_dim];

    for t in 0..tri_count {
        let i0 = triangles[t * 3] as usize;
        let i1 = triangles[t * 3 + 1] as usize;
        let i2 = triangles[t * 3 + 2] as usize;
        let (x0, y0) = (su_pts[i0 * 2], su_pts[i0 * 2 + 1]);
        let (x1, y1) = (su_pts[i1 * 2], su_pts[i1 * 2 + 1]);
        let (x2, y2) = (su_pts[i2 * 2], su_pts[i2 * 2 + 1]);

        let bx0 = clamp((x0.min(x1).min(x2) * bucket_dim as f64).floor(), 0.0, (bucket_dim - 1) as f64) as usize;
        let bx1 = clamp((x0.max(x1).max(x2) * bucket_dim as f64).floor(), 0.0, (bucket_dim - 1) as f64) as usize;
        let by0 = clamp((y0.min(y1).min(y2) * bucket_dim as f64).floor(), 0.0, (bucket_dim - 1) as f64) as usize;
        let by1 = clamp((y0.max(y1).max(y2) * bucket_dim as f64).floor(), 0.0, (bucket_dim - 1) as f64) as usize;
        for by in by0..=by1 {
            for bx in bx0..=bx1 {
                buckets[by * bucket_dim + bx].push(t);
            }
        }
    }

    let total_pixels = width * height;
    let mut tri_c0 = vec![0u16; total_pixels];
    let mut tri_c1 = vec![0u16; total_pixels];
    let mut tri_c2 = vec![0u16; total_pixels];
    let mut tri_w0 = vec![0.0_f32; total_pixels];
    let mut tri_w1 = vec![0.0_f32; total_pixels];

    let mut find_hint: usize = 0;
    for py in 0..height {
        let sv = 1.0 - (py as f64 + 0.5) / height as f64;
        let by = clamp((sv * bucket_dim as f64).floor(), 0.0, (bucket_dim - 1) as f64) as usize;
        for px in 0..width {
            let su = (px as f64 + 0.5) / width as f64;
            let bx = clamp((su * bucket_dim as f64).floor(), 0.0, (bucket_dim - 1) as f64) as usize;
            let p_idx = py * width + px;
            let cand_tris = &buckets[by * bucket_dim + bx];

            let mut matched = false;
            for &t in cand_tris {
                let i0 = triangles[t * 3] as usize;
                let i1 = triangles[t * 3 + 1] as usize;
                let i2 = triangles[t * 3 + 2] as usize;
                let (x0, y0) = (su_pts[i0 * 2], su_pts[i0 * 2 + 1]);
                let (x1, y1) = (su_pts[i1 * 2], su_pts[i1 * 2 + 1]);
                let (x2, y2) = (su_pts[i2 * 2], su_pts[i2 * 2 + 1]);
                let det = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2);
                if det.abs() < 1e-12 {
                    continue;
                }
                let w0 = ((y1 - y2) * (su - x2) + (x2 - x1) * (sv - y2)) / det;
                let w1 = ((y2 - y0) * (su - x2) + (x0 - x2) * (sv - y2)) / det;
                let w2 = 1.0 - w0 - w1;
                if w0 >= -1e-4 && w1 >= -1e-4 && w2 >= -1e-4 {
                    tri_c0[p_idx] = i0 as u16;
                    tri_c1[p_idx] = i1 as u16;
                    tri_c2[p_idx] = i2 as u16;
                    let cw0 = clamp(w0, 0.0, 1.0);
                    let cw1 = clamp(w1, 0.0, 1.0 - cw0);
                    tri_w0[p_idx] = cw0 as f32;
                    tri_w1[p_idx] = cw1 as f32;
                    find_hint = i0;
                    matched = true;
                    break;
                }
            }

            if !matched {
                find_hint = neighbors.nearest(sites, [su, sv], find_hint);
                let idx = find_hint as u16;
                tri_c0[p_idx] = idx;
                tri_c1[p_idx] = idx;
                tri_c2[p_idx] = idx;
                tri_w0[p_idx] = 1.0;
                tri_w1[p_idx] = 0.0;
            }
        }
    }

    PreviewCacheEntry { mesh, orientation, tri_c0, tri_c1, tri_c2, tri_w0, tri_w1 }
}

const COL_DEEP_OCEAN: [f64; 3] = [0x1d as f64, 0x35 as f64, 0x5e as f64];
const COL_MID_OCEAN: [f64; 3] = [0x2b as f64, 0x50 as f64, 0x84 as f64];
const COL_SHALLOW_SHELF: [f64; 3] = [0x47 as f64, 0x7b as f64, 0xb0 as f64];
const COL_INLAND_LAKE: [f64; 3] = [0x3d as f64, 0x74 as f64, 0xad as f64];
const COL_LOWLAND_LO: [f64; 3] = [0x4c as f64, 0xa6 as f64, 0x5c as f64];
const COL_LOWLAND_HI: [f64; 3] = [0x98 as f64, 0xd1 as f64, 0x66 as f64];
const COL_UPLAND_LO: [f64; 3] = [0xe4 as f64, 0xde as f64, 0x72 as f64];
const COL_UPLAND_HI: [f64; 3] = [0xf5 as f64, 0xb1 as f64, 0x58 as f64];
const COL_RIDGE_LO: [f64; 3] = [0xec as f64, 0x74 as f64, 0x42 as f64];
const COL_RIDGE_HI: [f64; 3] = [0xd1 as f64, 0x3f as f64, 0x38 as f64];
const COL_ALPINE_TOP: [f64; 3] = [0x99 as f64, 0x1b as f64, 0x28 as f64];

fn lerp_rgb(c0: [f64; 3], c1: [f64; 3], t: f64) -> [f64; 3] {
    let u = clamp(t, 0.0, 1.0);
    [c0[0] + (c1[0] - c0[0]) * u, c0[1] + (c1[1] - c0[1]) * u, c0[2] + (c1[2] - c0[2]) * u]
}

fn sample_hypsometric_ramp(elev: f64) -> [f64; 3] {
    if elev < -1800.0 {
        return COL_DEEP_OCEAN;
    }
    if elev < -400.0 {
        return lerp_rgb(COL_DEEP_OCEAN, COL_MID_OCEAN, (elev + 1800.0) / 1400.0);
    }
    if elev < 0.0 {
        return lerp_rgb(COL_MID_OCEAN, COL_SHALLOW_SHELF, (elev + 400.0) / 400.0);
    }
    if elev < 320.0 {
        return lerp_rgb(COL_LOWLAND_LO, COL_LOWLAND_HI, elev / 320.0);
    }
    if elev < 950.0 {
        return lerp_rgb(COL_LOWLAND_HI, COL_UPLAND_LO, (elev - 320.0) / 630.0);
    }
    if elev < 1750.0 {
        return lerp_rgb(COL_UPLAND_LO, COL_UPLAND_HI, (elev - 950.0) / 800.0);
    }
    if elev < 2600.0 {
        return lerp_rgb(COL_UPLAND_HI, COL_RIDGE_LO, (elev - 1750.0) / 850.0);
    }
    if elev < 3400.0 {
        return lerp_rgb(COL_RIDGE_LO, COL_RIDGE_HI, (elev - 2600.0) / 800.0);
    }
    lerp_rgb(COL_RIDGE_HI, COL_ALPINE_TOP, clamp((elev - 3400.0) / 900.0, 0.0, 1.0))
}

/// Renders a `(width × height × 4)` RGBA hypsometric + hillshaded preview of the procedural
/// heightmap for `template` using a cached 1,000-cell mini `MeshGraph`.
pub fn render_template_preview_rgba(template: LandmassTemplate, width: u32, height: u32, seed: u32) -> Vec<u8> {
    let w = (width as usize).max(8);
    let h = (height as usize).max(8);
    let key = (seed, w, h);

    PREVIEW_CACHE.with(|cache_cell| {
        let mut cache = cache_cell.borrow_mut();
        let entry_idx = if let Some(idx) = cache.iter().position(|(k, _)| *k == key) {
            idx
        } else {
            if cache.len() >= 16 {
                cache.remove(0);
            }
            cache.push((key, build_preview_cache_entry(seed, w, h)));
            cache.len() - 1
        };
        let entry = &cache[entry_idx].1;

        let overrides = WorldGenerationOverrides {
            target_cell_count: Some(1000),
            template: Some(template),
            format_id: Some(MapFormatId::R16x9),
            orientation: Some(entry.orientation),
            key_order: vec![
                WorldGenerationOverridesKey::target_cell_count,
                WorldGenerationOverridesKey::template,
                WorldGenerationOverridesKey::format_id,
                WorldGenerationOverridesKey::orientation,
            ],
            ..Default::default()
        };
        let meta = create_world_meta(seed as f64, &overrides, EARTH_RADIUS_METERS);
        let cells = create_empty_world_cells(entry.mesh.cell_count as usize);
        let mut state = WorldState {
            meta,
            mesh: entry.mesh.clone(),
            cells,
            waterbodies: Vec::new(),
            landmass_polygons: Vec::new(),
            rivers: Vec::new(),
            waterfalls: None,
            architectural_spheres: None,
            tectonic_plates: Vec::new(),
            tectonic_boundaries: Vec::new(),
            volcanoes: Vec::new(),
            cultures: Vec::new(),
            languages: Vec::new(),
            religions: Vec::new(),
            namebases: Vec::new(),
            polities: Vec::new(),
            provinces: Vec::new(),
            municipalities: Vec::new(),
            settlements: Vec::new(),
            routes: Vec::new(),
            rural_sites: None,
            rural_routes: None,
            rail_services: None,
            key_order: Vec::new(),
        };
        generate_topology(&mut state);

        let cell_elev = &state.cells.elevation_meters;
        let total_pixels = w * h;
        let mut elev_grid = vec![0.0_f32; total_pixels];
        for p in 0..total_pixels {
            let w0 = entry.tri_w0[p] as f64;
            let w1 = entry.tri_w1[p] as f64;
            let w2 = 1.0 - w0 - w1;
            let e = w0 * cell_elev[entry.tri_c0[p] as usize] as f64
                + w1 * cell_elev[entry.tri_c1[p] as usize] as f64
                + w2 * cell_elev[entry.tri_c2[p] as usize] as f64;
            elev_grid[p] = e as f32;
        }

        let mut endorheic_lake_cutoff = f64::NEG_INFINITY;
        let has_ocean_pixels = elev_grid.iter().any(|&e| e < 0.0);
        if !has_ocean_pixels && h > 6 && w > 8 {
            let mut interior_elevs = Vec::with_capacity((h - 6) * (w - 8));
            for py in 3..(h - 3) {
                for px in 4..(w - 4) {
                    interior_elevs.push(elev_grid[py * w + px] as f64);
                }
            }
            if !interior_elevs.is_empty() {
                interior_elevs.sort_by(|a, b| a.total_cmp(b));
                let max_perim = *interior_elevs.last().unwrap();
                let min_int = interior_elevs[0];
                if max_perim - min_int > 800.0 {
                    let idx = ((interior_elevs.len() as f64 * 0.028).floor() as usize).max(2);
                    endorheic_lake_cutoff = interior_elevs[idx.min(interior_elevs.len() - 1)];
                }
            }
        }

        let mut out = vec![0u8; total_pixels * 4];
        let z_scale = 520.0;
        for py in 0..h {
            let y_prev = py.saturating_sub(1);
            let y_next = (py + 1).min(h - 1);
            for px in 0..w {
                let x_prev = px.saturating_sub(1);
                let x_next = (px + 1).min(w - 1);
                let p = py * w + px;
                let elev = elev_grid[p] as f64;
                let is_endorheic_lake = !has_ocean_pixels
                    && px >= 4
                    && px < w.saturating_sub(4)
                    && py >= 3
                    && py < h.saturating_sub(3)
                    && elev <= endorheic_lake_cutoff;

                let tl = elev_grid[y_prev * w + x_prev] as f64;
                let tc = elev_grid[y_prev * w + px] as f64;
                let tr = elev_grid[y_prev * w + x_next] as f64;
                let ml = elev_grid[py * w + x_prev] as f64;
                let mr = elev_grid[py * w + x_next] as f64;
                let bl = elev_grid[y_next * w + x_prev] as f64;
                let bc = elev_grid[y_next * w + px] as f64;
                let br = elev_grid[y_next * w + x_next] as f64;

                let dzdx = (tr + 2.0 * mr + br - (tl + 2.0 * ml + bl)) * 0.125;
                let dzdy = (bl + 2.0 * bc + br - (tl + 2.0 * tc + tr)) * 0.125;
                let inv_len = 1.0 / (dzdx * dzdx + dzdy * dzdy + z_scale * z_scale).sqrt();
                let shade = clamp((-dzdx * 0.62 - dzdy * 0.62 + z_scale * 0.48) * inv_len, 0.0, 1.0);

                let [mut r, mut g, mut b] = if is_endorheic_lake {
                    COL_INLAND_LAKE
                } else {
                    sample_hypsometric_ramp(elev)
                };

                if elev >= 0.0 && !is_endorheic_lake {
                    let light = 0.74 + 0.44 * shade;
                    r *= light;
                    g *= light;
                    b *= light;
                    if tc < 0.0 || bc < 0.0 || ml < 0.0 || mr < 0.0 {
                        r *= 0.55;
                        g *= 0.58;
                        b *= 0.62;
                    }
                } else {
                    let ocean_light = 0.92 + 0.15 * shade;
                    r *= ocean_light;
                    g *= ocean_light;
                    b *= ocean_light;
                }

                let o = p * 4;
                out[o] = r.clamp(0.0, 255.0).round() as u8;
                out[o + 1] = g.clamp(0.0, 255.0).round() as u8;
                out[o + 2] = b.clamp(0.0, 255.0).round() as u8;
                out[o + 3] = 255;
            }
        }

        out
    })
}
