//! Initialization of `CityBuildingsTryPlaceBuilding` (clearance grid, water masks, hub clustering)
//! split out of `try_place_building.rs`.

use super::build_footprint_geometry::{target_range_by_band, WardEntryWithBbox};
use super::generate_city_buildings_args::GenerateCityBuildingsArgs;
use super::try_place_building::{CityBuildingsTryPlaceBuilding, WaterAreaEntry};
use crate::core::{
    dequantize_city_meters, CityLandmarkFeature, CityStreetTier, InstitutionKind, SettlementScaleBand, Ward,
};
use crate::gen::city::geom_helpers::{ring_bbox, Pt, SegmentClearanceGrid};
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::street_networks::StreetNetworkResult;
use crate::gen::city::style_profiles::{BuildingArchetype, CityStyleProfile};
use crate::gen::city::walls_and_water::WallsAndWaterResult;
use crate::gen::city::wards_and_blocks::WardPartitionResult;
use rustc_hash::FxHashMap;

pub fn city_buildings_try_place_building<'a, 'c>(
    args: &mut GenerateCityBuildingsArgs<'a, 'c>,
) -> CityBuildingsTryPlaceBuilding<'a, 'c> {
    let ctx: &'a CitySiteContext<'c> = args.ctx;
    let profile = args.profile;
    let walls_water = args.walls_water;
    let ward_part = args.ward_part;
    let scale_band = ctx.scale_band;
    let [min_target, max_target, ideal_target] = target_range_by_band(scale_band);

    let clearance_grid = street_clearance_grid(ctx, args.streets, walls_water);
    let water_area_entries: Vec<WaterAreaEntry<'a>> = walls_water
        .water_area_rings
        .iter()
        .map(|w| WaterAreaEntry { ring: &w.ring, hole: w.hole.as_deref(), bbox: ring_bbox(&w.ring) })
        .collect();
    let check_ocean_lake = !ctx.all_dry;
    let ward_entries = ward_entries_with_bbox(ward_part);
    let ward_by_id = wards_by_id(&ctx.settlement.wards);
    let band_size_mult = band_size_mult(scale_band);
    let [max_clamped_w, max_clamped_d] = max_clamped_footprint(ctx, profile, band_size_mult);
    let [freight_hubs, grain_hubs, craft_hubs] = landmark_hubs(args.landmarks);
    CityBuildingsTryPlaceBuilding {
        ctx,
        clearance_grid,
        water_area_entries,
        check_ocean_lake,
        ward_by_id,
        freight_hubs,
        grain_hubs,
        craft_hubs,
        band_size_mult,
        base_radius_m: ctx.base_radius_m,
        bldg_id: 1,
        buildings: Vec::new(),
        contour_angle_rad: ctx.contour_angle_rad,
        cx: ctx.center[0],
        cy: ctx.center[1],
        frontage_gap: frontage_gap(scale_band),
        frontage_step_mult: 1.14 * if scale_band == SettlementScaleBand::Village { 1.35 } else { 1.02 },
        frontage_target: f64::min(max_target, (ideal_target * 0.56).floor()),
        ideal_target,
        is_radial_pattern: is_radial_archetype(profile.archetype),
        max_clamped_d,
        max_clamped_w,
        max_core_frontage_r: ctx.base_radius_m * 0.78,
        max_target,
        min_target,
        primary_axis_rad: ctx.primary_axis_rad,
        scale_band,
        setback: if profile.archetype == BuildingArchetype::CanopyDeck { 4.5 } else { 3.0 },
        street_segs: Vec::new(),
        ward_entries,
    }
}

/// Each ward's ring in metres with its bounding box, in ward order.
fn ward_entries_with_bbox(ward_part: &WardPartitionResult) -> Vec<WardEntryWithBbox> {
    ward_part
        .wards
        .iter()
        .zip(&ward_part.ward_rings)
        .map(|(w, ring)| WardEntryWithBbox { id: w.ward_id.clone(), ring: ring.clone(), bbox: ring_bbox(ring) })
        .collect()
}

/// The settlement's wards and their positions, by ward id.
fn wards_by_id(wards: &[Ward]) -> FxHashMap<&str, (&Ward, usize)> {
    let mut ward_by_id: FxHashMap<&str, (&Ward, usize)> = FxHashMap::default();
    for (wi, w) in wards.iter().enumerate() {
        ward_by_id.insert(w.id.as_str(), (w, wi));
    }
    ward_by_id
}

/// How much larger footprints are drawn in a settlement of this size.
fn band_size_mult(scale_band: SettlementScaleBand) -> f64 {
    match scale_band {
        SettlementScaleBand::Metropolis => 1.48,
        SettlementScaleBand::City => 1.50,
        SettlementScaleBand::Town => 1.40,
        SettlementScaleBand::Village => 1.18,
    }
}

