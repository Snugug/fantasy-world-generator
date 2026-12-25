//! Integration tests for Milestone 3: Rust Spatial Hit-Testing (`fmg_worldgen::spatial_hit`)
//! and `LoadedWorld::hit_test_jsb`, verifying full `HitTestResult` JSB schema parity, lazy
//! caching of settlement/rural-site geometry, and accurate feature hits across all layers.

use fmg_worldgen::core::{
    local_meters_to_lon_lat, Biome, LandmassTemplate, RouteMedium, TransportTechOverrides, WorldState,
    CITY_METER_SCALE,
};
use fmg_worldgen::jsb::{self, Value};
use fmg_worldgen::loaded_world::LoadedWorld;
use fmg_worldgen::pipeline::{generate_world, GenerateWorldParams};
use fmg_worldgen::spatial_hit::rail_colors::{palette_hex, RAIL_SERVICE_PALETTE};
use std::time::Instant;

fn build_test_world(seed: u32, template: LandmassTemplate) -> LoadedWorld {
    let params = GenerateWorldParams {
        world_seed: seed,
        target_cell_count: Some(6_000),
        template: Some(template),
        aspect_preset: None,
        format_id: None,
        orientation: None,
        landmass_orientation: None,
        rotation_quarter_turns: None,
        flip_horizontal: None,
        flip_vertical: None,
        map_width_km: None,
        climate_band: None,
        temperature_offset_c: None,
        bounds: None,
        polity_count: Some(6),
        settlement_count: None,
        world_tone: None,
        transport_tech: Some(TransportTechOverrides {
            rail: Some(true),
            airship: Some(false),
            teleportation: Some(false),
            rail_tunnels: Some(true),
            rail_maturity: None,
        }),
        sea_level_offset_meters: None,
        rainfall_multiplier: None,
    };
    LoadedWorld::from_state(generate_world(&params, &mut |_, _| {}))
}

fn decode_hit(world: &mut LoadedWorld, lon: f64, lat: f64, zoom: f64) -> Value {
    let bytes = world.hit_test_jsb(lon, lat, zoom).expect("hit_test_jsb succeeded");
    jsb::from_bytes(&bytes).expect("valid JSB payload")
}

fn expect_str<'a>(val: &'a Value, key: &str) -> &'a str {
    match val.get(key) {
        Some(Value::String(s)) => s.as_str(),
        other => panic!("expected string at `{key}`, got {other:?}"),
    }
}

fn expect_num(val: &Value, key: &str) -> f64 {
    match val.get(key) {
        Some(Value::Number(n)) => *n,
        other => panic!("expected number at `{key}`, got {other:?}"),
    }
}

fn expect_present_core_keys(hit: &Value) {
    let required = [
        "lon",
        "lat",
        "cellId",
        "elevationMeters",
        "tempMeanC",
        "precipMm",
        "biome",
        "polity",
        "province",
        "municipality",
        "culture",
        "cultures",
        "substrateCulture",
        "religion",
        "secondaryReligion",
        "religions",
        "languages",
        "settlement",
        "ward",
        "landmark",
        "building",
        "river",
        "waterfall",
        "route",
        "volcano",
        "ruralLandUse",
        "ruralSite",
        "periUrbanKind",
        "periUrbanLabel",
        "periUrbanForm",
        "periUrbanGood",
        "seismicHazard",
        "seismicHazardLevel",
        "tectonicPlateName",
    ];
    for key in required {
        assert!(hit.get(key).is_some(), "HitTestResult missing required JSB key `{key}`");
    }
}

fn ring_centroid_meters(ring: &[i16]) -> [f64; 2] {
    let n = ring.len() / 2;
    assert!(n >= 3);
    let (mut sx, mut sy) = (0.0, 0.0);
    for i in 0..n {
        sx += ring[i * 2] as f64 / CITY_METER_SCALE;
        sy += ring[i * 2 + 1] as f64 / CITY_METER_SCALE;
    }
    [sx / n as f64, sy / n as f64]
}

fn find_dry_claimed_cell(state: &WorldState) -> Option<usize> {
    (0..state.mesh.cell_count as usize).find(|&c| {
        state.cells.elevation_meters[c] >= 5.0
            && state.cells.waterbody_id[c] == -1
            && state.cells.polity_id[c] > 0
    })
}

