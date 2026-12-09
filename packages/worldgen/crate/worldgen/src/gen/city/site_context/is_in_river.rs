//! Port of packages/generator/src/city/site-context/is-in-river.ts.

use super::build_city_site_context_args::SiteBuild;
use super::clip_world_ring_to_local_box::{
    build_ring_bands, clip_coords_to_local_runs, clip_world_ring_to_local_box, compute_river_half_width_m, point_in_banded_ring,
    point_in_ring_with_bbox, RingBands,
};
use super::get_world_water_index::{bbox_overlaps_range, get_world_water_index, CityCaches, LocalRiverRun, MeterRingWithBbox, RailStationMode};
use crate::core::geo::{deg_to_rad, rad_to_deg};
use crate::core::{
    local_meters_to_lon_lat, lon_lat_to_local_meters, resolve_settlement_scale_band, ArchitecturalStyle, Biome, Settlement,
    SettlementTerrainFeature, WorldState, BIOMES,
};
use crate::gen::architectural_styles::get_architectural_style_spec;
use crate::gen::city::geom_helpers::{dist_point_to_segment_sq, ensure_closed_unique_ring, point_in_poly, ring_bbox, Pt};
use crate::gen::city::palimpsest::{resolve_city_palimpsest, style_index_of};
use crate::gen::terrain_ground::ground_elevation_at;
use fmg_js::math;
use std::f64::consts::PI;

/// What the site context's water/envelope/elevation closures capture.
#[derive(Clone, Debug, Default)]
pub struct SiteQueries {
    pub(crate) full_box_dry_land: bool,
    pub(crate) has_landmass_polys: bool,
    pub(crate) landmass_rings: Vec<MeterRingWithBbox>,
    pub(crate) lake_rings: Vec<MeterRingWithBbox>,
    pub(crate) landmass_bands: Vec<Option<RingBands>>,
    pub(crate) lake_bands: Vec<Option<RingBands>>,
    pub(crate) local_river_runs: Vec<LocalRiverRun>,
    /// `sampleElevation`'s plane: `e0 + dEdx * x + dEdy * y`.
    pub(crate) e0: f64,
    pub(crate) d_edx: f64,
    pub(crate) d_edy: f64,
    /// `isInsideEnvelope` (citySiteContextPushGateEntry): the final envelope, its box, `center` and
    /// the inscribed-circle fast path.
    pub(crate) envelope: Vec<Pt>,
    pub(crate) env_min_x: f64,
    pub(crate) env_min_y: f64,
    pub(crate) env_max_x: f64,
    pub(crate) env_max_y: f64,
    pub(crate) center: Pt,
    pub(crate) env_safe_r_sq: f64,
}

#[inline]
fn in_ring(x: f64, y: f64, item: &MeterRingWithBbox, bands: &Option<RingBands>) -> bool {
    match bands {
        Some(b) => point_in_banded_ring(x, y, item, b),
        None => point_in_ring_with_bbox(x, y, item),
    }
}

impl SiteQueries {
    pub fn is_in_ocean_or_lake(&self, x: f64, y: f64) -> bool {
        if self.full_box_dry_land {
            return false;
        }
        if self.has_landmass_polys {
            let mut inside_count = 0u32;
            for i in 0..self.landmass_rings.len() {
                if in_ring(x, y, &self.landmass_rings[i], &self.landmass_bands[i]) {
                    inside_count += 1;
                }
            }
            if inside_count % 2 == 0 {
                return true;
            }
        } else if self.sample_elevation(x, y) < 0.0 {
            return true;
        }
        for i in 0..self.lake_rings.len() {
            if in_ring(x, y, &self.lake_rings[i], &self.lake_bands[i]) {
                return true;
            }
        }
        false
    }

