//! Port of packages/generator/src/city/peri-urban/pick-interior-corner.ts.

use super::build_peri_urban_belt_args::PeriUrbanBelt;
use super::peri_urban_belt_populate_parcel_body_args::ParcelBody;
use crate::core::AgrarianRegime;
use crate::gen::city::cadastral_fields::{inset_convex_poly, point_in_poly};
use crate::gen::city::geom_helpers::Pt;
use std::f64::consts::PI;

impl PeriUrbanBelt<'_, '_> {
    /// Part of `periUrbanBeltPopulateParcelBody`: `ctx`, `rng`, `biome`, `style`, `elev`, `precip` and what goes with them.
    pub fn populate_parcel_body_pick_interior_corner(&mut self, idx: usize) -> ParcelBody {
        let cell = &self.clipped_cells[idx];
        let ci = cell.ci;
        let ang = cell.ang;
        let mut body = ParcelBody {
            idx,
            ci,
            ring_frac: cell.seed.ring_frac,
            poly: cell.poly.clone(),
            stats: cell.stats.clone(),
            dist_river: cell.dist_river,
            dist_road: cell.dist_road,
            squeezed_between_rails: cell.squeezed_between_rails,
            orchard_cluster: cell.orchard_cluster,
            role_roll: 0.0,
            produce_roll: 0.0,
            cell_ang: 0.0,
        };
        body.role_roll = self.rng.next();
        body.produce_roll = self.rng.next();
        body.cell_ang = match self.regime {
            AgrarianRegime::CenturiatedGrid => self.ctx.primary_axis_rad,
            AgrarianRegime::HillsideTerrace => self.ctx.contour_angle_rad,
            _ => ang + (if ci % 2 == 0 { PI * 0.5 } else { 0.0 }) + self.rng.range(-0.22, 0.22),
        };
        body
    }
}

impl ParcelBody {
    /// `pickInteriorCorner(insetDist = 18)`: the corner and its index in the inset polygon.
    pub fn pick_interior_corner_at(&self, inset_dist: f64) -> Option<(Pt, usize)> {
        let shrunk = inset_convex_poly(&self.poly, inset_dist);
        if shrunk.len() < 3 {
            return None;
        }
        let k = self.ci % shrunk.len();
        let v = shrunk[k];
        if !point_in_poly(v[0], v[1], &self.poly) {
            return None;
        }
        Some((v, k))
    }

    /// `pickInteriorCorner(insetDist)`.
    pub fn pick_interior_corner(&self, inset_dist: f64) -> Option<Pt> {
        self.pick_interior_corner_at(inset_dist).map(|(v, _)| v)
    }
}
