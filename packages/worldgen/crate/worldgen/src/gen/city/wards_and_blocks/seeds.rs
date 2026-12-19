//! A ground-area object literal with only the keys `{ id, kind, wardId, ring, tone, minZoom, styleIndex? }`.

use super::choose_ward_seed::{build_plaza_ring, choose_ward_seed, clip_polygon_by_bisector, find_matching_ward_rule, PlazaRing};
use super::partition_city_wards_args::PartitionCityWardsArgs;
use crate::core::{
    encode_meter_ring, ArchitecturalStyle, CityGroundArea, CityGroundKind, CityWardPolygon, Prng, SettlementScaleBand, Ward,
    WardLandUse,
};
use crate::gen::city::geom_helpers::{ensure_closed_unique_ring, inset_poly, point_in_poly, polygon_centroid, regular_poly, Pt};
use crate::gen::city::site_context::CitySiteContext;
use fmg_js::jsb::Int16Array;
use std::f64::consts::PI;

/// A ground-area object literal with only the keys `{ id, kind, wardId, ring, tone, minZoom, styleIndex? }`.
pub(crate) fn plain_ground_area(
    id: u32,
    kind: CityGroundKind,
    ward_id: String,
    ring: Int16Array,
    tone: u32,
    min_zoom: u32,
    style_index: Option<u32>,
) -> CityGroundArea {
    CityGroundArea {
        id,
        kind,
        ward_id,
        ring,
        holes: None,
        tone,
        min_zoom,
        style_index,
        detail_label: None,
        parcel_form: None,
        produce_good: None,
    }
}

/// What `partitionCityWardsSeeds` returns.
pub struct PartitionCityWardsSeeds {
    pub base_poly: Vec<Pt>,
    pub ground_areas: Vec<CityGroundArea>,
    pub ground_id: u32,
    pub plaza: PlazaRing,
    /// Each ward's ring in metres, parallel to `wards`.
    pub ward_rings: Vec<Vec<Pt>>,
    pub wards: Vec<CityWardPolygon>,
}

/// One ward's Voronoi cell, as its ground features are drawn from it.
struct WardCell<'w> {
    w: &'w Ward,
    i: usize,
    ring: &'w [Pt],
    centroid: Pt,
    style: ArchitecturalStyle,
    style_idx: u32,
}

/// The ground areas being collected for the wards, with the next free id.
struct WardGround<'a, 'c> {
    ctx: &'a CitySiteContext<'c>,
    rng: &'a mut Prng,
    ground_areas: Vec<CityGroundArea>,
    ground_id: u32,
}

/// Part of `partitionCityWards`: `settlement`, `dryEnvelope`, `baseRadiusM`, `sourceWards`, `seeds`, `basePoly` and what goes with them.
pub fn partition_city_wards_seeds(args: &mut PartitionCityWardsArgs) -> PartitionCityWardsSeeds {
    let ctx = args.ctx;
    let source_wards = &ctx.settlement.wards;
    let seeds = separated_ward_seeds(ctx, args.rng);
    let base_poly = ensure_closed_unique_ring(&ctx.dry_envelope, 50.0)
        .unwrap_or_else(|| regular_poly(16.0, ctx.base_radius_m, 0.0, ctx.center[0], ctx.center[1]));
    let mut wards: Vec<CityWardPolygon> = Vec::with_capacity(source_wards.len());
    let mut ward_rings: Vec<Vec<Pt>> = Vec::with_capacity(source_wards.len());
    // Reserve id 1 for the realized urban-pad prepended after buildings are placed
    let mut ground = WardGround { ctx, rng: &mut *args.rng, ground_areas: Vec::new(), ground_id: 2 };

    for i in 0..source_wards.len() {
        let w = &source_wards[i];
        let valid = ward_cell_ring(&base_poly, &seeds, i, ctx.base_radius_m);
        let centroid = polygon_centroid(&valid);
        let ward_style = ctx.palimpsest.ward_style(w, i);
        let ward_style_idx = ctx.palimpsest.ward_style_index(w, i);
        wards.push(CityWardPolygon {
            ward_id: w.id.clone(),
            name: w.name.clone(),
            land_use: w.land_use,
            wealth: w.wealth,
            density: w.density,
            enclosure_rank: w.enclosure_rank,
            ring: encode_meter_ring(&valid),
            centroid,
            style_index: Some(ward_style_idx),
        });

        ground.push_ward_ground(&WardCell { w, i, ring: &valid, centroid, style: ward_style, style_idx: ward_style_idx });
        ward_rings.push(valid);
    }
    let WardGround { mut ground_areas, mut ground_id, .. } = ground;
    let plaza = build_plaza_ring(ctx, ctx.palimpsest.street_profile(), ctx.center);
    ground_areas.push(plain_ground_area(
        ground_id,
        CityGroundKind::Plaza,
        source_wards.first().map(|w| w.id.clone()).unwrap_or_else(|| "ward-0".to_string()),
        encode_meter_ring(&plaza.ring),
        0,
        10,
        Some(ctx.palimpsest.street_style_index()),
    ));
    ground_id += 1;
    PartitionCityWardsSeeds { base_poly, ground_areas, ground_id, plaza, ward_rings, wards }
}

