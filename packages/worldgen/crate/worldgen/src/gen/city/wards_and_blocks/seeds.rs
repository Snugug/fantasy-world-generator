//! Port of packages/generator/src/city/wards-and-blocks/seeds.ts.

use super::choose_ward_seed::{build_plaza_ring, choose_ward_seed, clip_polygon_by_bisector, find_matching_ward_rule, PlazaRing};
use super::partition_city_wards_args::PartitionCityWardsArgs;
use crate::core::{
    encode_meter_ring, ArchitecturalStyle, CityGroundArea, CityGroundKind, CityWardPolygon, SettlementScaleBand, WardLandUse,
};
use crate::gen::city::geom_helpers::{ensure_closed_unique_ring, inset_poly, point_in_poly, polygon_centroid, regular_poly, Pt};
use fmg_js::jsb::Int16Array;
use fmg_js::{math, JsMap};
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
    pub ward_rings_by_id: JsMap<String, Vec<Pt>>,
    pub wards: Vec<CityWardPolygon>,
}

/// Part of `partitionCityWards`: `settlement`, `dryEnvelope`, `baseRadiusM`, `sourceWards`, `seeds`, `basePoly` and what goes with them.
pub fn partition_city_wards_seeds(args: &mut PartitionCityWardsArgs) -> PartitionCityWardsSeeds {
    let ctx = args.ctx;
    let rng = &mut *args.rng;
    let settlement = ctx.settlement;
    let dry_envelope = &ctx.dry_envelope;
    let base_radius_m = ctx.base_radius_m;
    let source_wards = &settlement.wards;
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
            if math::hypot2(dx, dy) < 12.0 {
                let a = (j as f64 * 2.39996) % (PI * 2.0);
                seeds[j] = [seeds[j][0] + math::cos(a) * 18.0, seeds[j][1] + math::sin(a) * 18.0];
            }
        }
    }
    let base_poly = ensure_closed_unique_ring(dry_envelope, 50.0)
        .unwrap_or_else(|| regular_poly(16.0, base_radius_m, 0.0, ctx.center[0], ctx.center[1]));
    let mut wards: Vec<CityWardPolygon> = Vec::with_capacity(source_wards.len());
    let mut ward_rings_by_id: JsMap<String, Vec<Pt>> = JsMap::default();
    let mut ground_areas: Vec<CityGroundArea> = Vec::new();
    // Reserve id 1 for the realized urban-pad prepended after buildings are placed
    let mut ground_id: u32 = 2;

    for i in 0..source_wards.len() {
        let w = &source_wards[i];
        let seed_a = seeds[i];
        let mut poly: Vec<Pt> = base_poly.clone();
        for j in 0..source_wards.len() {
            if i == j {
                continue;
            }
            poly = clip_polygon_by_bisector(&poly, seed_a, seeds[j]);
            if poly.len() < 3 {
                break;
            }
        }

        let valid = match ensure_closed_unique_ring(&poly, 40.0) {
            Some(v) => v,
            None => regular_poly(8.0, fmg_js::max(24.0, base_radius_m * 0.22), i as f64 * 0.4, seed_a[0], seed_a[1]),
        };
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

        // Organic, parcel-scaled ground features (never opaque geometric Voronoi pie slices)
        if ward_style == ArchitecturalStyle::SylvanCanopy || ward_style == ArchitecturalStyle::LivingFlora {
            let base_crowns = if ctx.scale_band == SettlementScaleBand::Village {
                5
            } else if ctx.scale_band == SettlementScaleBand::Town {
                8
            } else {
                12
            };
            let crown_count = base_crowns + if w.land_use == WardLandUse::Parkland { 3 } else { 0 };
            let cluster_max_r = fmg_js::min(base_radius_m * 0.82, 1100.0);
            for c in 0..crown_count {
                let ang = (c as f64 / crown_count as f64) * PI * 2.0 + i as f64 * 0.7;
                let dist = (0.12 + rng.next() * 0.80) * cluster_max_r;
                let anchor = if c % 2 == 0 { centroid } else { ctx.center };
                let radius_scale = if c % 2 == 0 { 0.45 } else { 1.0 };
                let cx = anchor[0] + math::cos(ang) * dist * radius_scale;
                let cy = anchor[1] + math::sin(ang) * dist * radius_scale;
                if point_in_poly(cx, cy, &valid) && ctx.is_dry(cx, cy, 0.0) {
                    let crown_r = rng.range(30.0, 82.0);
                    let rot = rng.range(0.0, 1.0);
                    ground_areas.push(plain_ground_area(
                        ground_id,
                        CityGroundKind::CanopyZone,
                        w.id.clone(),
                        encode_meter_ring(&regular_poly(12.0, crown_r, rot, cx, cy)),
                        3,
                        10,
                        Some(ward_style_idx),
                    ));
                    ground_id += 1;
                }
            }
        } else if w.land_use == WardLandUse::Parkland || w.land_use == WardLandUse::Agrarian {
            // Organic rounded park/garden patch inside the ward (never a sharp geometric Voronoi pie slice!)
            let kind = if w.land_use == WardLandUse::Parkland {
                CityGroundKind::Park
            } else if ward_style == ArchitecturalStyle::Andean {
                CityGroundKind::Terrace
            } else {
                CityGroundKind::Field
            };
            let mut min_edge_d = f64::INFINITY;
            let en = valid.len();
            let mut ej = en.wrapping_sub(1);
            for ei in 0..en {
                let ea = valid[ej];
                let eb = valid[ei];
                let edx = eb[0] - ea[0];
                let edy = eb[1] - ea[1];
                let el2 = edx * edx + edy * edy;
                let u = if el2 > 1e-6 {
                    fmg_js::max(0.0, fmg_js::min(1.0, ((centroid[0] - ea[0]) * edx + (centroid[1] - ea[1]) * edy) / el2))
                } else {
                    0.0
                };
                let d = math::hypot2(centroid[0] - (ea[0] + u * edx), centroid[1] - (ea[1] + u * edy));
                if d < min_edge_d {
                    min_edge_d = d;
                }
                ej = ei;
            }
            let rx = fmg_js::max(24.0, fmg_js::min(base_radius_m * 0.20, min_edge_d * 0.72));
            let ry = fmg_js::max(20.0, rx * rng.range(0.68, 0.92));
            let p_ang = ctx.primary_axis_rad + i as f64 * 0.65;
            let mut organic_pts: Vec<Pt> = Vec::with_capacity(12);
            let n_verts = 12;
            for vi in 0..n_verts {
                let a = (vi as f64 / n_verts as f64) * PI * 2.0;
                let jitter = 0.86 + rng.next() * 0.24;
                let lx = math::cos(a) * rx * jitter;
                let ly = math::sin(a) * ry * jitter;
                let cos_a = math::cos(p_ang);
                let sin_a = math::sin(p_ang);
                organic_pts.push([centroid[0] + lx * cos_a - ly * sin_a, centroid[1] + lx * sin_a + ly * cos_a]);
            }
            let inner = ensure_closed_unique_ring(&organic_pts, 30.0);
            if let Some(inner) = inner {
                if ctx.is_dry(centroid[0], centroid[1], 12.0) {
                    ground_areas.push(plain_ground_area(
                        ground_id,
                        kind,
                        w.id.clone(),
                        encode_meter_ring(&inner),
                        (i % 4) as u32,
                        10,
                        Some(ward_style_idx),
                    ));
                    ground_id += 1;
                }
            }
        } else if ward_style == ArchitecturalStyle::Andean || ward_style == ArchitecturalStyle::Puebloan {
            let inner = ensure_closed_unique_ring(&inset_poly(&valid, 0.68, Some(centroid)), 30.0);
            if let Some(inner) = inner {
                if ctx.is_dry(centroid[0], centroid[1], 8.0) {
                    ground_areas.push(plain_ground_area(
                        ground_id,
                        CityGroundKind::Terrace,
                        w.id.clone(),
                        encode_meter_ring(&inner),
                        ((i + 1) % 4) as u32,
                        10,
                        Some(ward_style_idx),
                    ));
                    ground_id += 1;
                }
            }
        }
        ward_rings_by_id.insert(w.id.clone(), valid);
    }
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
    PartitionCityWardsSeeds { base_poly, ground_areas, ground_id, plaza, ward_rings_by_id, wards }
}
