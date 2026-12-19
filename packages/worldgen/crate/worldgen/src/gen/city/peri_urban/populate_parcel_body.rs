//! Port of packages/generator/src/city/peri-urban/populate-parcel-body.ts.


use super::build_peri_urban_belt_args::PeriUrbanBelt;
use super::is_inner::populate_parcel_body_is_inner;
use super::peri_urban_belt_populate_parcel_body_args::ParcelBody;
use super::populate_orchard_canopies::OrchardCluster;
use super::push_canopy::PeriShape;
use crate::core::{CityBuildingKind, CityGroundKind, TradeGood, WallMaterial};

impl PeriUrbanBelt<'_, '_> {
    /// Contiguous Orchard / Vineyard cluster (seamless plot with exterior-only perimeter wall & 100% fill!)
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
            Some(c_prod.good),
            Some(c_prod.form),
        );
        self.push_exterior_enclosure(poly, idx, &c_polys, None);
        if is_a {
            self.orchards.cluster_a_cells = c_polys;
        } else {
            self.orchards.cluster_b_cells = c_polys;
        }
        self.populate_orchard_canopies(poly, c_axis, is_trellis);
        if body.ring_frac < 0.36 && self.rng.next() < 0.35 {
            if let Some(spot) = body.pick_interior_corner(12.0) {
                let b_kind = if c_prod.good == TradeGood::Wine || c_prod.good == TradeGood::Cider {
                    CityBuildingKind::Brewery
                } else {
                    CityBuildingKind::Barn
                };
                self.push_peri_building(spot[0], spot[1], 14.0, 9.5, c_axis, b_kind, PeriShape::Rect, 2, 1);
            }
        }
    }

    /// Upland pasture behind a dry-stone wall beside the mine pit.
    fn populate_mine_fringe_pasture(&mut self, body: &ParcelBody) {
        let (poly, ci) = (&body.poly, body.ci);
        let pr = self.produce_no_ctx(CityGroundKind::Pasture, 0.65);
        self.push_ground(poly, CityGroundKind::Pasture, ci % 4, Some(pr.label), Some(pr.good), Some("Upland pasture"));
        self.push_enclosure(poly, Some(WallMaterial::DryStone));
    }

    /// Part of `buildPeriUrbanBelt`: the body of `populateParcel`.
    pub fn populate_parcel_body(&mut self, idx: usize) {
        let body = self.populate_parcel_body_pick_interior_corner(idx);
        if idx as i64 == self.extraction.cell_idx {
            if let Some(extractive_kind) = self.extraction.kind {
                self.populate_extractive_parcel(&body, extractive_kind);
                return;
            }
        }
        if let Some(ind_role) = self.populate_parcel_body_ind_role(&body) {
            self.populate_industrial_parcel(&body, ind_role);
            return;
        }
        if let Some(orchard_cluster) = body.orchard_cluster {
            self.populate_orchard_parcel(&body, idx, orchard_cluster);
            return;
        }
        if self.populate_parcel_body_near_mine_pit(&body) {
            self.populate_mine_fringe_pasture(&body);
            return;
        }
        let is_inner_part = populate_parcel_body_is_inner(&body);
        if is_inner_part.is_inner {
            self.populate_inner_belt_parcel(&body, &is_inner_part);
            return;
        }
        self.populate_outer_quilt_parcel(&body, &is_inner_part);
    }
}
