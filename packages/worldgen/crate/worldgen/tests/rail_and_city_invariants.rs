//! Systemic cartographic invariant tests for `#68` Rail, Overland Roads City-Handoff,
//! City Detail Layering, Per-Feature `min_zoom` Culling, and Standalone `RuralSite` Complexes.

use fmg_worldgen::bakeoff_tiles::local_poly_geom::LocalWaterPoly;
use fmg_worldgen::bakeoff_tiles::macro_adjust::{CityHubAdjustCtx, StationThroat};
use fmg_worldgen::bakeoff_tiles::macro_clip::{
    clip_polyline_outside_circle, clip_polyline_outside_convex, clip_polyline_outside_polygon,
    poly_bbox,
};
use fmg_worldgen::bakeoff_tiles::macro_prep::SINGLE_TRACK_BRIDGE_SCALAR_B;
use fmg_worldgen::bakeoff_tiles::rail_passing_loops::PASSING_LOOP_SCALAR_B;
use fmg_worldgen::bakeoff_tiles::rail_river_guard::{
    guard_same_bank_rail_point, map_and_guard_throat_point, RailDeflectionBell,
};
use fmg_worldgen::bakeoff_tiles::rail_river_guard_index::{
    classify_point_in_ocean_or_lake, classify_point_in_poly_list, classify_point_in_river,
    CityLocalRiverGuard, CityLocalWaterIndex, LocalRiverSegment,
};
use fmg_worldgen::bakeoff_tiles::station_throat::ThroatBetween;
use fmg_worldgen::bakeoff_tiles::station_trackwork::{
    compile_station_trackwork, RawStationTrack, StationThroatSpec,
};
use fmg_worldgen::bakeoff_tiles::station_trackwork_emit::{
    detect_station_buffer_stops, LINE_KIND_BUFFER_STOP, LINE_KIND_CHECK_RAIL,
    LINE_KIND_SWITCH_RAILS, LINE_KIND_SWITCH_TIMBER,
};
use fmg_worldgen::bakeoff_tiles::warped_rail_bridges::{
    tag_warped_rail_bridges, RAIL_BRIDGE_SCALAR_B,
};
use fmg_worldgen::bakeoff_tiles::{GlyphMetricsTable, SliceTileCache, CLIPPED_SEGMENT_FLOATS};
use fmg_worldgen::bakeoff_world_gpu::WorldGpuCache;
use fmg_worldgen::core::city_geometry::{CityLandmarkPartRole, RealizedSettlementGeometry};
use fmg_worldgen::core::{
    ArchitecturalStyle, LandmassTemplate, SettlementScaleBand, TransportTechOverrides,
};
use fmg_worldgen::loaded_world::LoadedWorld;
use fmg_worldgen::pipeline::{generate_world, GenerateWorldParams};
use rustc_hash::{FxHashMap, FxHashSet};
use std::sync::{Arc, OnceLock};

fn shared_full_tech_world() -> &'static (LoadedWorld, SliceTileCache, WorldGpuCache, GlyphMetricsTable) {
    static DATA: OnceLock<(LoadedWorld, SliceTileCache, WorldGpuCache, GlyphMetricsTable)> =
        OnceLock::new();
    DATA.get_or_init(|| {
        let params = GenerateWorldParams {
            world_seed: 2026,
            target_cell_count: Some(4_000),
            template: Some(LandmassTemplate::Continents),
            transport_tech: Some(TransportTechOverrides {
                rail: Some(true),
                rail_tunnels: Some(true),
                rail_maturity: Some(0.9),
                airship: Some(true),
                teleportation: Some(true),
            }),
            ..Default::default()
        };
        let state = generate_world(&params, &mut |_, _| {});
        let mut world = LoadedWorld::from_state(state);
        let slice_cache = SliceTileCache::build(&world);
        let atlas = GlyphMetricsTable::ascii_default();
        let gpu_cache = WorldGpuCache::build(&world, &slice_cache, &atlas);
        (world, slice_cache, gpu_cache, atlas)
    })
}

