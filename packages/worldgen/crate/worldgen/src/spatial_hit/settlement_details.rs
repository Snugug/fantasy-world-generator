//! Street-level settlement detail hit-testing (landmarks, buildings, wards, peri-urban parcels)
//! and rural-site footprint hit-testing.

use super::geom::{point_in_quantized_polygon, point_in_quantized_ring};
use super::types::{HitBuildingDetails, HitLandmarkDetails, HitWardDetails};
use super::SpatialHitIndex;
use crate::core::{
    lon_lat_to_local_meters, CityGroundArea, CityGroundKind, CityPeriUrbanBelt, RealizedRuralSiteGeometry,
    RealizedSettlementGeometry, Settlement, TradeGood,
};
use crate::gen::city::cadastral_fields::{format_trade_good_label, resolve_parcel_output_for_label};
use crate::loaded_world::LoadedWorld;

pub struct CachedSettlementGeom {
    pub synthesized: Option<RealizedSettlementGeometry>,
    pub building_bboxes: Vec<f32>,
}

#[derive(Default)]
pub struct SettlementDetailHits {
    pub ward: Option<HitWardDetails>,
    pub landmark: Option<HitLandmarkDetails>,
    pub building: Option<HitBuildingDetails>,
    pub peri_urban_kind: Option<CityGroundKind>,
    pub peri_urban_label: Option<String>,
    pub peri_urban_form: Option<String>,
    pub peri_urban_good: Option<TradeGood>,
    pub peri_urban_produces: Option<String>,
}

fn record_ground_parcel_hit(pg: &CityGroundArea, out: &mut SettlementDetailHits) {
    let label = pg.detail_label.clone().flatten();
    let raw_good = pg.produce_good.flatten();
    let (good, produces) = match label.as_deref() {
        Some(lbl) => resolve_parcel_output_for_label(lbl, raw_good),
        None => (raw_good, raw_good.map(format_trade_good_label)),
    };
    out.peri_urban_kind = Some(pg.kind);
    out.peri_urban_label = label;
    out.peri_urban_form = pg.parcel_form.clone().flatten();
    out.peri_urban_good = good;
    out.peri_urban_produces = produces.map(str::to_owned);
}

fn find_hit_landmark(geom: &RealizedSettlementGeometry, dx_m: f64, dy_m: f64) -> Option<HitLandmarkDetails> {
    for lm in &geom.landmarks {
        let [l_min_x, l_min_y, l_max_x, l_max_y] = lm.bounds_meters;
        if dx_m < l_min_x || dx_m > l_max_x || dy_m < l_min_y || dy_m > l_max_y {
            continue;
        }
        for part in &lm.parts {
            let holes = part.holes.as_ref().and_then(|h| h.as_deref());
            if point_in_quantized_polygon(dx_m, dy_m, part.ring.as_slice(), holes) {
                return Some(HitLandmarkDetails {
                    institution_id: lm.institution_id.clone(),
                    kind: lm.kind,
                    localized_label: lm.localized_label.clone(),
                    scale: lm.scale,
                    ruined: (lm.ruined == Some(true)).then_some(true),
                });
            }
        }
    }
    None
}

fn find_hit_building(
    geom: &RealizedSettlementGeometry,
    bboxes: &[f32],
    dx_m: f64,
    dy_m: f64,
) -> Option<HitBuildingDetails> {
    for (bi, b) in geom.buildings.iter().enumerate() {
        let base = bi * 4;
        if base + 3 < bboxes.len() {
            if dx_m < bboxes[base] as f64
                || dx_m > bboxes[base + 2] as f64
                || dy_m < bboxes[base + 1] as f64
                || dy_m > bboxes[base + 3] as f64
            {
                continue;
            }
        }
        let holes = b.holes.as_ref().and_then(|h| h.as_deref());
        if point_in_quantized_polygon(dx_m, dy_m, b.ring.as_slice(), holes) {
            return Some(HitBuildingDetails {
                id: b.id,
                kind: b.kind,
                ward_id: b.ward_id.clone(),
                height_class: b.height_class,
            });
        }
    }
    None
}

fn find_hit_ward(cand: &Settlement, geom: &RealizedSettlementGeometry, dx_m: f64, dy_m: f64) -> Option<HitWardDetails> {
    for w in &geom.wards {
        if point_in_quantized_ring(dx_m, dy_m, w.ring.as_slice()) {
            let raw_ward = cand.wards.iter().find(|sw| sw.id == w.ward_id);
            return Some(HitWardDetails {
                id: w.ward_id.clone(),
                name: w.name.clone(),
                land_use: w.land_use,
                wealth: w.wealth,
                density: w.density,
                culture_tag: raw_ward.and_then(|rw| rw.culture_tag),
                culture_id: raw_ward.and_then(|rw| rw.culture_id),
            });
        }
    }
    None
}