#[test]
fn out_of_bounds_returns_ocean_schema() {
    let mut world = build_test_world(42, LandmassTemplate::Continents);
    let b = world.state.meta.bounds.clone();
    let hit = decode_hit(&mut world, b.min_lon - 5.0, b.min_lat - 5.0, 4.0);
    expect_present_core_keys(&hit);
    assert_eq!(expect_str(&hit, "biome"), "ocean");
    assert_eq!(expect_str(&hit, "waterbodyKind"), "ocean");
    assert!(hit.get("waterbodyId").is_none(), "out-of-bounds ocean omits waterbodyId");
    assert!(hit.get("riverMeta").is_none(), "ocean omits riverMeta");
    assert!(hit.get("railServices").is_none(), "ocean omits railServices");
    assert_eq!(hit.get("polity"), Some(&Value::Null));
    assert_eq!(hit.get("settlement"), Some(&Value::Null));
    assert_eq!(expect_str(&hit, "ruralLandUse"), "none");
    assert_eq!(expect_num(&hit, "seismicHazard"), 0.0);
    assert_eq!(expect_str(&hit, "seismicHazardLevel"), "minimal");
    assert!(expect_num(&hit, "elevationMeters") < 0.0);
}

#[test]
fn dry_land_and_demographics_hit_schema() {
    let mut world = build_test_world(2026, LandmassTemplate::Continents);
    let c = find_dry_claimed_cell(&world.state).expect("world has claimed dry land cell");
    let lon = world.state.mesh.cell_lon[c] as f64;
    let lat = world.state.mesh.cell_lat[c] as f64;

    let hit = decode_hit(&mut world, lon, lat, 6.0);
    expect_present_core_keys(&hit);
    assert_ne!(expect_str(&hit, "biome"), "ocean");
    assert!(hit.get("waterbodyKind").is_none());
    assert!(hit.get("waterbodyId").is_none());
    assert!(matches!(hit.get("polity"), Some(Value::Object(_))));
    assert!(matches!(hit.get("cultures"), Some(Value::Array(a)) if !a.is_empty()));
    assert!(matches!(hit.get("religions"), Some(Value::Array(a)) if !a.is_empty()));
    assert!(matches!(hit.get("languages"), Some(Value::Array(a)) if !a.is_empty()));
    assert!(expect_num(&hit, "elevationMeters") >= 0.0);
}

type LonLat = [f64; 2];

fn probe_settlement_targets(
    world: &mut LoadedWorld,
    s_idx: usize,
    s_lon: f64,
    s_lat: f64,
) -> (Option<(String, LonLat)>, Option<LonLat>, Option<LonLat>) {
    let radius_m = world.state.meta.planet_radius_meters;
    let geom = world
        .synthesize_settlement_geometry_cached(s_idx)
        .expect("synthesizes settlement geometry");
    let lm_pt = geom.landmarks.first().and_then(|lm| {
        lm.parts.first().map(|p| {
            let c = ring_centroid_meters(p.ring.as_slice());
            (lm.institution_id.clone(), local_meters_to_lon_lat(s_lon, s_lat, c[0], c[1], radius_m))
        })
    });
    let bldg_pt = geom
        .buildings
        .iter()
        .find(|b| b.holes.as_ref().and_then(|h| h.as_ref()).is_none_or(|h| h.is_empty()))
        .or_else(|| geom.buildings.first())
        .map(|b| {
            let c = ring_centroid_meters(b.ring.as_slice());
            local_meters_to_lon_lat(s_lon, s_lat, c[0], c[1], radius_m)
        });
    let ward_pt = geom
        .wards
        .first()
        .map(|w| local_meters_to_lon_lat(s_lon, s_lat, w.centroid[0], w.centroid[1], radius_m));
    (lm_pt, bldg_pt, ward_pt)
}

