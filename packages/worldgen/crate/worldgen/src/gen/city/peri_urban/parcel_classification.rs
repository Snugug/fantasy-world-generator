//! Per-parcel classification helpers: preparing parcel metadata and rolls, proximity flags,
//! industrial/mine-fringe predicates, and interior corner picking for outbuilding placement.

use super::belt_context::{IndustrialRole, PeriUrbanBelt};
use super::orchard_canopies::OrchardCluster;
use crate::core::AgrarianRegime;
use crate::gen::city::cadastral_fields::{inset_convex_poly, point_in_poly, PolyStats};
use crate::gen::city::geom_helpers::Pt;
use std::f64::consts::PI;

/// Snapshot of a single clipped parcel's geometry, distances, and RNG rolls used during population.
pub struct ParcelBody {
    pub idx: usize,
    pub ci: usize,
    pub ring_frac: f64,
    pub poly: Vec<Pt>,
    pub stats: PolyStats,
    pub dist_river: f64,
    pub dist_road: f64,
    pub orchard_cluster: Option<OrchardCluster>,
    pub role_roll: f64,
    pub produce_roll: f64,
    pub cell_ang: f64,
}

/// Spatial proximity flags classifying whether a parcel sits in the inner belt or near water/roads.
pub struct ParcelProximity {
    pub is_inner: bool,
    pub near_river: bool,
    pub near_road: bool,
}

/// Classifies a parcel's proximity to the urban edge, rivers, and roads.
pub fn classify_parcel_proximity(body: &ParcelBody) -> ParcelProximity {
    ParcelProximity { is_inner: body.ring_frac < 0.34, near_river: body.dist_river < 105.0, near_road: body.dist_road < 95.0 }
}

impl PeriUrbanBelt<'_, '_> {
    /// Copies clipped parcel metadata and draws its role, produce, and orientation rolls.
    pub fn prepare_parcel_body(&mut self, idx: usize) -> ParcelBody {
        let cell = &self.clipped_cells[idx];
        let ci = cell.ci;
        let ang = cell.ang;
        let mut body = ParcelBody {
            idx,
            ci,
            ring_frac: cell.seed.ring_frac,
            poly: cell.poly.clone(),
            stats: cell.stats,
            dist_river: cell.dist_river,
            dist_road: cell.dist_road,
            orchard_cluster: cell.orchard_cluster,
            role_roll: 0.0,
            produce_roll: 0.0,
            cell_ang: 0.0,
        };
        body.role_roll = self.rng.next_unit();
        body.produce_roll = self.rng.next_unit();
        body.cell_ang = match self.regime {
            AgrarianRegime::CenturiatedGrid => self.ctx.primary_axis_rad,
            AgrarianRegime::HillsideTerrace => self.ctx.contour_angle_rad,
            _ => ang + (if ci.is_multiple_of(2) { PI * 0.5 } else { 0.0 }) + self.rng.range(-0.22, 0.22),
        };
        body
    }

    /// Returns the reserved peri-urban industrial quarter role for this parcel, if any.
    pub fn parcel_industrial_role(&self, body: &ParcelBody) -> Option<IndustrialRole> {
        self.industrial_cell_roles[body.idx]
    }

    /// Returns whether this parcel lies in the rough upland grazing buffer around a peri-urban mine pit.
    pub fn is_near_mine_pit(&self, body: &ParcelBody) -> bool {
        match self.extraction.mine_center {
            Some(mc) => crate::math::len2(body.stats.cx - mc[0], body.stats.cy - mc[1]) < 185.0,
            None => false,
        }
    }
}

impl ParcelBody {
    /// Picks an inset corner of the parcel polygon (and its vertex index) for placing a farm building.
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

    /// Picks an inset corner position inside the parcel polygon for placing a farm building.
    pub fn pick_interior_corner(&self, inset_dist: f64) -> Option<Pt> {
        self.pick_interior_corner_at(inset_dist).map(|(v, _)| v)
    }
}
