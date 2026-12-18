//! The Wave 4B (and Wave 5A / 6C) 32k audit: routes, rail, sea stitching, every settlement and
//! every watermill.

mod city_banks;
mod city_farmland;
mod city_handoff;
mod city_works;
mod land_routes;
mod rail_routes;
mod sea_routes;

use crate::transport_common::decode_meter_pts;
use fmg_worldgen::core::{CityWaterKind, RealizedSettlementGeometry, Settlement, WorldState};
use fmg_worldgen::gen::city::site_context::build_city_site_context::build_city_site_context;
use fmg_worldgen::gen::city::site_context::get_world_water_index::{CityCaches, CitySiteContext};
use fmg_worldgen::gen::city::synthesize_city::synthesize_settlement_geometry;
use fmg_worldgen::gen::polities::rendered_dry_land_index::get_rendered_dry_land_index;
use fmg_worldgen::gen::road_graph::lake_dry_index::get_lake_polygon_index;
use fmg_worldgen::gen::road_graph::river_crossing_index::get_river_crossing_index;

#[derive(Default, Debug)]
pub struct Wave4bStats {
    pub settlements_checked: usize,
    pub two_bank_zero_bridge_cities: Vec<String>,
    pub quarry_pits_total: usize,
    pub quarry_pits_disconnected: Vec<String>,
    pub peri_haul_lanes_total: usize,
    pub lake_crossing_land_routes: Vec<String>,
    pub folded_or_vspike_routes: Vec<String>,
    pub sea_route_kinks_gt_40: usize,
    pub sea_or_mouth_self_crossings: Vec<String>,
    pub offshore_hairpins_gt_95: Vec<String>,
    pub river_to_sea_gaps_gt_25m: Vec<String>,
    pub streets_in_art_lake: Vec<String>,
    pub art_lake_moat_overlaps: Vec<String>,
    pub unbridged_rail_spurs: Vec<String>,
    pub millrace_arm_defects: Vec<String>,
    pub disconnected_urban_bridges: Vec<String>,
    pub same_bank_wet_rail_approaches: Vec<String>,
    pub narrow_creek_river_routes: Vec<String>,
    pub outer_sprawl_inside_walls: Vec<String>,
    pub spring_wall_rail_overlaps: Vec<String>,
    pub single_bank_unrecentered: Vec<String>,
    pub oblique_bank_detours: Vec<String>,
    // Wave 6C permanent invariants
    pub highway_handoff_gaps: Vec<String>,
    pub unbridged_rail_river_crossings: Vec<String>,
    pub rail_longitudinal_or_ocean_intrusions: Vec<String>,
    pub rail_off_farmland_trenches: Vec<String>,
    pub dead_end_far_bank_bridges: Vec<String>,
    pub unbridged_trail_crossings: Vec<String>,
    pub coastal_unwalled_capitals: Vec<String>,
    pub total_rail_bridge_spans: usize,
}

pub fn audit_wave4b_32k(state: &WorldState) -> Wave4bStats {
    let mut st = Wave4bStats::default();
    let lake_idx = get_lake_polygon_index(state);
    let river_idx = get_river_crossing_index(state);
    let dry_idx = get_rendered_dry_land_index(state);
    land_routes::audit_land_routes(state, &lake_idx, &river_idx, &mut st);
    rail_routes::audit_rail_routes(state, (&lake_idx, &river_idx, &dry_idx), &mut st);
    sea_routes::audit_sea_and_river_routes(state, &mut st);
    // 3. Settlements: ALL settlements on 32k (every two-bank city, every quarry-pit, every ArtificialLake, every RailSpur)
    let caches = CityCaches::new();
    for sett in &state.settlements {
        st.settlements_checked += 1;
        let ctx = build_city_site_context(state, sett, &caches);
        let geom = synthesize_settlement_geometry(state, sett, &caches);
        let pond_rings = water_rings(&geom, CityWaterKind::Pond);
        let city = CityAudit { state, sett, ctx: &ctx, geom: &geom, pond_rings };
        city.audit(&mut st);
    }
    city_works::audit_millraces(state, &river_idx, &mut st);
    st
}

/// The rail part of the audit alone: every rail route against the drawn sea, lakes and rivers.
pub fn audit_rail_water(state: &WorldState) -> Wave4bStats {
    let mut st = Wave4bStats::default();
    let (lake_idx, river_idx, dry_idx) = (get_lake_polygon_index(state), get_river_crossing_index(state), get_rendered_dry_land_index(state));
    rail_routes::audit_rail_routes(state, (&lake_idx, &river_idx, &dry_idx), &mut st);
    st
}

/// The rings of the settlement's water areas of `kind` (at least three points).
fn water_rings(geom: &RealizedSettlementGeometry, kind: CityWaterKind) -> Vec<Vec<[f64; 2]>> {
    geom.water_areas.iter().filter(|w| w.kind == kind && w.ring.len() >= 6).map(|w| decode_meter_pts(&w.ring)).collect()
}

/// One settlement under audit: its site context, realized geometry and ArtificialLake ponds.
struct CityAudit<'a> {
    state: &'a WorldState,
    sett: &'a Settlement,
    ctx: &'a CitySiteContext<'a>,
    geom: &'a RealizedSettlementGeometry,
    pond_rings: Vec<Vec<[f64; 2]>>,
}

impl CityAudit<'_> {
    fn audit(&self, st: &mut Wave4bStats) {
        self.audit_two_bank_bridges(st);
        self.audit_quarry_haul_lanes(st);
        self.audit_art_lakes(st);
        self.audit_rail_spurs(st);
        self.audit_bridge_ends(st);
        self.audit_same_bank_rail_approaches(st);
        self.audit_outer_sprawl(st);
        self.audit_spring_pools(st);
        self.audit_single_bank_recentering(st);
        self.audit_highway_handoffs(st);
        self.audit_rail_off_farmland(st);
        self.audit_far_bank_bridges(st);
        self.audit_unwalled(st);
    }
}
