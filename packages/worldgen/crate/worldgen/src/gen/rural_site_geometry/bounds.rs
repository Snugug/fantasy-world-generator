//! Port of packages/generator/src/rural-site-geometry/bounds.ts.

use super::fence_material_for_style::expand_bounds_from_buffer;
use super::synthesize_rural_site_geometry_args::RuralSiteGeometry;
use crate::core::{CityMicroLabel, CityMicroLabelKind};

impl<'a> RuralSiteGeometry<'a> {
    /// Part of `synthesizeRuralSiteGeometry`: `bounds`.
    pub fn rural_site_geometry_bounds(&mut self) -> [f64; 4] {
        let r = self.r;
        self.labels.push(CityMicroLabel {
            id: self.id_base + 900,
            text: self.site.name.clone(),
            x_meters: 0.0,
            y_meters: -r * 0.34,
            kind: CityMicroLabelKind::Landmark,
            min_zoom: 14,
            priority: 16,
        });
        let mut bounds: [f64; 4] = [f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY];
        for g in &self.ground_areas {
            expand_bounds_from_buffer(&g.ring, 0.0, &mut bounds);
        }
        for wa in &self.water_areas {
            expand_bounds_from_buffer(&wa.ring, 0.0, &mut bounds);
        }
        for wl in &self.water_lines {
            expand_bounds_from_buffer(&wl.coords, wl.width_meters, &mut bounds);
        }
        for st in &self.streets {
            expand_bounds_from_buffer(&st.coords, st.width_meters, &mut bounds);
        }
        for w in &self.walls {
            expand_bounds_from_buffer(&w.coords, w.thickness_meters, &mut bounds);
        }
        for b in &self.buildings {
            expand_bounds_from_buffer(&b.ring, 0.0, &mut bounds);
        }
        if !bounds[0].is_finite() {
            bounds[0] = -r;
            bounds[1] = -r;
            bounds[2] = r;
            bounds[3] = r;
        }
        bounds
    }
}
