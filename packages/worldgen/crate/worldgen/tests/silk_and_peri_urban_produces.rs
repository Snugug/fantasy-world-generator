//! Integration and unit-level invariant tests for:
//! 1. `TradeGood::Silk` as a distinct high-value luxury trade good (separate from `Textiles`).
//! 2. Truthful peri-urban `Produces` outputs across all parcel types (`resolve_parcel_produce`,
//!    `resolve_parcel_output_for_label`, and `LoadedWorld::hit_test_jsb`).

use fmg_worldgen::core::{
    local_meters_to_lon_lat, AgrarianRegime, ArchitecturalStyle as S, Biome as B, CityGroundKind as GK,
    EconomicSector, GoodTonnes, LandmassTemplate, RuralSite, RuralSiteCategory, RuralSiteContext, RuralSiteKind,
    TradeGood as G, TradeGoodCategory, ValueToWeight, WealthShares, WorldState, CITY_METER_SCALE, TRADE_GOODS,
    TRADE_GOOD_COUNT, TRADE_GOOD_SPECS,
};
use fmg_worldgen::gen::city::cadastral_fields::{
    resolve_parcel_output_for_label, resolve_parcel_produce, ParcelClimate, ParcelProduceContext, ParcelProduceInfo,
};
use fmg_worldgen::gen::economy_trade::{compute_hinterland_scores, compute_production_and_demand, HinterlandScores};
use fmg_worldgen::gen::rural_economy::describe_rural_site::DescribeRuralSiteArgs;
use fmg_worldgen::gen::rural_economy::orchard_estate::describe_rural_site_orchard_estate;
use fmg_worldgen::jsb::{self, Value};
use fmg_worldgen::loaded_world::LoadedWorld;
use fmg_worldgen::pipeline::{generate_world, GenerateWorldParams};
use rustc_hash::FxHashMap;

fn mini_world(seed: u32, cells: u32, polities: u32) -> WorldState {
    generate_world(
        &GenerateWorldParams {
            world_seed: seed,
            target_cell_count: Some(cells),
            template: Some(LandmassTemplate::Continents),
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
            polity_count: Some(polities),
            settlement_count: None,
            world_tone: None,
            transport_tech: None,
            sea_level_offset_meters: None,
            rainfall_multiplier: None,
        },
        &mut |_, _| {},
    )
}

fn mulberry_estate_site(state: &WorldState, settlement_idx: usize) -> RuralSite {
    let s = &state.settlements[settlement_idx];
    RuralSite {
        id: 999,
        name: "Silkbough Estate".to_owned(),
        kind: RuralSiteKind::OrchardEstate,
        category: RuralSiteCategory::Orchard,
        specialty: "Raw Silk".to_owned(),
        technique: "Terraced mulberry silk-grove".to_owned(),
        regime: AgrarianRegime::HillsideTerrace,
        cell_id: s.cell_id,
        lon: s.lon,
        lat: s.lat,
        polity_id: s.polity_id,
        culture_id: s.culture_id,
        style: S::EastAsian,
        nearest_settlement_id: s.id,
        orientation_rad: 0.0,
        radius_meters: 240.0,
        site_seed: 42,
        goods: vec![G::RawSilk],
        site_context: RuralSiteContext {
            on_river: false,
            on_coast: false,
            near_road: true,
            slope_grade: 0.05,
            elevation_meters: 180.0,
        },
        pinned: false,
    }
}

fn configure_silk_contrast_world(state: &mut WorldState) -> (u32, u32) {
    assert!(state.settlements.len() >= 2, "test world needs at least 2 settlements");
    if state.settlements[0].culture_id == state.settlements[1].culture_id {
        let mut clone_c = state.cultures[0].clone();
        clone_c.id = state.cultures.iter().map(|c| c.id).max().unwrap_or(0) + 1;
        clone_c.architectural_style = S::MedievalEuropean;
        state.settlements[1].culture_id = clone_c.id;
        state.cultures.push(clone_c);
    }
    let (cid0, cid1) = (state.settlements[0].culture_id, state.settlements[1].culture_id);
    for c in &mut state.cultures {
        if c.id == cid0 {
            c.architectural_style = S::EastAsian;
        } else if c.id == cid1 {
            c.architectural_style = S::MedievalEuropean;
        }
    }
    for idx in 0..state.mesh.cell_count as usize {
        if state.cells.waterbody_id[idx] == -1 {
            state.cells.biome_id[idx] = B::TemperateDeciduousForest as u8;
            state.cells.temp_mean_c[idx] = 17.5;
            state.cells.precip_mm[idx] = 950.0;
        }
    }
    let cell1 = state.settlements[1].cell_id as usize;
    state.cells.biome_id[cell1] = B::BorealForest as u8;
    state.cells.temp_mean_c[cell1] = 2.0;
    state.rural_sites = Some(vec![mulberry_estate_site(state, 0)]);
    (state.settlements[0].id, state.settlements[1].id)
}

