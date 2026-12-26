//! Build estate voronoi types (`BuildingShape`) for rural site geometry.

use crate::gen::city::cadastral_fields::resolve_parcel_produce::ParcelClimate;
use super::fence_material_for_style::to_world;
use super::synthesize_rural_site_geometry::RuralSiteGeometry;
use crate::core::{encode_meter_ring, rural_site_type_label, CityBuildingFootprint, CityBuildingKind, CityGroundKind, TradeGood};
use crate::gen::city::cadastral_fields::{
    build_organic_voronoi_cells, clip_polygon_half_plane, inset_convex_poly, polygon_stats, resolve_parcel_produce,
    split_poly_against_corridor_segment, VoronoiParcelSeed,
};
use crate::gen::city::geom_helpers::{
    ensure_closed_unique_ring, ensure_winding, inset_poly, l_shape_poly, rect_poly, regular_poly, u_shape_poly, Pt,
};
use std::f64::consts::PI;

/// `pushBuilding`'s `shape`: `'rect' | 'l' | 'u' | 'round' | 'oct' | 'courtyard'`.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum BuildingShape {
    Rect,
    L,
    U,
    Round,
    Oct,
    Courtyard,
}

/// A rectangle in a site's own frame: its centre, width and depth, and its turn from the site's bearing.
#[derive(Clone, Copy)]
pub struct LocalRect {
    pub lx: f64,
    pub ly: f64,
    pub w: f64,
    pub d: f64,
    pub rot_offset: f64,
}

/// What a parcel is used for: its label, the good it produces, and its form.
#[derive(Clone, Copy)]
pub struct ParcelUse<'p> {
    pub detail_label: Option<&'p str>,
    pub produce_good: Option<TradeGood>,
    pub parcel_form: Option<&'p str>,
}

impl<'a> RuralSiteGeometry<'a> {
    /// Populates site type label and primary trade good metadata before building estate parcels.
    pub(super) fn init_estate_metadata(&mut self) {
        self.site_type_label = rural_site_type_label(self.site);
        self.primary_good = self.site.goods.first().copied();
    }

    /// `pushBuilding(lx, ly, w, d, kind, shape = 'rect', heightClass = 2, roofTone = 0, rotOffset = 0)`.
    pub fn push_building(
        &mut self,
        rect: LocalRect,
        kind: CityBuildingKind,
        shape: BuildingShape,
        height_class: u8,
        roof_tone: f64,
    ) {
        let LocalRect { lx, ly, w, d, rot_offset } = rect;
        let [cx, cy] = to_world(lx, ly, self.cos_a, self.sin_a);
        let b_ang = self.ang + rot_offset;
        let mut hole: Option<Vec<Pt>> = None;
        let outer: Vec<Pt> = match shape {
            BuildingShape::Round => regular_poly(12.0, f64::max(w, d) * 0.5, b_ang, cx, cy),
            BuildingShape::Oct => regular_poly(8.0, f64::max(w, d) * 0.5, b_ang, cx, cy),
            BuildingShape::L => l_shape_poly(w, d, 0.5, 0.5, b_ang, cx, cy),
            BuildingShape::U => u_shape_poly(w, d, 0.3, 0.34, b_ang, cx, cy),
            BuildingShape::Courtyard => {
                let outer = rect_poly(w, d, b_ang, cx, cy);
                hole = Some(inset_poly(&outer, 0.45, Some([cx, cy])));
                outer
            }
            BuildingShape::Rect => rect_poly(w, d, b_ang, cx, cy),
        };
        let Some(clean) = ensure_closed_unique_ring(&outer, 4.0) else {
            return;
        };
        // Unconditional dry-land (ocean, lakes, rendered river polygons/channels) & highway clearance!
        if !self.is_poly_dry(&clean, true) || !self.is_poly_clear_of_road_corridors(&clean, 3.0) {
            return;
        }
        let clean_hole = hole.and_then(|h| ensure_closed_unique_ring(&h, 2.0));
        let id = self.b_id;
        self.b_id += 1;
        self.buildings.push(CityBuildingFootprint {
            id,
            ward_id: self.ward_id.clone(),
            kind,
            ring: encode_meter_ring(&clean),
            holes: Some(clean_hole.map(|h| vec![encode_meter_ring(&ensure_winding(&h, false))])),
            roof_tone: ((roof_tone as i64 as i32) & 3) as u32,
            height_class,
            min_zoom: 10,
            style_index: Some(self.style_idx),
        });
    }

