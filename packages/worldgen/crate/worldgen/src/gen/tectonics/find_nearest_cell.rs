//! Find nearest cell (`TectonicTopologyFindNearestCell`, `tectonic_topology_find_nearest_cell`) for tectonics.

use super::build_regime_plates::{build_regime_plates, RegimePlates};
use super::build_warp_grid::{build_warp_grid, tectonic_regime, Hotspot, InternalPlate, TectonicRegimeConfig, WarpGrid};
use super::extract_tectonic_boundaries::eval_plate_partition;
use super::generate_tectonic_topology::GenerateTectonicTopologyArgs;
use super::plate_boundaries::{plate_boundary_fields, BoundaryFields, PlateLayout};
use super::sculpt_volcano::VolcanoAnchor;
use super::volcano_plates::VolcanoRegime;
use crate::core::{create_prng, derive_seed, LandmassTemplate, MeshGraph, Prng, TectonicCrustKind};
use crate::gen::mesh::{format_id_of, landmass_orientation, sheet_spans};
use crate::gen::noise::{create_noise_2d, Noise2D};
use rustc_hash::FxHashSet;

pub use super::add_plate::pair_key;

pub struct TectonicTopologyFindNearestCell<'g, 'm> {
    pub args: GenerateTectonicTopologyArgs<'g, 'm>,
    pub tpl: LandmassTemplate,
    pub regime: &'static TectonicRegimeConfig,
    pub mesh: &'m MeshGraph,
    pub n: usize,
    pub span_x: f64,
    pub span_y: f64,
    pub rng: Prng,
    pub name_rng: Prng,
    pub noise: Noise2D,
    pub detail_noise: Noise2D,
    pub warp: WarpGrid,
    pub plates: Vec<InternalPlate>,
    pub hotspots: Vec<Hotspot>,
    pub flip_x: bool,
    pub flip_y: bool,
    pub divergent_pairs: FxHashSet<u32>,
    pub cell_x: Vec<f32>,
    pub cell_y: Vec<f32>,
    pub cell_u: Vec<f32>,
    pub cell_v: Vec<f32>,
    pub plate_cells: Vec<Vec<usize>>,
    /// The plate boundaries and the geological fields propagated from them.
    pub fields: BoundaryFields,
    pub hop_scale: f64,
    pub blob_power: f64,
    pub cont_blob_power: f64,
    pub shelf_blob_power: f64,
    pub island_blob_power: f64,
    pub line_power: f64,
    pub bfs_stamp: Vec<u32>,
    pub bfs_change: Vec<f32>,
    bfs_run_id: u32,
    /// Mask of cells blocking strait crossings during continental ridge sculpting.
    pub continents_strait_block: Option<Vec<u8>>,
    /// Geomorphic regime and sculpted edifice anchors for the `volcano` template.
    pub volcano_regime: Option<VolcanoRegime>,
    pub volcano_anchors: Vec<VolcanoAnchor>,
}

/// Each cell's canonical position: `(cell_u, cell_v)` in the unit square (flipped as the plates
/// ask) and `(cell_x, cell_y)` scaled into the landmass's native `[0, span_x] × [0, span_y]` box.
struct CellFrame {
    cell_x: Vec<f32>,
    cell_y: Vec<f32>,
    cell_u: Vec<f32>,
    cell_v: Vec<f32>,
}

fn cell_frame(raw_nx: &[f32], raw_ny: &[f32], n: usize, span_x: f64, span_y: f64, flip_x: bool, flip_y: bool) -> CellFrame {
    let mut f = CellFrame { cell_x: vec![0f32; n], cell_y: vec![0f32; n], cell_u: vec![0f32; n], cell_v: vec![0f32; n] };
    for c in 0..n {
        let u = if flip_x { 1.0 - raw_nx[c] as f64 } else { raw_nx[c] as f64 };
        let v = if flip_y { 1.0 - raw_ny[c] as f64 } else { raw_ny[c] as f64 };
        f.cell_u[c] = u as f32;
        f.cell_v[c] = v as f32;
        f.cell_x[c] = (u * span_x) as f32;
        f.cell_y[c] = (v * span_y) as f32;
    }
    f
}

/// The cells of each plate (by plate id), and masks of the cells on continental and on oceanic
/// plates; writes each cell's plate id.
struct PlateAssignment {
    plate_cells: Vec<Vec<usize>>,
    cont_plate_mask: Vec<u8>,
    ocean_plate_mask: Vec<u8>,
}

/// 1. Assigns tectonic plates to all Voronoi cells.
fn assign_plates(plate_id_arr: &mut [u8], f: &CellFrame, plates: &[InternalPlate], warp: &WarpGrid) -> PlateAssignment {
    let n = f.cell_x.len();
    let mut a = PlateAssignment { plate_cells: vec![Vec::new(); plates.len() + 1], cont_plate_mask: vec![0u8; n], ocean_plate_mask: vec![0u8; n] };
    for c in 0..n {
        let part = eval_plate_partition(f.cell_x[c] as f64, f.cell_y[c] as f64, plates, warp);
        let pid = plates[part.best_idx].id;
        plate_id_arr[c] = pid as u8;
        a.plate_cells[pid as usize].push(c);
        if plates[part.best_idx].crust_kind == TectonicCrustKind::Continental {
            a.cont_plate_mask[c] = 1;
        } else {
            a.ocean_plate_mask[c] = 1;
        }
    }
    a
}

