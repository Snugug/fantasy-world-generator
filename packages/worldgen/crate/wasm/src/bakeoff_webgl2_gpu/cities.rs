//! Lazy on-demand per-city & standalone rural-site GPU scene compiler/uploader (`CityGpuManager`,
//! `GpuCity`, `GpuRuralSite`) with unlimited `f64` per-chunk Mercator override box queries.

#[path = "cities_rural.rs"]
mod cities_rural;

pub use cities_rural::{filter_chunk_override_boxes, CityOverrideBox, GpuRuralSite};

use std::sync::{Arc, Mutex};

use cities_rural::RuralSiteGpuStore;
use fmg_worldgen::bakeoff_tiles::{GlyphMetricsTable, SliceTileCache};
use fmg_worldgen::bakeoff_world_gpu::{CityGpuScene, WorldGpuCache};
use fmg_worldgen::loaded_world::LoadedWorld;
use rayon::prelude::*;
use rustc_hash::{FxHashMap, FxHashSet};
use web_sys::{WebGl2RenderingContext as GL, WebGlBuffer, WebGlVertexArrayObject};

use super::gl_helpers::f32_slice_as_bytes;
use super::world_gpu::{configure_symbol_vao, next_gpu_tag, GpuLineBuf, GpuPolyMesh};

/// Upload-once GPU buffers for one settlement (`z = 7..20`).
pub struct GpuCity {
    pub scene: Arc<CityGpuScene>,
    pub city_ground: Option<GpuPolyMesh>,
    pub city_rail_ground: Option<GpuPolyMesh>,
    pub city_water: Option<GpuPolyMesh>,
    pub city_buildings: Option<GpuPolyMesh>,
    pub city_streets: Option<GpuLineBuf>,
    pub city_rail_tracks: Option<GpuLineBuf>,
    pub city_walls: Option<GpuLineBuf>,
    pub city_details: Option<GpuLineBuf>,
    pub city_rail_details: Option<GpuLineBuf>,
    pub city_routes: Option<GpuLineBuf>,
    pub city_rails: Option<GpuLineBuf>,
    pub city_rails_through: Option<GpuLineBuf>,
    pub city_rail_services: Option<GpuLineBuf>,
    pub city_airships: Option<GpuLineBuf>,
    pub city_teleportation: Option<GpuLineBuf>,
    pub micro_label_vao: Option<WebGlVertexArrayObject>,
    pub micro_label_vao_tag: u64,
    pub micro_label_vbo: Option<WebGlBuffer>,
    pub gpu_bytes: u64,
}

impl GpuCity {
    pub fn upload(gl: &GL, scene: Arc<CityGpuScene>, shared_label_ebo: &WebGlBuffer) -> Result<Self, String> {
        let city_ground = GpuPolyMesh::upload(gl, &scene.city_ground)?;
        let city_rail_ground = GpuPolyMesh::upload(gl, &scene.city_rail_ground)?;
        let city_water = GpuPolyMesh::upload(gl, &scene.city_water)?;
        let city_buildings = GpuPolyMesh::upload(gl, &scene.city_buildings)?;
        let city_streets = GpuLineBuf::upload(gl, &scene.city_streets)?;
        let city_rail_tracks = GpuLineBuf::upload(gl, &scene.city_rail_tracks)?;
        let city_walls = GpuLineBuf::upload(gl, &scene.city_walls)?;
        let city_details = GpuLineBuf::upload(gl, &scene.city_details)?;
        let city_rail_details = GpuLineBuf::upload(gl, &scene.city_rail_details)?;
        let city_routes = GpuLineBuf::upload(gl, &scene.city_routes)?;
        let city_rails = GpuLineBuf::upload(gl, &scene.city_rails)?;
        let city_rails_through = GpuLineBuf::upload(gl, &scene.city_rails_through)?;
        let city_rail_services = GpuLineBuf::upload(gl, &scene.city_rail_services)?;
        let city_airships = GpuLineBuf::upload(gl, &scene.city_airships)?;
        let city_teleportation = GpuLineBuf::upload(gl, &scene.city_teleportation)?;

        let (micro_label_vao, micro_label_vao_tag, micro_label_vbo, lbl_bytes) =
            upload_city_micro_labels(gl, &scene.micro_label_mesh.vertices, shared_label_ebo)?;

        let mut gpu_bytes = lbl_bytes;
        for p in [&city_ground, &city_rail_ground, &city_water, &city_buildings].into_iter().flatten() {
            gpu_bytes += p.gpu_bytes;
        }
        for b in [
            &city_streets, &city_rail_tracks, &city_walls, &city_details, &city_rail_details,
            &city_routes, &city_rails, &city_rails_through, &city_rail_services,
            &city_airships, &city_teleportation,
        ]
        .into_iter()
        .flatten()
        {
            gpu_bytes += b.gpu_bytes;
        }

        Ok(Self {
            scene, city_ground, city_rail_ground, city_water, city_buildings,
            city_streets, city_rail_tracks, city_walls, city_details, city_rail_details,
            city_routes, city_rails, city_rails_through, city_rail_services,
            city_airships, city_teleportation,
            micro_label_vao, micro_label_vao_tag, micro_label_vbo, gpu_bytes,
        })
    }

