//! Port of packages/generator/src/city/synthesize-city.ts.

use super::buildings::generate_city_buildings;
use super::geom_helpers::CircleOccupancyGrid;
use super::landmarks::place_city_landmarks;
use super::peri_urban::build_peri_urban_belt;
use super::site_context::{build_city_site_context, CityCaches};
use super::street_networks::generate_street_network;
use super::style_profiles::city_style_profiles;
use super::walls_and_water::generate_walls_and_water;
use super::wards_and_blocks::{
    append_arboreal_canopy_crowns, build_realized_urban_pad, enforce_outer_sprawl_outside_walls, partition_city_wards,
};
use crate::core::{
    compute_quantized_bounds_meters, create_prng, dequantize_city_meters, derive_seed, encode_meter_ring, ArchitecturalStyle,
    CityGroundArea, CityGroundKind, CityMicroLabel, CityMicroLabelKind, InstitutionScale, RealizedSettlementGeometry,
    Settlement, WorldState,
};

fn expand_bounds_from_buffer(buf: &[i16], pad_m: f64, bounds: &mut [f64; 4]) {
    let mut i = 0;
    while i + 1 < buf.len() {
        let x = dequantize_city_meters(buf[i] as f64);
        let y = dequantize_city_meters(buf[i + 1] as f64);
        if x - pad_m < bounds[0] {
            bounds[0] = x - pad_m;
        }
        if y - pad_m < bounds[1] {
            bounds[1] = y - pad_m;
        }
        if x + pad_m > bounds[2] {
            bounds[2] = x + pad_m;
        }
        if y + pad_m > bounds[3] {
            bounds[3] = y + pad_m;
        }
        i += 2;
    }
}

/// Lazily and deterministically synthesizes street-level geometry (`z10..z20`) for a settlement
/// in quantized local tangent-plane meters (`Int16` at `0.25 m` resolution). `caches` holds the
/// per-world state the TS keeps in module-level caches; use one per world.
pub fn synthesize_settlement_geometry(
    state: &WorldState,
    settlement: &Settlement,
    caches: &CityCaches,
) -> RealizedSettlementGeometry {
    synthesize_settlement_geometry_upto(state, settlement, caches, CityStage::All)
}

/// Debugging aid for the port (not in the TS): the last synthesis step to run. Later steps are
/// skipped (their outputs left empty), so the fields of the steps that ran can be compared with
/// the reference while later modules are unfinished (`fmg-cli city --upto <step>`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum CityStage {
    Ctx,
    Wards,
    Streets,
    Walls,
    Landmarks,
    Connect,
    Buildings,
    Canopy,
    Pad,
    All,
}

impl CityStage {
    pub fn parse(s: &str) -> Option<CityStage> {
        Some(match s {
            "ctx" => CityStage::Ctx,
            "wards" => CityStage::Wards,
            "streets" => CityStage::Streets,
            "walls" => CityStage::Walls,
            "landmarks" => CityStage::Landmarks,
            "connect" => CityStage::Connect,
            "buildings" => CityStage::Buildings,
            "canopy" => CityStage::Canopy,
            "pad" => CityStage::Pad,
            "all" | "peri" => CityStage::All,
            _ => return None,
        })
    }
}

