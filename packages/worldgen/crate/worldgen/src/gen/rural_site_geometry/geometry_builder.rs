//! Rural site geometry initialization and primitive emitters (ground, water, lanes, enclosures).

use super::fence_material_for_style::fence_material_for_style;
use super::site_scan::{SiteCorridors, SiteScan};
use super::synthesize_rural_site_geometry::{style_index_of, RuralSiteGeometry};
use crate::core::{
    create_prng, derive_seed, encode_meter_polyline, encode_meter_ring, Biome, CityGroundArea, CityGroundKind,
    CityStreetSegment, CityStreetTier, CityWallSegment, CityWaterArea, CityWaterKind, CityWaterLine, RuralSite,
    TradeGood, WorldState,
};
use crate::gen::city::cadastral_fields::resolve_parcel_output_for_label;
use crate::gen::city::geom_helpers::{ensure_closed_unique_ring, Pt};
use crate::gen::city::site_context::get_world_water_index::{get_world_water_index, CachedWorldWaterIndex, CityCaches};
use std::cell::RefCell;
use std::rc::Rc;

/// What a cached water index was built from: the world seed, the river count and the first
/// river's length.
type WaterIndexKey = (u32, usize, usize);

thread_local! {
    static RURAL_WATER_IDX_CACHE: RefCell<Option<(WaterIndexKey, Rc<CachedWorldWaterIndex>)>> =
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

impl<'a> RuralSiteGeometry<'a> {
    /// Initializes rural site geometry state with local water masks (`landmass_polygons`, lakes,
    /// rivers) and passing road/rail corridor clearances.
    pub(super) fn new(state: &'a WorldState, site: &'a RuralSite) -> Self {
        let rng = create_prng(derive_seed(site.site_seed as f64, "rural-site:geom:v1"));
        let style_idx = style_index_of(site.style);
        let cell = site.cell_id as usize;
        let biome_id = state.cells.biome_id.get(cell).map(|&b| b as usize).unwrap_or(6);
        let biome = Biome::ALL.get(biome_id).copied().unwrap_or(Biome::TemperateDeciduousForest);
        let temp_c = state.cells.temp_mean_c.get(cell).map(|&v| v as f64).unwrap_or(12.0);
        let precip = state.cells.precip_mm.get(cell).map(|&v| v as f64).unwrap_or(700.0);
        let ang = site.orientation_rad;
        let cos_a = f64::cos(ang);
        let sin_a = f64::sin(ang);
        let r = crate::math::clamp_nan_hi(site.radius_meters, 140.0, 520.0);
        let fence_mat = fence_material_for_style(site.style);
        let ward_id = format!("rural-{}", site.id);
        let planet_r = state.meta.planet_radius_meters;
        let scan = SiteScan::new(state, site, r);
        let (local_land_rings, local_lake_rings) = scan.local_land_and_lake_rings();
        let water_idx = cached_rural_water_index(state);
        let (local_river_runs, local_river_polys) = scan.local_rivers(&water_idx);
        let SiteCorridors { all: site_corridors, roads: site_road_corridors } = scan.corridors(&local_river_runs);
        // Offset IDs cleanly per site so tile features have stable unique IDs
        let id_base = site.id * 1000;
        Self {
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
        let resolved_good = match detail_label {
            Some(lbl) => resolve_parcel_output_for_label(lbl, produce_good).0,
            None => produce_good,
        };
        let id = self.g_id;
        self.g_id += 1;
        self.ground_areas.push(CityGroundArea {
            id,
            kind,
            ward_id: self.ward_id.clone(),
            ring: encode_meter_ring(&clean),
            holes: None,
            tone: ((tone as i64 as i32) & 3) as u32,
            min_zoom: 7,
            style_index: Some(self.style_idx),
            detail_label: Some(detail_label.map(str::to_owned)),
            parcel_form: Some(parcel_form.map(str::to_owned)),
            produce_good: Some(resolved_good),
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
