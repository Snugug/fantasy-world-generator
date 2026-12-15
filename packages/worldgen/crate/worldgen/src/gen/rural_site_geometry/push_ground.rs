//! Port of packages/generator/src/rural-site-geometry/push-ground.ts.

use super::fence_material_for_style::fence_material_for_style;
use super::synthesize_rural_site_geometry_args::{style_index_of, RuralSiteGeometry, SynthesizeRuralSiteGeometryArgs};
use super::water_mask::LonLatRingIndex;
use crate::core::{
    create_prng, derive_seed, encode_meter_polyline, encode_meter_ring, lon_lat_to_local_meters, Biome, CityGroundArea,
    CityGroundKind, CityStreetSegment, CityStreetTier, CityWallSegment, CityWaterArea, CityWaterKind, CityWaterLine,
    LandRouteSurface, Route, RouteMedium, TradeGood, WaterbodyKind, WorldState,
};
use crate::gen::city::geom_helpers::{ensure_closed_unique_ring, Pt};
use crate::gen::city::site_context::get_world_water_index::{get_world_water_index, CachedWorldWaterIndex, CityCaches};
use crate::gen::city::site_context::river_polygons::extract_local_rivers_and_polys_at;
use fmg_js::math;
use std::cell::RefCell;
use std::rc::Rc;

thread_local! {
    static RURAL_WATER_IDX_CACHE: RefCell<Option<((u32, usize, usize), Rc<CachedWorldWaterIndex>)>> =
        const { RefCell::new(None) };
}

fn cached_rural_water_index(state: &WorldState) -> Rc<CachedWorldWaterIndex> {
    let key = (
        state.meta.world_seed,
        state.rivers.len(),
        state.rivers.first().map_or(0, |r| r.coordinates.len()),
    );
    RURAL_WATER_IDX_CACHE.with(|slot| {
        if let Some((k, ref rc)) = *slot.borrow() {
            if k == key {
                return Rc::clone(rc);
            }
        }
        let caches = CityCaches::new();
        let idx = get_world_water_index(state, &caches);
        // Move out via `caches` after init by cloning rivers bboxes into a lightweight index.
        let built = Rc::new(CachedWorldWaterIndex {
            landmass: Vec::new(),
            lakes: Vec::new(),
            rivers: idx.rivers.clone(),
        });
        *slot.borrow_mut() = Some((key, Rc::clone(&built)));
        built
    })
}