/// `synthesize_settlement_geometry`, stopping after `upto`.
pub fn synthesize_settlement_geometry_upto(
    state: &WorldState,
    settlement: &Settlement,
    caches: &CityCaches,
    upto: CityStage,
) -> RealizedSettlementGeometry {
    use super::street_networks::StreetNetworkResult;
    use super::walls_and_water::WallsAndWaterResult;
    use super::wards_and_blocks::WardPartitionResult;
    let ctx = build_city_site_context(state, settlement, caches);
    let profile = city_style_profiles(ctx.style);

    let seed = settlement.city_seed as f64;
    let mut ward_rng = create_prng(derive_seed(seed, "micro-geometry:wards"));
    let mut street_rng = create_prng(derive_seed(seed, "micro-geometry:streets"));
    let mut wall_rng = create_prng(derive_seed(seed, "micro-geometry:walls"));
    let mut landmark_rng = create_prng(derive_seed(seed, "micro-geometry:landmarks"));
    let mut bldg_rng = create_prng(derive_seed(seed, "micro-geometry:buildings"));
    let mut peri_rng = create_prng(derive_seed(seed, "micro-geometry:peri-urban"));

    let mut ward_part = if upto >= CityStage::Wards {
        partition_city_wards(&ctx, profile, &mut ward_rng)
    } else {
        WardPartitionResult {
            wards: Vec::new(),
            ward_rings_by_id: Default::default(),
            ground_areas: Vec::new(),
            plaza_center: [0.0, 0.0],
            plaza_radius_m: 0.0,
            plaza_ring: Vec::new(),
        }
    };
    let mut streets = if upto >= CityStage::Streets {
        generate_street_network(&ctx, ctx.palimpsest.street_profile(), &mut street_rng)
    } else {
        StreetNetworkResult { streets: Vec::new(), raw_lines: Vec::new(), gate_points: Vec::new(), rail_anchor: None, net: None }
    };
    let walls_water = if upto >= CityStage::Walls {
        generate_walls_and_water(&ctx, ctx.palimpsest.wall_profile(), &streets, &mut wall_rng)
    } else {
        WallsAndWaterResult {
            walls: Vec::new(),
            fort_nodes: Vec::new(),
            water_areas: Vec::new(),
            water_lines: Vec::new(),
            wall_radii: Vec::new(),
            water_area_rings: Vec::new(),
        }
    };
    if upto >= CityStage::Walls {
        enforce_outer_sprawl_outside_walls(&ctx, &walls_water, &mut ward_part);
    }

    let mut occupancy = CircleOccupancyGrid::new(fmg_js::max(24.0, profile.block_size_m * 0.5));
    let landmarks = if upto >= CityStage::Landmarks {
        place_city_landmarks(&ctx, profile, &ward_part, &streets, &walls_water, &mut occupancy, &mut landmark_rng)
    } else {
        Vec::new()
    };
    // Ensure every transit hub & major/monumental institution connects directly onto the main paved
    // arterial road network before ordinary buildings are packed around the streets.
    if upto >= CityStage::Connect {
        streets.connect_key_landmarks(&ctx, &landmarks);
    }
    // Clip realized streets cleanly outside any `ArtificialLake` / `Reservoir` (`CityWaterKind::Pond`)
    // basins so zero city streets ever slash across a royal pleasure lake or urban pond!
    if !walls_water.water_areas.is_empty() {
        let pond_rings: Vec<Vec<[f64; 2]>> = walls_water
            .water_areas
            .iter()
            .filter(|wa| wa.kind == crate::core::CityWaterKind::Pond && wa.ring.len() >= 6)
            .map(|wa| {
                let n = wa.ring.len() >> 1;
                (0..n)
                    .map(|i| [
                        crate::core::dequantize_city_meters(wa.ring[i * 2] as f64),
                        crate::core::dequantize_city_meters(wa.ring[i * 2 + 1] as f64),
                    ])
                    .collect()
            })
            .collect();
        super::street_networks::sanitize_rail_spurs::clip_encoded_streets_outside_ponds(&mut streets.streets, &pond_rings);
    }
    let buildings = if upto >= CityStage::Buildings {
        generate_city_buildings(
            &ctx,
            profile,
            &ward_part,
            &streets,
            &walls_water,
            &mut occupancy,
            &mut bldg_rng,
            &landmarks,
        )
    } else {
        Vec::new()
    };

    if upto >= CityStage::Canopy {
        append_arboreal_canopy_crowns(&ctx, &mut ward_part.ground_areas, &buildings, &landmarks, &mut ward_rng);
    }

    if upto >= CityStage::Pad && (profile.emit_urban_pad || ctx.style == ArchitecturalStyle::NagaAmphibious || ctx.style == ArchitecturalStyle::Nomadic)
    {
        if let Some(pad_poly) = build_realized_urban_pad(&ctx, &streets, &walls_water, &landmarks, &buildings) {
            super::street_networks::highway_handoff::splice_regional_highway_handoffs(
                &ctx,
                profile,
                &pad_poly,
                &walls_water.water_areas,
                &mut streets,
            );
            ward_part.ground_areas.insert(
                0,
                CityGroundArea {
                    id: 1,
                    kind: CityGroundKind::UrbanPad,
                    ward_id: settlement.wards.first().map(|w| w.id.clone()).unwrap_or_else(|| "ward-0".to_string()),
                    ring: encode_meter_ring(&pad_poly),
                    holes: None,
                    tone: 0,
                    min_zoom: 7,
                    style_index: Some(ctx.style_index),
                    detail_label: None,
                    parcel_form: None,
                    produce_good: None,
                },
            );
        }
    }

    // Micro-labels: ward names at z14+ and localized institution names at z15..z16+
    let mut labels: Vec<CityMicroLabel> = Vec::with_capacity(ward_part.wards.len() + landmarks.len());
    let mut label_id = 1;
    for w in &ward_part.wards {
        labels.push(CityMicroLabel {
            id: label_id,
            text: w.name.clone(),
            x_meters: w.centroid[0],
            y_meters: w.centroid[1],
            kind: CityMicroLabelKind::Ward,
            min_zoom: 14,
            priority: 10 + w.enclosure_rank,
        });
        label_id += 1;
    }
    for lm in &landmarks {
        let is_major = lm.scale == InstitutionScale::Monumental || lm.scale == InstitutionScale::Major;
        labels.push(CityMicroLabel {
            id: label_id,
            text: lm.localized_label.clone(),
            x_meters: lm.centroid[0],
            y_meters: lm.centroid[1],
            kind: CityMicroLabelKind::Landmark,
            min_zoom: if is_major { 15 } else { 16 },
            priority: if is_major { 25 } else { 18 },
        });
        label_id += 1;
    }

    // Tight meter bounding box across all synthesized features
    let mut bounds: [f64; 4] = [f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY];
    for w in &ward_part.wards {
        expand_bounds_from_buffer(&w.ring, 0.0, &mut bounds);
    }
    for g in &ward_part.ground_areas {
        expand_bounds_from_buffer(&g.ring, 0.0, &mut bounds);
    }
    for wa in &walls_water.water_areas {
        expand_bounds_from_buffer(&wa.ring, 0.0, &mut bounds);
    }
    for wl in &walls_water.water_lines {
        expand_bounds_from_buffer(&wl.coords, wl.width_meters, &mut bounds);
    }
    for st in &streets.streets {
        expand_bounds_from_buffer(&st.coords, st.width_meters, &mut bounds);
    }
    for wall in &walls_water.walls {
        expand_bounds_from_buffer(&wall.coords, wall.thickness_meters, &mut bounds);
    }
    for fnode in &walls_water.fort_nodes {
        expand_bounds_from_buffer(&fnode.ring, 0.0, &mut bounds);
    }
    for b in &buildings {
        expand_bounds_from_buffer(&b.ring, 0.0, &mut bounds);
    }
    for lm in &landmarks {
        let lb = lm.bounds_meters;
        if lb[0] < bounds[0] {
            bounds[0] = lb[0];
        }
        if lb[1] < bounds[1] {
            bounds[1] = lb[1];
        }
        if lb[2] > bounds[2] {
            bounds[2] = lb[2];
        }
        if lb[3] > bounds[3] {
            bounds[3] = lb[3];
        }
    }

    if !bounds[0].is_finite() {
        bounds = compute_quantized_bounds_meters(&encode_meter_ring(&ward_part.plaza_ring));
    }

    let peri_urban = if upto >= CityStage::All {
        build_peri_urban_belt(&ctx, &streets, &walls_water, &landmarks, &buildings, &mut peri_rng)
    } else {
        None
    };

    RealizedSettlementGeometry {
        version: 1,
        style: ctx.style,
        style_index: ctx.style_index,
        street_style_index: Some(ctx.palimpsest.street_style_index()),
        wall_style_index: Some(ctx.palimpsest.wall_style_index()),
        scale_band: ctx.scale_band,
        bounds_meters: bounds,
        wards: ward_part.wards,
        ground_areas: ward_part.ground_areas,
        water_areas: walls_water.water_areas,
        water_lines: walls_water.water_lines,
        streets: streets.streets,
        walls: walls_water.walls,
        fort_nodes: walls_water.fort_nodes,
        buildings,
        landmarks,
        labels,
        transit_hubs: Some(ctx.transit_hubs.clone()),
        peri_urban,
    }
}
