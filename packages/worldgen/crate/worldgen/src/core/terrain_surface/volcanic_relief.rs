//! The analytical volcano relief field the terrain tiles add to the ground surface.

use super::volcanic_relief_profiles::{sample_volcano_spec_canonical, VolcanoReliefSpec};
use super::volcanic_relief_spec::{build_volcano_relief_spec, unrotate_volcano_uv_cw};
use crate::core::{
    default_map_width_km_for_template, lon_lat_to_mercator_normalized, GeoBounds, LandmassTemplate, Volcano,
    WorldState,
};
use crate::gen::mesh::{format_id_of, landmass_orientation, sheet_spans, sheet_uv_transform_flags};

pub struct VolcanoReliefField {
    pub aspect_ratio: f64,
    pub rot: u8,
    pub nx_min: f64,
    pub ny_south: f64,
    pub inv_span_nx: f64,
    pub inv_span_ny: f64,
    pub specs: Vec<VolcanoReliefSpec>,
    pub union_min_x: f64,
    pub union_max_x: f64,
    pub union_min_y: f64,
    pub union_max_y: f64,
}

fn resolve_volcano_canonical_uv(
    v: &Volcano,
    canonical_cell_u: Option<&[f32]>,
    canonical_cell_v: Option<&[f32]>,
    [nx_min, ny_south, inv_span_nx, inv_span_ny]: [f64; 4],
    rot: u8,
) -> (f64, f64) {
    let cid = v.cell_id as usize;
    match (canonical_cell_u, canonical_cell_v) {
        (Some(u), Some(vv)) if cid < u.len() && cid < vv.len() => (u[cid] as f64, vv[cid] as f64),
        _ => {
            let [nx, ny] = lon_lat_to_mercator_normalized(v.lon, v.lat);
            let su = (nx - nx_min) * inv_span_nx;
            let sv = (ny - ny_south) * inv_span_ny;
            unrotate_volcano_uv_cw(su, sv, rot)
        }
    }
}

fn expand_union_bounds(bounds: &mut [f64; 4], cx: f64, cy: f64, radius: f64) {
    if cx - radius < bounds[0] {
        bounds[0] = cx - radius;
    }
    if cx + radius > bounds[1] {
        bounds[1] = cx + radius;
    }
    if cy - radius < bounds[2] {
        bounds[2] = cy - radius;
    }
    if cy + radius > bounds[3] {
        bounds[3] = cy + radius;
    }
}

/// Each cell's canonical sheet coordinates, where the world keeps them.
#[derive(Clone, Copy)]
pub struct CanonicalCellUv<'p> {
    pub u: Option<&'p [f32]>,
    pub v: Option<&'p [f32]>,
}

pub fn build_volcano_relief_field_from_parts(
    volcanoes: &[Volcano],
    world_seed: u32,
    template: LandmassTemplate,
    aspect_ratio: f64,
    rot: u8,
    bounds: &GeoBounds,
    cell_uv: CanonicalCellUv<'_>,
) -> VolcanoReliefField {
    let CanonicalCellUv { u: canonical_cell_u, v: canonical_cell_v } = cell_uv;
    let template_height_km = default_map_width_km_for_template(template) / aspect_ratio;
    let [nx_min, ny_south] = lon_lat_to_mercator_normalized(bounds.min_lon, bounds.min_lat);
    let [nx_max, ny_north] = lon_lat_to_mercator_normalized(bounds.max_lon, bounds.max_lat);
    let span_nx = nx_max - nx_min;
    let span_ny = ny_north - ny_south;
    let inv_span_nx = if span_nx.abs() > 1e-12 { 1.0 / span_nx } else { 0.0 };
    let inv_span_ny = if span_ny.abs() > 1e-12 { 1.0 / span_ny } else { 0.0 };

    let mut specs = Vec::with_capacity(volcanoes.len());
    let mut union_bounds = [f64::INFINITY, f64::NEG_INFINITY, f64::INFINITY, f64::NEG_INFINITY];

    for v in volcanoes {
        let (cu, cv) = resolve_volcano_canonical_uv(
            v,
            canonical_cell_u,
            canonical_cell_v,
            [nx_min, ny_south, inv_span_nx, inv_span_ny],
            rot,
        );
        let cx = cu * aspect_ratio;
        let cy = cv;
        let spec = build_volcano_relief_spec(
            v,
            [cx, cy],
            world_seed,
            aspect_ratio,
            template_height_km,
            rot,
            [nx_min, ny_south, span_nx, span_ny],
        );
        expand_union_bounds(&mut union_bounds, cx, cy, spec.outer_radius);
        specs.push(spec);
    }

    VolcanoReliefField {
        aspect_ratio,
        rot,
        nx_min,
        ny_south,
        inv_span_nx,
        inv_span_ny,
        specs,
        union_min_x: union_bounds[0],
        union_max_x: union_bounds[1],
        union_min_y: union_bounds[2],
        union_max_y: union_bounds[3],
    }
}