/// Part of `synthesizeRuralSiteGeometry`: builds exact rendered water masks (`landmass_polygons`,
/// lakes, `LocalRiverWaterPoly`, tapered `LocalRiverRun`) and road/rail corridor clearances.
pub fn rural_site_geometry_push_ground<'a>(args: SynthesizeRuralSiteGeometryArgs<'a>) -> RuralSiteGeometry<'a> {
    let SynthesizeRuralSiteGeometryArgs { site, state } = args;
    let rng = create_prng(derive_seed(site.site_seed as f64, "rural-site:geom:v1"));
    let style_idx = style_index_of(site.style);
    let cell = site.cell_id as usize;
    let biome_id = state.cells.biome_id.get(cell).map(|&b| b as usize).unwrap_or(6);
    let biome = Biome::ALL.get(biome_id).copied().unwrap_or(Biome::TemperateDeciduousForest);
    let temp_c = state.cells.temp_mean_c.get(cell).map(|&v| v as f64).unwrap_or(12.0);
    let precip = state.cells.precip_mm.get(cell).map(|&v| v as f64).unwrap_or(700.0);
    let ang = site.orientation_rad;
    let cos_a = math::cos(ang);
    let sin_a = math::sin(ang);
    let r = fmg_js::max(140.0, fmg_js::min(520.0, site.radius_meters));
    let fence_mat = fence_material_for_style(site.style);
    let ward_id = format!("rural-{}", site.id);
    // Local dry-land & passing-corridor bounds so countryside sites never spill into ocean/lakes/rivers
    // or get bisected by passing highways or railway tracks.
    let planet_r = state.meta.planet_radius_meters;
    let scan_r = r * 1.65 + 120.0;
    let rad_to_deg_local = 180.0 / std::f64::consts::PI;
    let cos_site_lat = fmg_js::max(0.05, math::cos((site.lat * std::f64::consts::PI) / 180.0));
    let pad_lat = (scan_r / planet_r) * rad_to_deg_local;
    let pad_lon = (scan_r / (planet_r * cos_site_lat)) * rad_to_deg_local;
    let min_scan_lon = site.lon - pad_lon;
    let max_scan_lon = site.lon + pad_lon;
    let min_scan_lat = site.lat - pad_lat;
    let max_scan_lat = site.lat + pad_lat;
    let ring_overlaps_site = |ring: &[[f64; 2]]| -> bool {
        let mut r_min_lon = f64::INFINITY;
        let mut r_min_lat = f64::INFINITY;
        let mut r_max_lon = f64::NEG_INFINITY;
        let mut r_max_lat = f64::NEG_INFINITY;
        for p in ring {
            if p[0] < r_min_lon {
                r_min_lon = p[0];
            }
            if p[0] > r_max_lon {
                r_max_lon = p[0];
            }
            if p[1] < r_min_lat {
                r_min_lat = p[1];
            }
            if p[1] > r_max_lat {
                r_max_lat = p[1];
            }
        }
        !(r_max_lon < min_scan_lon || r_min_lon > max_scan_lon || r_max_lat < min_scan_lat || r_min_lat > max_scan_lat)
    };
    let band_lo = site.lat - pad_lat * 4.0;
    let band_hi = site.lat + pad_lat * 4.0;
    let mut local_land_rings: Vec<LonLatRingIndex> = Vec::new();
    for ring in &state.landmass_polygons {
        if ring.len() >= 3 && ring_overlaps_site(ring) {
            local_land_rings.push(LonLatRingIndex::new(ring, band_lo, band_hi));
        }
    }
    let mut local_lake_rings: Vec<LonLatRingIndex> = Vec::new();
    for wb in &state.waterbodies {
        if wb.kind == WaterbodyKind::Ocean {
            continue;
        }
        for ring in &wb.polygon_rings {
            if ring.len() >= 3 && ring_overlaps_site(ring) {
                local_lake_rings.push(LonLatRingIndex::new(ring, band_lo, band_hi));
            }
        }
    }
    let seg_outside_scan = |lon0: f64, lat0: f64, lon1: f64, lat1: f64| -> bool {
        (lon0 < min_scan_lon && lon1 < min_scan_lon)
            || (lon0 > max_scan_lon && lon1 > max_scan_lon)
            || (lat0 < min_scan_lat && lat1 < min_scan_lat)
            || (lat0 > max_scan_lat && lat1 > max_scan_lat)
    };
    let mut site_corridors: Vec<[f64; 5]> = Vec::new();
    let mut site_road_corridors: Vec<[f64; 5]> = Vec::new();
    let m_per_deg_lat = planet_r * std::f64::consts::PI / 180.0;
    let m_per_deg_lon = m_per_deg_lat * cos_site_lat;
    let water_idx = cached_rural_water_index(state);
    let (local_river_runs, local_river_polys) = extract_local_rivers_and_polys_at(
        state,
        &water_idx,
        site.lon,
        site.lat,
        m_per_deg_lon,
        m_per_deg_lat,
        scan_r + 180.0,
        min_scan_lon,
        max_scan_lon,
        min_scan_lat,
        max_scan_lat,
    );
    for run in &local_river_runs {
        for i in 0..run.pts.len().saturating_sub(1) {
            let p0 = run.pts[i];
            let p1 = run.pts[i + 1];
            let hw0 = run.half_widths_m.get(i).copied().unwrap_or(run.half_width_m);
            let hw1 = run.half_widths_m.get(i + 1).copied().unwrap_or(run.half_width_m);
            site_corridors.push([p0[0], p0[1], p1[0], p1[1], hw0.max(hw1) + 6.0]);
        }
    }
    let rural_routes: &[Route] = match &state.rural_routes {
        Some(rr) if !rr.is_empty() => rr,
        _ => &[],
    };
    for rt in state.routes.iter().chain(rural_routes.iter()) {
        if rt.medium != RouteMedium::Land && rt.medium != RouteMedium::Rail {
            continue;
        }
        let c = &rt.coordinates;
        let mut is_incident_spur = rt.to_rural_site_id == Some(site.id);
        if rt.to_rural_site_id.is_some() && !is_incident_spur && c.len() >= 4 {
            let p_start = lon_lat_to_local_meters(site.lon, site.lat, c[0] as f64, c[1] as f64, planet_r);
            let p_end = lon_lat_to_local_meters(site.lon, site.lat, c[c.len() - 2] as f64, c[c.len() - 1] as f64, planet_r);
            if math::hypot2(p_start[0], p_start[1]) < 65.0 || math::hypot2(p_end[0], p_end[1]) < 65.0 {
                is_incident_spur = true;
            }
        }
        let clear = if rt.medium == RouteMedium::Rail {
            16.0
        } else if rt.surface == Some(LandRouteSurface::PavedRoad) {
            14.0
        } else {
            10.0
        };
        let mut k = 0usize;
        while k + 3 < c.len() {
            let lon0 = c[k] as f64;
            let lat0 = c[k + 1] as f64;
            let lon1 = c[k + 2] as f64;
            let lat1 = c[k + 3] as f64;
            if seg_outside_scan(lon0, lat0, lon1, lat1) {
                k += 2;
                continue;
            }
            let p0 = lon_lat_to_local_meters(site.lon, site.lat, lon0, lat0, planet_r);
            let p1 = lon_lat_to_local_meters(site.lon, site.lat, lon1, lat1, planet_r);
            if is_incident_spur && fmg_js::max(math::hypot2(p0[0], p0[1]), math::hypot2(p1[0], p1[1])) < 55.0 {
                k += 2;
                continue;
            }
            let seg = [p0[0], p0[1], p1[0], p1[1], clear];
            site_corridors.push(seg);
            if !is_incident_spur {
                site_road_corridors.push(seg);
            }
            k += 2;
        }
    }
    // Offset IDs cleanly per site so tile features have stable unique IDs
    let id_base = site.id * 1000;
    RuralSiteGeometry {
        state,
        site,
        rng,
        style_idx,
        biome,
        temp_c,
        precip,
        ang,
        cos_a,
        sin_a,
        r,
        fence_mat,
        ward_id,
        ground_areas: Vec::new(),
        water_areas: Vec::new(),
        water_lines: Vec::new(),
        streets: Vec::new(),
        walls: Vec::new(),
        buildings: Vec::new(),
        labels: Vec::new(),
        planet_r,
        local_land_rings,
        local_lake_rings,
        site_corridors,
        site_road_corridors,
        local_river_runs,
        local_river_polys,
        id_base,
        g_id: id_base + 1,
        w_id: id_base + 200,
        s_id: id_base + 300,
        wall_id: id_base + 400,
        b_id: id_base + 500,
        site_type_label: "",
        primary_good: None,
    }
}