    pub fn dispose(self, gl: &GL) {
        if let Some(m) = self.city_ground { m.dispose(gl); }
        if let Some(m) = self.city_rail_ground { m.dispose(gl); }
        if let Some(m) = self.city_water { m.dispose(gl); }
        if let Some(m) = self.city_buildings { m.dispose(gl); }
        if let Some(l) = self.city_streets { l.dispose(gl); }
        if let Some(l) = self.city_rail_tracks { l.dispose(gl); }
        if let Some(l) = self.city_walls { l.dispose(gl); }
        if let Some(l) = self.city_details { l.dispose(gl); }
        if let Some(l) = self.city_rail_details { l.dispose(gl); }
        if let Some(l) = self.city_routes { l.dispose(gl); }
        if let Some(l) = self.city_rails { l.dispose(gl); }
        if let Some(l) = self.city_rails_through { l.dispose(gl); }
        if let Some(l) = self.city_rail_services { l.dispose(gl); }
        if let Some(l) = self.city_airships { l.dispose(gl); }
        if let Some(l) = self.city_teleportation { l.dispose(gl); }
        if let Some(vao) = self.micro_label_vao { gl.delete_vertex_array(Some(&vao)); }
        if let Some(vbo) = self.micro_label_vbo { gl.delete_buffer(Some(&vbo)); }
    }
}

pub(super) fn upload_city_micro_labels(
    gl: &GL,
    vertices: &[f32],
    shared_ebo: &WebGlBuffer,
) -> Result<(Option<WebGlVertexArrayObject>, u64, Option<WebGlBuffer>, u64), String> {
    if vertices.is_empty() { return Ok((None, 0, None, 0)); }
    let vao = gl.create_vertex_array().ok_or("create_vertex_array (city micro labels) failed")?;
    let vbo = gl.create_buffer().ok_or("create_buffer (city micro label VBO) failed")?;
    let vb = f32_slice_as_bytes(vertices);
    gl.bind_vertex_array(Some(&vao));
    gl.bind_buffer(GL::ARRAY_BUFFER, Some(&vbo));
    gl.buffer_data_with_u8_array(GL::ARRAY_BUFFER, vb, GL::STATIC_DRAW);
    configure_symbol_vao(gl, &vbo, shared_ebo);
    gl.bind_vertex_array(None);
    Ok((Some(vao), next_gpu_tag(), Some(vbo), vb.len() as u64))
}

type ReadyCityQueue = Arc<Mutex<Vec<(usize, Option<Arc<CityGpuScene>>)>>>;

/// Manages lazy on-demand synthesis and upload-once caching of visible `GpuCity` & `GpuRuralSite` scenes.
pub struct CityGpuManager {
    uploaded: FxHashMap<usize, Option<GpuCity>>,
    in_flight: FxHashSet<usize>,
    ready: ReadyCityQueue,
    rural: RuralSiteGpuStore,
    pub shared_label_ebo: WebGlBuffer,
    pub total_gpu_bytes: u64,
    cand_scratch: Vec<u32>,
}

