//! Comprehensive multi-seed / multi-template automated invariant test suite for Wave 2A:
//! - WS-5: Thalweg river trade routes, gap-free/kink-free sea stitching, hydro-indexed world highways & bridges
//! - WS-6: Urban bank topology, planned <= 300 m bridges, zero dry bridges, partial-polygon river parity,
//!         moats, canals, ArtificialLake, coastal harbors, civic springs & peri-urban haul lanes
//! - WS-7: Canonical waterfront Watermills, Saltworks, Tanneries, connected millraces & road-setback rural sites

use fmg_worldgen::core::{
    dequantize_city_meters, local_meters_to_lon_lat, lon_lat_to_local_meters, AdministrativeTier, ArchitecturalStyle,
    ArchitectureLayeringMode, CityFortNodeKind, CityGroundKind, CityStreetTier, CityWaterKind, InstitutionKind, LandmassTemplate,
    ManmadeWaterFeature, RouteMedium, RuralSiteKind, SettlementScaleBand, WallTopology, WaterbodyKind, WorldState,
};
use fmg_worldgen::gen::architectural_styles::StreetNetworkPattern;
use fmg_worldgen::gen::city::cadastral_fields::{point_in_poly, polygon_stats};
use fmg_worldgen::gen::city::geom_helpers::{dist_point_to_segment_sq, segment_intersection};
use fmg_worldgen::gen::city::site_context::build_city_site_context::build_city_site_context;
use fmg_worldgen::gen::city::site_context::get_world_water_index::CityCaches;
use fmg_worldgen::gen::city::street_networks::river_crossing_plan::bridge_decks_conflict;
use fmg_worldgen::gen::city::synthesize_city::synthesize_settlement_geometry;
use fmg_worldgen::gen::city::walls_and_water::build_wall_circuit_ring::always_unwalled_styles_has;
use fmg_worldgen::core::geo::haversine_meters;
use fmg_worldgen::gen::polities::rendered_dry_land::is_on_rendered_dry_land;
use fmg_worldgen::gen::polities::rendered_dry_land_index::get_rendered_dry_land_index;
use fmg_worldgen::gen::road_graph::lake_dry_index::get_lake_polygon_index;
use fmg_worldgen::gen::road_graph::river_crossing_index::get_river_crossing_index;
use fmg_worldgen::gen::routes::resolve_settlement_harbor::resolve_settlement_harbor;
use fmg_worldgen::gen::rural_economy::resolve_mine_deposit::FOREST_BIOMES;
use fmg_worldgen::gen::rural_economy::route_clearance::RouteClearanceIndex;
use fmg_worldgen::gen::rural_site_geometry::synthesize_rural_site_geometry;
use fmg_worldgen::pipeline::{generate_world, GenerateWorldParams};
use std::f64::consts::PI;

fn build_full_world(seed: u32, template: LandmassTemplate, target_cell_count: u32) -> WorldState {
    let params = GenerateWorldParams {
        world_seed: seed,
        target_cell_count: Some(target_cell_count),
        template: Some(template),
        aspect_preset: None,
        format_id: None,
        orientation: None,
        rotation_quarter_turns: None,
        map_width_km: None,
        climate_band: None,
        temperature_offset_c: None,
        bounds: None,
        polity_count: None,
        settlement_count: None,
        world_tone: None,
        transport_tech: None,
        sea_level_offset_meters: None,
        rainfall_multiplier: None,
        key_order: Vec::new(),
    };
    generate_world(&params, &mut |_, _| {})
}

fn dist_m(state: &WorldState, a: [f64; 2], b: [f64; 2]) -> f64 {
    let m_lat = state.meta.planet_radius_meters * PI / 180.0;
    let mid_lat = (a[1] + b[1]) * 0.5;
    let m_lon = m_lat * (mid_lat * PI / 180.0).cos().max(0.15);
    fmg_worldgen::math::len2((b[0] - a[0]) * m_lon, (b[1] - a[1]) * m_lat)
}

fn decode_meter_pts(q: &[i16]) -> Vec<[f64; 2]> {
    let n = q.len() >> 1;
    (0..n)
        .map(|i| [dequantize_city_meters(q[i * 2] as f64), dequantize_city_meters(q[i * 2 + 1] as f64)])
        .collect()
}

fn ring_centroid(pts: &[[f64; 2]]) -> [f64; 2] {
    if pts.is_empty() {
        return [0.0, 0.0];
    }
    let (mut sx, mut sy) = (0.0, 0.0);
    for p in pts {
        sx += p[0];
        sy += p[1];
    }
    [sx / pts.len() as f64, sy / pts.len() as f64]
}

fn min_dist_to_ring_edges_m(state: &WorldState, lon: f64, lat: f64, ring: &[[f64; 2]]) -> f64 {
    let m_lat = state.meta.planet_radius_meters * PI / 180.0;
    let m_lon = m_lat * (lat * PI / 180.0).cos().max(0.15);
    let mut best = f64::INFINITY;
    let n = ring.len();
    for i in 0..n {
        let a = ring[i];
        let b = ring[(i + 1) % n];
        let ax = (a[0] - lon) * m_lon;
        let ay = (a[1] - lat) * m_lat;
        let bx = (b[0] - lon) * m_lon;
        let by = (b[1] - lat) * m_lat;
        let d = dist_point_to_segment_sq(0.0, 0.0, ax, ay, bx, by).sqrt();
        if d < best {
            best = d;
        }
    }
    best
}

#[derive(Default, Debug)]
struct Ws5Stats {
    river_routes: usize,
    river_island_hits: usize,
    dup_mouth_pts: usize,
    land_routes: usize,
    waterfall_hits: usize,
    longitudinal_water_runs: usize,
    total_bridge_spans: usize,
    total_ferry_spans: usize,
    unbridged_wide_crossings: usize,
    oversized_world_bridges: usize,
    sea_or_mouth_self_crossings: usize,
    offshore_hairpins_gt_95: usize,
}