    pub fn poly_perimeter_local(poly: &[Pt]) -> f64 {
        let mut p = 0.0;
        let n = poly.len();
        for i in 0..n {
            let a = poly[i];
            let b = poly[(i + 1) % n];
            p += crate::math::len2(b[0] - a[0], b[1] - a[1]);
        }
        p
    }

    /// `pushParcel(lx, ly, w, d, kind, tone, enclosed = false, rotOffset = 0, detailLabel?, produceGood?, parcelForm?)`.
    pub fn push_parcel(
        &mut self,
        rect: LocalRect,
        kind: CityGroundKind,
        tone: f64,
        enclosed: bool,
        parcel_use: ParcelUse<'_>,
    ) {
        let ParcelUse { detail_label, produce_good, parcel_form } = parcel_use;
        let LocalRect { lx, ly, w, d, rot_offset } = rect;
        let [cx, cy] = to_world(lx, ly, self.cos_a, self.sin_a);
        let poly = rect_poly(w, d, self.ang + rot_offset, cx, cy);
        // Unconditional dry-land (including rivers!) and passing road/rail corridor clearance!
        if !self.is_poly_dry(&poly, true) || !self.is_poly_clear_of_road_corridors(&poly, 2.0) {
            return;
        }
        let site = self.site;
        let site_type_label = self.site_type_label;
        let (label, good, form): (String, Option<TradeGood>, String) = if let Some(dl) = detail_label {
            (dl.to_owned(), produce_good.or(self.primary_good), parcel_form.unwrap_or(site_type_label).to_owned())
        } else if matches!(
            kind,
            CityGroundKind::Field
                | CityGroundKind::Orchard
                | CityGroundKind::Pasture
                | CityGroundKind::Paddy
                | CityGroundKind::Terrace
                | CityGroundKind::Garden
        ) {
            let roll = self.rng.next_unit();
            let p = resolve_parcel_produce(
                kind, site.regime, site.style, self.biome,
                ParcelClimate { temp_c: self.temp_c, precip_mm: self.precip }, roll, None,
            );
            (p.label.to_owned(), p.trade_good, p.form.to_owned())
        } else {
            (format!("{} {}", site.specialty, site_type_label), self.primary_good, site_type_label.to_owned())
        };
        self.push_ground(&poly, kind, tone, Some(&label), good, Some(&form));
        if enclosed {
            self.push_enclosure(&poly, 1.3, 12.0);
        }
    }

    /// Builds a contiguous organic Voronoi patchwork of fields/orchards/pastures around the central yard.
    /// `insetM` defaults to 2.5 in TS.
    pub fn build_estate_voronoi(
        &mut self,
        yard_half_r: f64,
        outer_r: f64,
        lane_start: Pt,
        lane_end: Pt,
        inset_m: f64,
    ) -> Vec<Vec<Pt>> {
        let seeds = self.estate_voronoi_seeds(yard_half_r, outer_r);
        let ext = outer_r * 1.6;
        let cells = build_organic_voronoi_cells(&seeds, [-ext, -ext, ext, ext]);
        let mut all_segs: Vec<[f64; 5]> = Vec::with_capacity(1 + self.site_corridors.len());
        all_segs.push([lane_start[0], lane_start[1], lane_end[0], lane_end[1], 6.5]);
        all_segs.extend_from_slice(&self.site_corridors);
        let mut out: Vec<Vec<Pt>> = Vec::new();
        for cell in &cells {
            let seed = cell.seed;
            let raw = &cell.poly;
            let a = f64::atan2(seed.y, seed.x);
            let base = clip_polygon_half_plane(
                raw,
                f64::cos(a) * yard_half_r,
                f64::sin(a) * yard_half_r,
                f64::cos(a),
                f64::sin(a),
            );
            if base.len() < 3 {
                continue;
            }
            let pieces = split_by_corridors(base, &all_segs);
            for piece in &pieces {
                let poly = inset_convex_poly(piece, inset_m);
                if poly.len() < 3 {
                    continue;
                }
                let st = polygon_stats(&poly);
                if st.area >= 1650.0
                    && st.area / f64::max(1.0, Self::poly_perimeter_local(&poly)) >= 7.5
                    && self.is_poly_dry(&poly, true)
                {
                    out.push(poly);
                }
            }
        }
        out
    }

