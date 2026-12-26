//! Upload-once per-city GPU scene (`CityGpuScene`) compiled lazily on demand via `OnceLock`
//! when a settlement enters view at `z >= 7`.
//!
//! All polygon & line coordinates are in city-local RTC meters (Y-down, centered at the
//! settlement's `(origin_nx, origin_ny)`), keeping `f32` sub-millimeter accurate up to `z = 20`.
//! `city_buildings` is SINGLE-triangulated with ZERO duplicated shadow triangles — the GPU vertex
//! shader offsets each `shadow_ranges[k]` by `(offset_local, offset_local)` during the shadow pass!

use super::city_scene_details::build_city_detail_lines;
use super::city_scene_lines::{build_city_local_lines, build_city_macro_overrides};
use super::city_scene_polys::build_city_polygons;
use super::label_mesh::build_city_micro_labels;
use super::labels::GpuLabelRecord;
use super::overlay_lines::TELEPORT_SIGIL_RADIUS_M;
use crate::bakeoff_tiles::cache::SliceTileCache;
use crate::bakeoff_tiles::macro_adjust::{THROAT_BEND_MIN_M, THROAT_LEAD_M};
use crate::bakeoff_tiles::{GlyphMetricsTable, RawMesh};
use crate::core::city_geometry::RealizedSettlementGeometry;
use crate::core::geo::{deg_to_rad, lon_lat_to_mercator_normalized};
use crate::loaded_world::LoadedWorld;
use crate::math::len2;
use rustc_hash::FxHashMap;

/// Shadow offset per building height class in city-local meters (`1.8 * height_class`).
pub const CITY_SHADOW_OFFSET_PER_CLASS_M: f32 = 1.8;

/// Contiguous index range inside `CityGpuScene::city_buildings` for one shadow height class (`1..=4`).
/// The GPU shadow pass draws `first_index..first_index+index_count` offsetting vertex `(rx, ry)`
/// by `(+offset_local, +offset_local)` in city-local meters.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct ShadowClassRange {
    pub height_class: u8,
    pub offset_local: f32,
    pub first_index: u32,
    pub index_count: u32,
}

/// Complete upload-once GPU scene for a single settlement (all zoom levels `z = 7..20`).
#[derive(Clone, Debug)]
pub struct CityGpuScene {
    pub settlement_index: usize,
    pub settlement_id: u32,
    pub has_rail: bool,
    pub origin_nx: f64,
    pub origin_ny: f64,
    /// Conversion factor `1.0 / (2 * PI * planet_radius_m * cos(lat))` from local meters to normalized Mercator.
    pub merc_per_meter: f64,
    pub min_nx: f32,
    pub min_ny: f32,
    pub max_nx: f32,
    pub max_ny: f32,
    pub radius_merc: f32,
    /// Base shadow offset per height class in city-local meters (`1.8`).
    pub shadow_offset_local: f32,
    /// Exact `f64` world Mercator AABB `[min_nx, min_ny, max_nx, max_ny]` where city overrides
    /// replace global macro routes/rails/services/airships/teleportation (zero `f32` seam drift).
    pub override_box_merc: [f64; 4],
    // Polygons (city-local RTC meters, 24 B/vert = [rx, ry, fid, style, role, min_zoom*10 + tone])
    pub city_ground: RawMesh,
    pub city_rail_ground: RawMesh,
    pub city_water: RawMesh,
    /// SINGLE-triangulated buildings, landmarks, and fort nodes (NO duplicate shadow geometry).
    pub city_buildings: RawMesh,
    /// Index ranges inside `city_buildings` for GPU-offset shadow passes (height classes 1..=4).
    pub shadow_ranges: [ShadowClassRange; 4],
    // Compact 64 B/seg (16 f32) city-local meter line segments
    pub city_streets: Vec<f32>,
    pub city_rail_tracks: Vec<f32>,
    pub city_walls: Vec<f32>,
    pub city_details: Vec<f32>,
    pub city_rail_details: Vec<f32>,
    pub city_routes: Vec<f32>,
    pub city_rails: Vec<f32>,
    pub city_rails_through: Vec<f32>,
    pub city_rail_services: Vec<f32>,
    pub city_airships: Vec<f32>,
    pub city_teleportation: Vec<f32>,
    // City micro-labels
    pub micro_labels: Vec<GpuLabelRecord>,
    pub micro_label_mesh: RawMesh,
}

