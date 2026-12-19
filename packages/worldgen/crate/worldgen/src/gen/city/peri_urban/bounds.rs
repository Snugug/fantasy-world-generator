//! Port of packages/generator/src/city/peri-urban/bounds.ts.

use super::build_peri_urban_belt_args::PeriUrbanBelt;
use super::split_poly_across_segments::expand_bounds;
use crate::core::CityGroundKind;

impl PeriUrbanBelt<'_, '_> {
    /// Part of `buildPeriUrbanBelt`: `bounds`.
    pub fn bounds_part(&self) -> [f64; 4] {
        let mut bounds = [f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY];
        for g in &self.ground_areas {
            if g.kind != CityGroundKind::CanopyZone {
                expand_bounds(&g.ring, 0.0, &mut bounds);
            }
        }
        if self.canopy_bounds.min_qx <= self.canopy_bounds.max_qx {
            let q = [self.canopy_bounds.min_qx as i16, self.canopy_bounds.min_qy as i16, self.canopy_bounds.max_qx as i16, self.canopy_bounds.max_qy as i16];
            expand_bounds(&q, 0.0, &mut bounds);
        }
        for wl in &self.water_lines {
            expand_bounds(&wl.coords, wl.width_meters, &mut bounds);
        }
        for enc in &self.enclosures {
            expand_bounds(&enc.coords, enc.thickness_meters, &mut bounds);
        }
        for b in &self.peri_buildings {
            expand_bounds(&b.ring, 0.0, &mut bounds);
        }
        bounds
    }
}