    /// The Voronoi seeds of an estate: a guard ring around the yard, two organic rings of parcels
    /// and an outer guard ring that shapes the perimeter.
    fn estate_voronoi_seeds(&mut self, yard_half_r: f64, outer_r: f64) -> Vec<VoronoiParcelSeed> {
        let mut seeds: Vec<VoronoiParcelSeed> = Vec::with_capacity(8 + 18 + 16);
        let ph1 = self.rng.range(0.0, PI * 2.0);
        let ph2 = self.rng.range(0.0, PI * 2.0);
        let outer_at =
            |a: f64| outer_r * (1.0 + 0.18 * f64::sin(2.0 * a + ph1) + 0.12 * f64::cos(3.0 * a + ph2));
        // Inner guard around central compound
        for i in 0..8 {
            let a = (i as f64 / 8.0) * PI * 2.0;
            seeds.push(VoronoiParcelSeed {
                x: f64::cos(a) * (yard_half_r * 0.6),
                y: f64::sin(a) * (yard_half_r * 0.6),
                ring_frac: -0.2,
                is_guard: true,
            });
        }
        // Two organic rings of contiguous estate parcels
        let ring_counts = [7.0, 11.0];
        for (r_idx, &cnt) in ring_counts.iter().enumerate() {
            let frac = if r_idx == 0 { 0.34 } else { 0.78 };
            let mut i = 0.0;
            while i < cnt {
                let a = self.ang + (i / cnt) * PI * 2.0 + self.rng.range(-0.22 / cnt, 0.22 / cnt) * PI * 2.0;
                let rad = yard_half_r + (outer_at(a) - yard_half_r) * (frac + self.rng.range(-0.08, 0.08));
                seeds.push(VoronoiParcelSeed { x: f64::cos(a) * rad, y: f64::sin(a) * rad, ring_frac: frac, is_guard: false });
                i += 1.0;
            }
        }
        // Outer guard ring for organic estate perimeter
        for i in 0..16 {
            let a = (i as f64 / 16.0) * PI * 2.0;
            let rad = outer_at(a) + 55.0;
            seeds.push(VoronoiParcelSeed { x: f64::cos(a) * rad, y: f64::sin(a) * rad, ring_frac: 1.2, is_guard: true });
        }
        seeds
    }
}

/// Cuts a parcel by each corridor in turn, keeping every piece left clear of them.
fn split_by_corridors(base: Vec<Pt>, all_segs: &[[f64; 5]]) -> Vec<Vec<Pt>> {
    let mut pieces: Vec<Vec<Pt>> = vec![base];
    let mut si = 0;
    while si < all_segs.len() && !pieces.is_empty() {
        let seg = all_segs[si];
        let mut next: Vec<Vec<Pt>> = Vec::with_capacity(pieces.len());
        for piece in &pieces {
            let parts = split_poly_against_corridor_segment(piece, seg[0], seg[1], seg[2], seg[3], seg[4], 850.0);
            next.extend(parts);
        }
        pieces = next;
        si += 1;
    }
    pieces
}
