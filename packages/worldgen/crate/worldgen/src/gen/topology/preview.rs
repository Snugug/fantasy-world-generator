//! Hypsometric + hillshaded RGBA preview renderer for landmass templates.
//!
//! Runs the exact full-resolution mesh, topology, and ocean flood-fill pipeline shared with world
//! generation so every thumbnail faithfully matches the landmass structure, framing, orientation,
//! rotation, flips, and proportions of generated worlds.

use std::cell::RefCell;

use rayon::prelude::*;
use serde::{Deserialize, Serialize};

use super::generate_topology::generate_topology_parts;
use super::preview_cache::{PreviewCache, PreviewMeshKey, PreviewRasterKey};
use super::preview_shade::render_from_elevations;
use crate::core::{
    create_empty_world_cells, create_world_meta, LandmassTemplate, MapFormatId, MapOrientation, MeshGraph,
    WorldGenerationOverrides, WorldState, DEFAULT_TARGET_CELL_COUNT, EARTH_RADIUS_METERS,
};
use crate::gen::hydrology::ocean_flood_fill::flood_fill_ocean;
use crate::gen::mesh::{
    format_id_of, landmass_orientation, relative_sheet_rotation, sheet_flip_x, sheet_flip_y,
};

thread_local! {
    static PREVIEW_CACHE: RefCell<PreviewCache> = RefCell::new(PreviewCache::default());
}

/// Full options for rendering a single template preview matching active studio settings.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TemplatePreviewOptions {
    pub template: LandmassTemplate,
    pub width: u32,
    pub height: u32,
    pub seed: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_cell_count: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub format_id: Option<MapFormatId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub orientation: Option<MapOrientation>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub landmass_orientation: Option<MapOrientation>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rotation_quarter_turns: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub flip_horizontal: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub flip_vertical: Option<bool>,
}

/// Options for rendering a batch of template previews in parallel over one shared mesh.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct TemplatePreviewBatchOptions {
    pub templates: Vec<LandmassTemplate>,
    pub width: u32,
    pub height: u32,
    pub seed: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_cell_count: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub format_id: Option<MapFormatId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub orientation: Option<MapOrientation>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub landmass_orientation: Option<MapOrientation>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rotation_quarter_turns: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub flip_horizontal: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub flip_vertical: Option<bool>,
}

/// Resolved sheet geometry shared across all templates in a preview request.
#[derive(Clone, Copy)]
struct ResolvedPreviewSheet {
    seed: u32,
    w: usize,
    h: usize,
    mesh_key: PreviewMeshKey,
    raster_key: PreviewRasterKey,
    format_id: MapFormatId,
    orientation: MapOrientation,
    landmass_ori: MapOrientation,
    rotation_quarter_turns: Option<f64>,
    flip_x: bool,
    flip_y: bool,
    target_cells: u32,
}

fn resolve_sheet(
    width: u32,
    height: u32,
    seed: u32,
    target_cell_count: Option<u32>,
    format_id: Option<MapFormatId>,
    orientation: Option<MapOrientation>,
    landmass_ori: Option<MapOrientation>,
    rotation_quarter_turns: Option<f64>,
    flip_horizontal: Option<bool>,
    flip_vertical: Option<bool>,
) -> ResolvedPreviewSheet {
    let w = (width as usize).max(8);
    let h = (height as usize).max(8);
    let default_ori = if h > w { MapOrientation::Portrait } else { MapOrientation::Landscape };
    let target_cells = target_cell_count.unwrap_or(DEFAULT_TARGET_CELL_COUNT).max(400);
    let overrides = WorldGenerationOverrides {
        target_cell_count: Some(target_cells),
        format_id: Some(format_id.unwrap_or(MapFormatId::R16x9)),
        orientation: Some(orientation.unwrap_or(default_ori)),
        landmass_orientation: landmass_ori,
        rotation_quarter_turns,
        flip_horizontal,
        flip_vertical,
        ..Default::default()
    };
    let meta = create_world_meta(seed as f64, &overrides, EARTH_RADIUS_METERS);
    let fmt = format_id_of(&meta);
    let lm_ori = landmass_orientation(&meta);
    let active_ori = meta.params.orientation.unwrap_or(default_ori);
    let rot_rel = relative_sheet_rotation(&meta);
    let fx = sheet_flip_x(&meta);
    let fy = sheet_flip_y(&meta);
    let mesh_key: PreviewMeshKey = (seed, fmt, lm_ori, target_cells);
    let raster_key: PreviewRasterKey = (mesh_key, w, h, rot_rel, fx, fy);
    ResolvedPreviewSheet {
        seed,
        w,
        h,
        mesh_key,
        raster_key,
        format_id: fmt,
        orientation: active_ori,
        landmass_ori: lm_ori,
        rotation_quarter_turns,
        flip_x: fx,
        flip_y: fy,
        target_cells,
    }
}