/// One seed per ward, with identical or nearly identical seeds nudged apart.
fn separated_ward_seeds(ctx: &CitySiteContext, rng: &mut Prng) -> Vec<Pt> {
    let source_wards = &ctx.settlement.wards;
    let mut seeds: Vec<Pt> = Vec::with_capacity(source_wards.len());
    for (idx, w) in source_wards.iter().enumerate() {
        let rule = find_matching_ward_rule(w, ctx.palimpsest.ward_style_spec(w, idx).wards);
        seeds.push(choose_ward_seed(w, idx, source_wards.len(), ctx, rule, rng));
    }
    // Separate identical/nearly identical seeds slightly so Voronoi bisectors remain crisp
    for i in 0..seeds.len() {
        for j in (i + 1)..seeds.len() {
            let dx = seeds[j][0] - seeds[i][0];
            let dy = seeds[j][1] - seeds[i][1];
            if crate::math::len2(dx, dy) < 12.0 {
                let a = (j as f64 * 2.39996) % (PI * 2.0);
                seeds[j] = [seeds[j][0] + f64::cos(a) * 18.0, seeds[j][1] + f64::sin(a) * 18.0];
            }
        }
    }
    seeds
}

/// Ward `i`'s Voronoi cell inside `base_poly`: clipped by the bisector to every other seed, or a
/// small octagon on the seed when nothing usable is left.
fn ward_cell_ring(base_poly: &[Pt], seeds: &[Pt], i: usize, base_radius_m: f64) -> Vec<Pt> {
    let seed_a = seeds[i];
    let mut poly: Vec<Pt> = base_poly.to_vec();
    for j in 0..seeds.len() {
        if i == j {
            continue;
        }
        poly = clip_polygon_by_bisector(&poly, seed_a, seeds[j]);
        if poly.len() < 3 {
            break;
        }
    }

    match ensure_closed_unique_ring(&poly, 40.0) {
        Some(v) => v,
        None => regular_poly(8.0, f64::max(24.0, base_radius_m * 0.22), i as f64 * 0.4, seed_a[0], seed_a[1]),
    }
}

/// The distance from `p` to the nearest edge of `ring`.
fn min_edge_distance(ring: &[Pt], p: Pt) -> f64 {
    let mut min_edge_d = f64::INFINITY;
    let en = ring.len();
    let mut ej = en.wrapping_sub(1);
    for ei in 0..en {
        let ea = ring[ej];
        let eb = ring[ei];
        let edx = eb[0] - ea[0];
        let edy = eb[1] - ea[1];
        let el2 = edx * edx + edy * edy;
        let u = if el2 > 1e-6 {
            f64::max(0.0, f64::min(1.0, ((p[0] - ea[0]) * edx + (p[1] - ea[1]) * edy) / el2))
        } else {
            0.0
        };
        let d = crate::math::len2(p[0] - (ea[0] + u * edx), p[1] - (ea[1] + u * edy));
        if d < min_edge_d {
            min_edge_d = d;
        }
        ej = ei;
    }
    min_edge_d
}

impl WardGround<'_, '_> {
    /// Organic, parcel-scaled ground features (never opaque geometric Voronoi pie slices)
    fn push_ward_ground(&mut self, ward: &WardCell) {
        let w = ward.w;
        if ward.style == ArchitecturalStyle::SylvanCanopy || ward.style == ArchitecturalStyle::LivingFlora {
            self.push_canopy_crowns(ward);
        } else if w.land_use == WardLandUse::Parkland || w.land_use == WardLandUse::Agrarian {
            self.push_garden_patch(ward);
        } else if ward.style == ArchitecturalStyle::Andean || ward.style == ArchitecturalStyle::Puebloan {
            self.push_terrace_ground(ward);
        }
    }

