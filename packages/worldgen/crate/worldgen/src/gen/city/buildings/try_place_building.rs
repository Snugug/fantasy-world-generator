//! Port of packages/generator/src/city/buildings/try-place-building.ts.

use super::build_footprint_geometry::{
    build_footprint_geometry, find_ward_id_at, resolve_ward_building_kind, target_range_by_band, WardEntryWithBbox,
};
use super::generate_city_buildings_args::GenerateCityBuildingsArgs;
use crate::core::{
    dequantize_city_meters, encode_meter_ring, CityBuildingFootprint, CityBuildingKind, CityStreetTier, InstitutionKind, Prng,
    SettlementScaleBand, Ward, WardLandUse,
};
use crate::gen::city::geom_helpers::{point_in_poly, ring_bbox, CircleOccupancyGrid, Pt, SegmentClearanceGrid};
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::station_layout::on_station_footprint;
use crate::gen::city::style_profiles::{BuildingArchetype, CityStyleProfile};
use fmg_js::math;
use rustc_hash::FxHashMap;

/// `{ profile, styleIndex }` as `resolvePlotStyle` returns it.
#[derive(Clone, Copy)]
pub struct PlotStyle {
    pub profile: &'static CityStyleProfile,
    pub style_index: u32,
}

pub struct WaterAreaEntry<'a> {
    pub ring: &'a [Pt],
    pub hole: Option<&'a [Pt]>,
    pub bbox: [f64; 4],
}

/// `streetSegs[]`.
pub struct StreetSeg {
    pub ax: f64,
    pub ay: f64,
    pub ux: f64,
    pub uy: f64,
    pub seg_len: f64,
    pub seg_ang: f64,
    pub half_line_w: f64,
    pub mid_dist: f64,
}

/// What `cityBuildingsTryPlaceBuilding` returns, plus the state its closures capture (the `now`
/// boxes are plain fields).
pub struct CityBuildingsTryPlaceBuilding<'a, 'c> {
    pub ctx: &'a CitySiteContext<'c>,
    clearance_grid: SegmentClearanceGrid,
    water_area_entries: Vec<WaterAreaEntry<'a>>,
    check_ocean_lake: bool,
    ward_by_id: FxHashMap<&'c str, (&'c Ward, usize)>,
    freight_hubs: Vec<Pt>,
    grain_hubs: Vec<Pt>,
    craft_hubs: Vec<Pt>,
    pub band_size_mult: f64,
    pub base_radius_m: f64,
    pub bldg_id: u32,
    pub buildings: Vec<CityBuildingFootprint>,
    pub contour_angle_rad: f64,
    pub cx: f64,
    pub cy: f64,
    pub frontage_gap: f64,
    pub frontage_step_mult: f64,
    pub frontage_target: f64,
    pub ideal_target: f64,
    pub is_radial_pattern: bool,
    pub max_clamped_d: f64,
    pub max_clamped_w: f64,
    pub max_core_frontage_r: f64,
    pub max_target: f64,
    pub min_target: f64,
    pub primary_axis_rad: f64,
    pub scale_band: SettlementScaleBand,
    pub setback: f64,
    pub street_segs: Vec<StreetSeg>,
    pub ward_entries: Vec<WardEntryWithBbox>,
}

fn near_any_pt(x: f64, y: f64, pts: &[Pt], radius_m: f64) -> bool {
    let r2 = radius_m * radius_m;
    for p in pts {
        let dx = x - p[0];
        let dy = y - p[1];
        if dx * dx + dy * dy <= r2 {
            return true;
        }
    }
    false
}

impl CityBuildingsTryPlaceBuilding<'_, '_> {
    fn is_blocked_water_area(&self, x: f64, y: f64) -> bool {
        for e in &self.water_area_entries {
            if x < e.bbox[0] || x > e.bbox[2] || y < e.bbox[1] || y > e.bbox[3] {
                continue;
            }
            if point_in_poly(x, y, e.ring) && !e.hole.is_some_and(|h| point_in_poly(x, y, h)) {
                return true;
            }
        }
        false
    }

