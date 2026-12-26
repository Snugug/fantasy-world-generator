//! Peri-urban ground, canopy, enclosure, and farm building emission helpers.

use super::belt_context::PeriUrbanBelt;
use super::parcel_seeding::PeriShape;
use crate::core::{
    encode_meter_polyline, encode_meter_ring, quantize_city_meters, CityBuildingFootprint, CityBuildingKind,
    CityGroundArea, CityGroundKind, CityWallSegment, TradeGood, WallMaterial,
};
use crate::gen::city::cadastral_fields::resolve_parcel_output_for_label;
use crate::gen::city::geom_helpers::{ensure_closed_unique_ring, l_shape_poly, rect_poly, regular_poly, Pt};
use crate::jsb::Int16Array;

/// A peri-urban building's footprint: its centre, width, depth and bearing.
#[derive(Clone, Copy)]
pub struct PeriFootprint {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub d: f64,
    pub ang: f64,
}

impl PeriUrbanBelt<'_, '_> {
    /// `pushGround(rawPts, kind, tone, _minZoom, detailLabel, produceGood, parcelForm)`.
    pub fn push_ground(
        &mut self,
        raw_pts: &[Pt],
        kind: CityGroundKind,
        tone: usize,
        detail_label: Option<&str>,
        produce_good: Option<TradeGood>,
        parcel_form: Option<&str>,
    ) -> bool {
        let Some(clean) = ensure_closed_unique_ring(raw_pts, 10.0) else {
            return false;
        };
        let ring = encode_meter_ring(&clean);
        if kind == CityGroundKind::CanopyZone {
            self.note_canopy_ring(&ring);
        }
        let resolved_good = match detail_label {
            Some(lbl) => resolve_parcel_output_for_label(lbl, produce_good).0,
            None => produce_good,
        };
        let id = self.g_id;
        self.g_id += 1;
        self.ground_areas.push(CityGroundArea {
            id,
            kind,
            ward_id: self.ward_id.clone(),
            ring,
            holes: None,
            tone: (tone & 3) as u32,
            // Emit continuously from z7 (same zoom as city-ground layer)
            min_zoom: 7,
            style_index: Some(self.style_index),
            detail_label: Some(detail_label.map(str::to_string)),
            parcel_form: Some(parcel_form.map(str::to_string)),
            produce_good: Some(resolved_good),
        });
        true
    }

    fn note_canopy_ring(&mut self, ring: &[i16]) {
        let mut i = 0;
        while i + 1 < ring.len() {
            let qx = ring[i] as f64;
            let qy = ring[i + 1] as f64;
            if qx < self.canopy_bounds.min_qx {
                self.canopy_bounds.min_qx = qx;
            }
            if qx > self.canopy_bounds.max_qx {
                self.canopy_bounds.max_qx = qx;
            }
            if qy < self.canopy_bounds.min_qy {
                self.canopy_bounds.min_qy = qy;
            }
            if qy > self.canopy_bounds.max_qy {
                self.canopy_bounds.max_qy = qy;
            }
            i += 2;
        }
    }

    /// `pushGround(pts, 'canopy-zone', 3, 11)` for a tree crown or vine row.
    pub fn push_canopy(&mut self, pts: &[Pt]) {
        let n = pts.len();
        let mut ring: Vec<i16> = Vec::with_capacity(n * 2);
        for p in pts {
            let qx = quantize_city_meters(p[0]);
            let qy = quantize_city_meters(p[1]);
            ring.push(qx as i16);
            ring.push(qy as i16);
            if qx < self.canopy_bounds.min_qx {
                self.canopy_bounds.min_qx = qx;
            }
            if qx > self.canopy_bounds.max_qx {
                self.canopy_bounds.max_qx = qx;
            }
            if qy < self.canopy_bounds.min_qy {
                self.canopy_bounds.min_qy = qy;
            }
            if qy > self.canopy_bounds.max_qy {
                self.canopy_bounds.max_qy = qy;
            }
        }
        let id = self.g_id;
        self.g_id += 1;
        self.ground_areas.push(CityGroundArea {
            id,
            kind: CityGroundKind::CanopyZone,
            ward_id: self.ward_id.clone(),
            ring: Int16Array::from(ring),
            holes: None,
            tone: 3,
            min_zoom: 7,
            style_index: Some(self.style_index),
            detail_label: Some(None),
            parcel_form: Some(None),
            produce_good: Some(None),
        });
    }

    /// `pushEnclosure(ringPts, material = fenceMat)`.
    pub fn push_enclosure(&mut self, ring_pts: &[Pt], material: Option<WallMaterial>) {
        if ring_pts.len() < 3 {
            return;
        }
        let mut closed: Vec<Pt> = Vec::with_capacity(ring_pts.len() + 1);
        closed.extend_from_slice(ring_pts);
        closed.push(ring_pts[0]);
        let id = self.enc_id;
        self.enc_id += 1;
        self.enclosures.push(CityWallSegment {
            id,
            coords: encode_meter_polyline(&closed),
            material: material.unwrap_or(self.fence_mat),
            thickness_meters: 1.05,
            enclosure_rank: 0,
            min_zoom: 7,
            style_index: Some(self.style_index),
            ruined: None,
        });
    }

    pub fn push_peri_building(
        &mut self,
        footprint: PeriFootprint,
        kind: CityBuildingKind,
        shape: PeriShape,
        height_class: u8,
        roof_tone: u32,
    ) {
        let PeriFootprint { x, y, w, d, ang } = footprint;
        if !self.ctx.is_dry(x, y, f64::max(w, d) * 0.6) {
            return;
        }
        if self.is_point_corridor_blocked(x, y, f64::max(w, d) * 0.55) {
            return;
        }
        let pts = match shape {
            PeriShape::Oct => regular_poly(8.0, f64::max(w, d) * 0.5, ang, x, y),
            PeriShape::Round => regular_poly(10.0, f64::max(w, d) * 0.5, ang, x, y),
            PeriShape::L => l_shape_poly(w, d, 0.5, 0.5, ang, x, y),
            PeriShape::Rect => rect_poly(w, d, ang, x, y),
        };
        let Some(clean) = ensure_closed_unique_ring(&pts, 4.0) else {
            return;
        };
        let id = self.b_id;
        self.b_id += 1;
        self.peri_buildings.push(CityBuildingFootprint {
            id,
            ward_id: self.ward_id.clone(),
            kind,
            ring: encode_meter_ring(&clean),
            holes: None,
            roof_tone: roof_tone & 3,
            height_class,
            min_zoom: 10,
            style_index: Some(self.style_index),
        });
    }
}
