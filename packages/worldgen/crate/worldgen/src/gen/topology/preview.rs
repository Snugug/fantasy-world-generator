//! Hypsometric + hillshaded RGBA preview renderer for landmass templates.

use std::cell::RefCell;

use super::generate_topology::generate_topology;
use super::get_blob_power::clamp;
use super::preview_cache::{build_preview_cache_entry, PreviewCacheEntry};
use super::preview_ramp::{sample_hypsometric_ramp, COL_INLAND_LAKE};
use crate::core::{
    create_empty_world_cells, create_world_meta, LandmassTemplate, MapFormatId, WorldGenerationOverrides,
    WorldGenerationOverridesKey, WorldState, EARTH_RADIUS_METERS,
};

thread_local! {
    static PREVIEW_CACHE: RefCell<Vec<((u32, usize, usize), PreviewCacheEntry)>> = const { RefCell::new(Vec::new()) };
}

/// An empty 1,000-cell world of `template` on the cached preview mesh, ready for topology.
fn preview_state(template: LandmassTemplate, seed: u32, entry: &PreviewCacheEntry) -> WorldState {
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
    WorldState {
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
    }
}

/// Each pixel's elevation, interpolated across its triangle of cells.
fn interpolate_elevations(entry: &PreviewCacheEntry, cell_elev: &[f32], total_pixels: usize) -> Vec<f32> {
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
    elev_grid
}

/// The elevation up to which a sea-less preview shows its interior as lake: the lowest 2.8% of
/// interior pixels when the relief exceeds 800 m, else none.
fn endorheic_lake_cutoff(elev_grid: &[f32], w: usize, h: usize, has_ocean_pixels: bool) -> f64 {
    let mut endorheic_lake_cutoff = f64::NEG_INFINITY;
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
    endorheic_lake_cutoff
}

/// A pixel's hillshade and the elevations of its four direct neighbours.
struct PixelRelief {
    shade: f64,
    tc: f64,
    bc: f64,
    ml: f64,
    mr: f64,
}

/// Sobel hillshade of the pixel `(px, py)`, lit from the north-west.
fn pixel_relief(elev_grid: &[f32], w: usize, h: usize, px: usize, py: usize) -> PixelRelief {
    let z_scale = 520.0;
    let y_prev = py.saturating_sub(1);
    let y_next = (py + 1).min(h - 1);
    let x_prev = px.saturating_sub(1);
    let x_next = (px + 1).min(w - 1);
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
    PixelRelief { shade, tc, bc, ml, mr }
}

/// The colour of a pixel at `elev`: lake blue or the hypsometric tint, lit by its hillshade,
/// with land darkened along the water's edge.
fn shaded_color(elev: f64, is_endorheic_lake: bool, relief: &PixelRelief) -> [f64; 3] {
    let PixelRelief { shade, tc, bc, ml, mr } = *relief;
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
    [r, g, b]
}

/// Shades every pixel of the elevation grid into RGBA bytes.
fn shade_pixels(elev_grid: &[f32], w: usize, h: usize) -> Vec<u8> {
    let total_pixels = w * h;
    let has_ocean_pixels = elev_grid.iter().any(|&e| e < 0.0);
    let endorheic_lake_cutoff = endorheic_lake_cutoff(elev_grid, w, h, has_ocean_pixels);
    let mut out = vec![0u8; total_pixels * 4];
    for py in 0..h {
        for px in 0..w {
            let p = py * w + px;
            let elev = elev_grid[p] as f64;
            let is_endorheic_lake = !has_ocean_pixels
                && px >= 4
                && px < w.saturating_sub(4)
                && py >= 3
                && py < h.saturating_sub(3)
                && elev <= endorheic_lake_cutoff;
            let relief = pixel_relief(elev_grid, w, h, px, py);
            let [r, g, b] = shaded_color(elev, is_endorheic_lake, &relief);

            let o = p * 4;
            out[o] = r.clamp(0.0, 255.0).round() as u8;
            out[o + 1] = g.clamp(0.0, 255.0).round() as u8;
            out[o + 2] = b.clamp(0.0, 255.0).round() as u8;
            out[o + 3] = 255;
        }
    }
    out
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

        let mut state = preview_state(template, seed, entry);
        generate_topology(&mut state);

        let cell_elev = &state.cells.elevation_meters;
        let total_pixels = w * h;
        let elev_grid = interpolate_elevations(entry, cell_elev, total_pixels);
        shade_pixels(&elev_grid, w, h)
    })
}