    pub fn resolve_plot_style(&self, ward_id: &str, px: f64, py: f64, seq: f64) -> PlotStyle {
        let entry = self.ward_by_id.get(ward_id);
        let resolved =
            self.ctx.palimpsest.building_style(entry.map(|e| e.0), entry.map(|e| e.1 as f64).unwrap_or(0.0), px, py, seq);
        PlotStyle { profile: resolved.profile, style_index: resolved.style_index }
    }

    fn resolve_support_building_kind(
        &self,
        rng: &mut Prng,
        px: f64,
        py: f64,
        base_kind: CityBuildingKind,
        land_use: Option<WardLandUse>,
    ) -> CityBuildingKind {
        use CityBuildingKind as K;
        if base_kind == K::Residential || base_kind == K::Commercial || base_kind == K::Workshop {
            if !self.grain_hubs.is_empty() && near_any_pt(px, py, &self.grain_hubs, 95.0) {
                let gr = rng.next();
                if gr < 0.36 {
                    return K::Granary;
                }
                if gr < 0.58 {
                    return K::Warehouse;
                }
                if gr < 0.72 {
                    return K::Bakery;
                }
            }
            if !self.freight_hubs.is_empty() && near_any_pt(px, py, &self.freight_hubs, 110.0) {
                let fr = rng.next();
                if fr < 0.44 {
                    return K::Warehouse;
                }
                if fr < 0.56 && land_use == Some(WardLandUse::Maritime) {
                    return K::Dock;
                }
                if fr < 0.68 {
                    return K::Commercial;
                }
            }
            if !self.craft_hubs.is_empty() && near_any_pt(px, py, &self.craft_hubs, 82.0) {
                let cr = rng.next();
                if cr < 0.36 {
                    return K::Workshop;
                }
                if cr < 0.54 {
                    return K::Warehouse;
                }
            }
        }
        resolve_ward_building_kind(base_kind, land_use, &self.ctx.settlement.economy, rng)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn try_place_building(
        &mut self,
        rng: &mut Prng,
        occupancy: &mut CircleOccupancyGrid,
        px: f64,
        py: f64,
        w: f64,
        d: f64,
        angle_rad: f64,
        gap: f64,
        street_scale: f64,
        ward_style_override: Option<PlotStyle>,
        resolved_ward_id: Option<String>,
    ) -> bool {
        let ctx = self.ctx;
        if !ctx.is_inside_envelope(px, py) {
            return false;
        }
        let footprint_radius = math::hypot2(w, d) * 0.46;
        let river_pad = footprint_radius * 1.18 + 1.0;
        if !ctx.local_river_runs.is_empty() && ctx.is_in_river(px, py, river_pad) {
            return false;
        }
        if self.check_ocean_lake && ctx.has_ocean_or_lake_water && ctx.is_in_ocean_or_lake(px, py) {
            return false;
        }
        let mut near_water_area = false;
        for e in &self.water_area_entries {
            if px >= e.bbox[0] - river_pad && px <= e.bbox[2] + river_pad && py >= e.bbox[1] - river_pad && py <= e.bbox[3] + river_pad
            {
                near_water_area = true;
                if point_in_poly(px, py, e.ring) && !e.hole.is_some_and(|h| point_in_poly(px, py, h)) {
                    return false;
                }
            }
        }

        if occupancy.overlaps(px, py, footprint_radius, gap) {
            return false;
        }
        if self.clearance_grid.overlaps(px, py, footprint_radius * street_scale, 0.0) {
            return false;
        }

        let ward_id: String = match resolved_ward_id {
            Some(id) => id,
            None => find_ward_id_at(px, py, &self.ward_entries).to_string(),
        };
        let ward_info = self.ward_by_id.get(ward_id.as_str()).map(|e| e.0);
        let active_ward_style = match ward_style_override {
            Some(s) => s,
            None => self.resolve_plot_style(&ward_id, px, py, self.bldg_id as f64),
        };
        let geom = build_footprint_geometry(active_ward_style.profile, px, py, w, d, angle_rad, rng);
        let resolved_kind = self.resolve_support_building_kind(rng, px, py, geom.kind, ward_info.map(|w| w.land_use));
        let clean_ring = geom.ring;
        if clean_ring.len() < 3 {
            return false;
        }
        // Nothing of the building on the station (its outline, not just its centre circle).
        if ctx.station.is_some() && on_station_footprint(ctx.station.as_ref(), px, py, footprint_radius * 2.0 + 4.0, false) {
            for vi in 0..clean_ring.len() {
                let a = clean_ring[vi];
                let b = clean_ring[(vi + 1) % clean_ring.len()];
                for t in [0.0, 0.25, 0.5, 0.75] {
                    if on_station_footprint(ctx.station.as_ref(), a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, 3.0, false) {
                        return false;
                    }
                }
            }
        }

        if (self.check_ocean_lake && ctx.has_ocean_or_lake_water) || near_water_area {
            for v in &clean_ring {
                let vx = v[0];
                let vy = v[1];
                if (self.check_ocean_lake && ctx.has_ocean_or_lake_water && ctx.is_in_ocean_or_lake(vx, vy))
                    || (near_water_area && self.is_blocked_water_area(vx, vy))
                {
                    return false;
                }
            }
        }

        let clean_hole = match geom.hole {
            Some(mut h) if h.len() >= 3 => {
                h.reverse();
                Some(h)
            }
            _ => None,
        };

        occupancy.insert(px, py, footprint_radius);
        let id = self.bldg_id;
        self.bldg_id += 1;
        self.buildings.push(CityBuildingFootprint {
            id,
            ward_id,
            kind: resolved_kind,
            ring: encode_meter_ring(&clean_ring),
            holes: Some(clean_hole.map(|h| vec![encode_meter_ring(&h)])),
            roof_tone: self.bldg_id % 4,
            height_class: geom.height_class,
            min_zoom: 10,
            style_index: Some(active_ward_style.style_index),
        });
        true
    }
}

/// Part of `generateCityBuildings`: `style`, `scaleBand`, `center`, `baseRadiusM`, `primaryAxisRad`, `contourAngleRad` and what goes with them.
pub fn city_buildings_try_place_building<'a, 'c>(
    args: &mut GenerateCityBuildingsArgs<'a, 'c>,
) -> CityBuildingsTryPlaceBuilding<'a, 'c> {
    let ctx: &'a CitySiteContext<'c> = args.ctx;
    let landmarks = args.landmarks;
    let profile = args.profile;
    let streets = args.streets;
    let walls_water = args.walls_water;
    let ward_part = args.ward_part;
    let scale_band = ctx.scale_band;
    let center = ctx.center;
    let base_radius_m = ctx.base_radius_m;
    let primary_axis_rad = ctx.primary_axis_rad;
    let contour_angle_rad = ctx.contour_angle_rad;
    let [min_target, max_target, ideal_target] = target_range_by_band(scale_band);
    let [cx, cy] = center;
    // Build fast O(1) street, wall, and eminent-domain rail corridor clearance grid
    // (skip subterranean corridors so surface buildings can sit above them!)
    let mut clearance_grid = SegmentClearanceGrid::new(96.0);
    for line in &streets.raw_lines {
        if line.tier == CityStreetTier::Subterranean {
            continue;
        }
        // Station tracks are cleared through the station footprint below.
        if line.tier == CityStreetTier::RailSpur {
            continue;
        }
        let clear_r = fmg_js::max(4.5, line.width_m * 0.6);
        for i in 0..line.pts.len().saturating_sub(1) {
            let a = line.pts[i];
            let b = line.pts[i + 1];
            clearance_grid.insert_segment(a[0], a[1], b[0], b[1], clear_r);
        }
    }
    // Eminent-domain railway right-of-way clearance (strictly outside trackside vegetated embankments)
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
        let clear_r = fmg_js::max(5.0, w.thickness_meters * 0.75);
        for i in 0..n.saturating_sub(1) {
            let ax = dequantize_city_meters(w.coords[i * 2] as f64);
            let ay = dequantize_city_meters(w.coords[i * 2 + 1] as f64);
            let bx = dequantize_city_meters(w.coords[(i + 1) * 2] as f64);
            let by = dequantize_city_meters(w.coords[(i + 1) * 2 + 1] as f64);
            clearance_grid.insert_segment(ax, ay, bx, by, clear_r);
        }
    }
    let water_area_entries: Vec<WaterAreaEntry<'a>> = walls_water
        .water_area_rings
        .iter()
        .map(|w| WaterAreaEntry { ring: &w.ring, hole: w.hole.as_deref(), bbox: ring_bbox(&w.ring) })
        .collect();
    let check_ocean_lake = !ctx.all_dry;
    let ward_entries: Vec<WardEntryWithBbox> = ward_part
        .ward_rings_by_id
        .iter()
        .map(|(id, ring)| WardEntryWithBbox { id: id.clone(), ring: ring.clone(), bbox: ring_bbox(ring) })
        .collect();
    let mut ward_by_id: FxHashMap<&'c str, (&'c Ward, usize)> = FxHashMap::default();
    let settlement = ctx.settlement;
    for (wi, w) in settlement.wards.iter().enumerate() {
        ward_by_id.insert(w.id.as_str(), (w, wi));
    }
    let is_radial_pattern = matches!(
        profile.archetype,
        BuildingArchetype::GerTent
            | BuildingArchetype::FloraPod
            | BuildingArchetype::ClockworkGear
            | BuildingArchetype::LotusCourt
            | BuildingArchetype::CanopyDeck
    );
    let band_size_mult = match scale_band {
        SettlementScaleBand::Metropolis => 1.48,
        SettlementScaleBand::City => 1.50,
        SettlementScaleBand::Town => 1.40,
        SettlementScaleBand::Village => 1.18,
    };
    let max_profile_w = fmg_js::max(profile.bldg_max_w, ctx.palimpsest.substrate_profile.map_or(0.0, |p| p.bldg_max_w));
    let max_profile_d = fmg_js::max(profile.bldg_max_d, ctx.palimpsest.substrate_profile.map_or(0.0, |p| p.bldg_max_d));
    let max_clamped_w = fmg_js::max(max_profile_w * band_size_mult * 1.35, 36.0);
    let max_clamped_d = fmg_js::max(max_profile_d * band_size_mult * 1.35, 36.0);
    // Pre-collect functional hub centroids so support buildings naturally cluster around them:
    // warehouses & dockhouses by harbors/rail stations/markets, granaries & bakeries by mills,
    // and workshops/warehouses around craft & industrial landmarks!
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
    // Phase A: Core-first street-fronted buildings balanced evenly across ALL inner streets & rings (~56% of target)
    let frontage_target = fmg_js::min(max_target, (ideal_target * 0.56).floor());
    let frontage_gap = match scale_band {
        SettlementScaleBand::Village => 3.2,
        SettlementScaleBand::Town => 2.0,
        _ => 1.3,
    };
    let frontage_step_mult = 1.14 * if scale_band == SettlementScaleBand::Village { 1.35 } else { 1.02 };
    let setback = if profile.archetype == BuildingArchetype::CanopyDeck { 4.5 } else { 3.0 };
    let max_core_frontage_r = base_radius_m * 0.78;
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
        base_radius_m,
        bldg_id: 1,
        buildings: Vec::new(),
        contour_angle_rad,
        cx,
        cy,
        frontage_gap,
        frontage_step_mult,
        frontage_target,
        ideal_target,
        is_radial_pattern,
        max_clamped_d,
        max_clamped_w,
        max_core_frontage_r,
        max_target,
        min_target,
        primary_axis_rad,
        scale_band,
        setback,
        street_segs: Vec::new(),
        ward_entries,
    }
}
