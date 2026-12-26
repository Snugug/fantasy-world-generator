//! Standalone countryside `RuralSite` realization into upload-once GPU scenes (`z >= 9`),
//! matching `packages/tiles/src/city-tile/emit-peri-urban-and-rural-sites.ts`.

use crate::bakeoff_tiles::GlyphRun;
use super::city_scene::{ShadowClassRange, CITY_SHADOW_OFFSET_PER_CLASS_M};
use super::city_scene_details::{
    push_closed_ring, BUILDING_OUTLINE_WIDTH_M, LINE_KIND_BUILDING_OUTLINE, LINE_KIND_COURTYARD_OUTLINE, RingStroke,
};
use super::city_scene_lines::{flush_local_lines, LocalQueuedLine};
use super::city_scene_polys::{push_buildings_bucketed, LocalPolyAcc, PolyScratch};
use super::label_mesh::{measure_text, sort_label_records, GlyphMeshBuilder};
use super::labels::{GpuLabelRecord, SYMBOL_KIND_TEXT};
use super::studio_layers::StudioLayerId;
use crate::bakeoff_tiles::city_codes::{
    ground_role_code, project_quantized_into, street_draw_order, wall_line_kind, water_role_code,
    LINE_KIND_DIRT_TRACK, LINE_KIND_WATER,
};
use crate::bakeoff_tiles::rayon_once::RayonOnceCell;
use crate::bakeoff_tiles::spatial_grid::MercatorCsrGrid;
use crate::bakeoff_tiles::{GlyphMetricsTable, RawMesh};
use crate::core::city_geometry::CityMicroLabel;
use crate::core::geo::{deg_to_rad, lon_lat_to_mercator_normalized, rad_to_deg};
use crate::core::{RealizedRuralSiteGeometry, RuralSite, WorldState};
use crate::gen::rural_site_geometry::synthesize_rural_site_geometry;
use crate::loaded_world::LoadedWorld;
use rustc_hash::FxHashMap;
use std::sync::Arc;

/// Pre-indexed countryside `RuralSite` bounding box for fast Mercator spatial queries (`z >= 9`).
#[derive(Clone, Debug)]
pub struct IndexedRuralSite {
    pub index: usize,
    pub id: u32,
    pub lon: f64,
    pub lat: f64,
    pub min_nx: f64,
    pub min_ny: f64,
    pub max_nx: f64,
    pub max_ny: f64,
    pub radius_meters: f64,
}

/// Complete upload-once GPU scene for one standalone countryside `RuralSite` complex (`z >= 9`).
#[derive(Clone, Debug)]
pub struct RuralSiteGpuScene {
    pub site_index: usize,
    pub site_id: u32,
    pub origin_nx: f64,
    pub origin_ny: f64,
    pub merc_per_meter: f64,
    pub min_nx: f32,
    pub min_ny: f32,
    pub max_nx: f32,
    pub max_ny: f32,
    pub shadow_offset_local: f32,
    pub city_ground: RawMesh,
    pub city_water: RawMesh,
    pub city_buildings: RawMesh,
    pub shadow_ranges: [ShadowClassRange; 4],
    pub city_streets: Vec<f32>,
    pub city_walls: Vec<f32>,
    pub city_details: Vec<f32>,
    pub micro_labels: Vec<GpuLabelRecord>,
    pub micro_label_mesh: RawMesh,
}

/// Spatial index + lock-free lazy `RayonOnceCell` slots for all standalone `RuralSite`s.
pub struct RuralSiteCache {
    pub sites: Vec<IndexedRuralSite>,
    pub grid: MercatorCsrGrid,
    scenes: Vec<RayonOnceCell<Option<Arc<RuralSiteGpuScene>>>>,
}

fn index_rural_site(index: usize, site: &RuralSite, radius_m: f64) -> IndexedRuralSite {
    let cos_lat = deg_to_rad(site.lat).cos().max(0.05);
    let pad_m = (site.radius_meters * 1.65).max(360.0);
    let pad_lat = rad_to_deg(pad_m / radius_m);
    let pad_lon = rad_to_deg(pad_m / (radius_m * cos_lat));
    let [min_nx, min_ny] = lon_lat_to_mercator_normalized(site.lon - pad_lon, site.lat + pad_lat);
    let [max_nx, max_ny] = lon_lat_to_mercator_normalized(site.lon + pad_lon, site.lat - pad_lat);
    IndexedRuralSite {
        index, id: site.id, lon: site.lon, lat: site.lat, min_nx, min_ny, max_nx, max_ny,
        radius_meters: site.radius_meters,
    }
}

impl RuralSiteCache {
    pub fn build(state: &WorldState) -> Self {
        let radius_m = state.meta.planet_radius_meters;
        let sites: Vec<IndexedRuralSite> = state
            .rural_sites
            .as_deref()
            .unwrap_or(&[])
            .iter()
            .enumerate()
            .map(|(i, s)| index_rural_site(i, s, radius_m))
            .collect();
        let grid = MercatorCsrGrid::build(sites.len(), |i| [sites[i].min_nx, sites[i].min_ny, sites[i].max_nx, sites[i].max_ny]);
        let scenes = (0..sites.len()).map(|_| RayonOnceCell::new()).collect();
        Self { sites, grid, scenes }
    }