    pub fn is_in_river(&self, x: f64, y: f64, extra_margin_m: f64) -> bool {
        for run in &self.local_river_runs {
            let reach = run.half_width_m + extra_margin_m;
            let [b_min_x, b_min_y, b_max_x, b_max_y] = run.bbox;
            if x < b_min_x - reach || x > b_max_x + reach || y < b_min_y - reach || y > b_max_y + reach {
                continue;
            }
            let reach_sq = reach * reach;
            for w in run.pts.windows(2) {
                let a = w[0];
                let b = w[1];
                // Off the segment's box by more than the reach: not within it.
                if (x < a[0] - reach && x < b[0] - reach) || (x > a[0] + reach && x > b[0] + reach) {
                    continue;
                }
                if (y < a[1] - reach && y < b[1] - reach) || (y > a[1] + reach && y > b[1] + reach) {
                    continue;
                }
                if dist_point_to_segment_sq(x, y, a[0], a[1], b[0], b[1]) <= reach_sq {
                    return true;
                }
            }
        }
        false
    }

    /// Whether a box (local metres) comes within `extraMarginM` of any river's box: if not, no point in it is in a river.
    pub fn box_near_river(&self, min_x: f64, min_y: f64, max_x: f64, max_y: f64, extra_margin_m: f64) -> bool {
        for run in &self.local_river_runs {
            let reach = run.half_width_m + extra_margin_m;
            let [b_min_x, b_min_y, b_max_x, b_max_y] = run.bbox;
            if max_x >= b_min_x - reach && min_x <= b_max_x + reach && max_y >= b_min_y - reach && min_y <= b_max_y + reach {
                return true;
            }
        }
        false
    }

    #[inline]
    pub fn is_in_water(&self, x: f64, y: f64, extra_margin_m: f64) -> bool {
        self.is_in_ocean_or_lake(x, y) || self.is_in_river(x, y, extra_margin_m)
    }

    #[inline]
    pub fn is_dry(&self, x: f64, y: f64, extra_margin_m: f64) -> bool {
        !self.is_in_water(x, y, extra_margin_m)
    }

    /// `isInsideEnvelope` (citySiteContextPushGateEntry).
    pub fn is_inside_envelope(&self, x: f64, y: f64) -> bool {
        let dx = x - self.center[0];
        let dy = y - self.center[1];
        if dx * dx + dy * dy <= self.env_safe_r_sq {
            return true;
        }
        x >= self.env_min_x
            && x <= self.env_max_x
            && y >= self.env_min_y
            && y <= self.env_max_y
            && point_in_poly(x, y, &self.envelope)
    }

    #[inline]
    pub fn sample_elevation(&self, x: f64, y: f64) -> f64 {
        self.e0 + self.d_edx * x + self.d_edy * y
    }
}

