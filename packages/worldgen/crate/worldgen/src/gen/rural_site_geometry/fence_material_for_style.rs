//! Transforms local complex coordinates `(lx, ly)` rotated by `ang` around `(0, 0)`.

use crate::core::{dequantize_city_meters, ArchitecturalStyle, WallMaterial};
use crate::gen::city::geom_helpers::Pt;

pub fn expand_bounds_from_buffer(buf: &[i16], pad_m: f64, bounds: &mut [f64; 4]) {
    let mut i = 0;
    while i + 1 < buf.len() {
        let x = dequantize_city_meters(buf[i] as f64);
        let y = dequantize_city_meters(buf[i + 1] as f64);
        if x - pad_m < bounds[0] {
            bounds[0] = x - pad_m;
        }
        if y - pad_m < bounds[1] {
            bounds[1] = y - pad_m;
        }
        if x + pad_m > bounds[2] {
            bounds[2] = x + pad_m;
        }
        if y + pad_m > bounds[3] {
            bounds[3] = y + pad_m;
        }
        i += 2;
    }
}

/// Transforms local complex coordinates `(lx, ly)` rotated by `ang` around `(0, 0)`.
#[inline]
pub fn to_world(lx: f64, ly: f64, cos_a: f64, sin_a: f64) -> Pt {
    [lx * cos_a - ly * sin_a, lx * sin_a + ly * cos_a]
}

pub fn fence_material_for_style(style: ArchitecturalStyle) -> WallMaterial {
    use ArchitecturalStyle as S;
    match style {
        S::GrecoRoman | S::Andean | S::EastSouthernAfrican | S::SubterraneanHold => WallMaterial::DryStone,
        S::IslamicPersianate | S::EgyptianMesopotamian | S::WestAfrican | S::Puebloan => WallMaterial::Mudbrick,
        _ => WallMaterial::LivingThorn,
    }
}