fn compute_city_extents(geom: &RealizedSettlementGeometry) -> ([f64; 4], f64) {
    let [mut min_x, mut min_y, mut max_x, mut max_y] = geom.bounds_meters;
    if let Some(ref pu) = geom.peri_urban {
        min_x = min_x.min(pu.bounds_meters[0]);
        min_y = min_y.min(pu.bounds_meters[1]);
        max_x = max_x.max(pu.bounds_meters[2]);
        max_y = max_y.max(pu.bounds_meters[3]);
    }
    let mut override_r = min_x.abs().max(max_x.abs()).max(min_y.abs()).max(max_y.abs());
    let [bx0, by0, bx1, by1] = geom.bounds_meters;
    let center_shift = len2((bx0 + bx1) * 0.5, (by0 + by1) * 0.5);
    if let Some(ref h) = geom.transit_hubs {
        override_r = override_r.max(h.road_hand_off_radius_m);
        if center_shift > 25.0 {
            let core_r = h.road_hand_off_radius_m.min((bx1 - bx0).max(by1 - by0) * 0.46);
            override_r = override_r.max(center_shift + core_r);
        }
        for (hub_opt, def_r) in [
            (h.rail_hub_meters, h.rail_deflect_radius_m),
            (h.harbor_hub_meters, h.harbor_deflect_radius_m),
            (h.skyport_hub_meters, h.skyport_deflect_radius_m),
            (h.teleport_hub_meters, h.teleport_deflect_radius_m),
        ] {
            if let Some([hx, hy]) = hub_opt {
                let h_mag = len2(hx, hy);
                if def_r > 0.0 {
                    override_r = override_r.max(def_r + h_mag + 60.0);
                }
            }
        }
        if let Some([hx, hy]) = h.rail_hub_meters {
            let h_mag = len2(hx, hy);
            let max_t = h.rail_throat_ends_m.a.max(h.rail_throat_ends_m.b).max(0.0);
            let reach = max_t + THROAT_LEAD_M + THROAT_BEND_MIN_M.max(1.5 * max_t);
            override_r = override_r.max(h_mag + reach + 60.0);
        }
        if let Some([tx, ty]) = h.teleport_hub_meters {
            override_r = override_r.max(len2(tx, ty) + TELEPORT_SIGIL_RADIUS_M + 16.0);
        }
        if let Some(Some(ref outline)) = h.rail_station_outline_m {
            for &[x, y] in outline { override_r = override_r.max(len2(x, y) + 16.0); }
        }
        if let Some(Some(ref apps)) = h.rail_approaches {
            for a in &apps.approaches {
                override_r = override_r.max(len2(a.splice_meters[0], a.splice_meters[1]) + 64.0);
                for &[x, y] in &a.pts { override_r = override_r.max(len2(x, y) + 64.0); }
            }
        }
        if let Some(Some(ref rs)) = h.rail_services {
            for p in &rs.paths {
                for &[x, y] in &p.pts { override_r = override_r.max(len2(x, y) + 32.0); }
            }
        }
    }
    ([min_x, min_y, max_x, max_y], (override_r + 128.0).max(512.0))
}

impl CityGpuScene {
    /// Lazily synthesizes & compiles one settlement's complete upload-once GPU scene.
    pub fn compile(
        world: &LoadedWorld,
        slice_cache: &SliceTileCache,
        atlas: &GlyphMetricsTable,
        settlement_index: usize,
    ) -> Option<Self> {
        let s = slice_cache.settlements.get(settlement_index)?;
        let geom = slice_cache.resolve_settlement_geometry(world, settlement_index)?;
        let [origin_nx, origin_ny] = lon_lat_to_mercator_normalized(s.lon, s.lat);
        let cos_lat = deg_to_rad(s.lat).cos().max(1e-4);
        let merc_per_meter = 1.0 / (2.0 * std::f64::consts::PI * world.state.meta.planet_radius_meters * cos_lat);

        let mut ward_styles = FxHashMap::default();
        for w in &geom.wards {
            ward_styles.insert(w.ward_id.clone(), w.style_index.unwrap_or(geom.style_index));
        }

        let ([min_x, min_y, max_x, max_y], override_r_m) = compute_city_extents(&geom);
        let (city_ground, city_rail_ground, city_water, city_buildings, shadow_ranges) =
            build_city_polygons(&geom, &ward_styles);
        let (city_streets, city_rail_tracks, city_walls) = build_city_local_lines(&geom);
        let (city_details, city_rail_details) = build_city_detail_lines(&geom, &ward_styles);
        let (micro_labels, micro_label_mesh) =
            build_city_micro_labels(&geom.labels, origin_nx, origin_ny, merc_per_meter, atlas);
        let ov = build_city_macro_overrides(
            world, slice_cache, s, geom, [origin_nx, origin_ny], merc_per_meter, override_r_m,
        );

        Some(Self {
            settlement_index,
            settlement_id: s.id,
            has_rail: s.has_rail,
            origin_nx,
            origin_ny,
            merc_per_meter,
            min_nx: (origin_nx + min_x * merc_per_meter) as f32,
            min_ny: (origin_ny - max_y * merc_per_meter) as f32,
            max_nx: (origin_nx + max_x * merc_per_meter) as f32,
            max_ny: (origin_ny - min_y * merc_per_meter) as f32,
            radius_merc: (override_r_m * merc_per_meter) as f32,
            shadow_offset_local: CITY_SHADOW_OFFSET_PER_CLASS_M,
            override_box_merc: ov.override_box_merc,
            city_ground,
            city_rail_ground,
            city_water,
            city_buildings,
            shadow_ranges,
            city_streets,
            city_rail_tracks,
            city_walls,
            city_details,
            city_rail_details,
            city_routes: ov.city_routes,
            city_rails: ov.city_rails,
            city_rails_through: ov.city_rails_through,
            city_rail_services: ov.city_rail_services,
            city_airships: ov.city_airships,
            city_teleportation: ov.city_teleportation,
            micro_labels,
            micro_label_mesh,
        })
    }
}