#[test]
fn silk_is_distinct_high_value_luxury_trade_good() {
    assert_eq!(TRADE_GOODS.len(), TRADE_GOOD_COUNT);
    assert_eq!(TRADE_GOOD_SPECS.len(), TRADE_GOOD_COUNT);
    assert_ne!(G::RawSilk, G::Textiles);
    assert_ne!(G::SilkTextiles, G::Textiles);
    assert_eq!(G::RawSilk.as_str(), "raw-silk");
    assert_eq!(G::SilkTextiles.as_str(), "silk-textiles");
    assert_eq!(G::Textiles.as_str(), "textiles");

    let raw_silk = TRADE_GOOD_SPECS[G::RawSilk as usize];
    assert_eq!(raw_silk.id, G::RawSilk);
    assert_eq!(raw_silk.category, TradeGoodCategory::Raw);
    assert_eq!(raw_silk.primary_sector, EconomicSector::Textiles);
    assert_eq!(raw_silk.value_to_weight, ValueToWeight::High);
    assert!(raw_silk.inputs.is_empty());

    let silk_textiles = TRADE_GOOD_SPECS[G::SilkTextiles as usize];
    assert_eq!(silk_textiles.id, G::SilkTextiles);
    assert_eq!(silk_textiles.category, TradeGoodCategory::Manufactured);
    assert_eq!(silk_textiles.primary_sector, EconomicSector::Textiles);
    assert_eq!(silk_textiles.value_to_weight, ValueToWeight::High);
    assert_eq!(silk_textiles.inputs, &[G::RawSilk]);

    let mut tonnes = GoodTonnes::new();
    tonnes.set(G::RawSilk, 3.25);
    tonnes.set(G::SilkTextiles, 1.75);
    tonnes.set(G::Textiles, 14.5);
    assert_eq!(tonnes.get(G::RawSilk), Some(3.25));
    assert_eq!(tonnes.get(G::SilkTextiles), Some(1.75));
    assert_eq!(tonnes.get(G::Textiles), Some(14.5));

    let bytes = jsb::to_bytes(&tonnes).expect("serialize GoodTonnes");
    let decoded: Value = jsb::from_bytes(&bytes).expect("decode GoodTonnes as Value");
    assert_eq!(decoded.get("raw-silk"), Some(&Value::Number(3.25)));
    assert_eq!(decoded.get("silk-textiles"), Some(&Value::Number(1.75)));
    assert_eq!(decoded.get("textiles"), Some(&Value::Number(14.5)));
    let back: GoodTonnes = jsb::from_bytes(&bytes).expect("deserialize GoodTonnes");
    assert_eq!(back, tonnes);
}

#[test]
fn mulberry_orchard_estates_emit_silk_not_textiles() {
    for style in [S::EastAsian, S::SouthAsian, S::XianxiaCelestial] {
        for (elev, roll) in [(420.0, 0.80), (85.0, 0.20)] {
            let desc = describe_rural_site_orchard_estate(&DescribeRuralSiteArgs {
                kind: RuralSiteKind::OrchardEstate,
                regime: AgrarianRegime::HillsideTerrace,
                biome: B::TemperateDeciduousForest,
                style,
                elev,
                temp_c: 17.0,
                seismic: 0.0,
                on_coast: false,
                has_tectonics: false,
                roll,
            });
            assert_eq!(desc.specialty, "Raw Silk");
            assert_eq!(desc.goods, vec![G::RawSilk]);
            assert!(!desc.goods.contains(&G::Textiles));
        }
    }
}

