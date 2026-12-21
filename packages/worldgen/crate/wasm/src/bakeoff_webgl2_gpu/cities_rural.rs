//! Upload-once GPU buffers & lazy manager for standalone countryside `RuralSiteGpuScene`s (`z >= 9`),
//! included by `cities.rs`.

use std::sync::{Arc, Mutex};

use fmg_worldgen::bakeoff_tiles::GlyphMetricsTable;
use fmg_worldgen::bakeoff_world_gpu::{RuralSiteGpuScene, WorldGpuCache};
use fmg_worldgen::loaded_world::LoadedWorld;
use rayon::prelude::*;
use rustc_hash::{FxHashMap, FxHashSet};
use web_sys::{WebGl2RenderingContext as GL, WebGlBuffer, WebGlVertexArrayObject};

use super::upload_city_micro_labels;
use super::super::world_gpu::{GpuLineBuf, GpuPolyMesh};

/// Exact `f64` world-Mercator override AABB for one loaded city (zero 8-city cap, zero `f32` drift).
#[derive(Clone, Copy, Debug)]
pub struct CityOverrideBox {
    pub city_idx: usize,
    pub has_rail: bool,
    pub box_merc: [f64; 4],
    pub origin_nx: f64,
    pub origin_ny: f64,
}

/// Filters `all_boxes` to only those intersecting a world chunk's `[min_nx, min_ny, max_nx, max_ny]`.
pub fn filter_chunk_override_boxes(
    all_boxes: &[CityOverrideBox],
    chunk_bounds_merc: [f64; 4],
    out_merc: &mut Vec<[f64; 4]>,
) {
    out_merc.clear();
    let [cx0, cy0, cx1, cy1] = chunk_bounds_merc;
    for b in all_boxes {
        let [bx0, by0, bx1, by1] = b.box_merc;
        if bx1 >= cx0 && bx0 <= cx1 && by1 >= cy0 && by0 <= cy1 {
            out_merc.push(b.box_merc);
        }
    }
}

/// Upload-once GPU buffers for one standalone countryside `RuralSite` complex (`z >= 9`).
pub struct GpuRuralSite {
    pub scene: Arc<RuralSiteGpuScene>,
    pub city_ground: Option<GpuPolyMesh>,
    pub city_water: Option<GpuPolyMesh>,
    pub city_buildings: Option<GpuPolyMesh>,
    pub city_streets: Option<GpuLineBuf>,
    pub city_walls: Option<GpuLineBuf>,
    pub city_details: Option<GpuLineBuf>,
    pub micro_label_vao: Option<WebGlVertexArrayObject>,
    pub micro_label_vao_tag: u64,
    pub micro_label_vbo: Option<WebGlBuffer>,
    pub gpu_bytes: u64,
}

impl GpuRuralSite {
    pub fn upload(gl: &GL, scene: Arc<RuralSiteGpuScene>, shared_label_ebo: &WebGlBuffer) -> Result<Self, String> {
        let city_ground = GpuPolyMesh::upload(gl, &scene.city_ground)?;
        let city_water = GpuPolyMesh::upload(gl, &scene.city_water)?;
        let city_buildings = GpuPolyMesh::upload(gl, &scene.city_buildings)?;
        let city_streets = GpuLineBuf::upload(gl, &scene.city_streets)?;
        let city_walls = GpuLineBuf::upload(gl, &scene.city_walls)?;
        let city_details = GpuLineBuf::upload(gl, &scene.city_details)?;
        let (micro_label_vao, micro_label_vao_tag, micro_label_vbo, lbl_bytes) =
            upload_city_micro_labels(gl, &scene.micro_label_mesh.vertices, shared_label_ebo)?;

        let mut gpu_bytes = lbl_bytes;
        for p in [&city_ground, &city_water, &city_buildings].into_iter().flatten() { gpu_bytes += p.gpu_bytes; }
        for b in [&city_streets, &city_walls, &city_details].into_iter().flatten() { gpu_bytes += b.gpu_bytes; }

        Ok(Self {
            scene, city_ground, city_water, city_buildings, city_streets, city_walls, city_details,
            micro_label_vao, micro_label_vao_tag, micro_label_vbo, gpu_bytes,
        })
    }

    pub fn dispose(self, gl: &GL) {
        if let Some(m) = self.city_ground { m.dispose(gl); }
        if let Some(m) = self.city_water { m.dispose(gl); }
        if let Some(m) = self.city_buildings { m.dispose(gl); }
        if let Some(l) = self.city_streets { l.dispose(gl); }
        if let Some(l) = self.city_walls { l.dispose(gl); }
        if let Some(l) = self.city_details { l.dispose(gl); }
        if let Some(vao) = self.micro_label_vao { gl.delete_vertex_array(Some(&vao)); }
        if let Some(vbo) = self.micro_label_vbo { gl.delete_buffer(Some(&vbo)); }
    }
}