/// Starts with a gentle deep abyssal ocean floor (3..5) so shelves emerge organically from BFS decay.
fn abyssal_floor(h: &mut [f32], f: &CellFrame, noise: &Noise2D) {
    for c in 0..f.cell_x.len() {
        h[c] = (3.2 + noise.fbm(f.cell_x[c] as f64 * 2.8 + 4.2, f.cell_y[c] as f64 * 2.8 - 6.1, 2) * 1.4) as f32;
    }
}

/// The blob powers of the BFS sculptor at this cell count: `[hop_scale, blob, continent, shelf,
/// island, line]`.
fn sculptor_powers(n: usize) -> [f64; 6] {
    let hop_scale = (5000.0 / f64::max(500.0, n as f64)).sqrt();
    [
        hop_scale,
        f64::powf(0.968, hop_scale),
        f64::powf(0.956, hop_scale),
        f64::powf(0.938, hop_scale),
        f64::powf(0.930, hop_scale),
        f64::powf(0.85, hop_scale),
    ]
}

/// Initializes the tectonic topology working context: plate partition, boundary fields, and abyssal floor.
pub fn tectonic_topology_find_nearest_cell<'g, 'm>(args: GenerateTectonicTopologyArgs<'g, 'm>) -> TectonicTopologyFindNearestCell<'g, 'm> {
    let meta = args.meta;
    let tpl = meta.params.template;
    let regime = tectonic_regime(tpl);
    let mesh: &'m MeshGraph = args.gen.mesh;
    let n = mesh.cell_count as usize;
    let (span_x, span_y) = sheet_spans(format_id_of(meta), landmass_orientation(meta));
    let mut rng = create_prng(derive_seed(meta.world_seed as f64, "stage:tectonics"));
    let name_rng = create_prng(derive_seed(meta.world_seed as f64, "stage:tectonics-names"));
    let noise = create_noise_2d(derive_seed(meta.world_seed as f64, "stage:tectonics-noise"));
    let detail_noise = create_noise_2d(derive_seed(meta.world_seed as f64, "stage:tectonics-detail"));
    let warp = build_warp_grid(span_x, span_y, &noise);
    let RegimePlates { plates, mut hotspots, flip_x, flip_y, divergent_pairs, volcano_regime, .. } = build_regime_plates(tpl, span_x, span_y, &mut rng);
    let frame = cell_frame(&args.gen.raw_nx, &args.gen.raw_ny, n, span_x, span_y, flip_x, flip_y);
    for hs in hotspots.iter_mut() {
        hs.plate_idx = eval_plate_partition(hs.x, hs.y, &plates, &warp).best_idx;
    }
    abyssal_floor(&mut args.gen.h, &frame, &noise);
    let pa = assign_plates(&mut args.cells.plate_id, &frame, &plates, &warp);
    let CellFrame { cell_x, cell_y, cell_u, cell_v } = frame;
    // 2–3. Classify plate-boundary edges and propagate geodesic geological fields from them
    let is_cont_tpl = tpl == LandmassTemplate::Continents || tpl == LandmassTemplate::Continent;
    let (plate_id, divergent_pairs_ref) = (&args.cells.plate_id[..], &divergent_pairs);
    let layout = PlateLayout { mesh, plates: &plates, plate_id, cell_x: &cell_x, cell_y: &cell_y, divergent_pairs: divergent_pairs_ref, is_cont_tpl };
    let fields = plate_boundary_fields(&layout, regime, &pa.ocean_plate_mask, &pa.cont_plate_mask);
    // 4. Tectonics-Driven FMG Voronoi-BFS Sculptor
    let [hop_scale, blob_power, cont_blob_power, shelf_blob_power, island_blob_power, line_power] = sculptor_powers(n);
    TectonicTopologyFindNearestCell {
        args,
        tpl,
        regime,
        mesh,
        n,
        span_x,
        span_y,
        rng,
        name_rng,
        noise,
        detail_noise,
        warp,
        plates,
        hotspots,
        flip_x,
        flip_y,
        divergent_pairs,
        cell_x,
        cell_y,
        cell_u,
        cell_v,
        plate_cells: pa.plate_cells,
        fields,
        hop_scale,
        blob_power,
        cont_blob_power,
        shelf_blob_power,
        island_blob_power,
        line_power,
        bfs_stamp: vec![0u32; n],
        bfs_change: vec![0f32; n],
        bfs_run_id: 0,
        continents_strait_block: None,
        volcano_regime, volcano_anchors: Vec::new(),
    }
}

impl<'g, 'm> TectonicTopologyFindNearestCell<'g, 'm> {
    /// `nextBfsId()`.
    pub fn next_bfs_id(&mut self) -> u32 {
        self.bfs_run_id += 1;
        if self.bfs_run_id >= 0xfffffff0 {
            self.bfs_stamp.fill(0);
            self.bfs_run_id = 1;
        }
        self.bfs_run_id
    }

    /// `findNearestCell(tx, ty, candidates?)`: brute-force nearest cell in canonical space.
    pub fn find_nearest_cell(&self, tx: f64, ty: f64, candidates: Option<&[usize]>) -> usize {
        let mut best = 0;
        let mut best_d = f64::INFINITY;
        if let Some(cands) = candidates {
            if !cands.is_empty() {
                for &c in cands {
                    let dx = self.cell_x[c] as f64 - tx;
                    let dy = self.cell_y[c] as f64 - ty;
                    let d = dx * dx + dy * dy;
                    if d < best_d {
                        best_d = d;
                        best = c;
                    }
                }
                return best;
            }
        }
        for c in 0..self.n {
            let dx = self.cell_x[c] as f64 - tx;
            let dy = self.cell_y[c] as f64 - ty;
            let d = dx * dx + dy * dy;
            if d < best_d {
                best_d = d;
                best = c;
            }
        }
        best
    }
}