/// Checks whether `world` was built on the exact canonical mesh of `sheet`.
fn world_matches_mesh(world: &WorldState, sheet: &ResolvedPreviewSheet) -> bool {
    world.meta.world_seed == sheet.seed
        && format_id_of(&world.meta) == sheet.format_id
        && landmass_orientation(&world.meta) == sheet.landmass_ori
        && world.meta.params.target_cell_count == sheet.target_cells
        && world.mesh.canonical_cell_u.is_some()
        && world.mesh.canonical_cell_v.is_some()
}

/// Computes canonical post-topology + ocean-flood-filled elevations in meters on `mesh`.
fn compute_template_elevations(
    template: LandmassTemplate,
    sheet: &ResolvedPreviewSheet,
    mesh: &MeshGraph,
) -> Vec<f32> {
    let overrides = WorldGenerationOverrides {
        target_cell_count: Some(sheet.target_cells),
        template: Some(template),
        format_id: Some(sheet.format_id),
        orientation: Some(sheet.orientation),
        landmass_orientation: Some(sheet.landmass_ori),
        rotation_quarter_turns: sheet.rotation_quarter_turns,
        flip_horizontal: Some(sheet.flip_x),
        flip_vertical: Some(sheet.flip_y),
        ..Default::default()
    };
    let meta = create_world_meta(sheet.seed as f64, &overrides, EARTH_RADIUS_METERS);
    let mut cells = create_empty_world_cells(mesh.cell_count as usize);
    let mut tectonic_plates = Vec::new();
    let mut tectonic_boundaries = Vec::new();
    let mut volcanoes = Vec::new();
    generate_topology_parts(&meta, mesh, &mut cells, &mut tectonic_plates, &mut tectonic_boundaries, &mut volcanoes);
    flood_fill_ocean(mesh, &mut cells);
    cells.elevation_meters.0
}

/// Renders one `(width × height × 4)` RGBA preview using full options, reusing `world`'s mesh and
/// elevations when they match the requested sheet settings.
pub fn render_template_preview_with_options(opts: &TemplatePreviewOptions, world: Option<&WorldState>) -> Vec<u8> {
    let sheet = resolve_sheet(
        opts.width,
        opts.height,
        opts.seed,
        opts.target_cell_count,
        opts.format_id,
        opts.orientation,
        opts.landmass_orientation,
        opts.rotation_quarter_turns,
        opts.flip_horizontal,
        opts.flip_vertical,
    );
    let matching_world = world.filter(|w| world_matches_mesh(w, &sheet));
    let borrowed_mesh = matching_world.map(|w| &w.mesh);

    PREVIEW_CACHE.with(|cache_cell| {
        let mut cache = cache_cell.borrow_mut();
        let mesh_idx = cache.ensure_mesh(sheet.mesh_key, borrowed_mesh);
        let raster_idx = cache.ensure_raster(mesh_idx, sheet.raster_key);

        if let Some(w_state) = matching_world {
            if w_state.meta.params.template == opts.template {
                return render_from_elevations(
                    cache.raster_at(raster_idx),
                    &w_state.cells.elevation_meters,
                    sheet.w,
                    sheet.h,
                );
            }
        }
        if let Some(elev) = cache.get_elevation(sheet.mesh_key, opts.template) {
            return render_from_elevations(cache.raster_at(raster_idx), elev, sheet.w, sheet.h);
        }
        let elev = compute_template_elevations(opts.template, &sheet, &cache.mesh_at(mesh_idx).mesh);
        let rgba = render_from_elevations(cache.raster_at(raster_idx), &elev, sheet.w, sheet.h);
        cache.put_elevation(sheet.mesh_key, opts.template, elev);
        rgba
    })
}