impl CityGpuManager {
    pub fn new(gl: &GL) -> Result<Self, String> {
        let shared_label_ebo = gl.create_buffer().ok_or("create_buffer (city label EBO) failed")?;
        gl.bind_buffer(GL::ELEMENT_ARRAY_BUFFER, Some(&shared_label_ebo));
        gl.buffer_data_with_i32(GL::ELEMENT_ARRAY_BUFFER, 4, GL::STREAM_DRAW);
        Ok(Self {
            uploaded: FxHashMap::default(),
            in_flight: FxHashSet::default(),
            ready: Arc::new(Mutex::new(Vec::new())),
            rural: RuralSiteGpuStore::new(),
            shared_label_ebo,
            total_gpu_bytes: 0,
            cand_scratch: Vec::with_capacity(16),
        })
    }

    /// Drains any background-synthesized cities and rural sites and uploads them to GPU.
    pub fn drain_ready(&mut self, gl: &GL) {
        let batch: Vec<_> = match self.ready.lock() {
            Ok(mut q) if !q.is_empty() => q.drain(..).collect(),
            _ => Vec::new(),
        };
        for (idx, maybe_scene) in batch {
            self.in_flight.remove(&idx);
            self.upload_slot(gl, idx, maybe_scene);
        }
        self.rural.drain_ready(gl, &self.shared_label_ebo, &mut self.total_gpu_bytes);
    }

    fn upload_slot(&mut self, gl: &GL, idx: usize, maybe_scene: Option<Arc<CityGpuScene>>) {
        if self.uploaded.contains_key(&idx) { return; }
        let entry = maybe_scene.and_then(|s| GpuCity::upload(gl, s, &self.shared_label_ebo).ok());
        if let Some(ref c) = entry { self.total_gpu_bytes += c.gpu_bytes; }
        self.uploaded.insert(idx, entry);
    }

    #[allow(clippy::too_many_arguments)]
    pub fn prepare_visible(
        &mut self,
        gl: &GL,
        view_bounds: [f64; 4],
        zoom: f64,
        allow_sync: bool,
        world: &Arc<LoadedWorld>,
        slice_cache: &Arc<SliceTileCache>,
        atlas: &Arc<GlyphMetricsTable>,
        world_gpu: &Arc<WorldGpuCache>,
        out_visible: &mut Vec<usize>,
    ) {
        out_visible.clear();
        self.drain_ready(gl);
        if zoom < 7.0 { return; }
        let [min_nx, min_ny, max_nx, max_ny] = view_bounds;
        slice_cache.grids.settlements.collect_sorted([min_nx, min_ny], [max_nx, max_ny], &mut self.cand_scratch);

        let mut missing = Vec::new();
        for i in 0..self.cand_scratch.len() {
            let idx = self.cand_scratch[i] as usize;
            let s = &slice_cache.settlements[idx];
            if s.max_nx < min_nx || s.min_nx > max_nx || s.max_ny < min_ny || s.min_ny > max_ny { continue; }
            if self.uploaded.contains_key(&idx) {
                out_visible.push(idx);
            } else if world_gpu.is_city_compiled(idx) {
                let res = world_gpu.resolve_city_scene(world, slice_cache, atlas, idx);
                self.in_flight.remove(&idx);
                self.upload_slot(gl, idx, res);
                out_visible.push(idx);
            } else if !self.in_flight.contains(&idx) {
                missing.push(idx);
            }
        }
        self.schedule_missing(gl, missing, allow_sync, world, slice_cache, atlas, world_gpu, out_visible);
    }

    /// Resolves visible standalone `RuralSite` indices intersecting `view_bounds` (`z >= 9`).
    #[allow(clippy::too_many_arguments)]
    pub fn prepare_visible_rural(
        &mut self,
        gl: &GL,
        view_bounds: [f64; 4],
        zoom: f64,
        allow_sync: bool,
        world: &Arc<LoadedWorld>,
        atlas: &Arc<GlyphMetricsTable>,
        world_gpu: &Arc<WorldGpuCache>,
        out_visible_rural: &mut Vec<usize>,
    ) {
        self.rural.prepare_visible(
            gl, view_bounds, zoom, allow_sync, world, atlas, world_gpu,
            &self.shared_label_ebo, &mut self.total_gpu_bytes, out_visible_rural,
        );
    }