pub fn build_volcano_relief_field(state: &WorldState) -> VolcanoReliefField {
    let (span_x, span_y) = sheet_spans(format_id_of(&state.meta), landmass_orientation(&state.meta));
    let aspect_ratio = span_x / span_y;
    let rot = sheet_uv_transform_flags(&state.meta);
    build_volcano_relief_field_from_parts(
        &state.volcanoes, state.meta.world_seed, state.meta.params.template, aspect_ratio, rot, &state.meta.bounds,
        CanonicalCellUv {
            u: state.mesh.canonical_cell_u.as_ref().map(|v| v.as_slice()),
            v: state.mesh.canonical_cell_v.as_ref().map(|v| v.as_slice()),
        },
    )
}

pub fn evaluate_volcanic_relief_at_canonical(field: &VolcanoReliefField, cx: f64, cy: f64) -> f64 {
    if field.specs.is_empty() {
        return 0.0;
    }
    if cx < field.union_min_x || cx > field.union_max_x || cy < field.union_min_y || cy > field.union_max_y {
        return 0.0;
    }
    let mut total = 0.0;
    for spec in &field.specs {
        total += sample_volcano_spec_canonical(spec, cx, cy);
    }
    total
}

pub fn filter_volcano_specs_for_box(
    field: &VolcanoReliefField,
    min_lon: f64,
    max_lon: f64,
    min_lat: f64,
    max_lat: f64,
) -> Vec<&VolcanoReliefSpec> {
    field
        .specs
        .iter()
        .filter(|s| s.max_lon >= min_lon && s.min_lon <= max_lon && s.max_lat >= min_lat && s.min_lat <= max_lat)
        .collect()
}

pub fn evaluate_volcanic_relief_specs_at_lon_lat(
    field: &VolcanoReliefField,
    specs: &[&VolcanoReliefSpec],
    lon: f64,
    lat: f64,
) -> f64 {
    if specs.is_empty() {
        return 0.0;
    }
    let [nx, ny] = lon_lat_to_mercator_normalized(lon, lat);
    let su = (nx - field.nx_min) * field.inv_span_nx;
    let sv = (ny - field.ny_south) * field.inv_span_ny;
    let (cu, cv) = unrotate_volcano_uv_cw(su, sv, field.rot);
    let cx = cu * field.aspect_ratio;
    let mut total = 0.0;
    for spec in specs {
        total += sample_volcano_spec_canonical(spec, cx, cv);
    }
    total
}

pub fn evaluate_volcanic_relief_at_lon_lat(field: &VolcanoReliefField, lon: f64, lat: f64) -> f64 {
    if field.specs.is_empty() {
        return 0.0;
    }
    if !field
        .specs
        .iter()
        .any(|s| lon >= s.min_lon && lon <= s.max_lon && lat >= s.min_lat && lat <= s.max_lat)
    {
        return 0.0;
    }
    let [nx, ny] = lon_lat_to_mercator_normalized(lon, lat);
    let su = (nx - field.nx_min) * field.inv_span_nx;
    let sv = (ny - field.ny_south) * field.inv_span_ny;
    let (cu, cv) = unrotate_volcano_uv_cw(su, sv, field.rot);
    let cx = cu * field.aspect_ratio;
    let mut total = 0.0;
    for spec in &field.specs {
        total += sample_volcano_spec_canonical(spec, cx, cv);
    }
    total
}