/// Renders a batch of templates on one shared mesh in parallel via Rayon, returning concatenated
/// RGBA frames (`templates.len() * width * height * 4` bytes).
pub fn render_template_preview_batch(opts: &TemplatePreviewBatchOptions, world: Option<&WorldState>) -> Vec<u8> {
    if opts.templates.is_empty() {
        return Vec::new();
    }
    let sheet = resolve_sheet(
        opts.width,
        opts.height,
        opts.seed,
        opts.target_cell_count,
        opts.format_id,
        opts.orientation,
        opts.landmass_orientation,
        opts.rotation_quarter_turns,
        opts.flip_horizontal,
        opts.flip_vertical,
    );
    let matching_world = world.filter(|w| world_matches_mesh(w, &sheet));
    let borrowed_mesh = matching_world.map(|w| &w.mesh);

    PREVIEW_CACHE.with(|cache_cell| {
        let mut cache = cache_cell.borrow_mut();
        let mesh_idx = cache.ensure_mesh(sheet.mesh_key, borrowed_mesh);
        let raster_idx = cache.ensure_raster(mesh_idx, sheet.raster_key);

        let mut missing: Vec<LandmassTemplate> = Vec::new();
        for &tpl in &opts.templates {
            let is_active_world = matching_world.is_some_and(|w| w.meta.params.template == tpl);
            if !is_active_world && cache.get_elevation(sheet.mesh_key, tpl).is_none() && !missing.contains(&tpl) {
                missing.push(tpl);
            }
        }
        if !missing.is_empty() {
            let mesh = &cache.mesh_at(mesh_idx).mesh;
            let computed: Vec<(LandmassTemplate, Vec<f32>)> = missing
                .par_iter()
                .map(|&tpl| (tpl, compute_template_elevations(tpl, &sheet, mesh)))
                .collect();
            for (tpl, elev) in computed {
                cache.put_elevation(sheet.mesh_key, tpl, elev);
            }
        }

        let lookup = cache.raster_at(raster_idx);
        let frame_bytes = sheet.w * sheet.h * 4;
        let mut out = Vec::with_capacity(opts.templates.len() * frame_bytes);
        for &tpl in &opts.templates {
            let elev: &[f32] = if let Some(w_state) = matching_world.filter(|w| w.meta.params.template == tpl) {
                &w_state.cells.elevation_meters
            } else {
                cache.get_elevation(sheet.mesh_key, tpl).expect("elevation computed above")
            };
            out.extend_from_slice(&render_from_elevations(lookup, elev, sheet.w, sheet.h));
        }
        out
    })
}

/// Renders a `(width × height × 4)` RGBA hypsometric + hillshaded preview of `template` at full
/// default world resolution (`DEFAULT_TARGET_CELL_COUNT`).
pub fn render_template_preview_rgba(template: LandmassTemplate, width: u32, height: u32, seed: u32) -> Vec<u8> {
    let opts = TemplatePreviewOptions {
        template,
        width,
        height,
        seed,
        target_cell_count: None,
        format_id: None,
        orientation: None,
        landmass_orientation: None,
        rotation_quarter_turns: None,
        flip_horizontal: None,
        flip_vertical: None,
    };
    render_template_preview_with_options(&opts, None)
}