/// The gap kept between buildings fronting a street, metres.
fn frontage_gap(scale_band: SettlementScaleBand) -> f64 {
    match scale_band {
        SettlementScaleBand::Village => 3.2,
        SettlementScaleBand::Town => 2.0,
        _ => 1.3,
    }
}

/// Whether buildings of this archetype scatter around the center rather than along a grid.
fn is_radial_archetype(archetype: BuildingArchetype) -> bool {
    matches!(
        archetype,
        BuildingArchetype::GerTent
            | BuildingArchetype::FloraPod
            | BuildingArchetype::ClockworkGear
            | BuildingArchetype::LotusCourt
            | BuildingArchetype::CanopyDeck
    )
}

/// The widest and deepest a footprint may be drawn, `[w, d]`, from the style's largest building
/// (or its substrate style's, if larger).
fn max_clamped_footprint(ctx: &CitySiteContext, profile: &CityStyleProfile, band_size_mult: f64) -> [f64; 2] {
    let max_profile_w = f64::max(profile.bldg_max_w, ctx.palimpsest.substrate_profile.map_or(0.0, |p| p.bldg_max_w));
    let max_profile_d = f64::max(profile.bldg_max_d, ctx.palimpsest.substrate_profile.map_or(0.0, |p| p.bldg_max_d));
    let max_clamped_w = f64::max(max_profile_w * band_size_mult * 1.35, 36.0);
    let max_clamped_d = f64::max(max_profile_d * band_size_mult * 1.35, 36.0);
    [max_clamped_w, max_clamped_d]
}

/// The ground buildings must keep off: streets, the railway through the town, and walls.
fn street_clearance_grid(ctx: &CitySiteContext, streets: &StreetNetworkResult, walls_water: &WallsAndWaterResult) -> SegmentClearanceGrid {
    let base_radius_m = ctx.base_radius_m;
    let mut clearance_grid = SegmentClearanceGrid::new(96.0);
    for line in &streets.raw_lines {
        if line.tier == CityStreetTier::Subterranean || line.tier == CityStreetTier::RailSpur {
            continue;
        }
        let clear_r = f64::max(4.5, line.width_m * 0.6);
        for i in 0..line.pts.len().saturating_sub(1) {
            let a = line.pts[i];
            let b = line.pts[i + 1];
            clearance_grid.insert_segment(a[0], a[1], b[0], b[1], clear_r);
        }
    }
    if !ctx.deflected_rail_corridors.is_empty() {
        let rail_clear_r = 24.0;
        let city_bound = base_radius_m * 1.1;
        for corr_pts in &ctx.deflected_rail_corridors {
            for i in 0..corr_pts.len().saturating_sub(1) {
                let a = corr_pts[i];
                let b = corr_pts[i + 1];
                if (a[0] < -city_bound && b[0] < -city_bound)
                    || (a[0] > city_bound && b[0] > city_bound)
                    || (a[1] < -city_bound && b[1] < -city_bound)
                    || (a[1] > city_bound && b[1] > city_bound)
                {
                    continue;
                }
                clearance_grid.insert_segment(a[0], a[1], b[0], b[1], rail_clear_r);
            }
        }
    }
    for w in &walls_water.walls {
        let n = w.coords.len() >> 1;
        let clear_r = f64::max(5.0, w.thickness_meters * 0.75);
        for i in 0..n.saturating_sub(1) {
            let ax = dequantize_city_meters(w.coords[i * 2] as f64);
            let ay = dequantize_city_meters(w.coords[i * 2 + 1] as f64);
            let bx = dequantize_city_meters(w.coords[(i + 1) * 2] as f64);
            let by = dequantize_city_meters(w.coords[(i + 1) * 2 + 1] as f64);
            clearance_grid.insert_segment(ax, ay, bx, by, clear_r);
        }
    }
    clearance_grid
}

/// The landmarks that draw support buildings around them: `[freight, grain, craft]` hubs.
fn landmark_hubs(landmarks: &[CityLandmarkFeature]) -> [Vec<Pt>; 3] {
    let mut freight_hubs: Vec<Pt> = Vec::new();
    let mut grain_hubs: Vec<Pt> = Vec::new();
    let mut craft_hubs: Vec<Pt> = Vec::new();
    for lm in landmarks {
        use InstitutionKind as I;
        if matches!(lm.kind, I::Harbor | I::NavalYard | I::RailStation | I::Market) {
            freight_hubs.push(lm.centroid);
        }
        if matches!(lm.kind, I::Mill | I::Granary) {
            grain_hubs.push(lm.centroid);
        }
        if matches!(
            lm.kind,
            I::Smithy
                | I::Kiln
                | I::Tannery
                | I::Brewery
                | I::Distillery
                | I::Carpenter
                | I::Tailor
                | I::Glassworks
                | I::Stonemason
                | I::PaperMill
                | I::Manufactory
        ) {
            craft_hubs.push(lm.centroid);
        }
    }
    [freight_hubs, grain_hubs, craft_hubs]
}