    pub fn resolve(&self, world: &LoadedWorld, atlas: &GlyphMetricsTable, index: usize) -> Option<Arc<RuralSiteGpuScene>> {
        let slot = self.scenes.get(index)?;
        slot.get_or_init(|| RuralSiteGpuScene::compile(world, atlas, index).map(Arc::new))
            .as_ref()
            .map(Arc::clone)
    }

    #[inline]
    pub fn is_compiled(&self, index: usize) -> bool {
        self.scenes.get(index).is_some_and(|slot| slot.get().is_some())
    }
}

fn build_rural_polygons(r_geom: &RealizedRuralSiteGeometry) -> (RawMesh, RawMesh, RawMesh, [ShadowClassRange; 4]) {
    let style = r_geom.style_index;
    let empty_wards = FxHashMap::default();
    let mut sc = PolyScratch::default();
    let (mut ground, mut water) = (LocalPolyAcc::default(), LocalPolyAcc::default());
    let mut b_shadow: [LocalPolyAcc; 4] = std::array::from_fn(|_| LocalPolyAcc::default());

    for g in &r_geom.ground_areas {
        let gs = g.style_index.unwrap_or(style);
        let min_z = g.min_zoom.max(10);
        let attrs = [(2_000_000 + g.id) as f32, gs as f32, ground_role_code(g.kind), (min_z * 10 + (g.tone & 3)) as f32];
        ground.push_ring(&g.ring[..], g.holes.as_ref(), attrs, &mut sc);
    }
    for wa in &r_geom.water_areas {
        let min_z = wa.min_zoom.max(10);
        let attrs = [(2_100_000 + wa.id) as f32, style as f32, water_role_code(wa.kind), (min_z * 10) as f32];
        water.push_ring(&wa.ring[..], wa.holes.as_ref(), attrs, &mut sc);
    }
    push_buildings_bucketed(&r_geom.buildings, 2_500_000, false, style, &empty_wards, &mut b_shadow, &mut sc);

    let mut buildings = LocalPolyAcc::default();
    let mut shadow_ranges = [ShadowClassRange::default(); 4];
    for cls in 0..4 {
        let first_index = buildings.index_len();
        buildings.append(&b_shadow[cls]);
        let index_count = buildings.index_len() - first_index;
        shadow_ranges[cls] = ShadowClassRange {
            height_class: (cls + 1) as u8,
            offset_local: CITY_SHADOW_OFFSET_PER_CLASS_M * (cls + 1) as f32,
            first_index,
            index_count,
        };
    }
    (ground.into_raw(), water.into_raw(), buildings.into_raw(), shadow_ranges)
}

fn build_rural_lines(r_geom: &RealizedRuralSiteGeometry) -> (Vec<f32>, Vec<f32>, Vec<f32>) {
    let style = r_geom.style_index;
    let (mut streets, mut walls, mut details) = (Vec::new(), Vec::new(), Vec::new());
    let mut buf = Vec::with_capacity(64);

    for wl in &r_geom.water_lines {
        project_quantized_into(&wl.coords[..], 0.0, 0.0, 1.0, &mut buf);
        streets.push(LocalQueuedLine {
            order: street_draw_order(LINE_KIND_WATER), fid: (2_200_000 + wl.id) as f32, cat: style as f32,
            width_m: wl.width_meters.max(1.2), kind: f64::from(LINE_KIND_WATER),
            min_zoom: wl.min_zoom.saturating_sub(1).max(9), start_dist_m: 0.0, pts: buf.clone(),
        });
    }
    for st in &r_geom.streets {
        project_quantized_into(&st.coords[..], 0.0, 0.0, 1.0, &mut buf);
        streets.push(LocalQueuedLine {
            order: 3, fid: (2_300_000 + st.id) as f32, cat: style as f32,
            width_m: st.width_meters.max(0.8), kind: f64::from(LINE_KIND_DIRT_TRACK),
            min_zoom: st.min_zoom.saturating_sub(1).max(9), start_dist_m: 0.0, pts: buf.clone(),
        });
    }
    for enc in &r_geom.walls {
        project_quantized_into(&enc.coords[..], 0.0, 0.0, 1.0, &mut buf);
        let kind = wall_line_kind(enc.material, enc.ruined.unwrap_or(false), enc.enclosure_rank);
        walls.push(LocalQueuedLine {
            order: 0, fid: (2_400_000 + enc.id) as f32, cat: enc.style_index.unwrap_or(style) as f32,
            width_m: enc.thickness_meters, kind: f64::from(kind),
            min_zoom: enc.min_zoom.saturating_sub(1).max(9), start_dist_m: 0.0, pts: buf.clone(),
        });
    }
    for b in &r_geom.buildings {
        let bs = b.style_index.unwrap_or(style);
        let min_z = b.min_zoom.saturating_sub(1).max(10);
        push_closed_ring(
            &mut details,
            RingStroke {
                fid: (2_500_000 + b.id) as f32, style: bs, width_m: BUILDING_OUTLINE_WIDTH_M,
                kind: LINE_KIND_BUILDING_OUTLINE, min_zoom: min_z,
            },
            &b.ring[..], &mut buf,
        );
        if let Some(Some(ref holes)) = b.holes {
            for h in holes {
                push_closed_ring(
                    &mut details,
                    RingStroke {
                        fid: (2_500_000 + b.id) as f32, style: bs, width_m: BUILDING_OUTLINE_WIDTH_M * 0.85,
                        kind: LINE_KIND_COURTYARD_OUTLINE, min_zoom: min_z,
                    },
                    &h[..], &mut buf,
                );
            }
        }
    }
    (flush_local_lines(streets, true), flush_local_lines(walls, false), flush_local_lines(details, false))
}