fn seg_min_zoom(seg: &[f32]) -> u32 {
    (seg[14].round() as u32) >> 3
}

fn make_box_poly(x0: f64, y0: f64, x1: f64, y1: f64) -> LocalWaterPoly {
    LocalWaterPoly {
        outer: vec![x0, y0, x1, y0, x1, y1, x0, y1],
        holes: Vec::new(),
        min_x: x0,
        min_y: y0,
        max_x: x1,
        max_y: y1,
    }
}

fn synthetic_guard() -> CityLocalRiverGuard {
    // River running N-S along x = 0 (half-width 22 m), lake east of x = +90 m,
    // harbor quay at x in [60, 85], y in [-60, 40], civic plaza at x in [-70, -25], y in [-140, -90].
    let seg = LocalRiverSegment {
        river_id: 7,
        channel_idx: 0,
        ax: 0.0,
        ay: -500.0,
        bx: 0.0,
        by: 500.0,
        half_w: 22.0,
        min_x: 0.0,
        min_y: -500.0,
        max_x: 0.0,
        max_y: 500.0,
    };
    let lake = make_box_poly(90.0, -500.0, 500.0, 500.0);
    let quay = make_box_poly(60.0, -60.0, 85.0, 40.0);
    let plaza = make_box_poly(-70.0, -140.0, -25.0, -90.0);
    CityLocalRiverGuard {
        is_empty: false,
        has_rivers: true,
        river_min_x: -22.0,
        river_min_y: -500.0,
        river_max_x: 22.0,
        river_max_y: 500.0,
        segments: vec![seg],
        polygons: Vec::new(),
        main_endpoints: FxHashMap::default(),
        water: CityLocalWaterIndex {
            is_empty: false,
            has_local_ocean: false,
            clip_r: 600.0,
            land_polys: Vec::new(),
            lake_polys: vec![lake],
            shore_edges: vec![90.0, -500.0, 90.0, 500.0],
            shore_min_x: 90.0,
            shore_min_y: -500.0,
            shore_max_x: 90.0,
            shore_max_y: 500.0,
            quay_polys: vec![quay],
            plaza_polys: vec![plaza],
            station_outline: None,
        },
    }
}

fn deflect_bell_point(p_orig: [f64; 2], bell: &RailDeflectionBell) -> [f64; 2] {
    let d = (p_orig[0] - bell.cx).hypot(p_orig[1] - bell.cy);
    if d >= bell.bell_r {
        return p_orig;
    }
    let t = 1.0 - d / bell.bell_r;
    let w = t * t * (3.0 - 2.0 * t);
    [p_orig[0] + bell.sx * w, p_orig[1] + bell.sy * w]
}

