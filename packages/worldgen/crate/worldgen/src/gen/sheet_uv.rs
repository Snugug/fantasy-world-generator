//! Sheet UV transforms (`rotate_sheet_uv_cw`, `transform_sheet_uv`, `invert_sheet_uv_transform`,
//! `sheet_uv_transform_flags`) and frame-orientation helpers shared by mesh and relief code.

use crate::core::{
    decompose_aspect_id, get_format_landscape_ratio, mercator_normalized_to_lon_lat, GeoBounds, MapAspectId,
    MapFormatId, MapOrientation, WorldMeta,
};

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

/// Forward canonical-to-sheet transform: clockwise `rot` quarter-turns, then screen-space
/// East/West (`flip_x`) and North/South (`flip_y`) reflections.
pub fn transform_sheet_uv(u: f64, v: f64, rot: u8, flip_x: bool, flip_y: bool) -> [f64; 2] {
    let [mut su, mut sv] = rotate_sheet_uv_cw(u, v, rot);
    if flip_x {
        su = 1.0 - su;
    }
    if flip_y {
        sv = 1.0 - sv;
    }
    [su, sv]
}

/// Exact inverse of `transform_sheet_uv`: undoes screen-space reflections, then inverse rotation.
pub fn invert_sheet_uv_transform(su: f64, sv: f64, rot: u8, flip_x: bool, flip_y: bool) -> [f64; 2] {
    let su = if flip_x { 1.0 - su } else { su };
    let sv = if flip_y { 1.0 - sv } else { sv };
    invert_sheet_uv_rotation(su, sv, rot)
}

#[allow(clippy::too_many_arguments)]
pub fn project_sheet_uv_to_bounds(
    su: f64,
    sv: f64,
    bounds: &GeoBounds,
    nx_min: f64,
    ny_south: f64,
    span_nx: f64,
    span_ny: f64,
) -> [f64; 2] {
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

/// Screen-space East/West mirror flag from `meta.params`.
pub fn sheet_flip_x(meta: &WorldMeta) -> bool {
    meta.params.flip_horizontal.unwrap_or(false)
}

/// Screen-space North/South mirror flag from `meta.params`.
pub fn sheet_flip_y(meta: &WorldMeta) -> bool {
    meta.params.flip_vertical.unwrap_or(false)
}

/// Packed sheet UV transform flags: bits `0..2` = `relative_sheet_rotation`, bit `2` = `flip_x`,
/// bit `3` = `flip_y`. Shared by CPU volcanic relief and WebGL2 RTT shaders.
pub fn sheet_uv_transform_flags(meta: &WorldMeta) -> u8 {
    (relative_sheet_rotation(meta) & 3)
        | (u8::from(sheet_flip_x(meta)) << 2)
        | (u8::from(sheet_flip_y(meta)) << 3)
}