#[test]
fn silk_production_and_luxury_demand_scale_with_culture_climate_sites_and_wealth() {
    let mut state = mini_world(2026, 2_400, 4);
    let (silk_sid, non_silk_sid) = configure_silk_contrast_world(&mut state);
    let hs: FxHashMap<u32, HinterlandScores> = compute_hinterland_scores(&state);
    assert!(hs[&silk_sid].scores[G::RawSilk as usize] > 0.3, "EastAsian mulberry settlement must produce RawSilk");
    assert_eq!(hs[&non_silk_sid].scores[G::RawSilk as usize], 0.0, "Non-silk European settlement produces 0 RawSilk");

    state.settlements[0].administrative_tier = fmg_worldgen::core::AdministrativeTier::Capital;
    state.settlements[0].economy.wealth_shares =
        WealthShares { destitute: 0.02, poor: 0.08, modest: 0.45, affluent: 0.30, elite: 0.15 };
    state.settlements[1].economy.wealth_shares =
        WealthShares { destitute: 0.30, poor: 0.48, modest: 0.17, affluent: 0.04, elite: 0.01 };
    let pop: FxHashMap<u32, f64> = state.settlements.iter().map(|s| (s.id, 10_000.0)).collect();
    let pros: FxHashMap<u32, f64> = state.settlements.iter().map(|s| (s.id, 0.5)).collect();
    let goods = compute_production_and_demand(&state, &pop, &pros, &FxHashMap::default(), &hs);

    assert!(goods[&silk_sid].production.get_or0(G::RawSilk) > 0.0);
    assert!(
        goods[&silk_sid].production.get_or0(G::SilkTextiles) > 0.0,
        "silk-producing capital must manufacture SilkTextiles from RawSilk"
    );
    assert_eq!(goods[&non_silk_sid].production.get_or0(G::RawSilk), 0.0);
    assert_eq!(goods[&non_silk_sid].production.get_or0(G::SilkTextiles), 0.0);
    let elite_demand = goods[&silk_sid].demand.get_or0(G::SilkTextiles);
    let poor_demand = goods[&non_silk_sid].demand.get_or0(G::SilkTextiles);
    assert!(
        elite_demand > poor_demand * 5.0,
        "affluent/elite SilkTextiles demand ({elite_demand}) should vastly exceed poor demand ({poor_demand})"
    );
}

#[test]
fn peri_urban_silk_textiles_and_fallow_outputs_are_accurate() {
    let mulberry = resolve_parcel_produce(
        GK::Orchard, AgrarianRegime::RicePaddy, S::EastAsian, B::TemperateDeciduousForest,
        ParcelClimate { temp_c: 17.0, precip_mm: 1000.0 }, 0.50, None,
    );
    assert_eq!((mulberry.label, mulberry.trade_good, mulberry.produces), ("Mulberry Grove", Some(G::RawSilk), Some("Raw Silk")));

    let flax = resolve_parcel_produce(
        GK::Field, AgrarianRegime::OpenFieldStrips, S::MedievalEuropean, B::TemperateDeciduousForest,
        ParcelClimate { temp_c: 12.0, precip_mm: 750.0 }, 0.85, None,
    );
    assert_eq!((flax.label, flax.trade_good, flax.produces), ("Flax", Some(G::Textiles), Some("Linen Fiber")));

    let cotton = resolve_parcel_produce(
        GK::Field, AgrarianRegime::IrrigatedBasin, S::IslamicPersianate, B::Desert,
        ParcelClimate { temp_c: 24.0, precip_mm: 180.0 }, 0.95, None,
    );
    assert_eq!((cotton.label, cotton.trade_good, cotton.produces), ("Cotton", Some(G::Textiles), Some("Cotton Fiber")));

    let fallow_field = resolve_parcel_produce(
        GK::Field, AgrarianRegime::OpenFieldStrips, S::MedievalEuropean, B::TemperateDeciduousForest,
        ParcelClimate { temp_c: 12.0, precip_mm: 750.0 }, 0.96, None,
    );
    assert_eq!((fallow_field.label, fallow_field.trade_good, fallow_field.produces), ("Fallow", None, None));

    let fallow_terrace = resolve_parcel_produce(
        GK::Terrace, AgrarianRegime::HillsideTerrace, S::MedievalEuropean, B::TemperateDeciduousForest,
        ParcelClimate { temp_c: 10.0, precip_mm: 750.0 }, 0.96, None,
    );
    assert_eq!((fallow_terrace.label, fallow_terrace.trade_good, fallow_terrace.produces), ("Fallow", None, None));
}