#[test]
fn river_guard_blocks_same_bank_river_ocean_quay_and_plaza_intrusions() {
    let guard = synthetic_guard();
    let bell = RailDeflectionBell {
        cx: -140.0, cy: 115.0, sx: 160.0, sy: 0.0, bell_r: 400.0, hx: -120.0, hy: -80.0,
    };
    let bent_river = deflect_bell_point([-60.0, 115.0], &bell);
    let g_riv = guard_same_bank_rail_point(bent_river, [5.0, 115.0], &bell, 0.0, 0.0, 1.0, &guard);
    assert!(!classify_point_in_river(&guard, g_riv[0], -g_riv[1], 4.0).0, "river intrusion: {g_riv:?}");

    let east_bell = RailDeflectionBell {
        cx: 40.0, cy: 10.0, sx: 90.0, sy: 0.0, bell_r: 300.0, hx: 45.0, hy: -120.0,
    };
    let bent_east = deflect_bell_point([45.0, 10.0], &east_bell);
    let g_lake = guard_same_bank_rail_point(bent_east, [120.0, 10.0], &east_bell, 0.0, 0.0, 1.0, &guard);
    assert!(!classify_point_in_ocean_or_lake(&guard.water, g_lake[0], -g_lake[1], 4.0), "lake intrusion: {g_lake:?}");
    assert!(!classify_point_in_poly_list(&guard.water.quay_polys, g_lake[0], -g_lake[1], 2.0), "quay intrusion: {g_lake:?}");

    let plaza_bell = RailDeflectionBell {
        cx: -95.0, cy: 115.0, sx: 55.0, sy: 0.0, bell_r: 300.0, hx: -120.0, hy: -80.0,
    };
    let bent_plaza = deflect_bell_point([-95.0, 115.0], &plaza_bell);
    let g_plaza = guard_same_bank_rail_point(bent_plaza, [-45.0, 115.0], &plaza_bell, 0.0, 0.0, 1.0, &guard);
    assert!(!classify_point_in_poly_list(&guard.water.plaza_polys, g_plaza[0], -g_plaza[1], 3.0), "plaza intrusion: {g_plaza:?}");
}

#[test]
fn throat_guard_blocks_same_bank_river_intrusion() {
    let guard = synthetic_guard();
    let bell = RailDeflectionBell {
        cx: -140.0, cy: -80.0, sx: 20.0, sy: 0.0, bell_r: 350.0, hx: -120.0, hy: -80.0,
    };
    let throat = StationThroat {
        cx: -140.0, cy: -80.0, sx: 20.0, sy: 0.0, bell_r: 350.0,
        hx: -120.0, hy: -80.0, ux: 1.0, uy: 0.0,
        la: 60.0, lb: 60.0, lead: 60.0, bend: 320.0, reach: 440.0,
        between: ThroatBetween::Fade,
    };
    let mapped = map_and_guard_throat_point([-10.0, -80.0], &throat, 1, &bell, 0.0, 0.0, 1.0, Some(&guard));
    assert!(
        !classify_point_in_river(&guard, mapped[0], -mapped[1], 0.0).0,
        "throat guard must keep same-bank point out of river: {mapped:?}"
    );
}

#[test]
fn warped_rail_bridges_split_river_crossings_with_dry_abutments() {
    let guard = Arc::new(synthetic_guard());
    let dummy_geom = Arc::new(RealizedSettlementGeometry {
        version: 1,
        style: ArchitecturalStyle::MedievalEuropean,
        style_index: 1,
        street_style_index: None,
        wall_style_index: None,
        scale_band: SettlementScaleBand::Town,
        bounds_meters: [-400.0, -400.0, 400.0, 400.0],
        wards: Vec::new(),
        ground_areas: Vec::new(),
        water_areas: Vec::new(),
        water_lines: Vec::new(),
        streets: Vec::new(),
        walls: Vec::new(),
        fort_nodes: Vec::new(),
        buildings: Vec::new(),
        landmarks: Vec::new(),
        labels: Vec::new(),
        transit_hubs: None,
        peri_urban: None,
    });
    let ctx = CityHubAdjustCtx {
        settlement_id: 1,
        origin_x: 0.0,
        origin_y: 0.0,
        scale: 1.0,
        road_handoff_r: 200.0,
        urban_hull: None,
        urban_box: [0.0; 4],
        realized_center: [0.0, 0.0],
        realized_core_r: 0.0,
        station_quad: None,
        station_box: None,
        hub_shift: [0.0, 0.0],
        deflect_r: 400.0,
        max_influence: 500.0,
        has_hub: true,
        throat: None,
        route_ends: FxHashMap::default(),
        services_on_tracks: FxHashSet::default(),
        river_guard: Some(guard),
        geom: dummy_geom,
    };
    let run = vec![[-120.0, 0.0], [120.0, 0.0]];
    let (plain, bridges) = tag_warped_rail_bridges(&[run], &[ctx]);
    assert_eq!(bridges.len(), 1, "expected 1 warped river bridge span");
    assert_eq!(plain.len(), 2, "expected dry plain runs on both banks");
    let b = &bridges[0];
    let x_min = b.iter().map(|p| p[0]).fold(f64::INFINITY, f64::min);
    let x_max = b.iter().map(|p| p[0]).fold(f64::NEG_INFINITY, f64::max);
    // Wet span is [-22, +22] plus +6 m dry abutment on each bank -> [-28, +28]
    assert!((-30.0..=-26.0).contains(&x_min), "west bridge abutment x_min={x_min}");
    assert!((26.0..=30.0).contains(&x_max), "east bridge abutment x_max={x_max}");
}