#[test]
fn settlement_zoom_in_hits_ward_landmark_building_and_is_cached() {
    let mut world = build_test_world(2026, LandmassTemplate::Continents);
    let (s_idx, s_id, s_lon, s_lat) = world
        .state
        .settlements
        .iter()
        .enumerate()
        .max_by(|a, b| a.1.population.total_cmp(&b.1.population))
        .map(|(i, s)| (i, s.id, s.lon, s.lat))
        .expect("world has settlements");

    let coarse = decode_hit(&mut world, s_lon, s_lat, 6.0);
    expect_present_core_keys(&coarse);
    assert_eq!(expect_num(coarse.get("settlement").unwrap(), "id") as u32, s_id);
    assert_eq!(coarse.get("ward"), Some(&Value::Null));
    assert_eq!(coarse.get("building"), Some(&Value::Null));

    let (lm_probe, bldg_probe, ward_probe) = probe_settlement_targets(&mut world, s_idx, s_lon, s_lat);
    if let Some((expected_inst, [lon, lat])) = lm_probe {
        let hit = decode_hit(&mut world, lon, lat, 15.0);
        if let Some(Value::Object(_)) = hit.get("landmark") {
            assert_eq!(expect_str(hit.get("landmark").unwrap(), "institutionId"), expected_inst);
        }
        assert_eq!(expect_num(hit.get("settlement").unwrap(), "id") as u32, s_id);
    }
    if let Some([lon, lat]) = bldg_probe {
        let hit = decode_hit(&mut world, lon, lat, 15.0);
        assert_eq!(expect_num(hit.get("settlement").unwrap(), "id") as u32, s_id);
        assert!(
            matches!(hit.get("building"), Some(Value::Object(_)))
                || matches!(hit.get("landmark"), Some(Value::Object(_))),
            "clicking a building centroid should hit a building or overlapping landmark"
        );
    }
    if let Some([lon, lat]) = ward_probe {
        let hit = decode_hit(&mut world, lon, lat, 15.0);
        assert_eq!(expect_num(hit.get("settlement").unwrap(), "id") as u32, s_id);
        assert!(matches!(hit.get("ward"), Some(Value::Object(_))), "ward centroid hits a ward");
    }

    let first = world.hit_test_jsb(s_lon, s_lat, 15.0).unwrap();
    let t0 = Instant::now();
    let second = world.hit_test_jsb(s_lon, s_lat, 15.0).unwrap();
    let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
    assert_eq!(first, second, "repeated hit_test_jsb must be byte-identical");
    assert!(elapsed_ms < 200.0, "cached hit_test_jsb took too long: {elapsed_ms:.2}ms");
}

#[test]
fn river_hit_populates_river_and_meta() {
    let mut world = build_test_world(2026, LandmassTemplate::Continents);
    let Some((lon, lat)) = world.state.rivers.iter().find(|r| r.coordinates.len() >= 6).map(|r| {
        let mid = (r.coordinates.len() / 4) * 2;
        (r.coordinates[mid] as f64, r.coordinates[mid + 1] as f64)
    }) else {
        return;
    };
    let hit = decode_hit(&mut world, lon, lat, 8.0);
    assert!(matches!(hit.get("river"), Some(Value::Object(_))), "river midpoint hits a river");
    let meta = hit.get("riverMeta").expect("riverMeta present on river hit");
    assert!(expect_num(meta, "lengthKm") > 0.0);
    assert!(expect_num(meta, "approxWidthM") >= 6.0);
    assert!(matches!(meta.get("settlementIds"), Some(Value::Array(_))));
}

#[test]
fn rail_route_and_rural_site_hits() {
    let mut world = build_test_world(2026, LandmassTemplate::Continents);
    let rail_probe = world.state.routes.iter().find_map(|r| {
        if r.medium != RouteMedium::Rail || r.coordinates.len() < 6 {
            return None;
        }
        let has_service = world
            .state
            .rail_services
            .as_deref()
            .unwrap_or(&[])
            .iter()
            .any(|sv| sv.route_ids.contains(&r.id));
        if !has_service {
            return None;
        }
        let mid = (r.coordinates.len() / 4) * 2;
        Some((r.coordinates[mid] as f64, r.coordinates[mid + 1] as f64))
    });
    if let Some((lon, lat)) = rail_probe {
        let hit = decode_hit(&mut world, lon, lat, 8.0);
        if let Some(Value::Object(rt)) = hit.get("route") {
            let is_rail = rt.iter().any(|(k, v)| k == "medium" && matches!(v, Value::String(s) if s == "rail"));
            if is_rail {
                assert!(matches!(hit.get("routeServiceKinds"), Some(Value::Array(_))));
                if let Some(Value::Array(svcs)) = hit.get("railServices") {
                    assert!(!svcs.is_empty());
                    let hex = expect_str(&svcs[0], "colorHex");
                    assert!(hex.starts_with('#') && hex.len() == 7, "valid hex color: {hex}");
                    assert!(expect_num(&svcs[0], "trainsPerDay") > 0.0);
                    assert!(expect_num(&svcs[0], "totalDistanceKm") > 0.0);
                }
            }
        }
    }
    let rural_probe = world
        .state
        .rural_sites
        .as_deref()
        .and_then(|sites| sites.first().map(|s| (0usize, s.id, s.lon, s.lat)));
    if let Some((rs_idx, rs_id, rs_lon, rs_lat)) = rural_probe {
        let _ = world
            .synthesize_rural_site_geometry_cached(rs_idx)
            .expect("synthesizes rural site geometry");
        let hit = decode_hit(&mut world, rs_lon, rs_lat, 14.0);
        if hit.get("settlement") == Some(&Value::Null) {
            let rs_obj = hit.get("ruralSite").expect("ruralSite key");
            assert!(matches!(rs_obj, Value::Object(_)), "rural site center hits ruralSite");
            assert_eq!(expect_num(rs_obj, "id") as u32, rs_id);
        }
    }
}