fn audit_ws5(state: &WorldState) -> Ws5Stats {
    let mut st = Ws5Stats::default();
    let river_idx = get_river_crossing_index(state);

    // 1. River trade routes: 0 vertices inside island holes & 0 duplicate consecutive vertices.
    for rt in &state.routes {
        if rt.medium == RouteMedium::River {
            st.river_routes += 1;
            let n = rt.coordinates.len() >> 1;
            for i in 0..n {
                let p = [rt.coordinates[i * 2] as f64, rt.coordinates[i * 2 + 1] as f64];
                if i > 0 {
                    let prev = [rt.coordinates[(i - 1) * 2] as f64, rt.coordinates[(i - 1) * 2 + 1] as f64];
                    if dist_m(state, prev, p) < 0.25 {
                        st.dup_mouth_pts += 1;
                    }
                }
                for rv in &state.rivers {
                    if let Some(ref polys) = rv.water_polygons {
                        for poly in polys {
                            for isl in &poly.islands {
                                if point_in_flat_ring(p[0], p[1], isl) {
                                    st.river_island_hits += 1;
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // 1b. Sea routes & river-to-sea connectors: 0 self-intersections and 0 interior > 95° offshore hairpins!
    let wb_idx = fmg_worldgen::gen::hydrology::water_boundary_index::WaterBoundaryIndex::new(
        state,
        state.meta.planet_radius_meters * PI / 180.0,
    );
    for rt in &state.routes {
        if rt.medium != RouteMedium::Sea && rt.medium != RouteMedium::River {
            continue;
        }
        let n = rt.coordinates.len() >> 1;
        if n < 3 {
            continue;
        }
        let pts: Vec<[f64; 2]> = (0..n)
            .map(|i| [rt.coordinates[i * 2] as f64, rt.coordinates[i * 2 + 1] as f64])
            .collect();
        'si: for i in 0..n.saturating_sub(3) {
            for j in (i + 2)..n - 1 {
                if segs_cross_2d(pts[i], pts[i + 1], pts[j], pts[j + 1]) {
                    st.sea_or_mouth_self_crossings += 1;
                    break 'si;
                }
            }
        }
        for i in 1..n - 1 {
            let is_offshore = rt.medium == RouteMedium::Sea || !wb_idx.is_inside_landmass(state, pts[i]);
            if is_offshore && turn_deg_lonlat(pts[i - 1], pts[i], pts[i + 1]) > 95.0 {
                st.offshore_hairpins_gt_95 += 1;
                break;
            }
        }
    }

    // 2. World land highways + rural spurs: waterfalls, longitudinal water runs, bridge/ferry spans.
    let rural_routes = state.rural_routes.as_deref().unwrap_or(&[]);
    for rt in state.routes.iter().chain(rural_routes.iter()) {
        if rt.medium != RouteMedium::Land {
            continue;
        }
        st.land_routes += 1;
        let bridges = rt.bridge_spans.as_deref().unwrap_or(&[]);
        let ferries = rt.ferry_spans.as_deref().unwrap_or(&[]);
        st.total_bridge_spans += bridges.len();
        st.total_ferry_spans += ferries.len();

        let n = rt.coordinates.len() >> 1;
        for &[s, e] in bridges {
            if (s as usize) < n && (e as usize) < n {
                let mut span_m = 0.0;
                for k in (s as usize)..(e as usize) {
                    let a = [rt.coordinates[k * 2] as f64, rt.coordinates[k * 2 + 1] as f64];
                    let b = [rt.coordinates[(k + 1) * 2] as f64, rt.coordinates[(k + 1) * 2 + 1] as f64];
                    span_m += dist_m(state, a, b);
                }
                if span_m > 320.0 {
                    st.oversized_world_bridges += 1;
                }
            }
        }

        let seg_covered = |k: usize| -> bool {
            bridges.iter().any(|&[s, e]| k >= s as usize && k < e as usize)
                || ferries.iter().any(|&[s, e]| k >= s as usize && k < e as usize)
        };

        let mut wet_run_m = 0.0;
        let mut wet_run_max_w = 0.0f64;
        let mut wet_run_segs = 0usize;
        let mut wet_par_weighted = 0.0;
        let m_lat_r = state.meta.planet_radius_meters * PI / 180.0;
        for k in 0..n.saturating_sub(1) {
            let a = [rt.coordinates[k * 2] as f64, rt.coordinates[k * 2 + 1] as f64];
            let b = [rt.coordinates[(k + 1) * 2] as f64, rt.coordinates[(k + 1) * 2 + 1] as f64];
            let seg_len = dist_m(state, a, b);
            if river_idx.near_waterfall(a[0], a[1], -60.0) {
                st.waterfall_hits += 1;
            }
            let mid = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
            if let Some(hit) = river_idx.query_river_water(mid[0], mid[1], -2.0, 22.0) {
                let m_lon_r = m_lat_r * (mid[1] * PI / 180.0).cos().max(0.15);
                let sdx = (b[0] - a[0]) * m_lon_r;
                let sdy = (b[1] - a[1]) * m_lat_r;
                let sl = fmg_worldgen::math::len2(sdx, sdy).max(1e-6);
                let par = ((sdx / sl) * hit.tangent[0] + (sdy / sl) * hit.tangent[1]).abs();
                wet_run_m += seg_len;
                wet_par_weighted += par * seg_len;
                wet_run_max_w = wet_run_max_w.max(hit.width_m);
                wet_run_segs += 1;
                if !seg_covered(k) && hit.width_m >= 24.0 && seg_len >= 12.0 {
                    st.unbridged_wide_crossings += 1;
                }
            } else {
                if wet_run_m > (wet_run_max_w * 1.85).max(380.0) {
                    let avg_par = wet_par_weighted / wet_run_m.max(1.0);
                    // Flag BOTH parallel longitudinal runs AND ping-pong multi-ferry anomalies!
                    let is_ping_pong = ferries.len() > 4 || wet_run_m > (wet_run_max_w * 3.0).max(950.0);
                    if avg_par > 0.55 || is_ping_pong {
                        println!(
                            "    [bad-wet-run] route={} rural={:?} surf={:?} segs={} k_end={}/{} wet_run_m={:.1} max_w={:.1} par_dot={:.2} ferries={}",
                            rt.id, rt.to_rural_site_id, rt.surface, wet_run_segs, k, n, wet_run_m, wet_run_max_w, avg_par, ferries.len()
                        );
                        st.longitudinal_water_runs += 1;
                    }
                }
                wet_run_m = 0.0;
                wet_run_max_w = 0.0;
                wet_run_segs = 0;
                wet_par_weighted = 0.0;
            }
        }
    }

    st
}

#[derive(Default, Debug)]
struct Ws6Stats {
    cities_checked: usize,
    total_bridges: usize,
    oversized_bridges: usize,
    dry_bridges: usize,
    colliding_bridges: usize,
    buildings_in_river: usize,
    single_bank_cities: usize,
    single_bank_opposite_violations: usize,
    orphan_far_bank_harbors: usize,
    floating_bastions: usize,
    moat_declared: usize,
    moat_realized: usize,
    artificial_lake_declared: usize,
    artificial_lake_realized: usize,
    dead_end_2pt_canals: usize,
    peri_extractive_total: usize,
    peri_extractive_connected: usize,
    peri_haul_streets: usize,
    spring_cities: usize,
    spring_dists_m: Vec<f64>,
    spring_building_overlaps: usize,
}

fn audit_ws6(state: &WorldState, max_cities: usize) -> Ws6Stats {
    let mut st = Ws6Stats::default();
    let caches = CityCaches::new();

    // Audit top `max_cities` by population PLUS any settlement near a river headwater spring.
    let mut idxs: Vec<usize> = (0..state.settlements.len()).collect();
    idxs.sort_by(|&a, &b| {
        state.settlements[b]
            .population
            .partial_cmp(&state.settlements[a].population)
            .unwrap_or(std::cmp::Ordering::Equal)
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

    for &si in &selected {
        let sett = &state.settlements[si];
        let ctx = build_city_site_context(state, sett, &caches);
        let geom = synthesize_settlement_geometry(state, sett, &caches);
        st.cities_checked += 1;

        let is_crag = ctx.style_spec.street_pattern == StreetNetworkPattern::CragBridgeNetwork;

        if ctx.is_single_bank_estuary() {
            st.single_bank_cities += 1;
        }
        if let Some(ref harb) = ctx.harbor_waterfront {
            let inland = [
                harb.anchor_point[0] - harb.water_normal[0] * 18.0,
                harb.anchor_point[1] - harb.water_normal[1] * 18.0,
            ];
            if !ctx.is_on_allowed_bank(inland[0], inland[1]) {
                st.orphan_far_bank_harbors += 1;
            }
        }

        // Bridges audit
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
            if !is_crag && !seg.rail_bridge.unwrap_or(false) {
                // Sample interior wet ratio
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
                if wet_n < 2 || !mid_wet {
                    st.dry_bridges += 1;
                }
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

        // Buildings in rendered river + single-bank opposite violations + spring sanctuary overlap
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

        // Floating bastions / towers check
        let wall_polylines: Vec<Vec<[f64; 2]>> = geom.walls.iter().map(|w| decode_meter_pts(&w.coords)).collect();
        for node in &geom.fort_nodes {
            let pos = ring_centroid(&decode_meter_pts(&node.ring));
            let mut min_d = f64::INFINITY;
            for wp in &wall_polylines {
                for w in wp.windows(2) {
                    let d = dist_point_to_segment_sq(pos[0], pos[1], w[0][0], w[0][1], w[1][0], w[1][1]).sqrt();
                    if d < min_d {
                        min_d = d;
                    }
                }
            }
            let max_allowed = if node.kind == CityFortNodeKind::Gatehouse { 19.0 } else { 3.5 };
            if !wall_polylines.is_empty() && min_d > max_allowed {
                st.floating_bastions += 1;
            }
        }

        // Moat & ArtificialLake realization parity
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

        // Check dead-end 2-point canals that do not touch any river/coast/water area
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

        // Record both in-city SpringSanctuary distances and downstream headwater-spring town distances.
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

        // Peri-urban extractive connectivity & haul lanes
        if let Some(ref peri) = geom.peri_urban {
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
                    let p = lon_lat_to_local_meters(
                        sett.lon,
                        sett.lat,
                        rt.coordinates[i * 2] as f64,
                        rt.coordinates[i * 2 + 1] as f64,
                        state.meta.planet_radius_meters,
                    );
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
                let ring = decode_meter_pts(&ga.ring);
                let mut best_d = f64::INFINITY;
                for v in &ring {
                    for road in &all_roads {
                        for w in road.windows(2) {
                            let d = dist_point_to_segment_sq(v[0], v[1], w[0][0], w[0][1], w[1][0], w[1][1]).sqrt();
                            if d < best_d {
                                best_d = d;
                            }
                        }
                    }
                }
                if best_d <= 45.0 {
                    st.peri_extractive_connected += 1;
                }
            }
        }
    }

    st
}

#[derive(Default, Debug)]
struct Ws7Stats {
    total_sites: usize,
    submerged_sites: usize,
    highway_bisected_sites: usize,
    watermills: usize,
    watermills_flipped: usize,
    watermills_bad_width: usize,
    watermills_bad_biome: usize,
    watermills_submerged_geom: usize,
    saltworks: usize,
    saltworks_bad_shore: usize,
    saltworks_canal_bldg_overlap: usize,
    tanneries: usize,
    tanneries_bad_river: usize,
    tanneries_flipped: usize,
    false_on_river: usize,
    empty_ground_sites: usize,
    empty_building_sites: usize,
}

fn audit_ws7(state: &WorldState) -> Ws7Stats {
    let mut st = Ws7Stats::default();
    let sites = state.rural_sites.as_deref().unwrap_or(&[]);
    let river_idx = get_river_crossing_index(state);
    let route_clear = RouteClearanceIndex::new(state);
    let salt_lake_rings: Vec<&Vec<[f64; 2]>> = state
        .waterbodies
        .iter()
        .filter(|wb| wb.kind == WaterbodyKind::SaltwaterLake)
        .flat_map(|wb| wb.polygon_rings.iter())
        .collect();

    for site in sites {
        st.total_sites += 1;
        if !is_on_rendered_dry_land(state, site.lon, site.lat)
            || river_idx.query_river_water(site.lon, site.lat, 0.0, 8.0).is_some()
        {
            st.submerged_sites += 1;
        }
        let (d_route, _) = route_clear.nearest_route_edge(site.lon, site.lat, 120.0);
        if d_route < 75.0 {
            st.highway_bisected_sites += 1;
        }
        if site.site_context.on_river && river_idx.query_river_water(site.lon, site.lat, 550.0, 4.0).is_none() {
            st.false_on_river += 1;
        }

        let geom = synthesize_rural_site_geometry(state, site);
        if geom.ground_areas.is_empty() {
            st.empty_ground_sites += 1;
        }
        if geom.buildings.is_empty() {
            st.empty_building_sites += 1;
        }
        let wy_x = -site.orientation_rad.sin();
        let wy_y = site.orientation_rad.cos();

        match site.kind {
            RuralSiteKind::Watermill => {
                st.watermills += 1;
                if let Some(hit) = river_idx.query_river_water(site.lon, site.lat, 240.0, 6.0) {
                    if hit.width_m > 115.0 {
                        st.watermills_bad_width += 1;
                    }
                    let m_lat = state.meta.planet_radius_meters * PI / 180.0;
                    let m_lon = m_lat * (site.lat * PI / 180.0).cos().max(0.15);
                    let dx = (hit.axis_pt[0] - site.lon) * m_lon;
                    let dy = (hit.axis_pt[1] - site.lat) * m_lat;
                    let l = fmg_worldgen::math::len2(dx, dy).max(1e-6);
                    let dot = (dx / l) * wy_x + (dy / l) * wy_y;
                    if dot < 0.55 {
                        st.watermills_flipped += 1;
                    }
                } else {
                    st.watermills_flipped += 1;
                }
                let biome = fmg_worldgen::core::BIOMES[state.cells.biome_id[site.cell_id as usize] as usize];
                if site.specialty == "Sawn Lumber" && !FOREST_BIOMES.contains(&biome) {
                    st.watermills_bad_biome += 1;
                }
                for b in &geom.buildings {
                    let c = ring_centroid(&decode_meter_pts(&b.ring));
                    let [lon, lat] = local_meters_to_lon_lat(site.lon, site.lat, c[0], c[1], state.meta.planet_radius_meters);
                    if !is_on_rendered_dry_land(state, lon, lat) || river_idx.query_river_water(lon, lat, 0.0, 8.0).is_some() {
                        st.watermills_submerged_geom += 1;
                    }
                }
            }
            RuralSiteKind::Saltworks => {
                st.saltworks += 1;
                let mut min_shore = f64::INFINITY;
                for ring in &state.landmass_polygons {
                    min_shore = min_shore.min(min_dist_to_ring_edges_m(state, site.lon, site.lat, ring));
                }
                for ring in &salt_lake_rings {
                    min_shore = min_shore.min(min_dist_to_ring_edges_m(state, site.lon, site.lat, ring));
                }
                if !(35.0..=380.0).contains(&min_shore) {
                    st.saltworks_bad_shore += 1;
                }
                for b in &geom.buildings {
                    let bpts = decode_meter_pts(&b.ring);
                    let bc = ring_centroid(&bpts);
                    for wl in &geom.water_lines {
                        let wpts = decode_meter_pts(&wl.coords);
                        for w in wpts.windows(2) {
                            let d = dist_point_to_segment_sq(bc[0], bc[1], w[0][0], w[0][1], w[1][0], w[1][1]).sqrt();
                            if d < 14.0 {
                                st.saltworks_canal_bldg_overlap += 1;
                            }
                        }
                    }
                }
            }
            RuralSiteKind::TanneryDyeworks => {
                st.tanneries += 1;
                if let Some(hit) = river_idx.query_river_water(site.lon, site.lat, 260.0, 4.0) {
                    let m_lat = state.meta.planet_radius_meters * PI / 180.0;
                    let m_lon = m_lat * (site.lat * PI / 180.0).cos().max(0.15);
                    let dx = (hit.axis_pt[0] - site.lon) * m_lon;
                    let dy = (hit.axis_pt[1] - site.lat) * m_lat;
                    let l = fmg_worldgen::math::len2(dx, dy).max(1e-6);
                    let dot = (dx / l) * wy_x + (dy / l) * wy_y;
                    if dot < 0.55 {
                        st.tanneries_flipped += 1;
                    }
                } else {
                    st.tanneries_bad_river += 1;
                }
            }
            _ => {}
        }
    }

    st
}

#[test]
fn wave2a_multi_seed_multi_template_invariants() {
    let cases = [
        (2026u32, LandmassTemplate::Continents, 8000u32),
        (42u32, LandmassTemplate::Continents, 8000u32),
        (7u32, LandmassTemplate::Pangea, 6000u32),
        (2026u32, LandmassTemplate::Archipelago, 6000u32),
        (42u32, LandmassTemplate::Shattered, 6000u32),
        (7u32, LandmassTemplate::Mediterranean, 6000u32),
    ];

    let mut total_moat_realized = 0usize;
    let mut total_art_lake_realized = 0usize;
    let mut total_world_bridges = 0usize;
    let mut all_spring_dists: Vec<f64> = Vec::new();
    let mut failures: Vec<String> = Vec::new();

    for (seed, tmpl, cells) in cases {
        let label = format!("seed={seed} tmpl={tmpl:?}");
        let state = build_full_world(seed, tmpl, cells);
        let ws5 = audit_ws5(&state);
        let ws6 = audit_ws6(&state, 24);
        let ws7 = audit_ws7(&state);

        total_moat_realized += ws6.moat_realized;
        total_art_lake_realized += ws6.artificial_lake_realized;
        total_world_bridges += ws5.total_bridge_spans;
        all_spring_dists.extend_from_slice(&ws6.spring_dists_m);

        println!("{label}\n  WS-5: {ws5:?}\n  WS-6: {ws6:?}\n  WS-7: {ws7:?}");

        let mut check_zero = |val: usize, desc: &str| {
            if val != 0 {
                failures.push(format!("{label}: {desc} = {val}"));
            }
        };

        // WS-5 strict invariants
        check_zero(ws5.river_island_hits, "river trade route vertices inside islands");
        check_zero(ws5.dup_mouth_pts, "duplicate consecutive vertices on river trade routes");
        check_zero(ws5.waterfall_hits, "land routes inside waterfall exclusion zone");
        check_zero(ws5.oversized_world_bridges, "world bridge spans > 320 m");
        check_zero(ws5.unbridged_wide_crossings, "unbridged wide river crossings on land routes");
        check_zero(ws5.longitudinal_water_runs, "longitudinal submerged land route runs");
        check_zero(ws5.sea_or_mouth_self_crossings, "self-crossing Sea or River-to-Sea routes");
        check_zero(ws5.offshore_hairpins_gt_95, "offshore > 95 deg hairpins on Sea or River-to-Sea routes");

        // WS-6 strict invariants
        check_zero(ws6.oversized_bridges, "urban bridges > 315 m");
        check_zero(ws6.dry_bridges, "dry bank-parallel urban bridges");
        check_zero(ws6.colliding_bridges, "X-colliding urban/rail bridges");
        check_zero(ws6.buildings_in_river, "urban buildings inside rendered rivers");
        check_zero(ws6.single_bank_opposite_violations, "stranded opposite-bank buildings on single-bank estuary");
        check_zero(ws6.orphan_far_bank_harbors, "orphaned far-bank coastal harbors");
        check_zero(ws6.floating_bastions, "floating detached wall bastions/towers");
        check_zero(ws6.dead_end_2pt_canals, "dead-end 2-point urban canal stubs");
        check_zero(ws6.spring_building_overlaps, "buildings overlapping spring sanctuary pools");

        // WS-7 strict invariants
        check_zero(ws7.submerged_sites, "submerged rural sites");
        check_zero(ws7.highway_bisected_sites, "highway-bisected rural site cores");
        check_zero(ws7.false_on_river, "bogus site_context.on_river flags");
        check_zero(ws7.watermills_flipped, "flipped watermills");
        check_zero(ws7.watermills_bad_width, "watermills on flat wide trunks > 115 m");
        check_zero(ws7.watermills_bad_biome, "sawmills outside forested biomes");
        check_zero(ws7.watermills_submerged_geom, "submerged watermill buildings");
        check_zero(ws7.saltworks_bad_shore, "saltworks off ocean/SaltwaterLake shore");
        check_zero(ws7.saltworks_canal_bldg_overlap, "saltworks canal-building overlaps");
        check_zero(ws7.tanneries_bad_river, "tanneries off real riverbanks");
        check_zero(ws7.tanneries_flipped, "flipped tanneries");
        check_zero(ws7.empty_ground_sites, "rural sites with empty ground_areas");
        check_zero(ws7.empty_building_sites, "rural sites with empty buildings");
    }

    assert!(total_world_bridges > 0, "expected world/rural Route.bridge_spans to be populated");
    assert!(total_moat_realized > 0, "expected river-integrated moats to be realized");
    assert!(total_art_lake_realized > 0, "expected ArtificialLake features to be realized");
    if all_spring_dists.len() >= 3 {
        let min_d = all_spring_dists.iter().copied().fold(f64::INFINITY, f64::min);
        let max_d = all_spring_dists.iter().copied().fold(0.0_f64, f64::max);
        assert!(
            max_d - min_d > 80.0,
            "spring sanctuary distances must vary organically, got [{min_d:.1}, {max_d:.1}]"
        );
    }
    assert!(failures.is_empty(), "Invariant failures:\n  {}", failures.join("\n  "));
}

#[derive(Default, Debug)]
struct Wave4bStats {
    settlements_checked: usize,
    two_bank_zero_bridge_cities: Vec<String>,
    quarry_pits_total: usize,
    quarry_pits_disconnected: Vec<String>,
    peri_haul_lanes_total: usize,
    lake_crossing_land_routes: Vec<String>,
    folded_or_vspike_routes: Vec<String>,
    sea_route_kinks_gt_40: usize,
    sea_or_mouth_self_crossings: Vec<String>,
    offshore_hairpins_gt_95: Vec<String>,
    river_to_sea_gaps_gt_25m: Vec<String>,
    streets_in_art_lake: Vec<String>,
    art_lake_moat_overlaps: Vec<String>,
    unbridged_rail_spurs: Vec<String>,
    millrace_arm_defects: Vec<String>,
    disconnected_urban_bridges: Vec<String>,
    same_bank_wet_rail_approaches: Vec<String>,
    narrow_creek_river_routes: Vec<String>,
    outer_sprawl_inside_walls: Vec<String>,
    spring_wall_rail_overlaps: Vec<String>,
    single_bank_unrecentered: Vec<String>,
    oblique_bank_detours: Vec<String>,
    // Wave 6C permanent invariants
    highway_handoff_gaps: Vec<String>,
    unbridged_rail_river_crossings: Vec<String>,
    rail_longitudinal_or_ocean_intrusions: Vec<String>,
    rail_off_farmland_trenches: Vec<String>,
    dead_end_far_bank_bridges: Vec<String>,
    unbridged_trail_crossings: Vec<String>,
    coastal_unwalled_capitals: Vec<String>,
    total_rail_bridge_spans: usize,
}

fn turn_deg_lonlat(a: [f64; 2], b: [f64; 2], c: [f64; 2]) -> f64 {
    let cos_lat = (b[1] * PI / 180.0).cos().max(0.15);
    let v1x = (b[0] - a[0]) * cos_lat;
    let v1y = b[1] - a[1];
    let v2x = (c[0] - b[0]) * cos_lat;
    let v2y = c[1] - b[1];
    let l1 = fmg_worldgen::math::len2(v1x, v1y);
    let l2 = fmg_worldgen::math::len2(v2x, v2y);
    if l1 < 1e-9 || l2 < 1e-9 {
        return 0.0;
    }
    (((v1x * v2x + v1y * v2y) / (l1 * l2)).clamp(-1.0, 1.0)).acos().to_degrees()
}

fn segs_cross_2d(a: [f64; 2], b: [f64; 2], c: [f64; 2], d: [f64; 2]) -> bool {
    let o = |p: [f64; 2], q: [f64; 2], r: [f64; 2]| (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
    let o1 = o(a, b, c);
    let o2 = o(a, b, d);
    let o3 = o(c, d, a);
    let o4 = o(c, d, b);
    ((o1 > 0.0 && o2 < 0.0) || (o1 < 0.0 && o2 > 0.0)) && ((o3 > 0.0 && o4 < 0.0) || (o3 < 0.0 && o4 > 0.0))
}

fn audit_wave4b_32k(state: &WorldState) -> Wave4bStats {
    let mut st = Wave4bStats::default();
    let r = state.meta.planet_radius_meters;
    let lake_idx = get_lake_polygon_index(state);
    let river_idx = get_river_crossing_index(state);
    let dry_idx = get_rendered_dry_land_index(state);

    // 1. Land routes & rural spurs: 0 lake crossings, 0 folded confluence loops / V-spikes, 0 unbridged >= 10 m crossings!
    let all_land = state.routes.iter().chain(state.rural_routes.iter().flatten());
    for rt in all_land {
        if rt.medium != RouteMedium::Land {
            continue;
        }
        let n = rt.coordinates.len() >> 1;
        if n < 2 {
            continue;
        }
        let pts: Vec<[f64; 2]> = (0..n).map(|i| [rt.coordinates[i * 2] as f64, rt.coordinates[i * 2 + 1] as f64]).collect();
        let bridges = rt.bridge_spans.as_deref().unwrap_or(&[]);
        let ferries = rt.ferry_spans.as_deref().unwrap_or(&[]);
        let seg_covered = |k: usize| -> bool {
            bridges.iter().any(|&[s, e]| k >= s as usize && k < e as usize)
                || ferries.iter().any(|&[s, e]| k >= s as usize && k < e as usize)
        };
        for (k, w) in pts.windows(2).enumerate() {
            if lake_idx.segment_crosses_any_lake(w[0], w[1]) {
                st.lake_crossing_land_routes.push(format!("route#{} ({:.4},{:.4})", rt.id, w[0][0], w[0][1]));
                break;
            }
            if !seg_covered(k) && river_idx.bbox_has_hydro(w[0], w[1], 0.0) {
                let len_m = haversine_meters(w[0][0], w[0][1], w[1][0], w[1][1], r);
                let probes = ((len_m / 12.0).ceil() as usize).clamp(3, 256);
                let mut hit_unbridged = false;
                for s in 1..probes {
                    let t = s as f64 / probes as f64;
                    let px = w[0][0] + (w[1][0] - w[0][0]) * t;
                    let py = w[0][1] + (w[1][1] - w[0][1]) * t;
                    if river_idx.query_river_water(px, py, 0.0, 10.0).is_some() {
                        hit_unbridged = true;
                        break;
                    }
                }
                if hit_unbridged {
                    st.unbridged_trail_crossings.push(format!(
                        "route#{} surf={:?} rural={:?} seg={k}/{} ({:.4},{:.4})",
                        rt.id, rt.surface, rt.to_rural_site_id, n - 1, w[0][0], w[0][1]
                    ));
                    break;
                }
            }
        }
        // Check local folded crossing triangles (self-intersecting short local window near a bridge/ferry)
        let mut folded = false;
        if rt.bridge_spans.is_some() || rt.ferry_spans.is_some() {
            for i in 0..pts.len().saturating_sub(3) {
                let max_j = (i + 5).min(pts.len() - 2);
                for j in i + 2..=max_j {
                    if segs_cross_2d(pts[i], pts[i + 1], pts[j], pts[j + 1])
                        && haversine_meters(pts[i][0], pts[i][1], pts[j + 1][0], pts[j + 1][1], r) < 800.0
                    {
                        st.folded_or_vspike_routes.push(format!("fold route#{} @ ({:.4},{:.4})", rt.id, pts[i][0], pts[i][1]));
                        folded = true;
                        break;
                    }
                }
                if folded {
                    break;
                }
            }
            // Wave 5A: check for oblique-crossing > 250 m bank-parallel detour legs leading into a sharp >= 70 deg bridge turn.
            if let Some(ref bridges) = rt.bridge_spans {
                let m_lat_r = r * PI / 180.0;
                for &[bs, be] in bridges {
                    let s_idx = bs as usize;
                    let e_idx = be as usize;
                    if s_idx >= 3 && s_idx < pts.len() && e_idx < pts.len() {
                        let turn_in = turn_deg_lonlat(pts[s_idx - 1], pts[s_idx], pts[e_idx]);
                        if turn_in >= 70.0 {
                            let mut bank_run_m = 0.0;
                            let mut k = s_idx;
                            while k >= 1 {
                                let a = pts[k - 1];
                                let b = pts[k];
                                let seg_m = haversine_meters(a[0], a[1], b[0], b[1], r);
                                let mid = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
                                if let Some(h) = river_idx.query_river_water(mid[0], mid[1], 45.0, 12.0) {
                                    let m_lon_r = m_lat_r * (mid[1] * PI / 180.0).cos().max(0.15);
                                    let dx = (b[0] - a[0]) * m_lon_r;
                                    let dy = (b[1] - a[1]) * m_lat_r;
                                    let dl = fmg_worldgen::math::len2(dx, dy).max(1e-6);
                                    let par = ((dx / dl) * h.tangent[0] + (dy / dl) * h.tangent[1]).abs();
                                    if par > 0.85 {
                                        bank_run_m += seg_m;
                                        k -= 1;
                                        continue;
                                    }
                                }
                                break;
                            }
                            if bank_run_m > 250.0
                                && e_idx + 1 < pts.len()
                                && turn_deg_lonlat(pts[s_idx], pts[e_idx], pts[e_idx + 1]) >= 70.0
                            {
                                let orig_dx = pts[e_idx + 1][0] - pts[k][0];
                                let orig_dy = pts[e_idx + 1][1] - pts[k][1];
                                if let Some(mh) = river_idx.query_river_water(
                                    (pts[s_idx][0] + pts[e_idx][0]) * 0.5,
                                    (pts[s_idx][1] + pts[e_idx][1]) * 0.5,
                                    25.0,
                                    12.0,
                                ) {
                                    let m_lon_r = m_lat_r * (pts[s_idx][1] * PI / 180.0).cos().max(0.15);
                                    let dl = fmg_worldgen::math::len2(orig_dx * m_lon_r, orig_dy * m_lat_r).max(1e-6);
                                    let overall_par = (((orig_dx * m_lon_r) / dl) * mh.tangent[0]
                                        + ((orig_dy * m_lat_r) / dl) * mh.tangent[1])
                                        .abs();
                                    if overall_par < 0.86 {
                                        st.oblique_bank_detours.push(format!(
                                            "route#{} bank_run={bank_run_m:.0}m turn={turn_in:.0}° par={overall_par:.2}",
                                            rt.id
                                        ));
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

        // 1b. Wave 6C: Macro Rail hydrography (`bridge_spans`, 0 ocean/lake intrusions, 0 longitudinal river runs!)
    let m_lat_rail = r * PI / 180.0;
    for rt in &state.routes {
        if rt.medium != RouteMedium::Rail {
            continue;
        }
        let n = rt.coordinates.len() >> 1;
        if n < 2 {
            continue;
        }
        let tun = rt.tunnel_spans.as_deref().unwrap_or(&[]);
        let brs = rt.bridge_spans.as_deref().unwrap_or(&[]);
        st.total_rail_bridge_spans += brs.len();
        let in_tun = |k: usize| tun.iter().any(|&[s, e]| k >= s as usize && k < e as usize);
        let in_br = |k: usize| brs.iter().any(|&[s, e]| k >= s as usize && k < e as usize);

        let mut wet_run_m = 0.0;
        let mut wet_max_w = 0.0f64;
        let mut wet_par_w = 0.0;
        let mut flagged_ocean = false;
        let mut flagged_unbridged = false;
        let mut flagged_long = false;
        for k in 0..n - 1 {
            if in_tun(k) {
                wet_run_m = 0.0;
                wet_max_w = 0.0;
                wet_par_w = 0.0;
                continue;
            }
            let a = [rt.coordinates[k * 2] as f64, rt.coordinates[k * 2 + 1] as f64];
            let b = [rt.coordinates[(k + 1) * 2] as f64, rt.coordinates[(k + 1) * 2 + 1] as f64];
            let seg_len = haversine_meters(a[0], a[1], b[0], b[1], r);
            let has_hydro = river_idx.bbox_has_hydro(a, b, 0.0);
            let probes = ((seg_len / 12.0).ceil() as usize).clamp(3, 256);
            let mut seg_water_m = 0.0;
            let mut seg_ocean_or_lake = false;
            let mut seg_rv_hit = None;
            let step_m = seg_len / probes as f64;
            for s in 1..probes {
                let t = s as f64 / probes as f64;
                let px = a[0] + (b[0] - a[0]) * t;
                let py = a[1] + (b[1] - a[1]) * t;
                let rv = if has_hydro { river_idx.query_river_water(px, py, 0.0, 10.0) } else { None };
                if let Some(h) = rv {
                    seg_water_m += step_m;
                    if seg_rv_hit.is_none() {
                        seg_rv_hit = Some(h);
                    }
                } else if lake_idx.point_in_any_lake(px, py) || !dry_idx.is_dry_land(px, py) {
                    seg_water_m += step_m;
                    if river_idx.query_river_water(px, py, 20.0, 10.0).is_none() {
                        seg_ocean_or_lake = true;
                    }
                }
            }
            if seg_ocean_or_lake && !flagged_ocean {
                st.rail_longitudinal_or_ocean_intrusions.push(format!(
                    "rail#{} ocean/lake @ seg {k}/{} ({:.4},{:.4})",
                    rt.id, n - 1, a[0], a[1]
                ));
                flagged_ocean = true;
            }
            if seg_water_m >= 10.0 && !in_br(k) && !flagged_unbridged {
                st.unbridged_rail_river_crossings.push(format!(
                    "rail#{} seg {k}/{} water={seg_water_m:.1}m ({:.4},{:.4})",
                    rt.id, n - 1, a[0], a[1]
                ));
                flagged_unbridged = true;
            }
            if let Some(h) = seg_rv_hit {
                let mid = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
                let m_lon_r = m_lat_rail * (mid[1] * PI / 180.0).cos().max(0.15);
                let sdx = (b[0] - a[0]) * m_lon_r;
                let sdy = (b[1] - a[1]) * m_lat_rail;
                let sl = fmg_worldgen::math::len2(sdx, sdy).max(1e-6);
                let par = ((sdx / sl) * h.tangent[0] + (sdy / sl) * h.tangent[1]).abs();
                wet_run_m += seg_water_m;
                wet_par_w += par * seg_water_m;
                wet_max_w = wet_max_w.max(h.width_m);
                let avg_par = wet_par_w / wet_run_m.max(1.0);
                if !flagged_long && wet_run_m > (wet_max_w * 2.4).max(220.0) && avg_par > 0.72 {
                    st.rail_longitudinal_or_ocean_intrusions.push(format!(
                        "rail#{} longitudinal={wet_run_m:.0}m w={wet_max_w:.0}m par={avg_par:.2} @ ({:.4},{:.4})",
                        rt.id, mid[0], mid[1]
                    ));
                    flagged_long = true;
                }
            } else {
                wet_run_m = 0.0;
                wet_max_w = 0.0;
                wet_par_w = 0.0;
            }
        }
    }

    // 2. Sea routes & river-to-sea stitching: offshore coastal turn angle <= 40 deg & river-to-sea gap <= 25 m
    let mut harbor_cache = fmg_worldgen::gen::routes::resolve_settlement_harbor::HarborCache::default();
    let harbor_pts: Vec<(u32, [f64; 2])> = state
        .settlements
        .iter()
        .filter_map(|s| resolve_settlement_harbor(state, s, Some(&mut harbor_cache)).map(|h| (s.id, h.sea_pt)))
        .collect();
    let wb_idx = fmg_worldgen::gen::hydrology::water_boundary_index::WaterBoundaryIndex::new(
        state,
        r * PI / 180.0,
    );
    for rt in &state.routes {
        let n = rt.coordinates.len() >> 1;
        if n < 3 {
            continue;
        }
        if rt.medium == RouteMedium::Sea || rt.medium == RouteMedium::River {
            let rpts: Vec<[f64; 2]> = (0..n)
                .map(|i| [rt.coordinates[i * 2] as f64, rt.coordinates[i * 2 + 1] as f64])
                .collect();
            'si32: for i in 0..n.saturating_sub(3) {
                for j in (i + 2)..n - 1 {
                    if segs_cross_2d(rpts[i], rpts[i + 1], rpts[j], rpts[j + 1]) {
                        st.sea_or_mouth_self_crossings.push(format!("{:?}#{}", rt.medium, rt.id));
                        break 'si32;
                    }
                }
            }
            for i in 1..n - 1 {
                let is_offshore = rt.medium == RouteMedium::Sea || !wb_idx.is_inside_landmass(state, rpts[i]);
                if is_offshore {
                    let ang = turn_deg_lonlat(rpts[i - 1], rpts[i], rpts[i + 1]);
                    if ang > 95.0 {
                        st.offshore_hairpins_gt_95.push(format!("{:?}#{} v{i} ({ang:.1}°)", rt.medium, rt.id));
                        break;
                    }
                }
            }
        }
        if rt.medium == RouteMedium::Sea {
            // Check coastal departure & arrival vertices (first 4 and last 4 interior points).
            for i in 1..n - 1 {
                if i > 4 && i + 5 < n {
                    continue;
                }
                let a = [rt.coordinates[(i - 1) * 2] as f64, rt.coordinates[(i - 1) * 2 + 1] as f64];
                let b = [rt.coordinates[i * 2] as f64, rt.coordinates[i * 2 + 1] as f64];
                let c = [rt.coordinates[(i + 1) * 2] as f64, rt.coordinates[(i + 1) * 2 + 1] as f64];
                if turn_deg_lonlat(a, b, c) > 40.5 {
                    st.sea_route_kinks_gt_40 += 1;
                }
            }
        } else if rt.medium == RouteMedium::River {
            // Wave 5A: 0 commercial river trade routes on `< 20 m` headwater creeks!
            // Match the actual river carrying `start_pt` (widest river within 45 m if at a confluence).
            let start_pt = [rt.coordinates[0] as f64, rt.coordinates[1] as f64];
            let map_w_km = state.meta.params.map_width_km.unwrap_or(3200.0);
            let mut matched_w = 0.0_f64;
            for rv in &state.rivers {
                let vc = rv.coordinates.len() >> 1;
                for vi in 0..vc {
                    let rx = rv.coordinates[vi * 2] as f64;
                    let ry = rv.coordinates[vi * 2 + 1] as f64;
                    if (rx - start_pt[0]).abs() > 0.02 || (ry - start_pt[1]).abs() > 0.02 {
                        continue;
                    }
                    if haversine_meters(start_pt[0], start_pt[1], rx, ry, r) <= 45.0 {
                        let w = rv
                            .width_meters_at_vertex
                            .as_ref()
                            .and_then(|ws| ws.get(vi).copied())
                            .map(|v| v as f64)
                            .unwrap_or_else(|| fmg_worldgen::core::river_vertex_width_meters(rv, vi, map_w_km));
                        matched_w = matched_w.max(w);
                    }
                }
            }
            if matched_w > 0.0 && matched_w < 20.0 {
                st.narrow_creek_river_routes.push(format!("route#{} w={matched_w:.1}m", rt.id));
            }
            // If destination is a coastal harbor, endpoint must stitch within <= 25 m of harbor.sea_pt!
            let dst_id = rt.to_settlement_id as u32;
            if let Some(&(_, sea_pt)) = harbor_pts.iter().find(|&&(id, _)| id == dst_id) {
                let end_pt = [rt.coordinates[(n - 1) * 2] as f64, rt.coordinates[(n - 1) * 2 + 1] as f64];
                let gap_m = haversine_meters(end_pt[0], end_pt[1], sea_pt[0], sea_pt[1], r);
                if gap_m > 25.0 {
                    let s_info = state.settlements.iter().find(|s| s.id == dst_id).map(|s| {
                        let near_r: Vec<String> = state.rivers.iter().filter_map(|rv| {
                            let vc = rv.coordinates.len() >> 1;
                            let best = (0..vc).map(|vi| (vi, haversine_meters(end_pt[0], end_pt[1], rv.coordinates[vi*2] as f64, rv.coordinates[vi*2+1] as f64, r))).min_by(|a, b| a.1.total_cmp(&b.1));
                            best.filter(|x| x.1 < 500.0).map(|(vi, d)| {
                                let md = haversine_meters(s.lon, s.lat, rv.coordinates[(vc-1)*2] as f64, rv.coordinates[(vc-1)*2+1] as f64, r);
                                format!("rv#{}({}/{},wb={},md={:.0}m,d={:.0}m)", rv.id, vi, vc, rv.mouth_waterbody_id, md, d)
                            })
                        }).collect();
                        format!("{}({}) rvs={:?}", s.name, s.cell_id, near_r)
                    }).unwrap_or_default();
                    st.river_to_sea_gaps_gt_25m.push(format!(
                        "route#{}({}->sett#{}) gap={gap_m:.1}m {s_info}",
                        rt.id, rt.from_settlement_id, dst_id
                    ));
                }
            }
        }
    }

    // 3. Settlements: ALL settlements on 32k (every two-bank city, every quarry-pit, every ArtificialLake, every RailSpur)
    let caches = CityCaches::new();
    for sett in &state.settlements {
        st.settlements_checked += 1;
        let ctx = build_city_site_context(state, sett, &caches);
        let geom = synthesize_settlement_geometry(state, sett, &caches);

        // 3a. ANY river city with >= 10 blds on BOTH banks MUST have >= 1 bridge!
        if ctx.has_rivers() {
            if let Some(bg) = ctx.bank_grid() {
                let mut primary_blds = 0usize;
                let mut secondary_blds = 0usize;
                for b in &geom.buildings {
                    let pts = decode_meter_pts(&b.ring);
                    if pts.is_empty() {
                        continue;
                    }
                    let (cx, cy) = (
                        pts.iter().map(|p| p[0]).sum::<f64>() / pts.len() as f64,
                        pts.iter().map(|p| p[1]).sum::<f64>() / pts.len() as f64,
                    );
                    let cid = bg.component_at(cx, cy);
                    if cid == 1 {
                        primary_blds += 1;
                    } else if cid >= 2 {
                        secondary_blds += 1;
                    }
                }
                let bridge_count = geom.streets.iter().filter(|s| s.tier == CityStreetTier::Bridge).count();
                if primary_blds >= 10 && secondary_blds >= 10 && bridge_count == 0 {
                    st.two_bank_zero_bridge_cities.push(format!(
                        "{}#{} ({primary_blds}/{secondary_blds} blds, w={:.0}m)",
                        sett.name, sett.id, bg.max_urban_channel_width_m
                    ));
                }
            }
        }

        // 3b. Peri-urban QuarryPit haul-lane connectivity (100% within <= 30 m!)
        if let Some(ref peri) = geom.peri_urban {
            let mut all_roads: Vec<Vec<[f64; 2]>> = geom.streets.iter().map(|s| decode_meter_pts(&s.coords)).collect();
            if let Some(ref hs) = peri.streets {
                st.peri_haul_lanes_total += hs.len();
                for s in hs {
                    all_roads.push(decode_meter_pts(&s.coords));
                }
            }
            for road in &ctx.incoming_roads {
                if road.pts.len() >= 2 {
                    all_roads.push(road.pts.clone());
                }
            }
            for ga in &peri.ground_areas {
                if ga.kind != CityGroundKind::QuarryPit {
                    continue;
                }
                st.quarry_pits_total += 1;
                let ring = decode_meter_pts(&ga.ring);
                let mut best_d = f64::INFINITY;
                for v in &ring {
                    for road in &all_roads {
                        for w in road.windows(2) {
                            let d = dist_point_to_segment_sq(v[0], v[1], w[0][0], w[0][1], w[1][0], w[1][1]).sqrt();
                            if d < best_d {
                                best_d = d;
                            }
                        }
                    }
                }
                if best_d > 30.0 {
                    st.quarry_pits_disconnected.push(format!("{}#{} d={best_d:.1}m", sett.name, sett.id));
                }
            }
        }

        // 3c. ArtificialLake: 0 streets intersecting Pond polygons & 0 Pond overlaps with Moats
        let pond_rings: Vec<Vec<[f64; 2]>> = geom
            .water_areas
            .iter()
            .filter(|w| w.kind == CityWaterKind::Pond && w.ring.len() >= 6)
            .map(|w| decode_meter_pts(&w.ring))
            .collect();
        let moat_rings: Vec<Vec<[f64; 2]>> = geom
            .water_areas
            .iter()
            .filter(|w| w.kind == CityWaterKind::Moat && w.ring.len() >= 6)
            .map(|w| decode_meter_pts(&w.ring))
            .collect();
        if !pond_rings.is_empty() {
            for s in &geom.streets {
                if matches!(s.tier, CityStreetTier::Bridge | CityStreetTier::Subterranean | CityStreetTier::RailSpur) {
                    continue;
                }
                let pts = decode_meter_pts(&s.coords);
                let mut hit = false;
                for w in pts.windows(2) {
                    let mid = [(w[0][0] + w[1][0]) * 0.5, (w[0][1] + w[1][1]) * 0.5];
                    if pond_rings.iter().any(|pr| point_in_poly(mid[0], mid[1], pr)) {
                        st.streets_in_art_lake.push(format!("{}#{} st#{}", sett.name, sett.id, s.id));
                        hit = true;
                        break;
                    }
                }
                if hit {
                    break;
                }
            }
            for pr in &pond_rings {
                if pr.iter().any(|p| moat_rings.iter().any(|mr| point_in_poly(p[0], p[1], mr))) {
                    st.art_lake_moat_overlaps.push(format!("{}#{}", sett.name, sett.id));
                    break;
                }
            }
        }

        // 3d. RailSpur tracks: 0 unbridged rail-spurs over river water!
        let rail_bridges: Vec<Vec<[f64; 2]>> = geom
            .streets
            .iter()
            .filter(|s| s.tier == CityStreetTier::RailSpur && s.rail_bridge == Some(true))
            .map(|s| decode_meter_pts(&s.coords))
            .collect();
        for s in &geom.streets {
            if s.tier != CityStreetTier::RailSpur || s.rail_bridge == Some(true) {
                continue;
            }
            let pts = decode_meter_pts(&s.coords);
            let mut bad = false;
            for w in pts.windows(2) {
                let len = fmg_worldgen::math::len2(w[1][0] - w[0][0], w[1][1] - w[0][1]);
                let steps = ((len / 10.0).ceil() as usize).clamp(2, 48);
                for k in 1..steps {
                    let t = k as f64 / steps as f64;
                    let px = w[0][0] + (w[1][0] - w[0][0]) * t;
                    let py = w[0][1] + (w[1][1] - w[0][1]) * t;
                    if ctx.is_in_river(px, py, 0.0) || ctx.is_in_ocean_or_lake(px, py) {
                        let covered = rail_bridges.iter().any(|rb| {
                            rb.windows(2)
                                .any(|rw| dist_point_to_segment_sq(px, py, rw[0][0], rw[0][1], rw[1][0], rw[1][1]) < 64.0)
                        });
                        if !covered {
                            st.unbridged_rail_spurs.push(format!("{}#{} st#{}", sett.name, sett.id, s.id));
                            bad = true;
                            break;
                        }
                    }
                }
                if bad {
                    break;
                }
            }
            if bad {
                break;
            }
        }

        // 3e. Wave 5A: 100% of urban road bridges must connect within <= 18 m to non-bridge street vertices on BOTH banks!
        let non_bridge_verts: Vec<[f64; 2]> = geom
            .streets
            .iter()
            .filter(|s| !matches!(s.tier, CityStreetTier::Bridge | CityStreetTier::RailSpur | CityStreetTier::Subterranean))
            .flat_map(|s| decode_meter_pts(&s.coords))
            .collect();
        for s in &geom.streets {
            if s.tier != CityStreetTier::Bridge || s.rail_bridge == Some(true) {
                continue;
            }
            let pts = decode_meter_pts(&s.coords);
            if pts.len() < 2 {
                continue;
            }
            for (end_lbl, end_pt) in [("start", pts[0]), ("end", pts[pts.len() - 1])] {
                let min_d = non_bridge_verts
                    .iter()
                    .map(|v| fmg_worldgen::math::len2(v[0] - end_pt[0], v[1] - end_pt[1]))
                    .fold(f64::INFINITY, f64::min);
                if min_d > 18.0 {
                    st.disconnected_urban_bridges.push(format!("{}#{} br#{} ({end_lbl} d={min_d:.1}m)", sett.name, sett.id, s.id));
                }
            }
        }

        // 3f. Wave 5A: 0 same-bank city rail approaches dipping into river water (`Ancon` class)!
        if ctx.has_rivers() && !ctx.deflected_rail_corridors.is_empty() {
            if let Some(bg) = ctx.bank_grid() {
                let hub = ctx.transit_hubs.rail_hub_meters.unwrap_or(ctx.center);
                let reach = ctx.transit_hubs.rail_deflect_radius_m.max(ctx.base_radius_m);
                for (ci, corr) in ctx.deflected_rail_corridors.iter().enumerate() {
                    if corr.len() < 3 {
                        continue;
                    }
                    let d0 = fmg_worldgen::math::len2(corr[0][0] - hub[0], corr[0][1] - hub[1]);
                    let d1 = fmg_worldgen::math::len2(corr[corr.len() - 1][0] - hub[0], corr[corr.len() - 1][1] - hub[1]);
                    let (lo, hi) = if d0 <= d1 {
                        let mut f = corr.len() - 1;
                        for (k, p) in corr.iter().enumerate().skip(1) {
                            if fmg_worldgen::math::len2(p[0] - hub[0], p[1] - hub[1]) >= reach && !ctx.is_in_river(p[0], p[1], 5.0) {
                                f = k;
                                break;
                            }
                        }
                        (0, f)
                    } else {
                        let mut f = 0;
                        for k in (0..corr.len() - 1).rev() {
                            let p = corr[k];
                            if fmg_worldgen::math::len2(p[0] - hub[0], p[1] - hub[1]) >= reach && !ctx.is_in_river(p[0], p[1], 5.0) {
                                f = k;
                                break;
                            }
                        }
                        (f, corr.len() - 1)
                    };
                    let c0 = bg.component_at(corr[lo][0], corr[lo][1]);
                    let c1 = bg.component_at(corr[hi][0], corr[hi][1]);
                    if c0 > 0
                        && c0 == c1
                        && !ctx.is_in_river(corr[lo][0], corr[lo][1], 5.0)
                        && !ctx.is_in_river(corr[hi][0], corr[hi][1], 5.0)
                    {
                        for (off, p) in corr[(lo + 1)..hi].iter().enumerate() {
                            let dp = fmg_worldgen::math::len2(p[0] - hub[0], p[1] - hub[1]);
                            let wr = ctx.is_in_river(p[0], p[1], 5.0);
                            let wol = ctx.is_in_ocean_or_lake(p[0], p[1]);
                            if dp <= reach + 120.0 && (wr || wol) {
                                st.same_bank_wet_rail_approaches.push(format!(
                                    "{}#{} corr#{ci}(len={} lo={lo} hi={hi} k={} d0={d0:.0} d1={d1:.0} dp={dp:.0} reach={reach:.0} wr={wr} wol={wol} st={})",
                                    sett.name, sett.id, corr.len(), lo + 1 + off, ctx.station.is_some()
                                ));
                                break;
                            }
                        }
                    }
                }
            }
        }

        // 3g. Wave 5A: 0 `Outer Sprawl` wards inside realized city walls!
        if !geom.walls.is_empty() {
            let mut wall_rs: Vec<f64> = Vec::new();
            for w in &geom.walls {
                if w.enclosure_rank == 1 {
                    for p in decode_meter_pts(&w.coords) {
                        wall_rs.push(fmg_worldgen::math::len2(p[0] - ctx.center[0], p[1] - ctx.center[1]));
                    }
                }
            }
            if !wall_rs.is_empty() {
                wall_rs.sort_by(|a, b| a.total_cmp(b));
                let inner_wall_bound = wall_rs[wall_rs.len() / 4];
                for w in &geom.wards {
                    if w.name == "Outer Sprawl" {
                        let wd = fmg_worldgen::math::len2(w.centroid[0] - ctx.center[0], w.centroid[1] - ctx.center[1]);
                        if wd < inner_wall_bound {
                            st.outer_sprawl_inside_walls.push(format!(
                                "{}#{} r={wd:.0}m < wall={inner_wall_bound:.0}m",
                                sett.name, sett.id
                            ));
                        }
                    }
                }
            }
        }

        // 3h. Wave 5A: 0 spring pools overlapping realized walls or deflected rail corridors!
        if ctx.spring_sanctuary.is_some() {
            let wall_segs: Vec<([f64; 2], [f64; 2])> = geom
                .walls
                .iter()
                .flat_map(|w| {
                    let pts = decode_meter_pts(&w.coords);
                    pts.windows(2).map(|seg| (seg[0], seg[1])).collect::<Vec<_>>()
                })
                .collect();
            for wa in &geom.water_areas {
                if wa.kind != CityWaterKind::Pond || wa.ring.len() < 6 {
                    continue;
                }
                let ring = decode_meter_pts(&wa.ring);
                let c = ring_centroid(&ring);
                let sp = ctx.spring_sanctuary.unwrap();
                if fmg_worldgen::math::len2(c[0] - sp.center[0], c[1] - sp.center[1]) > 140.0 {
                    continue;
                }
                let pool_r = ring.iter().map(|p| fmg_worldgen::math::len2(p[0] - c[0], p[1] - c[1])).fold(0.0_f64, f64::max);
                let hit_wall = wall_segs
                    .iter()
                    .any(|&(a, b)| dist_point_to_segment_sq(c[0], c[1], a[0], a[1], b[0], b[1]).sqrt() < pool_r + 2.0);
                let hit_rail = ctx.deflected_rail_corridors.iter().any(|corr| {
                    corr.windows(2)
                        .any(|w| dist_point_to_segment_sq(c[0], c[1], w[0][0], w[0][1], w[1][0], w[1][1]).sqrt() < pool_r + 2.0)
                });
                if hit_wall || hit_rail {
                    st.spring_wall_rail_overlaps.push(format!("{}#{} wall={hit_wall} rail={hit_rail}", sett.name, sett.id));
                }
            }
        }

        // 3i. Wave 5A: Genuine `SingleBank` estuary cities recentered >= 0.25 * base_radius_m from forbidden bank (when dry inland room exists)!
        if let Some(bg) = ctx.bank_grid() {
            if bg.single_bank_estuary {
                let min_req = ctx.base_radius_m * 0.25;
                let mut near_forbidden = false;
                for k in 0..16 {
                    let a = (k as f64) * 2.0 * PI / 16.0;
                    for &frac in &[0.5, 1.0] {
                        let px = ctx.center[0] + a.cos() * min_req * frac;
                        let py = ctx.center[1] + a.sin() * min_req * frac;
                        if bg.component_at(px, py) >= 2 {
                            near_forbidden = true;
                        }
                    }
                }
                if near_forbidden {
                    let mut had_room = false;
                    for k in 0..16 {
                        let a = (k as f64) * 2.0 * PI / 16.0;
                        let px = ctx.center[0] + a.cos() * ctx.base_radius_m * 0.45;
                        let py = ctx.center[1] + a.sin() * ctx.base_radius_m * 0.45;
                        if bg.same_component_as_center(px, py)
                            && !ctx.is_in_ocean_or_lake(px, py)
                            && !ctx.is_in_river(px, py, 24.0)
                            && (0..8).all(|j| {
                                let ja = (j as f64) * 2.0 * PI / 8.0;
                                let rx = px + ja.cos() * 110.0;
                                let ry = py + ja.sin() * 110.0;
                                bg.same_component_as_center(rx, ry) && !ctx.is_in_ocean_or_lake(rx, ry) && !ctx.is_in_river(rx, ry, 8.0)
                            })
                        {
                            had_room = true;
                            break;
                        }
                    }
                    if had_room {
                        st.single_bank_unrecentered.push(format!("{}#{}", sett.name, sett.id));
                    }
                }
            }
        }

        // 3j. Wave 6C Invariant 1: Every regional `Land` route entering `urban-pad` meets a realized
        //     `CityStreetSegment` (or active regional bridge/ferry) within `<= 12 m` of its `urban-pad` crossing!
        if let Some(pad_ga) = geom.ground_areas.iter().find(|g| g.kind == CityGroundKind::UrbanPad && g.ring.len() >= 6) {
            let pad_ring = decode_meter_pts(&pad_ga.ring);
            let pn = pad_ring.len();
            let urban_street_lines: Vec<Vec<[f64; 2]>> = geom
                .streets
                .iter()
                .filter(|s| !matches!(s.tier, CityStreetTier::RailSpur | CityStreetTier::Subterranean))
                .map(|s| decode_meter_pts(&s.coords))
                .collect();
            for road in &ctx.incoming_roads {
                for w in road.pts.windows(2) {
                    let (a, b) = (w[0], w[1]);
                    for pi in 0..pn {
                        let (pa, pb) = (pad_ring[pi], pad_ring[(pi + 1) % pn]);
                        let Some(hit) = segment_intersection(a[0], a[1], b[0], b[1], pa[0], pa[1], pb[0], pb[1]) else {
                            continue;
                        };
                        let ph = [hit.x, hit.y];
                        if ctx.is_in_ocean_or_lake(ph[0], ph[1])
                            || ctx.is_in_river(ph[0], ph[1], 0.0)
                            || !ctx.is_on_allowed_bank(ph[0], ph[1])
                            || pond_rings.iter().any(|pr| point_in_poly(ph[0], ph[1], pr))
                        {
                            continue;
                        }
                        let mut min_d = f64::INFINITY;
                        for line in &urban_street_lines {
                            for sw in line.windows(2) {
                                let d = dist_point_to_segment_sq(ph[0], ph[1], sw[0][0], sw[0][1], sw[1][0], sw[1][1]).sqrt();
                                if d < min_d {
                                    min_d = d;
                                }
                            }
                        }
                        if min_d > 12.0 {
                            st.highway_handoff_gaps.push(format!(
                                "{}#{} route#{} d={min_d:.1}m @ ({:.0},{:.0})",
                                sett.name, sett.id, road.route_id, ph[0], ph[1]
                            ));
                        }
                    }
                }
            }
        }

        // 3k. Wave 6C Invariant 4: Continuous Rail-OFF farmland (`>= 85%` coverage along dry deflected
        //     rail corridors wherever bracketed by exterior farmland within `+-220 m`, catching both
        //     20–70 m rail trenches and 340 m squeezed-between-rails wedges!) AND `0` `peri_urban.buildings`
        //     overlapping rails (`< 7 m`)!
        if let Some(ref peri) = geom.peri_urban {
            if !ctx.deflected_rail_corridors.is_empty() {
                let pad_ring_opt: Option<Vec<[f64; 2]>> = geom
                    .ground_areas
                    .iter()
                    .find(|g| g.kind == CityGroundKind::UrbanPad && g.ring.len() >= 6)
                    .map(|g| decode_meter_pts(&g.ring));
                let farm_rings: Vec<Vec<[f64; 2]>> = peri
                    .ground_areas
                    .iter()
                    .filter(|g| g.kind != CityGroundKind::CanopyZone && g.ring.len() >= 6)
                    .filter_map(|g| {
                        let ring = decode_meter_pts(&g.ring);
                        let c = ring_centroid(&ring);
                        if pad_ring_opt.as_ref().is_some_and(|pr| point_in_poly(c[0], c[1], pr)) {
                            return None;
                        }
                        Some(ring)
                    })
                    .collect();
                let pt_in_farm = |x: f64, y: f64, tol_sq: f64| -> bool {
                    farm_rings.iter().any(|fr| {
                        point_in_poly(x, y, fr)
                            || (tol_sq > 0.0
                                && fr.windows(2).any(|fw| dist_point_to_segment_sq(x, y, fw[0][0], fw[0][1], fw[1][0], fw[1][1]) <= tol_sq))
                    })
                };
                if farm_rings.len() >= 4 {
                    let non_rail_streets: Vec<Vec<[f64; 2]>> = geom
                        .streets
                        .iter()
                        .filter(|s| !matches!(s.tier, CityStreetTier::RailSpur | CityStreetTier::Subterranean))
                        .map(|s| decode_meter_pts(&s.coords))
                        .collect();
                    let wall_lines: Vec<Vec<[f64; 2]>> = geom.walls.iter().map(|w| decode_meter_pts(&w.coords)).collect();
                    let mut urban_sector_r = [0.0_f64; 72];
                    let mut farm_outer_r = [0.0_f64; 72];
                    let record_r = |arr: &mut [f64; 72], px: f64, py: f64, max_r: f64| {
                        let dx = px - ctx.center[0];
                        let dy = py - ctx.center[1];
                        let rr = fmg_worldgen::math::len2(dx, dy);
                        if rr >= max_r {
                            return;
                        }
                        let mut a = dy.atan2(dx);
                        if a < 0.0 {
                            a += 2.0 * PI;
                        }
                        let bin = ((a / (2.0 * PI)) * 72.0).floor() as usize % 72;
                        if rr > arr[bin] {
                            arr[bin] = rr;
                        }
                    };
                    for b in &geom.buildings {
                        for p in decode_meter_pts(&b.ring) {
                            record_r(&mut urban_sector_r, p[0], p[1], ctx.base_radius_m * 2.4);
                        }
                    }
                    for lm in &geom.landmarks {
                        if matches!(lm.kind, InstitutionKind::Harbor | InstitutionKind::RailStation | InstitutionKind::Skyport) {
                            continue;
                        }
                        for part in &lm.parts {
                            for p in decode_meter_pts(&part.ring) {
                                record_r(&mut urban_sector_r, p[0], p[1], ctx.base_radius_m * 2.4);
                            }
                        }
                    }
                    let urban_water_rings: Vec<Vec<[f64; 2]>> = geom
                        .water_areas
                        .iter()
                        .filter(|w| w.ring.len() >= 6)
                        .map(|w| decode_meter_pts(&w.ring))
                        .collect();
                    let urban_park_rings: Vec<Vec<[f64; 2]>> = geom
                        .ground_areas
                        .iter()
                        .filter(|g| matches!(g.kind, CityGroundKind::Park | CityGroundKind::Garden) && g.ring.len() >= 6)
                        .map(|g| decode_meter_pts(&g.ring))
                        .collect();
                    for pr in &urban_park_rings {
                        for p in pr {
                            record_r(&mut urban_sector_r, p[0], p[1], ctx.base_radius_m * 2.4);
                        }
                    }
                    for s in &geom.streets {
                        if matches!(s.tier, CityStreetTier::Secondary | CityStreetTier::Alley) && s.rail_crossing.is_none() {
                            for p in decode_meter_pts(&s.coords) {
                                record_r(&mut urban_sector_r, p[0], p[1], ctx.base_radius_m * 2.4);
                            }
                        }
                    }
                    for wp in &wall_lines {
                        for ww in wp.windows(2) {
                            let seg_l = fmg_worldgen::math::len2(ww[1][0] - ww[0][0], ww[1][1] - ww[0][1]);
                            let steps = ((seg_l / 10.0).ceil() as usize).max(1);
                            for k in 0..=steps {
                                let t = k as f64 / steps as f64;
                                record_r(
                                    &mut urban_sector_r,
                                    ww[0][0] + (ww[1][0] - ww[0][0]) * t,
                                    ww[0][1] + (ww[1][1] - ww[0][1]) * t,
                                    (ctx.base_radius_m * 4.5).min(4800.0),
                                );
                            }
                        }
                    }
                    for fr in &farm_rings {
                        for p in fr {
                            record_r(&mut farm_outer_r, p[0], p[1], 7600.0);
                        }
                    }
                    let mut local_land_segs: Vec<([f64; 2], [f64; 2])> = Vec::new();
                    for rd in &ctx.incoming_roads {
                        for rw in rd.pts.windows(2) {
                            local_land_segs.push((rw[0], rw[1]));
                        }
                    }
                    for rt in state.routes.iter().chain(state.rural_routes.iter().flatten()) {
                        if rt.medium != RouteMedium::Land || rt.coordinates.len() < 4 {
                            continue;
                        }
                        let n = rt.coordinates.len() >> 1;
                        let mut prev = lon_lat_to_local_meters(
                            sett.lon,
                            sett.lat,
                            rt.coordinates[0] as f64,
                            rt.coordinates[1] as f64,
                            r,
                        );
                        for i in 1..n {
                            let cur = lon_lat_to_local_meters(
                                sett.lon,
                                sett.lat,
                                rt.coordinates[i * 2] as f64,
                                rt.coordinates[i * 2 + 1] as f64,
                                r,
                            );
                            if prev[0].max(cur[0]) >= -4200.0
                                && prev[0].min(cur[0]) <= 4200.0
                                && prev[1].max(cur[1]) >= -4200.0
                                && prev[1].min(cur[1]) <= 4200.0
                            {
                                local_land_segs.push((prev, cur));
                            }
                            prev = cur;
                        }
                    }
                    let mut sampled = 0usize;
                    let mut covered = 0usize;
                    let mut ctrl_sampled = 0usize;
                    let mut ctrl_covered = 0usize;
                    for corr in &ctx.deflected_rail_corridors {
                        for w in corr.windows(2) {
                            let dx = w[1][0] - w[0][0];
                            let dy = w[1][1] - w[0][1];
                            let seg_l = fmg_worldgen::math::len2(dx, dy);
                            if seg_l < 1.0 {
                                continue;
                            }
                            let (nx, ny) = (-dy / seg_l, dx / seg_l);
                            let steps = ((seg_l / 20.0).ceil() as usize).clamp(1, 32);
                            for s in 0..steps {
                                let t = (s as f64 + 0.5) / steps as f64;
                                let px = w[0][0] + dx * t;
                                let py = w[0][1] + dy * t;
                                if pad_ring_opt.as_ref().is_some_and(|pr| point_in_poly(px, py, pr))
                                    || urban_park_rings.iter().any(|pr| point_in_poly(px, py, pr))
                                    || urban_water_rings.iter().any(|wr| point_in_poly(px, py, wr))
                                {
                                    continue;
                                }
                                let rad = fmg_worldgen::math::len2(px - ctx.center[0], py - ctx.center[1]);
                                let mut pa = (py - ctx.center[1]).atan2(px - ctx.center[0]);
                                if pa < 0.0 {
                                    pa += 2.0 * PI;
                                }
                                let pbin = ((pa / (2.0 * PI)) * 72.0).floor() as usize % 72;
                                // Ring-0 Voronoi cells span ~10.6° (~2 sector bins) and clip at `inner_r_at(seed_ang)`.
                                let inner_r = (-2i32..=2)
                                    .map(|off| urban_sector_r[((pbin as i32 + off).rem_euclid(72)) as usize])
                                    .fold(ctx.base_radius_m * 0.78, f64::max)
                                    + 14.0;
                                let outer_r = farm_outer_r[pbin]
                                    .min(farm_outer_r[(pbin + 71) % 72])
                                    .min(farm_outer_r[(pbin + 1) % 72]);
                                if rad < inner_r + 30.0 || outer_r <= inner_r + 60.0 || rad > outer_r - 30.0 {
                                    continue;
                                }
                                let near_ocean_or_lake = ctx.is_in_ocean_or_lake(px, py)
                                    || [(16.0, 0.0), (-16.0, 0.0), (0.0, 16.0), (0.0, -16.0)]
                                        .iter()
                                        .any(|&(ox, oy)| ctx.is_in_ocean_or_lake(px + ox, py + oy));
                                if near_ocean_or_lake
                                    || ctx.is_in_river_exact(px, py, 22.0)
                                    || !ctx.is_on_allowed_bank(px, py)
                                {
                                    continue;
                                }
                                let near_road = local_land_segs.iter().any(|&(ra, rb)| {
                                    dist_point_to_segment_sq(px, py, ra[0], ra[1], rb[0], rb[1]) < 24.0 * 24.0
                                }) || non_rail_streets.iter().any(|spts| {
                                    spts.windows(2)
                                        .any(|sw| dist_point_to_segment_sq(px, py, sw[0][0], sw[0][1], sw[1][0], sw[1][1]) < 16.0 * 16.0)
                                }) || wall_lines.iter().any(|wp| {
                                    wp.windows(2)
                                        .any(|ww| dist_point_to_segment_sq(px, py, ww[0][0], ww[0][1], ww[1][0], ww[1][1]) < 16.0 * 16.0)
                                });
                                if near_road {
                                    continue;
                                }
                                // Confirm `(px, py)` lies strictly inside the realized farmland apron (bracketed on both sides
                                // within <= 90 m, catching every 20–160 m rail trench without sampling outside apron edges).
                                let has_left = [25.0, 55.0, 90.0].iter().any(|&d| pt_in_farm(px + nx * d, py + ny * d, 0.0));
                                let has_right = [25.0, 55.0, 90.0].iter().any(|&d| pt_in_farm(px - nx * d, py - ny * d, 0.0));
                                if !has_left || !has_right {
                                    continue;
                                }
                                sampled += 1;
                                // Covered if inside a farmland polygon OR on a <= 9 m Voronoi hedgerow/3-way corner seam
                                // (real rail trenches were 30–70 m wide -> >= 15 m from any field edge!).
                                if pt_in_farm(px, py, 81.0) {
                                    covered += 1;
                                }
                                for sgn in [-1.0, 1.0] {
                                    let cx = px + nx * 65.0 * sgn;
                                    let cy = py + ny * 65.0 * sgn;
                                    if !ctx.is_in_ocean_or_lake(cx, cy) && !ctx.is_in_river_exact(cx, cy, 16.0) {
                                        ctrl_sampled += 1;
                                        if pt_in_farm(cx, cy, 81.0) {
                                            ctrl_covered += 1;
                                        }
                                    }
                                }
                            }
                        }
                    }
                    let cov = if sampled > 0 { covered as f64 / sampled as f64 } else { 1.0 };
                    let ctrl_cov = if ctrl_sampled > 0 { ctrl_covered as f64 / ctrl_sampled as f64 } else { 1.0 };
                    if sampled >= 8 && (cov < 0.72 || (cov < 0.85 && ctrl_cov - cov > 0.12)) {
                        st.rail_off_farmland_trenches.push(format!(
                            "{}#{} cov={covered}/{sampled} ({:.0}%, ctrl={:.0}%)",
                            sett.name,
                            sett.id,
                            100.0 * cov,
                            100.0 * ctrl_cov
                        ));
                    }
                }
                // Zero peri-urban buildings overlapping rail corridors (`< 7 m`)!
                for b in &peri.buildings {
                    let c = ring_centroid(&decode_meter_pts(&b.ring));
                    let hits_rail = ctx.deflected_rail_corridors.iter().any(|corr| {
                        corr.windows(2)
                            .any(|w| dist_point_to_segment_sq(c[0], c[1], w[0][0], w[0][1], w[1][0], w[1][1]) < 7.0 * 7.0)
                    });
                    if hits_rail {
                        st.rail_off_farmland_trenches.push(format!("{}#{} peri-bldg#{} on rail", sett.name, sett.id, b.id));
                        break;
                    }
                }
            }
        }

        // 3l. Wave 6C Invariant 5: Every urban road `Bridge` connects to non-bridge street networks of
        //     `>= 30 m` (or a regional road) on BOTH banks!
        if let Some(bg) = ctx.bank_grid() {
            let non_bridge_segs: Vec<([f64; 2], [f64; 2], u16, f64)> = geom
                .streets
                .iter()
                .filter(|s| !matches!(s.tier, CityStreetTier::Bridge | CityStreetTier::RailSpur | CityStreetTier::Subterranean))
                .flat_map(|s| {
                    let pts = decode_meter_pts(&s.coords);
                    pts.windows(2)
                        .map(|w| {
                            let mid = [(w[0][0] + w[1][0]) * 0.5, (w[0][1] + w[1][1]) * 0.5];
                            let len = fmg_worldgen::math::len2(w[1][0] - w[0][0], w[1][1] - w[0][1]);
                            (w[0], w[1], bg.component_at(mid[0], mid[1]), len)
                        })
                        .collect::<Vec<_>>()
                })
                .collect();
            for s in &geom.streets {
                if s.tier != CityStreetTier::Bridge || s.rail_bridge == Some(true) {
                    continue;
                }
                let pts = decode_meter_pts(&s.coords);
                if pts.len() < 2 {
                    continue;
                }
                for (lbl, end_pt) in [("start", pts[0]), ("end", pts[pts.len() - 1])] {
                    let comp = bg.component_at(end_pt[0], end_pt[1]);
                    if comp == 0 {
                        continue;
                    }
                    let bank_len: f64 = non_bridge_segs.iter().filter(|x| x.2 == comp).map(|x| x.3).sum();
                    let has_reg = ctx.incoming_roads.iter().any(|rd| {
                        rd.pts.iter().any(|p| {
                            fmg_worldgen::math::len2(p[0] - ctx.center[0], p[1] - ctx.center[1]) <= ctx.base_radius_m * 1.25
                                && bg.component_at(p[0], p[1]) == comp
                        })
                    });
                    if bank_len < 30.0 && !has_reg {
                        st.dead_end_far_bank_bridges.push(format!(
                            "{}#{} br#{} ({lbl} comp={comp} len={bank_len:.1}m)",
                            sett.name, sett.id, s.id
                        ));
                    }
                }
            }
        }

        // 3m. Wave 6C Invariant 7: Every non-village walled-style settlement (`allow_walls == true`)
        //     with dry urban footprint `>= 25,000 m²` emits `walls.len() >= 1`!
        let wall_style = ctx.palimpsest.wall_style();
        let nomadic_can_wall = wall_style != ArchitecturalStyle::Nomadic
            || (sett.administrative_tier == AdministrativeTier::Capital
                && matches!(ctx.scale_band, SettlementScaleBand::City | SettlementScaleBand::Metropolis));
        let is_reocc = ctx.palimpsest.layering_mode == ArchitectureLayeringMode::ReoccupiedRuin
            && ctx.palimpsest.substrate_style.is_some();
        let allow_walls = (ctx.scale_band != SettlementScaleBand::Village
            && !always_unwalled_styles_has(wall_style)
            && sett.physical_form.wall_topology != WallTopology::Unwalled
            && nomadic_can_wall)
            || is_reocc;
        if allow_walls && geom.walls.is_empty() {
            let dry_area = geom
                .ground_areas
                .iter()
                .find(|g| g.kind == CityGroundKind::UrbanPad && g.ring.len() >= 6)
                .map(|g| polygon_stats(&decode_meter_pts(&g.ring)).area)
                .unwrap_or(0.0);
            if dry_area >= 25_000.0 {
                st.coastal_unwalled_capitals.push(format!(
                    "{}#{} style={wall_style:?} pad_area={dry_area:.0}m2",
                    sett.name, sett.id
                ));
            }
        }
    }

    // 4. Watermill millrace arms: BOTH endpoints must touch real river water (0 short gaps, 0 overshoots!)
    if let Some(ref sites) = state.rural_sites {
        for site in sites {
            if site.kind != RuralSiteKind::Watermill {
                continue;
            }
            let geom = synthesize_rural_site_geometry(state, site);
            if let Some(race) = geom.water_lines.iter().find(|w| w.kind == CityWaterKind::Canal) {
                let pts = decode_meter_pts(&race.coords);
                if pts.len() >= 2 {
                    for (arm_label, end_pt) in [("intake", pts[0]), ("tailrace", pts[pts.len() - 1])] {
                        let [lon, lat] = local_meters_to_lon_lat(site.lon, site.lat, end_pt[0], end_pt[1], r);
                        if river_idx.query_river_water(lon, lat, 3.0, 4.0).is_none() {
                            st.millrace_arm_defects.push(format!("{}#{} ({arm_label})", site.name, site.id));
                        }
                    }
                }
            }
        }
    }

    st
}

#[test]
fn wave4b_32k_invariants() {
    let mut failures: Vec<String> = Vec::new();
    for seed in [2026u32, 42u32] {
        let state = build_full_world(seed, LandmassTemplate::Continents, 32_000);
        let st = audit_wave4b_32k(&state);
        println!("=== Wave 4B 32k seed={seed} ===\n  {st:#?}");

        {
            let caches = CityCaches::new();
            let (mut total_br, mut total_rail_c, mut single_bank_n, mut spring_n, mut sprawl_n) = (0usize, 0usize, 0usize, 0usize, 0usize);
            for sett in &state.settlements {
                let ctx = build_city_site_context(&state, sett, &caches);
                let geom = synthesize_settlement_geometry(&state, sett, &caches);
                total_br += geom.streets.iter().filter(|s| s.tier == CityStreetTier::Bridge && s.rail_bridge != Some(true)).count();
                total_rail_c += ctx.deflected_rail_corridors.len();
                if ctx.is_single_bank_estuary() { single_bank_n += 1; }
                if ctx.spring_sanctuary.is_some() { spring_n += 1; }
                sprawl_n += geom.wards.iter().filter(|w| w.name == "Outer Sprawl").count();
            }
            let ocean_rv = state.rivers.iter().filter(|rv| rv.mouth_waterbody_id == 0).count();
            let trib_rv = state.rivers.iter().filter(|rv| rv.mouth_waterbody_id == -1).count();
            let lake_rv = state.rivers.iter().filter(|rv| rv.mouth_waterbody_id > 0).count();
            let river_routes = state.routes.iter().filter(|rt| rt.medium == RouteMedium::River).count();
            let wf_n = state.waterfalls.as_ref().map_or(0, |w| w.len());
            println!(
                "  [seed={seed} summary] rivers={}(ocean={ocean_rv},trib={trib_rv},lake={lake_rv}) riverRoutes={river_routes} wf={wf_n} urbanRoadBridges={total_br} railCorrs={total_rail_c} singleBank={single_bank_n} springs={spring_n} outerSprawlWards={sprawl_n}",
                state.rivers.len()
            );
            if seed == 2026 {
                for target_name in [
                    "Siermonne", "Ancon", "Ingen", "Rens", "Besant", "Valeon", "Oslar", "Kassalsunebu", "Halberstock",
                ] {
                    if let Some(sett) = state.settlements.iter().find(|s| s.name == target_name) {
                        let ctx = build_city_site_context(&state, sett, &caches);
                        let geom = synthesize_settlement_geometry(&state, sett, &caches);
                        let br = geom.streets.iter().filter(|s| s.tier == CityStreetTier::Bridge && s.rail_bridge != Some(true)).count();
                        let sprawl_w = geom.wards.iter().filter(|w| w.name == "Outer Sprawl").count();
                        println!(
                            "  [seed=2026 named] {} (#{}, {:.2}N,{:.2}E, elev={:.1}m): bridges={} walls={} railCorrs={} singleBank={} spring={} sprawlWards={}",
                            sett.name, sett.id, sett.lat, sett.lon, state.cells.elevation_meters[sett.cell_id as usize],
                            br, geom.walls.len(), ctx.deflected_rail_corridors.len(), ctx.is_single_bank_estuary(),
                            ctx.spring_sanctuary.is_some(), sprawl_w
                        );
                    }
                }
            }
        }

        if !st.two_bank_zero_bridge_cities.is_empty() {
            failures.push(format!("seed={seed}: two-bank cities with 0 bridges: {:?}", st.two_bank_zero_bridge_cities));
        }
        if !st.disconnected_urban_bridges.is_empty() {
            failures.push(format!("seed={seed}: disconnected urban bridges (> 18 m from street vertex): {:?}", st.disconnected_urban_bridges));
        }
        if !st.same_bank_wet_rail_approaches.is_empty() {
            failures.push(format!("seed={seed}: same-bank city rail approaches dipping into river water: {:?}", st.same_bank_wet_rail_approaches));
        }
        if !st.narrow_creek_river_routes.is_empty() {
            failures.push(format!("seed={seed}: commercial river trade routes on < 20 m headwater creeks: {:?}", st.narrow_creek_river_routes));
        }
        if !st.outer_sprawl_inside_walls.is_empty() {
            failures.push(format!("seed={seed}: Outer Sprawl wards inside city walls: {:?}", st.outer_sprawl_inside_walls));
        }
        if !st.spring_wall_rail_overlaps.is_empty() {
            failures.push(format!("seed={seed}: spring pools overlapping walls or rail corridors: {:?}", st.spring_wall_rail_overlaps));
        }
        if !st.single_bank_unrecentered.is_empty() {
            failures.push(format!("seed={seed}: genuine SingleBank estuary cities not recentered inland: {:?}", st.single_bank_unrecentered));
        }
        if !st.oblique_bank_detours.is_empty() {
            failures.push(format!("seed={seed}: oblique land road crossings with > 250 m bank-parallel detours: {:?}", st.oblique_bank_detours));
        }
        if !st.quarry_pits_disconnected.is_empty() {
            failures.push(format!("seed={seed}: disconnected quarry-pits: {:?}", st.quarry_pits_disconnected));
        }
        if !st.lake_crossing_land_routes.is_empty() {
            failures.push(format!("seed={seed}: land routes crossing lakes: {:?}", st.lake_crossing_land_routes));
        }
        if !st.folded_or_vspike_routes.is_empty() {
            failures.push(format!("seed={seed}: folded/V-spike routes: {:?}", st.folded_or_vspike_routes));
        }
        if !st.river_to_sea_gaps_gt_25m.is_empty() {
            failures.push(format!("seed={seed}: river-to-sea gaps > 25 m: {:?}", st.river_to_sea_gaps_gt_25m));
        }
        if st.sea_route_kinks_gt_40 > 0 {
            failures.push(format!("seed={seed}: sea route offshore kinks > 40 deg = {}", st.sea_route_kinks_gt_40));
        }
        if !st.sea_or_mouth_self_crossings.is_empty() {
            failures.push(format!("seed={seed}: self-crossing Sea/River routes: {:?}", st.sea_or_mouth_self_crossings));
        }
        if !st.offshore_hairpins_gt_95.is_empty() {
            failures.push(format!("seed={seed}: offshore > 95 deg hairpins on Sea/River routes: {:?}", st.offshore_hairpins_gt_95));
        }
        if !st.streets_in_art_lake.is_empty() {
            failures.push(format!("seed={seed}: streets intersecting ArtificialLake: {:?}", st.streets_in_art_lake));
        }
        if !st.art_lake_moat_overlaps.is_empty() {
            failures.push(format!("seed={seed}: ArtificialLake overlapping Moat: {:?}", st.art_lake_moat_overlaps));
        }
        if !st.unbridged_rail_spurs.is_empty() {
            failures.push(format!("seed={seed}: unbridged rail-spurs over water: {:?}", st.unbridged_rail_spurs));
        }
        if !st.millrace_arm_defects.is_empty() {
            failures.push(format!("seed={seed}: watermill millrace arm defects: {:?}", st.millrace_arm_defects));
        }
        if !st.highway_handoff_gaps.is_empty() {
            failures.push(format!("seed={seed}: highway handoff gaps > 12 m: {:?}", st.highway_handoff_gaps));
        }
        if !st.unbridged_rail_river_crossings.is_empty() {
            failures.push(format!("seed={seed}: unbridged rail river crossings: {:?}", st.unbridged_rail_river_crossings));
        }
        if !st.rail_longitudinal_or_ocean_intrusions.is_empty() {
            failures.push(format!(
                "seed={seed}: rail longitudinal/ocean intrusions: {:?}",
                st.rail_longitudinal_or_ocean_intrusions
            ));
        }
        if !st.rail_off_farmland_trenches.is_empty() {
            failures.push(format!("seed={seed}: rail-OFF farmland trenches/building overlaps: {:?}", st.rail_off_farmland_trenches));
        }
        if !st.dead_end_far_bank_bridges.is_empty() {
            failures.push(format!("seed={seed}: dead-end far-bank urban bridges: {:?}", st.dead_end_far_bank_bridges));
        }
        if !st.unbridged_trail_crossings.is_empty() {
            failures.push(format!("seed={seed}: unbridged land/trail river crossings >= 10 m: {:?}", st.unbridged_trail_crossings));
        }
        if !st.coastal_unwalled_capitals.is_empty() {
            failures.push(format!("seed={seed}: walled-style capitals with 0 walls: {:?}", st.coastal_unwalled_capitals));
        }
        if st.total_rail_bridge_spans == 0 && state.routes.iter().any(|r| r.medium == RouteMedium::Rail) {
            failures.push(format!("seed={seed}: expected non-zero Route.bridge_spans on macro Rail routes"));
        }
    }
    assert!(failures.is_empty(), "Wave 4B 32k invariant failures:\n  {}", failures.join("\n  "));
}

/// Even-odd point-in-ring test for a flat `[lon0, lat0, lon1, lat1, ...]` ring.
fn point_in_flat_ring(x: f64, y: f64, ring: &[f32]) -> bool {
    let n = ring.len() / 2;
    let mut inside = false;
    let mut j = n.wrapping_sub(1);
    for i in 0..n {
        let (xi, yi, xj, yj) = (ring[i * 2] as f64, ring[i * 2 + 1] as f64, ring[j * 2] as f64, ring[j * 2 + 1] as f64);
        if (yi > y) != (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi {
            inside = !inside;
        }
        j = i;
    }
    n >= 3 && inside
}