#[test]
fn peri_urban_label_table_never_mislabels_orchards_gardens_meadows_or_yards() {
    let cases = [
        ("Apple Orchard", Some(G::Cider), (Some(G::Fruit), Some("Apples"))),
        ("Pear Orchard", Some(G::Cider), (Some(G::Fruit), Some("Pears"))),
        ("Wine Vineyard", Some(G::Wine), (Some(G::Fruit), Some("Wine Grapes"))),
        ("Olive Grove", Some(G::OliveOil), (Some(G::Fruit), Some("Olives"))),
        ("Hop Yard", Some(G::Spirits), (None, Some("Hops"))),
        ("Hay Meadow", Some(G::Livestock), (None, Some("Hay, Fodder"))),
        ("Cabbage Plots", Some(G::Grain), (None, Some("Cabbage"))),
        ("Cabbage Beds", Some(G::Grain), (None, Some("Cabbage"))),
        ("Potatoes", Some(G::Grain), (None, Some("Root Crops"))),
        ("Field Peas", Some(G::Grain), (None, Some("Legumes"))),
        ("Tea Plantation", Some(G::Spices), (Some(G::Spices), Some("Tea Leaves"))),
        ("Sesame", Some(G::Spices), (None, Some("Sesame Oil"))),
        ("Brickworks", Some(G::Pottery), (None, Some("Fired Brick"))),
        ("Freight Yard", Some(G::Stone), (None, None)),
    ];
    for (label, stale_good, expected) in cases {
        assert_eq!(resolve_parcel_output_for_label(label, stale_good), expected, "mismatch for `{label}`");
    }
}

fn assert_parcel_invariants(kind: GK, info: ParcelProduceInfo) {
    if info.label == "Fallow" {
        assert_eq!((info.trade_good, info.produces), (None, None), "Fallow must emit no output");
        return;
    }
    assert!(info.produces.is_some(), "non-fallow parcel `{}` must have a produces label", info.label);
    if info.label == "Mulberry Grove" {
        assert_eq!((info.trade_good, info.produces), (Some(G::RawSilk), Some("Raw Silk")));
    }
    if matches!(kind, GK::Orchard | GK::Terrace) {
        assert!(
            !matches!(info.trade_good, Some(G::Wine | G::Cider | G::OliveOil | G::Spirits)),
            "raw agricultural parcel `{}` must not claim manufactured `{:?}`",
            info.label,
            info.trade_good
        );
    }
    if info.label == "Hay Meadow" {
        assert_ne!(info.trade_good, Some(G::Livestock));
    }
    let non_grain = [
        "Cabbage Beds", "Cabbage Plots", "Vegetable Plots", "Root Crops", "Potatoes", "Field Peas", "Lentils", "Taro",
        "Yams", "Sweet Potato", "Cassava",
    ];
    if non_grain.contains(&info.label) {
        assert_ne!(info.trade_good, Some(G::Grain), "`{}` is not Grain", info.label);
    }
}