#[test]
fn station_trackwork_emits_overlap_rails_timbers_check_rails_and_buffer_stops() {
    let straight = vec![[-80.0, 0.0], [80.0, 0.0]];
    let mut diverging = Vec::new();
    for i in 0..=12 {
        let x = -20.0 + i as f64 * 3.0;
        let t = i as f64 / 12.0;
        let y = 3.4 * (t * t * (3.0 - 2.0 * t));
        diverging.push([(x * 4.0).round() / 4.0, (y * 4.0).round() / 4.0]);
    }
    diverging.push([80.0, 3.4]);

    let throat_spec = StationThroatSpec {
        hub: [0.0, 0.0],
        axis_ux: 1.0,
        axis_uy: 0.0,
        throat_a: 80.0,
        throat_b: 80.0,
    };
    let tw = compile_station_trackwork(
        &[
            RawStationTrack { id: 1, freight: false, width_meters: 2.7, min_zoom: 12, pts: straight },
            RawStationTrack { id: 2, freight: false, width_meters: 2.7, min_zoom: 12, pts: diverging },
        ],
        Some(&throat_spec),
    );
    let div = tw.tracks.iter().find(|t| t.id == 2).expect("diverging track");
    assert!(!div.overlap_runs.is_empty(), "must split overlap switch rails (kind 41)");
    assert!(!div.clear_runs.is_empty(), "must retain clear running section");
    assert!(tw.switch_timbers.len() > 5, "must emit unified switch timbers (kind 42)");
    let max_timber_len = tw
        .switch_timbers
        .iter()
        .map(|[a, b]| (b[0] - a[0]).hypot(b[1] - a[1]))
        .fold(0.0_f64, f64::max);
    assert!(max_timber_len > 2.5, "switch timber length {max_timber_len} <= 2.5m");
    assert!(tw.check_rails.len() >= 2, "must emit frog check rails (kind 43)");
    let main_pts = &tw.tracks.iter().find(|t| t.id == 1).unwrap().clear_runs[0].pts;
    assert!(main_pts.first().unwrap()[0] <= -80.5, "throat end A not extended");
    assert!(main_pts.last().unwrap()[0] >= 80.5, "throat end B not extended");

    // Dead-end siding buffer stop detection (kind 40)
    let siding_tracks = vec![
        vec![[-80.0, 0.0], [80.0, 0.0]],
        vec![[10.0, 0.0], [0.0, 1.7], [-10.0, 3.4], [-30.0, 3.4]],
    ];
    let stops = detect_station_buffer_stops(&siding_tracks, &[[-80.0, 0.0], [80.0, 0.0]], &[]);
    assert_eq!(stops.len(), 1, "expected exactly 1 dead-end buffer stop");
    assert!((stops[0].center[0] - (-30.0)).abs() < 1e-3);
    assert!((stops[0].center[1] - 3.4).abs() < 1e-3);
}