    /// Tree crowns scattered around the ward's centroid and the town center.
    fn push_canopy_crowns(&mut self, ward: &WardCell) {
        let base_crowns = if self.ctx.scale_band == SettlementScaleBand::Village {
            5
        } else if self.ctx.scale_band == SettlementScaleBand::Town {
            8
        } else {
            12
        };
        let crown_count = base_crowns + if ward.w.land_use == WardLandUse::Parkland { 3 } else { 0 };
        let cluster_max_r = f64::min(self.ctx.base_radius_m * 0.82, 1100.0);
        for c in 0..crown_count {
            let ang = (c as f64 / crown_count as f64) * PI * 2.0 + ward.i as f64 * 0.7;
            let dist = (0.12 + self.rng.next() * 0.80) * cluster_max_r;
            let anchor = if c % 2 == 0 { ward.centroid } else { self.ctx.center };
            let radius_scale = if c % 2 == 0 { 0.45 } else { 1.0 };
            let cx = anchor[0] + f64::cos(ang) * dist * radius_scale;
            let cy = anchor[1] + f64::sin(ang) * dist * radius_scale;
            if point_in_poly(cx, cy, ward.ring) && self.ctx.is_dry(cx, cy, 0.0) {
                let crown_r = self.rng.range(30.0, 82.0);
                let rot = self.rng.range(0.0, 1.0);
                self.ground_areas.push(plain_ground_area(
                    self.ground_id,
                    CityGroundKind::CanopyZone,
                    ward.w.id.clone(),
                    encode_meter_ring(&regular_poly(12.0, crown_r, rot, cx, cy)),
                    3,
                    10,
                    Some(ward.style_idx),
                ));
                self.ground_id += 1;
            }
        }
    }

    /// Organic rounded park/garden patch inside the ward (never a sharp geometric Voronoi pie slice!)
    fn push_garden_patch(&mut self, ward: &WardCell) {
        let kind = if ward.w.land_use == WardLandUse::Parkland {
            CityGroundKind::Park
        } else if ward.style == ArchitecturalStyle::Andean {
            CityGroundKind::Terrace
        } else {
            CityGroundKind::Field
        };
        let min_edge_d = min_edge_distance(ward.ring, ward.centroid);
        let rx = f64::max(24.0, f64::min(self.ctx.base_radius_m * 0.20, min_edge_d * 0.72));
        let ry = f64::max(20.0, rx * self.rng.range(0.68, 0.92));
        let p_ang = self.ctx.primary_axis_rad + ward.i as f64 * 0.65;
        let mut organic_pts: Vec<Pt> = Vec::with_capacity(12);
        let n_verts = 12;
        for vi in 0..n_verts {
            let a = (vi as f64 / n_verts as f64) * PI * 2.0;
            let jitter = 0.86 + self.rng.next() * 0.24;
            let lx = f64::cos(a) * rx * jitter;
            let ly = f64::sin(a) * ry * jitter;
            let cos_a = f64::cos(p_ang);
            let sin_a = f64::sin(p_ang);
            organic_pts.push([ward.centroid[0] + lx * cos_a - ly * sin_a, ward.centroid[1] + lx * sin_a + ly * cos_a]);
        }
        let inner = ensure_closed_unique_ring(&organic_pts, 30.0);
        if let Some(inner) = inner {
            if self.ctx.is_dry(ward.centroid[0], ward.centroid[1], 12.0) {
                self.ground_areas.push(plain_ground_area(
                    self.ground_id,
                    kind,
                    ward.w.id.clone(),
                    encode_meter_ring(&inner),
                    (ward.i % 4) as u32,
                    10,
                    Some(ward.style_idx),
                ));
                self.ground_id += 1;
            }
        }
    }

    /// The inset terrace of an Andean or Puebloan ward.
    fn push_terrace_ground(&mut self, ward: &WardCell) {
        let inner = ensure_closed_unique_ring(&inset_poly(ward.ring, 0.68, Some(ward.centroid)), 30.0);
        if let Some(inner) = inner {
            if self.ctx.is_dry(ward.centroid[0], ward.centroid[1], 8.0) {
                self.ground_areas.push(plain_ground_area(
                    self.ground_id,
                    CityGroundKind::Terrace,
                    ward.w.id.clone(),
                    encode_meter_ring(&inner),
                    ((ward.i + 1) % 4) as u32,
                    10,
                    Some(ward.style_idx),
                ));
                self.ground_id += 1;
            }
        }
    }
}