impl<'a> SiteBuild<'a> {
    /// Part of `buildCitySiteContext`: `meta`, `cells`, `radiusM`, `culture`, `style`, `styleIndex` and what goes with them.
    pub(crate) fn city_site_context_is_in_river(state: &'a WorldState, settlement: &'a Settlement, caches: &'a CityCaches) -> Self {
        let meta = &state.meta;
        let cells = &state.cells;
        let radius_m = meta.planet_radius_meters;
        let culture = state.cultures.iter().find(|c| c.id == settlement.culture_id);
        let style: ArchitecturalStyle = settlement
            .architecture
            .as_ref()
            .map(|a| a.primary_style)
            .or(culture.map(|c| c.architectural_style))
            .unwrap_or(ArchitecturalStyle::MedievalEuropean);
        let style_index = style_index_of(style);
        let style_spec = get_architectural_style_spec(style);
        let palimpsest = resolve_city_palimpsest(state, settlement, style);
        let scale_band = resolve_settlement_scale_band(settlement.population, settlement.administrative_tier);
        let biome: Biome = if (settlement.cell_id as usize) < cells.biome_id.len() {
            BIOMES.get(cells.biome_id[settlement.cell_id as usize] as usize).copied().unwrap_or(Biome::TemperateDeciduousForest)
        } else {
            Biome::TemperateDeciduousForest
        };
        let raw_mult = style_spec.tile_anchor.footprint_scale_multiplier;
        // Calibrate city physical span (~3,200 people/km^2 pre-industrial density) while honoring cultural multiplier
        let scale_mult = 1.65 * raw_mult;
        let mut envelope: Vec<Pt> = Vec::new();
        if settlement.boundary_polygon.len() >= 3 {
            for &[lon, lat] in &settlement.boundary_polygon {
                let [dx, dy] = lon_lat_to_local_meters(settlement.lon, settlement.lat, lon, lat, radius_m);
                envelope.push([dx * scale_mult, dy * scale_mult]);
            }
            envelope = ensure_closed_unique_ring(&envelope, 100.0).unwrap_or_default();
        }
        if envelope.len() < 3 {
            let fallback_r = fmg_js::max(
                160.0,
                (((fmg_js::max(500.0, settlement.population) / 3_200.0) * 1_000_000.0) / PI).sqrt(),
            ) * raw_mult;
            envelope = Vec::with_capacity(24);
            for i in 0..24 {
                let a = (i as f64 / 24.0) * PI * 2.0;
                envelope.push([math::cos(a) * fallback_r, math::sin(a) * fallback_r]);
            }
        }
        let mut sum_r = 0.0;
        let mut max_r = 0.0;
        for &[x, y] in &envelope {
            let r = math::hypot2(x, y);
            sum_r += r;
            if r > max_r {
                max_r = r;
            }
        }
        let unclamped_r = fmg_js::max(120.0, sum_r / envelope.len() as f64);
        // Pre-industrial metropolises grow denser rather than sprawling to modern car-suburb radii
        // (compress normalized human radius before cultural footprintScaleMultiplier so cyclopean/burrow ratios stay exact)
        let norm_r = unclamped_r / fmg_js::max(0.25, raw_mult);
        let mut target_r = unclamped_r;
        if norm_r > 1_600.0 {
            let compressed_norm_r = fmg_js::min(2_800.0, 1_600.0 + (norm_r - 1_600.0) * 0.45);
            target_r = compressed_norm_r * raw_mult;
            let comp_scale = target_r / unclamped_r;
            for p in envelope.iter_mut() {
                *p = [p[0] * comp_scale, p[1] * comp_scale];
            }
            max_r *= comp_scale;
        }
        if max_r > 7_000.0 {
            let clamp_scale = 7_000.0 / max_r;
            for p in envelope.iter_mut() {
                *p = [p[0] * clamp_scale, p[1] * clamp_scale];
            }
            max_r = 7_000.0;
        }
        let base_radius_m = fmg_js::min(7_000.0, target_r);
        let max_extent_m = fmg_js::min(7_400.0, fmg_js::max(base_radius_m * 1.35, max_r * 1.15));
        // Nearby landmass & lake polygons clipped cleanly to local city box (wider search for harbors)
        let water_idx = get_world_water_index(state, caches);
        let has_harbor = settlement.physical_form.terrain_features.contains(&SettlementTerrainFeature::Harbor);
        let clip_bound_m = fmg_js::min(
            7_600.0,
            if has_harbor { fmg_js::max(max_extent_m + 600.0, 3_800.0) } else { max_extent_m + 400.0 },
        );
        let cos_lat = fmg_js::max(1e-5, math::cos(deg_to_rad(settlement.lat)));
        let m_per_deg_lat = deg_to_rad(1.0) * radius_m;
        let m_per_deg_lon = m_per_deg_lat * cos_lat;
        let d_lat = rad_to_deg(clip_bound_m / radius_m);
        let d_lon = rad_to_deg(clip_bound_m / (radius_m * cos_lat));
        let q_min_lon = settlement.lon - d_lon;
        let q_max_lon = settlement.lon + d_lon;
        let q_min_lat = settlement.lat - d_lat;
        let q_max_lat = settlement.lat + d_lat;
        let clip_entries = |entries: &[super::get_world_water_index::LonLatRingEntry]| -> Vec<MeterRingWithBbox> {
            let mut rings: Vec<MeterRingWithBbox> = Vec::new();
            for entry in entries {
                let clipped = clip_world_ring_to_local_box(
                    state,
                    entry,
                    settlement.lon,
                    settlement.lat,
                    q_min_lon,
                    q_max_lon,
                    q_min_lat,
                    q_max_lat,
                    m_per_deg_lon,
                    m_per_deg_lat,
                    clip_bound_m,
                );
                if let Some(clipped) = clipped {
                    let bbox = ring_bbox(&clipped);
                    if bbox_overlaps_range(&bbox, clip_bound_m - 50.0) {
                        rings.push(MeterRingWithBbox { bbox, ring: clipped });
                    }
                }
            }
            rings
        };
        let landmass_rings = clip_entries(&water_idx.landmass);
        let lake_rings = clip_entries(&water_idx.lakes);
        // Sample a 3-point local elevation plane via core's smoothGroundElevation
        let probe = fmg_js::max(40.0, base_radius_m * 0.45);
        let e0 = ground_elevation_at(&caches.ground, state, settlement.lon, settlement.lat);
        let [lon_e, lat_e] = local_meters_to_lon_lat(settlement.lon, settlement.lat, probe, 0.0, radius_m);
        let [lon_n, lat_n] = local_meters_to_lon_lat(settlement.lon, settlement.lat, 0.0, probe, radius_m);
        let e_x = ground_elevation_at(&caches.ground, state, lon_e, lat_e);
        let e_y = ground_elevation_at(&caches.ground, state, lon_n, lat_n);
        let d_edx = (e_x - e0) / probe;
        let d_edy = (e_y - e0) / probe;
        let gx_elev = (e_x - e0) * 2.0;
        let gy_elev = (e_y - e0) * 2.0;
        let uphill_angle_rad = if math::hypot2(gx_elev, gy_elev) > 0.05 { math::atan2(gy_elev, gx_elev) } else { PI * 0.35 };
        let contour_angle_rad = uphill_angle_rad + PI * 0.5;
        let has_landmass_polys = !state.landmass_polygons.is_empty();
        let full_box_dry_land = has_landmass_polys
            && landmass_rings.len() == 1
            && landmass_rings[0].ring.len() == 4
            && lake_rings.is_empty()
            && landmass_rings[0].ring.iter().all(|&[rx, ry]| {
                (rx.abs() - clip_bound_m).abs() < 0.5 && (ry.abs() - clip_bound_m).abs() < 0.5
            });
        let landmass_bands: Vec<Option<RingBands>> = landmass_rings.iter().map(build_ring_bands).collect();
        let lake_bands: Vec<Option<RingBands>> = lake_rings.iter().map(build_ring_bands).collect();
        // Extract local rivers via exact Liang-Barsky segment clipping so long river reaches never disappear
        let mut local_river_runs: Vec<LocalRiverRun> = Vec::new();
        let river_limit = clip_bound_m;
        for r in &water_idx.rivers {
            if r.max_lon < q_min_lon || r.min_lon > q_max_lon || r.max_lat < q_min_lat || r.min_lat > q_max_lat {
                continue;
            }
            let river = &state.rivers[r.river];
            let coords = &river.coordinates;
            let runs = clip_coords_to_local_runs(coords, settlement.lon, settlement.lat, m_per_deg_lon, m_per_deg_lat, river_limit);
            if runs.is_empty() {
                continue;
            }
            let mut max_q = 0.6;
            let count = coords.len() >> 1;
            for i in 0..count {
                let rx = (coords[i * 2] as f64 - settlement.lon) * m_per_deg_lon;
                let ry = (coords[i * 2 + 1] as f64 - settlement.lat) * m_per_deg_lat;
                if rx.abs() <= river_limit * 1.8 && ry.abs() <= river_limit * 1.8 {
                    let q = river.discharge_at_vertex.get(i).map(|&v| v as f64).unwrap_or(0.6);
                    if q > max_q {
                        max_q = q;
                    }
                }
            }
            let half_width_m = compute_river_half_width_m(max_q);
            // `state.rivers.find((rv) => rv.coordinates === r.coords)`: the river the entry was made from.
            for pts in runs {
                let bbox = ring_bbox(&pts);
                local_river_runs.push(LocalRiverRun {
                    river_id: river.id,
                    name: river.name.clone(),
                    pts,
                    half_width_m,
                    discharge: max_q,
                    bbox,
                });
            }
        }
        let local_rivers: Vec<Vec<Pt>> = local_river_runs.iter().map(|run| run.pts.clone()).collect();
        let all_dry = full_box_dry_land && local_river_runs.is_empty();
        let shore_search_r = if has_harbor {
            fmg_js::min(clip_bound_m - 40.0, 3_600.0)
        } else {
            fmg_js::min(clip_bound_m - 40.0, base_radius_m * 1.45)
        };
        let shore_search_r_sq = shore_search_r * shore_search_r;
        let q = SiteQueries {
            full_box_dry_land,
            has_landmass_polys,
            landmass_rings,
            lake_rings,
            landmass_bands,
            lake_bands,
            local_river_runs,
            e0,
            d_edx,
            d_edy,
            ..SiteQueries::default()
        };
        SiteBuild {
            state,
            settlement,
            caches,
            radius_m,
            style,
            style_index,
            style_spec,
            palimpsest,
            scale_band,
            biome,
            envelope,
            base_radius_m,
            max_extent_m,
            has_harbor,
            clip_bound_m,
            m_per_deg_lat,
            m_per_deg_lon,
            uphill_angle_rad,
            contour_angle_rad,
            q,
            local_rivers,
            all_dry,
            best_shore: None,
            shore_search_r_sq,
            harbor_waterfront: None,
            incoming_roads: Vec::new(),
            rail_corridors: Vec::new(),
            land_bearings: Vec::new(),
            rail_bearings: Vec::new(),
            water_bearings: Vec::new(),
            airship_bearings: Vec::new(),
            teleport_bearings: Vec::new(),
            probe_dist: 0.0,
            has_rail_endpoint: false,
            distinct_rail_branches: Vec::new(),
            rail_branch_count: 0.0,
            rail_service_count: 0.0,
            rail_station_mode: RailStationMode::None,
            shoreline_points: Vec::new(),
            water_bearing_rad: None,
            dry_envelope: Vec::new(),
            primary_axis_rad: 0.0,
            road_hand_off_radius_m: 0.0,
            road_gate_entries: Vec::new(),
            used_hub_positions: Vec::new(),
            harbor_hub_meters: None,
            harbor_deflect_radius_m: 0.0,
            rail_node: None,
            rail_hub_meters: None,
            rail_hub_angle_rad: 0.0,
            rail_side_normal: [0.0, 0.0],
            rail_deflect_radius_m: 0.0,
            station_layout: None,
            has_rail_hub: false,
            rail_is_through: false,
            is_central_station: false,
            deflected_rail_corridors: Vec::new(),
            skyport_hub_meters: None,
            skyport_deflect_radius_m: 0.0,
        }
    }

    /// `isOnBoxEdge(a, b)`.
    pub(crate) fn is_on_box_edge(&self, a: Pt, b: Pt) -> bool {
        let c = self.clip_bound_m;
        (a[0].abs() >= c - 1.0 && b[0].abs() >= c - 1.0 && a[0] * b[0] > 0.0)
            || (a[1].abs() >= c - 1.0 && b[1].abs() >= c - 1.0 && a[1] * b[1] > 0.0)
    }
}