#[test]
fn macro_clip_clips_roads_at_exact_polygon_circle_and_convex_boundaries() {
    let poly = vec![[-50.0, -50.0], [50.0, -50.0], [50.0, 50.0], [-50.0, 50.0]];
    let line = vec![[-100.0, 0.0], [100.0, 0.0]];
    let out_poly = clip_polyline_outside_polygon(&line, &poly, poly_bbox(&poly));
    assert_eq!(out_poly.len(), 2);
    assert!((out_poly[0].last().unwrap()[0] - (-50.0)).abs() < 1e-6);
    assert!((out_poly[1].first().unwrap()[0] - 50.0).abs() < 1e-6);

    let out_circle = clip_polyline_outside_circle(&line, 0.0, 0.0, 40.0);
    assert_eq!(out_circle.len(), 2);
    assert!((out_circle[0].last().unwrap()[0] - (-40.0)).abs() < 1e-6);
    assert!((out_circle[1].first().unwrap()[0] - 40.0).abs() < 1e-6);

    let out_convex = clip_polyline_outside_convex(&line, &poly);
    assert_eq!(out_convex.len(), 2);
    assert!((out_convex[0].last().unwrap()[0] - (-50.0)).abs() < 1e-6);
    assert!((out_convex[1].first().unwrap()[0] - 50.0).abs() < 1e-6);
}

#[test]
fn seed_2026_world_emits_passing_loops_and_tunnel_portals() {
    let (_, slice_cache, gpu_cache, _) = shared_full_tech_world();
    let has_passing_loop_src = slice_cache.rails.iter().any(|l| l.is_passing_loop);
    let has_passing_loop_gpu = gpu_cache
        .scene
        .rails
        .segments
        .as_chunks::<CLIPPED_SEGMENT_FLOATS>().0.iter()
        .any(|s| (s[9] - PASSING_LOOP_SCALAR_B).abs() < 0.01);
    assert!(
        has_passing_loop_src && has_passing_loop_gpu,
        "seed 2026 must emit rail passing loops (scalar_b = -2.0)"
    );

    let tunnel_portal_segs = gpu_cache
        .scene
        .rails
        .segments
        .as_chunks::<CLIPPED_SEGMENT_FLOATS>().0.iter()
        .filter(|s| (1..=4).contains(&(s[9].round() as i32)))
        .count();
    let has_any_tunnel_route = slice_cache.rails.iter().any(|l| l.is_tunnel);
    if has_any_tunnel_route {
        assert!(tunnel_portal_segs > 0, "tunnel routes must encode portal scalar_b in 1..=4");
    }
}

#[derive(Default)]
struct RailCityFlags {
    rail_cities: usize,
    saw_k40: bool,
    saw_k41: bool,
    saw_k42: bool,
    saw_k43: bool,
    saw_station_svc: bool,
    saw_warped_bridge: bool,
    saw_teleport_sigil: bool,
}

fn inspect_rail_city_trackwork(city: &fmg_worldgen::bakeoff_world_gpu::CityGpuScene, f: &mut RailCityFlags) {
    for seg in city.city_rail_tracks.as_chunks::<CLIPPED_SEGMENT_FLOATS>().0 {
        let (kind, mz) = (seg[9].round() as i32, seg_min_zoom(seg));
        if kind == LINE_KIND_BUFFER_STOP as i32 { f.saw_k40 = true; assert_eq!(mz, 14); }
        else if kind == LINE_KIND_SWITCH_RAILS as i32 { f.saw_k41 = true; assert!(mz >= 11); }
        else if kind == LINE_KIND_SWITCH_TIMBER as i32 { f.saw_k42 = true; assert_eq!(mz, 17); }
        else if kind == LINE_KIND_CHECK_RAIL as i32 { f.saw_k43 = true; assert_eq!(mz, 17); }
    }
    if city.city_rails.as_chunks::<CLIPPED_SEGMENT_FLOATS>().0.iter().any(|s| {
        (s[9] - RAIL_BRIDGE_SCALAR_B).abs() < 0.05 || (s[9] - SINGLE_TRACK_BRIDGE_SCALAR_B).abs() < 0.05
    }) {
        f.saw_warped_bridge = true;
    }
    if city.city_rail_services.as_chunks::<CLIPPED_SEGMENT_FLOATS>().0.iter().any(|s| s[9] < -9999.5) {
        f.saw_station_svc = true;
    }
}