#[test]
fn exhaustive_sweep_over_all_parcel_produce_combinations_upholds_invariants() {
    let kinds = [GK::Orchard, GK::Pasture, GK::Garden, GK::Paddy, GK::Terrace, GK::Field, GK::QuarryPit, GK::SaltPan, GK::IndustrialYard];
    let regimes = AgrarianRegime::ALL;
    let styles = [
        S::MedievalEuropean, S::GrecoRoman, S::IslamicPersianate, S::EastAsian, S::SouthAsian, S::SoutheastAsian,
        S::XianxiaCelestial, S::Andean, S::Maya, S::CentralMexican, S::WestAfrican, S::Polynesian, S::Nomadic, S::NorseScandinavian,
    ];
    let biomes = [
        B::Desert, B::TropicalRainforest, B::TropicalSeasonalForest, B::MediterraneanScrub, B::TemperateDeciduousForest,
        B::TemperateGrassland, B::BorealForest, B::Savanna, B::Alpine, B::Tundra,
    ];
    let ctxs = [
        None,
        Some(ParcelProduceContext { is_inner: Some(true), near_river: Some(true), is_draft_paddock: Some(false) }),
        Some(ParcelProduceContext { is_inner: Some(true), near_river: Some(false), is_draft_paddock: Some(true) }),
    ];
    for kind in kinds {
        for &regime in regimes {
            for style in styles {
                for biome in biomes {
                    let temp = match biome {
                        B::Tundra | B::Alpine => 1.0,
                        B::BorealForest => 4.5,
                        B::MediterraneanScrub => 17.0,
                        B::Desert | B::TropicalRainforest | B::TropicalSeasonalForest | B::Savanna => 25.0,
                        _ => 13.0,
                    };
                    let precip = if biome == B::Desert { 140.0 } else { 850.0 };
                    for ctx in &ctxs {
                        for roll in [0.05, 0.25, 0.45, 0.58, 0.72, 0.85, 0.96] {
                            let info = resolve_parcel_produce(
                                kind, regime, style, biome, ParcelClimate { temp_c: temp, precip_mm: precip }, roll,
                                ctx.as_ref(),
                            );
                            assert_parcel_invariants(kind, info);
                        }
                    }
                }
            }
        }
    }
}

fn collect_peri_urban_probes(world: &LoadedWorld, s_idx: usize) -> Vec<[f64; 2]> {
    let radius_m = world.state.meta.planet_radius_meters;
    let (s_lon, s_lat) = (world.state.settlements[s_idx].lon, world.state.settlements[s_idx].lat);
    let Some(geom) = world.synthesize_settlement_geometry_cached(s_idx) else { return Vec::new() };
    let Some(pu) = geom.peri_urban.as_ref() else { return Vec::new() };
    pu.ground_areas
        .iter()
        .filter(|g| g.kind != GK::CanopyZone && g.ring.len() >= 6)
        .take(12)
        .map(|g| {
            let n = g.ring.len() / 2;
            let (mut sx, mut sy) = (0.0, 0.0);
            for i in 0..n {
                sx += g.ring[i * 2] as f64 / CITY_METER_SCALE;
                sy += g.ring[i * 2 + 1] as f64 / CITY_METER_SCALE;
            }
            local_meters_to_lon_lat(s_lon, s_lat, sx / n as f64, sy / n as f64, radius_m)
        })
        .collect()
}

#[test]
fn spatial_hit_exposes_truthful_peri_urban_produces_and_omits_fallow() {
    let world = LoadedWorld::from_state(mini_world(2026, 3_000, 5));
    let mut checked = 0usize;
    for s_idx in 0..world.state.settlements.len().min(6) {
        for [lon, lat] in collect_peri_urban_probes(&world, s_idx) {
            let bytes = world.hit_test_jsb(lon, lat, 15.0).expect("hit_test_jsb succeeded");
            let hit: Value = jsb::from_bytes(&bytes).expect("valid JSB");
            let Some(Value::String(label)) = hit.get("periUrbanLabel") else { continue };
            checked += 1;
            if label == "Fallow" || label == "Freight Yard" {
                assert_eq!(hit.get("periUrbanGood"), Some(&Value::Null), "`{label}` must have null periUrbanGood");
                assert!(hit.get("periUrbanProduces").is_none(), "`{label}` must omit periUrbanProduces");
            } else if label == "Mulberry Grove" {
                assert_eq!(hit.get("periUrbanGood"), Some(&Value::String("raw-silk".to_owned())));
                assert_eq!(hit.get("periUrbanProduces"), Some(&Value::String("Raw Silk".to_owned())));
            } else {
                assert!(
                    matches!(hit.get("periUrbanProduces"), Some(Value::String(s)) if !s.is_empty()),
                    "non-fallow parcel `{label}` should populate periUrbanProduces, got {:?}",
                    hit.get("periUrbanProduces")
                );
            }
        }
    }
    assert!(checked > 0, "expected to hit-test at least one peri-urban parcel");
}