impl<'a> RuralSiteGeometry<'a> {
    #[allow(clippy::too_many_arguments)]
    pub fn push_ground(
        &mut self,
        raw_pts: &[Pt],
        kind: CityGroundKind,
        tone: f64,
        _min_zoom: f64,
        detail_label: Option<&str>,
        produce_good: Option<TradeGood>,
        parcel_form: Option<&str>,
    ) {
        let Some(clean) = ensure_closed_unique_ring(raw_pts, 8.0) else {
            return;
        };
        let id = self.g_id;
        self.g_id += 1;
        self.ground_areas.push(CityGroundArea {
            id,
            kind,
            ward_id: self.ward_id.clone(),
            ring: encode_meter_ring(&clean),
            holes: None,
            tone: (fmg_js::to_int32(tone) & 3) as u32,
            min_zoom: 7,
            style_index: Some(self.style_idx),
            detail_label: Some(detail_label.map(str::to_owned)),
            parcel_form: Some(parcel_form.map(str::to_owned)),
            produce_good: Some(produce_good),
        });
    }

    pub fn push_water_area(&mut self, raw_pts: &[Pt], kind: CityWaterKind, _min_zoom: f64) {
        let Some(clean) = ensure_closed_unique_ring(raw_pts, 4.0) else {
            return;
        };
        let id = self.w_id;
        self.w_id += 1;
        self.water_areas.push(CityWaterArea { id, kind, ring: encode_meter_ring(&clean), holes: None, min_zoom: 7 });
    }

    pub fn push_water_line(&mut self, pts: &[Pt], kind: CityWaterKind, width_meters: f64, _min_zoom: f64) {
        if pts.len() < 2 {
            return;
        }
        let id = self.w_id;
        self.w_id += 1;
        self.water_lines.push(CityWaterLine { id, kind, coords: encode_meter_polyline(pts), width_meters, min_zoom: 7 });
    }

    pub fn push_lane(&mut self, pts: &[Pt], width_meters: f64, _min_zoom: f64) {
        if pts.len() < 2 {
            return;
        }
        let id = self.s_id;
        self.s_id += 1;
        self.streets.push(CityStreetSegment {
            id,
            tier: CityStreetTier::Alley,
            coords: encode_meter_polyline(pts),
            width_meters,
            min_zoom: 7,
            rail_crossing: None,
            freight: None,
            rail_bridge: None,
        });
    }

    pub fn push_enclosure(&mut self, ring_pts: &[Pt], thickness_meters: f64, _min_zoom: f64) {
        if ring_pts.len() < 3 {
            return;
        }
        let mut closed: Vec<Pt> = Vec::with_capacity(ring_pts.len() + 1);
        closed.extend_from_slice(ring_pts);
        closed.push(ring_pts[0]);
        let id = self.wall_id;
        self.wall_id += 1;
        self.walls.push(CityWallSegment {
            id,
            coords: encode_meter_polyline(&closed),
            material: self.fence_mat,
            thickness_meters,
            enclosure_rank: 0,
            min_zoom: 7,
            style_index: Some(self.style_idx),
            ruined: None,
        });
    }
}