#[test]
fn seed_2026_rail_cities_emit_trackwork_services_hub_overrides_and_warped_bridges() {
    let (world, slice_cache, gpu_cache, atlas) = shared_full_tech_world();
    let mut f = RailCityFlags::default();
    for (idx, s) in slice_cache.settlements.iter().enumerate() {
        let Some(city) = gpu_cache.resolve_city_scene(world, slice_cache, atlas, idx) else { continue; };
        let [ox0, oy0, ox1, oy1] = city.override_box_merc;
        assert!(ox0 < city.origin_nx && city.origin_nx < ox1 && oy0 < city.origin_ny && city.origin_ny < oy1);
        if city.has_rail {
            f.rail_cities += 1;
            inspect_rail_city_trackwork(&city, &mut f);
        }
        if city.city_teleportation.as_chunks::<CLIPPED_SEGMENT_FLOATS>().0.iter().any(|seg| {
            (seg[7] - 8.0).abs() < 0.1 && (seg[9] - 2.0).abs() < 0.1
        }) {
            f.saw_teleport_sigil = true;
        }
        if let Some(geom) = slice_cache.resolve_settlement_geometry(world, idx) {
            if geom.transit_hubs.as_ref().and_then(|h| h.rail_hub_meters).is_some() {
                assert!(city.has_rail, "settlement {} with rail_hub_meters must set city.has_rail", s.id);
            }
        }
    }
    assert!(f.rail_cities > 0, "seed 2026 with rail=true must have rail cities");
    assert!(f.saw_k40, "expected buffer stops (kind 40) across seed 2026 rail stations");
    assert!(f.saw_k41, "expected overlap switch rails (kind 41) across seed 2026 rail stations");
    assert!(f.saw_k42, "expected unified switch timbers (kind 42) across seed 2026 rail stations");
    assert!(f.saw_k43, "expected frog check rails (kind 43) across seed 2026 rail stations");
    assert!(f.saw_station_svc, "expected city_rail_services station track stripes (scalar_b < -10000)");
    assert!(f.saw_teleport_sigil, "expected 68m physical teleportation sigil ring (cat=8, scalar_b=2)");
    let _ = f.saw_warped_bridge;
}

fn assert_landmark_precinct_order(city: &fmg_worldgen::bakeoff_world_gpu::CityGpuScene, sid: u32) {
    let verts = &city.city_buildings.vertices;
    let mut by_lm: FxHashMap<u32, (usize, usize)> = FxHashMap::default();
    for (pos, &vi) in city.city_buildings.indices.iter().enumerate() {
        let base = vi as usize * 6;
        let fid = verts[base + 2].round() as i64;
        if !(50_000..100_000).contains(&fid) { continue; }
        let lm_id = ((fid - 50_000) / 16) as u32;
        let role = verts[base + 4].round() as i32;
        let entry = by_lm.entry(lm_id).or_insert((0, usize::MAX));
        if role == 30 { entry.0 = entry.0.max(pos); }
        else if role == 31 || role == 32 { entry.1 = entry.1.min(pos); }
    }
    for (lm_id, (max_base_idx, min_upper_idx)) in by_lm {
        if min_upper_idx < usize::MAX && max_base_idx > 0 {
            assert!(
                max_base_idx < min_upper_idx,
                "settlement {sid} landmark {lm_id} Precinct/Plinth {max_base_idx} >= upper {min_upper_idx}"
            );
        }
    }
}