fn hit_test_peri_urban(
    peri_urban: &CityPeriUrbanBelt,
    dx_m: f64,
    dy_m: f64,
    out: &mut SettlementDetailHits,
) {
    for pb in &peri_urban.buildings {
        let holes = pb.holes.as_ref().and_then(|h| h.as_deref());
        if point_in_quantized_polygon(dx_m, dy_m, pb.ring.as_slice(), holes) {
            out.building = Some(HitBuildingDetails {
                id: pb.id,
                kind: pb.kind,
                ward_id: pb.ward_id.clone(),
                height_class: pb.height_class,
            });
            break;
        }
    }
    for pg in peri_urban.ground_areas.iter().rev() {
        if pg.kind == CityGroundKind::CanopyZone {
            continue;
        }
        let holes = pg.holes.as_ref().and_then(|h| h.as_deref());
        if point_in_quantized_polygon(dx_m, dy_m, pg.ring.as_slice(), holes) {
            record_ground_parcel_hit(pg, out);
            break;
        }
    }
}

fn is_within_settlement_bounds(geom: &RealizedSettlementGeometry, dx_m: f64, dy_m: f64) -> bool {
    let [mut min_x, mut min_y, mut max_x, mut max_y] = geom.bounds_meters;
    if let Some(ref pu) = geom.peri_urban {
        let pb = pu.bounds_meters;
        if pb[0] < min_x { min_x = pb[0]; }
        if pb[1] < min_y { min_y = pb[1]; }
        if pb[2] > max_x { max_x = pb[2]; }
        if pb[3] > max_y { max_y = pb[3]; }
    }
    dx_m >= min_x && dx_m <= max_x && dy_m >= min_y && dy_m <= max_y
}

pub fn hit_test_settlement_details(
    index: &SpatialHitIndex,
    world: &LoadedWorld,
    s_hits: &[u32],
    lon: f64,
    lat: f64,
    best_settlement: &mut Option<usize>,
    out: &mut SettlementDetailHits,
) {
    let radius_m = world.state.meta.planet_radius_meters;
    let mut ordered: Vec<usize> = Vec::with_capacity(s_hits.len() + 1);
    if let Some(best_idx) = *best_settlement {
        ordered.push(best_idx);
        for &idx_u32 in s_hits {
            let idx = idx_u32 as usize;
            if idx != best_idx {
                ordered.push(idx);
            }
        }
    } else {
        for &idx_u32 in s_hits {
            ordered.push(idx_u32 as usize);
        }
        ordered.sort_by(|&a, &b| {
            let sa = &world.state.settlements[a];
            let sb = &world.state.settlements[b];
            let da = (sa.lon - lon).powi(2) + (sa.lat - lat).powi(2);
            let db = (sb.lon - lon).powi(2) + (sb.lat - lat).powi(2);
            da.total_cmp(&db)
        });
    }

    for cand_idx in ordered {
        let cand = &world.state.settlements[cand_idx];
        let Some((geom, bboxes)) = index.resolve_settlement_geom(world, cand_idx) else {
            continue;
        };
        let [dx_m, dy_m] = lon_lat_to_local_meters(cand.lon, cand.lat, lon, lat, radius_m);
        if !is_within_settlement_bounds(geom, dx_m, dy_m) {
            continue;
        }
        out.landmark = find_hit_landmark(geom, dx_m, dy_m);
        if out.landmark.is_none() {
            out.building = find_hit_building(geom, bboxes, dx_m, dy_m);
        }
        out.ward = find_hit_ward(cand, geom, dx_m, dy_m);
        if out.landmark.is_none() && out.building.is_none() {
            if let Some(ref pu) = geom.peri_urban {
                hit_test_peri_urban(pu, dx_m, dy_m, out);
            }
        }
        if out.landmark.is_some()
            || out.building.is_some()
            || out.ward.is_some()
            || out.peri_urban_kind.is_some()
        {
            *best_settlement = Some(cand_idx);
            break;
        }
    }
}

pub fn hit_test_rural_site_shape(
    r_geom: &RealizedRuralSiteGeometry,
    dx_m: f64,
    dy_m: f64,
    out: &mut SettlementDetailHits,
) -> bool {
    let [min_x, min_y, max_x, max_y] = r_geom.bounds_meters;
    if dx_m < min_x || dx_m > max_x || dy_m < min_y || dy_m > max_y {
        return false;
    }
    let mut hit_shape = false;
    for b in &r_geom.buildings {
        let holes = b.holes.as_ref().and_then(|h| h.as_deref());
        if point_in_quantized_polygon(dx_m, dy_m, b.ring.as_slice(), holes) {
            out.building = Some(HitBuildingDetails {
                id: b.id,
                kind: b.kind,
                ward_id: b.ward_id.clone(),
                height_class: b.height_class,
            });
            hit_shape = true;
            break;
        }
    }
    for pg in r_geom.ground_areas.iter().rev() {
        if pg.kind == CityGroundKind::CanopyZone {
            continue;
        }
        let holes = pg.holes.as_ref().and_then(|h| h.as_deref());
        if point_in_quantized_polygon(dx_m, dy_m, pg.ring.as_slice(), holes) {
            record_ground_parcel_hit(pg, out);
            hit_shape = true;
            break;
        }
    }
    if !hit_shape {
        for wa in &r_geom.water_areas {
            let holes = wa.holes.as_ref().and_then(|h| h.as_deref());
            if point_in_quantized_polygon(dx_m, dy_m, wa.ring.as_slice(), holes) {
                return true;
            }
        }
    }
    hit_shape
}