    #[allow(clippy::too_many_arguments)]
    fn schedule_missing(
        &mut self,
        gl: &GL,
        missing: Vec<usize>,
        allow_sync: bool,
        world: &Arc<LoadedWorld>,
        slice_cache: &Arc<SliceTileCache>,
        atlas: &Arc<GlyphMetricsTable>,
        world_gpu: &Arc<WorldGpuCache>,
        out_visible: &mut Vec<usize>,
    ) {
        if missing.is_empty() { return; }
        if allow_sync {
            let compiled: Vec<_> = missing
                .into_par_iter()
                .map(|idx| (idx, world_gpu.resolve_city_scene(world, slice_cache, atlas, idx)))
                .collect();
            for (idx, res) in compiled {
                self.upload_slot(gl, idx, res);
                out_visible.push(idx);
            }
            return;
        }
        for idx in missing {
            self.in_flight.insert(idx);
            let (w, sc, at, wg, q) = (
                Arc::clone(world), Arc::clone(slice_cache), Arc::clone(atlas),
                Arc::clone(world_gpu), Arc::clone(&self.ready),
            );
            rayon::spawn(move || {
                let res = wg.resolve_city_scene(&w, &sc, &at, idx);
                if let Ok(mut guard) = q.lock() { guard.push((idx, res)); }
            });
        }
    }

    /// Collects ALL loaded visible cities' exact `[f64; 4]` Mercator override boxes (sorted
    /// rail-connected first, then nearest to `(center_nx, center_ny)` — NO hardcoded 8-city cap!).
    pub fn collect_override_boxes(
        &self,
        visible_cities: &[usize],
        center_nx: f64,
        center_ny: f64,
        out: &mut Vec<CityOverrideBox>,
    ) {
        out.clear();
        for &idx in visible_cities {
            let Some(city) = self.get(idx) else { continue };
            let sc = &city.scene;
            out.push(CityOverrideBox {
                city_idx: idx,
                has_rail: sc.has_rail,
                box_merc: sc.override_box_merc,
                origin_nx: sc.origin_nx,
                origin_ny: sc.origin_ny,
            });
        }
        out.sort_by(|a, b| {
            let da = (a.origin_nx - center_nx).powi(2) + (a.origin_ny - center_ny).powi(2);
            let db = (b.origin_nx - center_nx).powi(2) + (b.origin_ny - center_ny).powi(2);
            b.has_rail.cmp(&a.has_rail).then_with(|| da.total_cmp(&db)).then_with(|| a.city_idx.cmp(&b.city_idx))
        });
    }

    /// Filters `all_boxes` to only those intersecting a world chunk's `[min_nx, min_ny, max_nx, max_ny]`.
    #[inline]
    pub fn filter_chunk_override_boxes(
        all_boxes: &[CityOverrideBox],
        chunk_bounds_merc: [f64; 4],
        out_merc: &mut Vec<[f64; 4]>,
    ) {
        filter_chunk_override_boxes(all_boxes, chunk_bounds_merc, out_merc);
    }

    #[inline]
    pub fn get(&self, idx: usize) -> Option<&GpuCity> {
        self.uploaded.get(&idx).and_then(|o| o.as_ref())
    }

    #[inline]
    pub fn get_rural(&self, idx: usize) -> Option<&GpuRuralSite> {
        self.rural.get(idx)
    }

    #[inline]
    pub fn pending_count(&self) -> usize {
        self.in_flight.len() + self.rural.pending_count()
    }

    pub fn dispose(&mut self, gl: &GL) {
        self.in_flight.clear();
        if let Ok(mut q) = self.ready.lock() { q.clear(); }
        for (_, maybe_city) in self.uploaded.drain() {
            if let Some(c) = maybe_city { c.dispose(gl); }
        }
        self.rural.dispose(gl);
        gl.delete_buffer(Some(&self.shared_label_ebo));
        self.total_gpu_bytes = 0;
    }
}
