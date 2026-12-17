//! WS-6: Urban bank topology, planned <= 300 m bridges, zero dry bridges, partial-polygon river parity,
//! moats, canals, ArtificialLake, coastal harbors, civic springs & peri-urban haul lanes.

use super::dist_m;
use crate::transport_common::{decode_meter_pts, min_dist_to_lines, ring_centroid};
use fmg_worldgen::core::{
    lon_lat_to_local_meters, CityFortNodeKind, CityGroundKind, CityStreetTier, CityWaterKind, ManmadeWaterFeature,
    RealizedSettlementGeometry, RouteMedium, Settlement, WorldState,
};
use fmg_worldgen::gen::architectural_styles::StreetNetworkPattern;
use fmg_worldgen::gen::city::site_context::build_city_site_context::build_city_site_context;
use fmg_worldgen::gen::city::site_context::get_world_water_index::{CityCaches, CitySiteContext};
use fmg_worldgen::gen::city::street_networks::river_crossing_plan::bridge_decks_conflict;
use fmg_worldgen::gen::city::synthesize_city::synthesize_settlement_geometry;

#[derive(Default, Debug)]
pub struct Ws6Stats {
    pub cities_checked: usize,
    pub total_bridges: usize,
    pub oversized_bridges: usize,
    pub dry_bridges: usize,
    pub colliding_bridges: usize,
    pub buildings_in_river: usize,
    pub single_bank_cities: usize,
    pub single_bank_opposite_violations: usize,
    pub orphan_far_bank_harbors: usize,
    pub floating_bastions: usize,
    pub moat_declared: usize,
    pub moat_realized: usize,
    pub artificial_lake_declared: usize,
    pub artificial_lake_realized: usize,
    pub dead_end_2pt_canals: usize,
    pub peri_extractive_total: usize,
    pub peri_extractive_connected: usize,
    pub peri_haul_streets: usize,
    pub spring_cities: usize,
    pub spring_dists_m: Vec<f64>,
    pub spring_building_overlaps: usize,
}

pub fn audit_ws6(state: &WorldState, max_cities: usize) -> Ws6Stats {
    let mut st = Ws6Stats::default();
    let caches = CityCaches::new();
    for &si in &select_cities(state, max_cities) {
        let sett = &state.settlements[si];
        let ctx = build_city_site_context(state, sett, &caches);
        let geom = synthesize_settlement_geometry(state, sett, &caches);
        st.cities_checked += 1;
        if ctx.is_single_bank_estuary() {
            st.single_bank_cities += 1;
        }
        if let Some(ref harb) = ctx.harbor_waterfront {
            let inland = [harb.anchor_point[0] - harb.water_normal[0] * 18.0, harb.anchor_point[1] - harb.water_normal[1] * 18.0];
            if !ctx.is_on_allowed_bank(inland[0], inland[1]) {
                st.orphan_far_bank_harbors += 1;
            }
        }
        audit_bridges(&ctx, &geom, &mut st);
        audit_buildings(&ctx, &geom, &mut st);
        audit_floating_bastions(&geom, &mut st);
        audit_water_features(sett, &ctx, &geom, &mut st);
        record_spring(state, sett, &ctx, &mut st);
        audit_peri_extractive(state, sett, &geom, &mut st);
    }
    st
}

/// Audit top `max_cities` by population PLUS any settlement near a river headwater spring.
fn select_cities(state: &WorldState, max_cities: usize) -> Vec<usize> {
    let mut idxs: Vec<usize> = (0..state.settlements.len()).collect();
    idxs.sort_by(|&a, &b| {
        state.settlements[b].population.partial_cmp(&state.settlements[a].population).unwrap_or(std::cmp::Ordering::Equal)
    });
    let mut selected: Vec<usize> = idxs.iter().copied().take(max_cities).collect();
    for (si, sett) in state.settlements.iter().enumerate() {
        if selected.contains(&si) {
            continue;
        }
        let near_spring = state.rivers.iter().any(|rv| {
            rv.coordinates.len() >= 2
                && rv.source_lake_waterbody_id.is_none()
                && dist_m(state, [sett.lon, sett.lat], [rv.coordinates[0] as f64, rv.coordinates[1] as f64]) < 1500.0
        });
        if near_spring {
            selected.push(si);
        }
    }
    selected
}