type ReadyRuralQueue = Arc<Mutex<Vec<(usize, Option<Arc<RuralSiteGpuScene>>)>>>;

pub struct RuralSiteGpuStore {
    uploaded: FxHashMap<usize, Option<GpuRuralSite>>,
    in_flight: FxHashSet<usize>,
    ready: ReadyRuralQueue,
    cand_scratch: Vec<u32>,
}

impl RuralSiteGpuStore {
    pub fn new() -> Self {
        Self {
            uploaded: FxHashMap::default(),
            in_flight: FxHashSet::default(),
            ready: Arc::new(Mutex::new(Vec::new())),
            cand_scratch: Vec::with_capacity(32),
        }
    }

    pub fn drain_ready(&mut self, gl: &GL, shared_label_ebo: &WebGlBuffer, total_gpu_bytes: &mut u64) {
        let batch: Vec<_> = match self.ready.lock() {
            Ok(mut q) if !q.is_empty() => q.drain(..).collect(),
            _ => return,
        };
        for (idx, maybe_scene) in batch {
            self.in_flight.remove(&idx);
            self.upload_slot(gl, idx, maybe_scene, shared_label_ebo, total_gpu_bytes);
        }
    }

    fn upload_slot(
        &mut self,
        gl: &GL,
        idx: usize,
        maybe_scene: Option<Arc<RuralSiteGpuScene>>,
        shared_label_ebo: &WebGlBuffer,
        total_gpu_bytes: &mut u64,
    ) {
        if self.uploaded.contains_key(&idx) { return; }
        let entry = maybe_scene.and_then(|s| GpuRuralSite::upload(gl, s, shared_label_ebo).ok());
        if let Some(ref r) = entry { *total_gpu_bytes += r.gpu_bytes; }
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
        atlas: &Arc<GlyphMetricsTable>,
        world_gpu: &Arc<WorldGpuCache>,
        shared_label_ebo: &WebGlBuffer,
        total_gpu_bytes: &mut u64,
        out_visible: &mut Vec<usize>,
    ) {
        out_visible.clear();
        self.drain_ready(gl, shared_label_ebo, total_gpu_bytes);
        if zoom < 9.0 { return; }
        let [min_nx, min_ny, max_nx, max_ny] = view_bounds;
        world_gpu.rural_sites.grid.collect_sorted([min_nx, min_ny], [max_nx, max_ny], &mut self.cand_scratch);

        let mut missing = Vec::new();
        for i in 0..self.cand_scratch.len() {
            let idx = self.cand_scratch[i] as usize;
            let s = &world_gpu.rural_sites.sites[idx];
            if s.max_nx < min_nx || s.min_nx > max_nx || s.max_ny < min_ny || s.min_ny > max_ny { continue; }
            if self.uploaded.contains_key(&idx) {
                out_visible.push(idx);
            } else if world_gpu.is_rural_site_compiled(idx) {
                let res = world_gpu.resolve_rural_site_scene(world, atlas, idx);
                self.in_flight.remove(&idx);
                self.upload_slot(gl, idx, res, shared_label_ebo, total_gpu_bytes);
                out_visible.push(idx);
            } else if !self.in_flight.contains(&idx) {
                missing.push(idx);
            }
        }
        if missing.is_empty() { return; }
        if allow_sync {
            let compiled: Vec<_> = missing
                .into_par_iter()
                .map(|idx| (idx, world_gpu.resolve_rural_site_scene(world, atlas, idx)))
                .collect();
            for (idx, res) in compiled {
                self.upload_slot(gl, idx, res, shared_label_ebo, total_gpu_bytes);
                out_visible.push(idx);
            }
            return;
        }
        for idx in missing {
            self.in_flight.insert(idx);
            let (w, at, wg, q) = (Arc::clone(world), Arc::clone(atlas), Arc::clone(world_gpu), Arc::clone(&self.ready));
            rayon::spawn(move || {
                let res = wg.resolve_rural_site_scene(&w, &at, idx);
                if let Ok(mut guard) = q.lock() { guard.push((idx, res)); }
            });
        }
    }

    #[inline]
    pub fn get(&self, idx: usize) -> Option<&GpuRuralSite> {
        self.uploaded.get(&idx).and_then(|o| o.as_ref())
    }

    #[inline]
    pub fn pending_count(&self) -> usize {
        self.in_flight.len()
    }

    pub fn dispose(&mut self, gl: &GL) {
        self.in_flight.clear();
        if let Ok(mut q) = self.ready.lock() { q.clear(); }
        for (_, maybe_site) in self.uploaded.drain() {
            if let Some(s) = maybe_site { s.dispose(gl); }
        }
    }
}