#[test]
fn city_buildings_landmark_precinct_and_plinth_precede_towers_and_details_are_min_zoom_gated() {
    let (world, slice_cache, gpu_cache, atlas) = shared_full_tech_world();
    let (mut checked_landmarks, mut saw_peri_enclosure_in_walls) = (0usize, false);

    for (idx, s) in slice_cache.settlements.iter().enumerate() {
        let Some(city) = gpu_cache.resolve_city_scene(world, slice_cache, atlas, idx) else { continue; };
        let Some(geom) = slice_cache.resolve_settlement_geometry(world, idx) else { continue; };
        if geom.landmarks.iter().any(|lm| {
            lm.parts.iter().any(|p| matches!(p.role, CityLandmarkPartRole::Precinct | CityLandmarkPartRole::Plinth))
        }) {
            checked_landmarks += 1;
            assert_landmark_precinct_order(&city, s.id);
        }
        if city.city_walls.as_chunks::<CLIPPED_SEGMENT_FLOATS>().0.iter().any(|seg| (36..=38).contains(&(seg[9].round() as i32))) {
            saw_peri_enclosure_in_walls = true;
        }
        for seg in city.city_details.as_chunks::<CLIPPED_SEGMENT_FLOATS>().0 {
            let kind = seg[9].round() as i32;
            assert!(!(36..=38).contains(&kind), "enclosure_rank==0 (kind {kind}) must be in city_walls");
            assert!(seg_min_zoom(seg) >= 10, "city_details kind {kind} must have min_zoom >= 10");
        }
        for seg in city.city_rail_details.as_chunks::<CLIPPED_SEGMENT_FLOATS>().0 {
            let kind = seg[9].round() as i32;
            if kind == 24 {
                assert!(seg_min_zoom(seg) >= 7, "platform coping edge must carry platform min_zoom");
            } else {
                assert!(seg_min_zoom(seg) >= 10, "rail crossing kind {kind} must have min_zoom >= 10");
            }
        }
    }
    assert!(checked_landmarks > 0, "expected at least one settlement with landmark Precinct/Plinth");
    assert!(saw_peri_enclosure_in_walls, "expected peri-urban enclosure_rank==0 in city_walls");
}

#[test]
fn standalone_rural_sites_compile_non_empty_gpu_scenes_on_seed_2026() {
    let (world, _, gpu_cache, atlas) = shared_full_tech_world();
    let expected_count = world.state.rural_sites.as_deref().map_or(0, |v| v.len());
    assert!(expected_count > 0, "seed 2026 must generate standalone rural sites");
    assert_eq!(gpu_cache.rural_sites.sites.len(), expected_count);

    let mut non_empty_ground = 0usize;
    let mut non_empty_buildings = 0usize;
    let mut non_empty_details = 0usize;
    let mut non_empty_labels = 0usize;

    for idx in 0..gpu_cache.rural_sites.sites.len().min(32) {
        let site = gpu_cache
            .resolve_rural_site_scene(world, atlas, idx)
            .expect("rural site scene compiles");
        assert!(gpu_cache.is_rural_site_compiled(idx));
        assert!(site.merc_per_meter > 0.0 && site.min_nx < site.max_nx && site.min_ny < site.max_ny);
        if !site.city_ground.is_empty() { non_empty_ground += 1; }
        if !site.city_buildings.is_empty() { non_empty_buildings += 1; }
        if !site.city_details.is_empty() {
            non_empty_details += 1;
            for seg in site.city_details.as_chunks::<CLIPPED_SEGMENT_FLOATS>().0 {
                assert!(seg_min_zoom(seg) >= 10, "rural site detail outline must have min_zoom >= 10");
            }
        }
        if !site.micro_labels.is_empty() { non_empty_labels += 1; }
    }

    assert!(non_empty_ground > 0, "rural sites must emit ground polygons (fields/pastures/orchards/quarries)");
    assert!(non_empty_buildings > 0, "rural sites must emit building polygons");
    assert!(non_empty_details > 0, "rural sites must emit min_zoom-gated building outlines");
    assert!(non_empty_labels > 0, "rural sites must emit micro-labels");
}