/// Bridges audit.
fn audit_bridges(ctx: &CitySiteContext<'_>, geom: &RealizedSettlementGeometry, st: &mut Ws6Stats) {
    let is_crag = ctx.style_spec.street_pattern == StreetNetworkPattern::CragBridgeNetwork;
    let mut bridge_decks: Vec<([f64; 2], [f64; 2], f64)> = Vec::new();
    for seg in &geom.streets {
        if seg.tier != CityStreetTier::Bridge {
            continue;
        }
        let pts = decode_meter_pts(&seg.coords);
        if pts.len() < 2 {
            continue;
        }
        st.total_bridges += 1;
        let mut span_m = 0.0;
        for w in pts.windows(2) {
            span_m += fmg_worldgen::math::len2(w[1][0] - w[0][0], w[1][1] - w[0][1]);
        }
        if span_m > 315.0 {
            st.oversized_bridges += 1;
        }
        if !is_crag && !seg.rail_bridge.unwrap_or(false) && is_dry_bridge(ctx, &pts) {
            st.dry_bridges += 1;
        }
        let a = pts[0];
        let b = *pts.last().unwrap();
        for &(oa, ob, ow) in &bridge_decks {
            if bridge_decks_conflict(a, b, seg.width_meters, oa, ob, ow) {
                st.colliding_bridges += 1;
            }
        }
        bridge_decks.push((a, b, seg.width_meters));
    }
}

/// Sample interior wet ratio: a bridge with under two wet samples or a dry middle.
fn is_dry_bridge(ctx: &CitySiteContext<'_>, pts: &[[f64; 2]]) -> bool {
    let a = pts[0];
    let b = *pts.last().unwrap();
    let mut wet_n = 0usize;
    for k in 1..=9 {
        let t = k as f64 / 10.0;
        let x = a[0] + (b[0] - a[0]) * t;
        let y = a[1] + (b[1] - a[1]) * t;
        if ctx.is_in_river_exact(x, y, 2.0) || ctx.is_in_water(x, y, 2.0) {
            wet_n += 1;
        }
    }
    let mid = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
    let mid_wet = ctx.is_in_river_exact(mid[0], mid[1], 3.0) || ctx.is_in_water(mid[0], mid[1], 3.0);
    wet_n < 2 || !mid_wet
}

/// Buildings in rendered river + single-bank opposite violations + spring sanctuary overlap.
fn audit_buildings(ctx: &CitySiteContext<'_>, geom: &RealizedSettlementGeometry, st: &mut Ws6Stats) {
    for bldg in &geom.buildings {
        let pts = decode_meter_pts(&bldg.ring);
        let c = ring_centroid(&pts);
        if ctx.is_in_river_exact(c[0], c[1], 0.0) {
            st.buildings_in_river += 1;
        }
        if ctx.is_single_bank_estuary() && !ctx.is_on_allowed_bank(c[0], c[1]) {
            st.single_bank_opposite_violations += 1;
        }
        if let Some(ref sp) = ctx.spring_sanctuary {
            if fmg_worldgen::math::len2(c[0] - sp.center[0], c[1] - sp.center[1]) < sp.pool_radius_m * 0.9 {
                st.spring_building_overlaps += 1;
            }
        }
    }
}

/// Floating bastions / towers check.
fn audit_floating_bastions(geom: &RealizedSettlementGeometry, st: &mut Ws6Stats) {
    let wall_polylines: Vec<Vec<[f64; 2]>> = geom.walls.iter().map(|w| decode_meter_pts(&w.coords)).collect();
    for node in &geom.fort_nodes {
        let pos = ring_centroid(&decode_meter_pts(&node.ring));
        let min_d = min_dist_to_lines(&[pos], &wall_polylines);
        let max_allowed = if node.kind == CityFortNodeKind::Gatehouse { 19.0 } else { 3.5 };
        if !wall_polylines.is_empty() && min_d > max_allowed {
            st.floating_bastions += 1;
        }
    }
}

