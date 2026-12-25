//! Top-level parcel population dispatcher, orchard cluster emission, and mine-fringe pasture.

use super::peri_emit::PeriFootprint;
use super::belt_context::PeriUrbanBelt;
use super::orchard_canopies::OrchardCluster;
use super::parcel_classification::{classify_parcel_proximity, ParcelBody};
use super::parcel_seeding::PeriShape;
use crate::core::{CityBuildingKind, CityGroundKind, WallMaterial};

impl PeriUrbanBelt<'_, '_> {
    /// Populates every clipped parcel in order with spatially zoned land uses and buildings.
    pub fn populate_all_parcels(&mut self) {
        for idx in 0..self.clipped_cells.len() {
            self.populate_parcel(idx);
        }
    }

    /// Contiguous orchard/vineyard cluster parcel with exterior-only perimeter wall and full canopy fill.
    fn populate_orchard_parcel(&mut self, body: &ParcelBody, idx: usize, orchard_cluster: OrchardCluster) {
        let poly = &body.poly;
        let is_a = orchard_cluster == OrchardCluster::A;
        let c_prod = if is_a { self.orchards.cluster_a_prod } else { self.orchards.cluster_b_prod }.expect("cluster produce");
        let c_polys = if is_a { std::mem::take(&mut self.orchards.cluster_a_cells) } else { std::mem::take(&mut self.orchards.cluster_b_cells) };
        let is_trellis = c_prod.is_trellis.unwrap_or(false);
        let c_axis = if is_trellis {
            self.orchards.vineyard_axis_rad
        } else if is_a {
            self.orchards.axis_a
        } else {
            self.orchards.axis_b
        };
        self.push_ground(
            poly,
            CityGroundKind::Orchard,
            if is_a { 0 } else { 1 },
            Some(c_prod.label),
            c_prod.trade_good,
            Some(c_prod.form),
        );
        self.push_exterior_enclosure(poly, idx, &c_polys, None);
        if is_a {
            self.orchards.cluster_a_cells = c_polys;
        } else {
            self.orchards.cluster_b_cells = c_polys;
        }
        self.populate_orchard_canopies(poly, c_axis, is_trellis);
        if body.ring_frac < 0.36 && self.rng.next_unit() < 0.35 {
            if let Some(spot) = body.pick_interior_corner(12.0) {
                let b_kind = if matches!(c_prod.label, "Wine Vineyard" | "Apple Orchard" | "Pear Orchard") {
                    CityBuildingKind::Brewery
                } else {
                    CityBuildingKind::Barn
                };
                self.push_peri_building(
                    PeriFootprint { x: spot[0], y: spot[1], w: 14.0, d: 9.5, ang: c_axis }, b_kind, PeriShape::Rect,
                    2, 1,
                );
            }
        }
    }

    /// Upland pasture behind a dry-stone wall beside the mine pit.
    fn populate_mine_fringe_pasture(&mut self, body: &ParcelBody) {
        let (poly, ci) = (&body.poly, body.ci);
        let pr = self.produce_no_ctx(CityGroundKind::Pasture, 0.65);
        self.push_ground(poly, CityGroundKind::Pasture, ci % 4, Some(pr.label), pr.trade_good, Some("Upland pasture"));
        self.push_enclosure(poly, Some(WallMaterial::DryStone));
    }

    /// Dispatches a single clipped parcel to its extractive, industrial, orchard, mine-fringe,
    /// inner-belt, or outer-quilt populator.
    pub fn populate_parcel(&mut self, idx: usize) {
        let body = self.prepare_parcel_body(idx);
        if idx as i64 == self.extraction.cell_idx {
            if let Some(extractive_kind) = self.extraction.kind {
                self.populate_extractive_parcel(&body, extractive_kind);
                return;
            }
        }
        if let Some(ind_role) = self.parcel_industrial_role(&body) {
            self.populate_industrial_parcel(&body, ind_role);
            return;
        }
        if let Some(orchard_cluster) = body.orchard_cluster {
            self.populate_orchard_parcel(&body, idx, orchard_cluster);
            return;
        }
        if self.is_near_mine_pit(&body) {
            self.populate_mine_fringe_pasture(&body);
            return;
        }
        let proximity = classify_parcel_proximity(&body);
        if proximity.is_inner {
            self.populate_inner_belt_parcel(&body, &proximity);
            return;
        }
        self.populate_outer_quilt_parcel(&body, &proximity);
    }
}