#[test]
fn volcano_waterfall_and_lake_hits() {
    let mut world = build_test_world(17, LandmassTemplate::Pangea);

    // Volcano & tectonic plate
    if let Some(v) = world.state.volcanoes.first() {
        let (v_id, lon, lat) = (v.id, v.lon, v.lat);
        let hit = decode_hit(&mut world, lon, lat, 9.0);
        let v_obj = hit.get("volcano").expect("volcano key");
        assert!(matches!(v_obj, Value::Object(_)), "volcano center hits volcano");
        assert_eq!(expect_num(v_obj, "id") as u32, v_id);
        assert!(matches!(hit.get("tectonicPlateName"), Some(Value::String(_))));
    }

    // Waterfall
    if let Some(wf) = world.state.waterfalls.as_deref().and_then(|w| w.first()) {
        let (wf_id, lon, lat) = (wf.id, wf.lon, wf.lat);
        let hit = decode_hit(&mut world, lon, lat, 11.0);
        let wf_obj = hit.get("waterfall").expect("waterfall key");
        assert!(matches!(wf_obj, Value::Object(_)), "waterfall center hits waterfall");
        assert_eq!(expect_num(wf_obj, "id") as u32, wf_id);
    }

    // Lake cell
    let lake_cell = (0..world.state.mesh.cell_count as usize).find(|&c| {
        world.state.cells.biome_id[c] == Biome::Lake as u8 && world.state.cells.waterbody_id[c] >= 0
    });
    if let Some(c) = lake_cell {
        let lon = world.state.mesh.cell_lon[c] as f64;
        let lat = world.state.mesh.cell_lat[c] as f64;
        let hit = decode_hit(&mut world, lon, lat, 6.0);
        if expect_str(&hit, "biome") == "lake" {
            assert!(matches!(
                expect_str(&hit, "waterbodyKind"),
                "freshwater-lake" | "saltwater-lake"
            ));
            assert!(hit.get("waterbodyId").is_some());
        }
    }
}

#[test]
fn rail_palette_hex_matches_ts_reference() {
    let expected = [
        "#d91c1c", "#f5850a", "#d9b800", "#219633", "#9ed91a",
        "#e3219e", "#944ad6", "#141414", "#fc99b8", "#00cccc",
    ];
    assert_eq!(RAIL_SERVICE_PALETTE.len(), expected.len());
    for (i, hex) in expected.iter().enumerate() {
        assert_eq!(palette_hex(i), *hex, "palette index {i} mismatch");
    }
}

#[test]
fn str_bbox_index_and_point_grid_exact_queries() {
    use fmg_worldgen::spatial_hit::bbox_index::{IndexedItem, StaticBBoxIndex};
    use fmg_worldgen::spatial_hit::point_grid::MercatorPointGrid;

    let mut items = Vec::new();
    for i in 0..200u32 {
        let x = (i % 20) as f64;
        let y = (i / 20) as f64;
        items.push(IndexedItem { min_x: x, min_y: y, max_x: x + 0.5, max_y: y + 0.5, value: i });
    }
    let tree = StaticBBoxIndex::build(items);
    let mut found = Vec::new();
    tree.search_each(2.2, 3.2, 4.1, 5.1, |&v| found.push(v));
    found.sort_unstable();
    let expected: Vec<u32> = (0..200u32)
        .filter(|&i| {
            let x = (i % 20) as f64;
            let y = (i / 20) as f64;
            4.1 >= x && 2.2 <= x + 0.5 && 5.1 >= y && 3.2 <= y + 0.5
        })
        .collect();
    assert_eq!(found, expected);

    let xs: Vec<f64> = (0..100).map(|i| (i % 10) as f64 * 0.1).collect();
    let ys: Vec<f64> = (0..100).map(|i| (i / 10) as f64 * 0.1).collect();
    let grid = MercatorPointGrid::build(xs.clone(), ys.clone());
    let mut near = Vec::new();
    grid.for_each_within(0.45, 0.45, 0.12, |id, _| near.push(id));
    near.sort_unstable();
    let expected_near: Vec<usize> = (0..100)
        .filter(|&i| (xs[i] - 0.45).hypot(ys[i] - 0.45) <= 0.12)
        .collect();
    assert_eq!(near, expected_near);
}