/// Moat & ArtificialLake realization parity, and dead-end 2-point canals that do not touch any
/// river/coast/water area.
fn audit_water_features(sett: &Settlement, ctx: &CitySiteContext<'_>, geom: &RealizedSettlementGeometry, st: &mut Ws6Stats) {
    if sett.physical_form.water_features.contains(&ManmadeWaterFeature::Moat) {
        st.moat_declared += 1;
        if geom.water_areas.iter().any(|w| w.kind == CityWaterKind::Moat) {
            st.moat_realized += 1;
        }
    }
    if sett.physical_form.water_features.contains(&ManmadeWaterFeature::ArtificialLake) {
        st.artificial_lake_declared += 1;
        if geom.water_areas.iter().any(|w| w.kind == CityWaterKind::Pond) {
            st.artificial_lake_realized += 1;
        }
    }
    for wl in &geom.water_lines {
        if wl.kind != CityWaterKind::Canal {
            continue;
        }
        let pts = decode_meter_pts(&wl.coords);
        if pts.len() == 2 {
            let touches_water = pts.iter().any(|p| ctx.is_in_water(p[0], p[1], 14.0));
            if !touches_water {
                st.dead_end_2pt_canals += 1;
            }
        }
    }
}

/// Record both in-city SpringSanctuary distances and downstream headwater-spring town distances.
fn record_spring(state: &WorldState, sett: &Settlement, ctx: &CitySiteContext<'_>, st: &mut Ws6Stats) {
    if let Some(ref sp) = ctx.spring_sanctuary {
        st.spring_cities += 1;
        st.spring_dists_m.push(fmg_worldgen::math::len2(sp.center[0] - ctx.center[0], sp.center[1] - ctx.center[1]));
    } else {
        let mut min_sp = f64::INFINITY;
        for rv in &state.rivers {
            if rv.coordinates.len() >= 2 && rv.source_lake_waterbody_id.is_none() {
                let d = dist_m(state, [sett.lon, sett.lat], [rv.coordinates[0] as f64, rv.coordinates[1] as f64]);
                if d < min_sp {
                    min_sp = d;
                }
            }
        }
        if min_sp < 1500.0 {
            st.spring_cities += 1;
            st.spring_dists_m.push(min_sp);
        }
    }
}

/// Peri-urban extractive connectivity & haul lanes.
fn audit_peri_extractive(state: &WorldState, sett: &Settlement, geom: &RealizedSettlementGeometry, st: &mut Ws6Stats) {
    let Some(ref peri) = geom.peri_urban else { return };
    let mut all_roads: Vec<Vec<[f64; 2]>> = geom.streets.iter().map(|s| decode_meter_pts(&s.coords)).collect();
    if let Some(ref hs) = peri.streets {
        st.peri_haul_streets += hs.len();
        for s in hs {
            all_roads.push(decode_meter_pts(&s.coords));
        }
    }
    for rt in &state.routes {
        if rt.medium != RouteMedium::Land {
            continue;
        }
        let n = rt.coordinates.len() >> 1;
        let mut local: Vec<[f64; 2]> = Vec::new();
        for i in 0..n {
            let r_m = state.meta.planet_radius_meters;
            let p = lon_lat_to_local_meters(sett.lon, sett.lat, rt.coordinates[i * 2] as f64, rt.coordinates[i * 2 + 1] as f64, r_m);
            if p[0].abs() < 3500.0 && p[1].abs() < 3500.0 {
                local.push(p);
            }
        }
        if local.len() >= 2 {
            all_roads.push(local);
        }
    }
    for ga in &peri.ground_areas {
        if !matches!(ga.kind, CityGroundKind::QuarryPit | CityGroundKind::IndustrialYard | CityGroundKind::SaltPan) {
            continue;
        }
        st.peri_extractive_total += 1;
        if min_dist_to_lines(&decode_meter_pts(&ga.ring), &all_roads) <= 45.0 {
            st.peri_extractive_connected += 1;
        }
    }
}
