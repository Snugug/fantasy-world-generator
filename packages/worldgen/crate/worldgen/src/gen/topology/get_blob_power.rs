//! Get blob power helpers (`is_boundary_open`, `clamp`, `get_blob_power`) for topology.

use crate::core::LandmassTemplate;

/// `BOUNDARY_OPEN_TEMPLATES`.
pub const BOUNDARY_OPEN_TEMPLATES: &[LandmassTemplate] = &[
    LandmassTemplate::OldWorld,
    LandmassTemplate::Mediterranean,
    LandmassTemplate::InlandSea,
    LandmassTemplate::Peninsula,
    LandmassTemplate::Isthmus,
    LandmassTemplate::Taklamakan,
    LandmassTemplate::Fractious,
];

/// `BOUNDARY_OPEN_TEMPLATES.has(tpl)`.
#[inline]
pub fn is_boundary_open(tpl: LandmassTemplate) -> bool {
    BOUNDARY_OPEN_TEMPLATES.contains(&tpl)
}

#[inline]
pub fn clamp(v: f64, lo: f64, hi: f64) -> f64 {
    if v < lo {
        lo
    } else if v > hi {
        hi
    } else {
        v
    }
}

pub fn get_blob_power(cell_count: f64) -> f64 {
    let hop_scale = (5000.0 / f64::max(500.0, cell_count)).sqrt();
    f64::powf(0.968, hop_scale)
}

pub fn get_line_power(cell_count: f64) -> f64 {
    let hop_scale = (5000.0 / f64::max(500.0, cell_count)).sqrt();
    f64::powf(0.85, hop_scale)
}

pub const GRID_DIM: usize = 32;