fn build_rural_micro_labels(
    labels: &[CityMicroLabel],
    origin_nx: f64,
    origin_ny: f64,
    merc_per_meter: f64,
    atlas: &GlyphMetricsTable,
) -> (Vec<GpuLabelRecord>, RawMesh) {
    let mut builder = GlyphMeshBuilder::default();
    let mut records = Vec::with_capacity(labels.len());
    for lbl in labels {
        if lbl.text.is_empty() { continue; }
        let text = lbl.text.to_uppercase();
        let (fs, halo, tracking) = (15.5_f64, 2.8_f32, 1.8_f64);
        let rx = lbl.x_meters as f32;
        let ry = (-lbl.y_meters) as f32;
        let nx = (origin_nx + lbl.x_meters * merc_per_meter) as f32;
        let ny = (origin_ny - lbl.y_meters * merc_per_meter) as f32;
        let adv = measure_text(&text, atlas, fs, tracking);
        let (first_index, index_count) =
            builder.push_text_run(
                atlas, [rx, ry],
                GlyphRun { text: &text, start_x: -adv * 0.5, baseline_y: fs * 0.34, font_size: fs, tracking },
                [fs as f32, halo, lbl.priority as f32, 20.0],
            );
        if index_count > 0 {
            records.push(GpuLabelRecord {
                anchor_nx: nx, anchor_ny: ny,
                half_w_px: (adv * 0.5 + 8.0) as f32, half_h_px: (fs * 0.65 + 5.0) as f32,
                priority: lbl.priority as f32, min_zoom: lbl.min_zoom.max(14) as f32, max_zoom: 22.0,
                category: 20, first_index, index_count, is_ocean_pass: 0,
                layer_id: StudioLayerId::CityMicroLabels as u32, entity_id: 2_600_000 + lbl.id,
                symbol_kind: SYMBOL_KIND_TEXT, _pad0: 0, _pad1: 0,
            });
        }
    }
    sort_label_records(&mut records);
    (records, builder.into_raw())
}

impl RuralSiteGpuScene {
    /// Lazily synthesizes and compiles one standalone `RuralSite` into a GPU scene.
    pub fn compile(world: &LoadedWorld, atlas: &GlyphMetricsTable, site_index: usize) -> Option<Self> {
        let site = world.state.rural_sites.as_deref()?.get(site_index)?;
        let r_geom = synthesize_rural_site_geometry(&world.state, site);
        let [origin_nx, origin_ny] = lon_lat_to_mercator_normalized(site.lon, site.lat);
        let cos_lat = deg_to_rad(site.lat).cos().max(1e-4);
        let merc_per_meter = 1.0 / (2.0 * std::f64::consts::PI * world.state.meta.planet_radius_meters * cos_lat);
        let [min_x, min_y, max_x, max_y] = r_geom.bounds_meters;
        let (city_ground, city_water, city_buildings, shadow_ranges) = build_rural_polygons(&r_geom);
        let (city_streets, city_walls, city_details) = build_rural_lines(&r_geom);
        let (micro_labels, micro_label_mesh) =
            build_rural_micro_labels(&r_geom.labels, origin_nx, origin_ny, merc_per_meter, atlas);

        Some(Self {
            site_index,
            site_id: site.id,
            origin_nx,
            origin_ny,
            merc_per_meter,
            min_nx: (origin_nx + min_x * merc_per_meter) as f32,
            min_ny: (origin_ny - max_y * merc_per_meter) as f32,
            max_nx: (origin_nx + max_x * merc_per_meter) as f32,
            max_ny: (origin_ny - min_y * merc_per_meter) as f32,
            shadow_offset_local: CITY_SHADOW_OFFSET_PER_CLASS_M,
            city_ground,
            city_water,
            city_buildings,
            shadow_ranges,
            city_streets,
            city_walls,
            city_details,
            micro_labels,
            micro_label_mesh,
        })
    }
}
