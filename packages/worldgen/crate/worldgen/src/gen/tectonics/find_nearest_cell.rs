//! Port of packages/generator/src/tectonics/find-nearest-cell.ts.
//!
//! The TS splits `generateTectonicTopology` into parts that hand each other their locals and
//! closures. Rust keeps the shared locals in one context, [`TectonicTopologyFindNearestCell`], built
//! here; the closures (`findNearestCell`, `nextBfsId`, and in the other part files `sculptPlateHill`,
//! `sculptPit`, `walkSpine`, `sculptTectonicRidge`) are its methods. `continentsStraitBlock` (from
//! `sculpt-tectonic-ridge.ts`) is a field too, since both later parts read it.

use super::build_regime_plates::build_regime_plates;
use super::build_warp_grid::{
    build_warp_grid, clamp, plate_velocity_at, tectonic_regime, Hotspot, InternalPlate, TectonicRegimeConfig, WarpGrid,
};
use super::extract_tectonic_boundaries::{
    eval_plate_partition, find_shared_voronoi_vertices, propagate_boundary_field, BoundaryEdgeSeg, BoundaryField,
};
use super::generate_tectonic_topology_args::GenerateTectonicTopologyArgs;
use crate::core::{create_prng, derive_seed, get_format_landscape_ratio, LandmassTemplate, MeshGraph, Prng, TectonicBoundaryKind, TectonicCrustKind};
use crate::gen::mesh::format_id_of;
use crate::gen::noise::{create_noise_2d, Noise2D};
use rustc_hash::FxHashSet;

pub use super::add_plate::pair_key;

pub struct TectonicTopologyFindNearestCell<'g, 'm> {
    pub args: GenerateTectonicTopologyArgs<'g, 'm>,
    pub tpl: LandmassTemplate,
    pub regime: &'static TectonicRegimeConfig,
    pub mesh: &'m MeshGraph,
    pub n: usize,
    pub r: f64,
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
    pub boundary_edge_segs: Vec<BoundaryEdgeSeg>,
    pub sub_ocean_field: BoundaryField,
    pub sub_cont_field: BoundaryField,
    pub sub_arc_field: BoundaryField,
    pub collision_field: BoundaryField,
    pub ridge_field: BoundaryField,
    pub rift_field: BoundaryField,
    pub transform_field: BoundaryField,
    pub rift_clear_field: BoundaryField,
    pub hop_scale: f64,
    pub blob_power: f64,
    pub cont_blob_power: f64,
    pub shelf_blob_power: f64,
    pub island_blob_power: f64,
    pub line_power: f64,
    pub bfs_stamp: Vec<u32>,
    pub bfs_change: Vec<f32>,
    bfs_run_id: u32,
    /// `continentsStraitBlock.now` (`sculpt-tectonic-ridge.ts`).
    pub continents_strait_block: Option<Vec<u8>>,
}

#[inline]
fn hypot_or(dx: f64, dy: f64, d: f64) -> f64 {
    let h = crate::math::len2(dx, dy);
    if h == 0.0 || h.is_nan() {
        d
    } else {
        h
    }
}

/// Part of `generateTectonicTopology`: `tpl`, `regime`, `mesh`, `cells`, `n`, `formatId` and what goes with them.
pub fn tectonic_topology_find_nearest_cell<'g, 'm>(args: GenerateTectonicTopologyArgs<'g, 'm>) -> TectonicTopologyFindNearestCell<'g, 'm> {
    let meta = args.meta;
    let tpl = meta.params.template;
    let regime = tectonic_regime(tpl);
    let mesh: &'m MeshGraph = args.gen.mesh;
    let n = mesh.cell_count as usize;
    let r = get_format_landscape_ratio(format_id_of(meta));
    let mut rng = create_prng(derive_seed(meta.world_seed as f64, "stage:tectonics"));
    let name_rng = create_prng(derive_seed(meta.world_seed as f64, "stage:tectonics-names"));
    let noise = create_noise_2d(derive_seed(meta.world_seed as f64, "stage:tectonics-noise"));
    let detail_noise = create_noise_2d(derive_seed(meta.world_seed as f64, "stage:tectonics-detail"));
    let warp = build_warp_grid(r, &noise);
    let rp = build_regime_plates(tpl, r, &mut rng);
    let plates = rp.plates;
    let mut hotspots = rp.hotspots;
    let (flip_x, flip_y, divergent_pairs) = (rp.flip_x, rp.flip_y, rp.divergent_pairs);
    let mut cell_x = vec![0f32; n];
    let mut cell_y = vec![0f32; n];
    let mut cell_u = vec![0f32; n];
    let mut cell_v = vec![0f32; n];
    for c in 0..n {
        let u = if flip_x { 1.0 - args.gen.raw_nx[c] as f64 } else { args.gen.raw_nx[c] as f64 };
        let v = if flip_y { 1.0 - args.gen.raw_ny[c] as f64 } else { args.gen.raw_ny[c] as f64 };
        cell_u[c] = u as f32;
        cell_v[c] = v as f32;
        cell_x[c] = (u * r) as f32;
        cell_y[c] = v as f32;
    }
    for hs in hotspots.iter_mut() {
        hs.plate_idx = eval_plate_partition(hs.x, hs.y, &plates, &warp).best_idx;
    }
    // 1. Assign tectonic plates to all Voronoi cells
    let mut plate_cells: Vec<Vec<usize>> = vec![Vec::new(); plates.len() + 1];
    let mut cont_plate_mask = vec![0u8; n];
    let mut ocean_plate_mask = vec![0u8; n];
    {
        let plate_id_arr = &mut args.cells.plate_id;
        for c in 0..n {
            let part = eval_plate_partition(cell_x[c] as f64, cell_y[c] as f64, &plates, &warp);
            let pid = plates[part.best_idx].id;
            plate_id_arr[c] = pid as u8;
            plate_cells[pid as usize].push(c);
            if plates[part.best_idx].crust_kind == TectonicCrustKind::Continental {
                cont_plate_mask[c] = 1;
            } else {
                ocean_plate_mask[c] = 1;
            }
        }
    }
    // 2. Classify plate-boundary edges and seed geodesic geological fields
    let mut sub_ocean_seeds: Vec<usize> = Vec::new();
    let mut sub_ocean_inten: Vec<f64> = Vec::new();
    let mut sub_override_cont_seeds: Vec<usize> = Vec::new();
    let mut sub_override_cont_inten: Vec<f64> = Vec::new();
    let mut sub_override_ocean_seeds: Vec<usize> = Vec::new();
    let mut sub_override_ocean_inten: Vec<f64> = Vec::new();
    let mut collision_seeds: Vec<usize> = Vec::new();
    let mut collision_inten: Vec<f64> = Vec::new();
    let mut ridge_seeds: Vec<usize> = Vec::new();
    let mut ridge_inten: Vec<f64> = Vec::new();
    let mut rift_seeds: Vec<usize> = Vec::new();
    let mut rift_inten: Vec<f64> = Vec::new();
    let mut transform_seeds: Vec<usize> = Vec::new();
    let mut transform_inten: Vec<f64> = Vec::new();
    let mut rift_clear_seeds: Vec<usize> = Vec::new();
    let mut rift_clear_inten: Vec<f64> = Vec::new();
    let mut boundary_edge_segs: Vec<BoundaryEdgeSeg> = Vec::new();
    let is_cont_tpl = tpl == LandmassTemplate::Continents || tpl == LandmassTemplate::Continent;
    {
        let plate_id_arr = &args.cells.plate_id;
        for u in 0..n {
            let p_u = plate_id_arr[u] as u32;
            let s = mesh.cell_neighbor_offsets[u] as usize;
            let e = mesh.cell_neighbor_offsets[u + 1] as usize;
            for i in s..e {
                let v = mesh.cell_neighbor_ids[i] as usize;
                if v <= u {
                    continue;
                }
                let p_v = plate_id_arr[v] as u32;
                if p_u == p_v {
                    continue;
                }

                let plate_u = &plates[p_u as usize - 1];
                let plate_v = &plates[p_v as usize - 1];
                let mx = 0.5 * (cell_x[u] as f64 + cell_x[v] as f64);
                let my = 0.5 * (cell_y[u] as f64 + cell_y[v] as f64);
                let mut nx = cell_x[v] as f64 - cell_x[u] as f64;
                let mut ny = cell_y[v] as f64 - cell_y[u] as f64;
                let n_len = hypot_or(nx, ny, 1e-6);
                nx /= n_len;
                ny /= n_len;

                let [vx_u, vy_u] = plate_velocity_at(plate_u, mx, my);
                let [vx_v, vy_v] = plate_velocity_at(plate_v, mx, my);
                let dvx = vx_u - vx_v;
                let dvy = vy_u - vy_v;
                let vn = dvx * nx + dvy * ny;
                let vt = (dvx * ny - dvy * nx).abs();

                let plate_cont_u = plate_u.crust_kind == TectonicCrustKind::Continental;
                let plate_cont_v = plate_v.crust_kind == TectonicCrustKind::Continental;
                let both_cont = plate_cont_u && plate_cont_v;

                let kind: TectonicBoundaryKind;
                let intensity: f64;
                let mut overriding_plate_id: Option<u32> = None;

                let is_primary_rift_pair = if is_cont_tpl {
                    both_cont && divergent_pairs.contains(&pair_key(p_u, p_v))
                } else {
                    divergent_pairs.contains(&pair_key(p_u, p_v))
                };
                if is_primary_rift_pair && vn < 0.25 {
                    rift_clear_seeds.extend_from_slice(&[u, v]);
                    rift_clear_inten.extend_from_slice(&[0.88, 0.88]);
                }

                if vn > 0.14 && vn >= vt * 0.55 {
                    intensity = clamp(vn / 1.35, 0.22, 1.0);
                    if both_cont {
                        kind = TectonicBoundaryKind::ConvergentCollision;
                        collision_seeds.extend_from_slice(&[u, v]);
                        collision_inten.extend_from_slice(&[intensity, intensity]);
                    } else {
                        kind = TectonicBoundaryKind::ConvergentSubduction;
                        if plate_cont_u != plate_cont_v {
                            let ov_cell = if plate_cont_u { u } else { v };
                            let sub_cell = if plate_cont_u { v } else { u };
                            overriding_plate_id = Some(plate_id_arr[ov_cell] as u32);
                            sub_override_cont_seeds.push(ov_cell);
                            sub_override_cont_inten.push(intensity);
                            sub_ocean_seeds.push(sub_cell);
                            sub_ocean_inten.push(intensity);
                        } else {
                            let u_overrides = if (p_u + p_v) % 2 == 0 { p_u > p_v } else { p_u < p_v };
                            let ov_cell = if u_overrides { u } else { v };
                            let sub_cell = if u_overrides { v } else { u };
                            overriding_plate_id = Some(plate_id_arr[ov_cell] as u32);
                            sub_override_ocean_seeds.push(ov_cell);
                            sub_override_ocean_inten.push(intensity);
                            sub_ocean_seeds.push(sub_cell);
                            sub_ocean_inten.push(intensity);
                        }
                    }
                } else if vn < -0.14 && -vn >= vt * 0.50 {
                    intensity = clamp(-vn / 1.35, 0.22, 1.0);
                    if both_cont {
                        kind = TectonicBoundaryKind::DivergentRift;
                        rift_seeds.extend_from_slice(&[u, v]);
                        rift_inten.extend_from_slice(&[intensity, intensity]);
                    } else {
                        kind = TectonicBoundaryKind::DivergentRidge;
                        ridge_seeds.extend_from_slice(&[u, v]);
                        ridge_inten.extend_from_slice(&[intensity, intensity]);
                    }
                    if is_primary_rift_pair {
                        rift_clear_seeds.extend_from_slice(&[u, v]);
                        rift_clear_inten.extend_from_slice(&[intensity, intensity]);
                    }
                } else {
                    kind = TectonicBoundaryKind::Transform;
                    intensity = clamp(f64::max(vt, vn.abs()) / 1.35, 0.18, 1.0);
                    transform_seeds.extend_from_slice(&[u, v]);
                    transform_inten.extend_from_slice(&[intensity, intensity]);
                    if is_primary_rift_pair && vn < 0.08 {
                        rift_clear_seeds.extend_from_slice(&[u, v]);
                        let m = f64::max(0.5, intensity);
                        rift_clear_inten.extend_from_slice(&[m, m]);
                    }
                }

                if let Some([va, vb]) = find_shared_voronoi_vertices(mesh, u, v) {
                    boundary_edge_segs.push(BoundaryEdgeSeg {
                        va,
                        vb,
                        plate_a_id: p_u,
                        plate_b_id: p_v,
                        kind,
                        intensity,
                        overriding_plate_id,
                    });
                }
            }
        }
    }

    // 3. Geodesic propagation restricted to relevant tectonic domains
    let om = Some(&ocean_plate_mask[..]);
    let cm = Some(&cont_plate_mask[..]);
    let sub_ocean_field = propagate_boundary_field(mesh, &cell_x, &cell_y, &sub_ocean_seeds, &sub_ocean_inten, 0.11, om);
    let sub_cont_field =
        propagate_boundary_field(mesh, &cell_x, &cell_y, &sub_override_cont_seeds, &sub_override_cont_inten, 0.24, cm);
    let sub_arc_field =
        propagate_boundary_field(mesh, &cell_x, &cell_y, &sub_override_ocean_seeds, &sub_override_ocean_inten, 0.12, om);
    let collision_field = propagate_boundary_field(mesh, &cell_x, &cell_y, &collision_seeds, &collision_inten, 0.22, cm);
    let ridge_field = propagate_boundary_field(mesh, &cell_x, &cell_y, &ridge_seeds, &ridge_inten, 0.24, om);
    let rift_field = propagate_boundary_field(mesh, &cell_x, &cell_y, &rift_seeds, &rift_inten, 0.11, cm);
    let transform_field = propagate_boundary_field(mesh, &cell_x, &cell_y, &transform_seeds, &transform_inten, 0.075, None);
    let rift_clear_field = propagate_boundary_field(
        mesh,
        &cell_x,
        &cell_y,
        &rift_clear_seeds,
        &rift_clear_inten,
        regime.rift_clearance * 1.45,
        None,
    );
    // 4. Tectonics-Driven FMG Voronoi-BFS Sculptor
    let hop_scale = (5000.0 / f64::max(500.0, n as f64)).sqrt();
    let blob_power = f64::powf(0.968, hop_scale);
    let cont_blob_power = f64::powf(0.956, hop_scale);
    let shelf_blob_power = f64::powf(0.938, hop_scale);
    let island_blob_power = f64::powf(0.930, hop_scale);
    let line_power = f64::powf(0.85, hop_scale);
    // Start with gentle deep abyssal ocean floor (3..5) so shelves emerge organically from BFS decay
    for c in 0..n {
        args.gen.h[c] = (3.2 + noise.fbm(cell_x[c] as f64 * 2.8 + 4.2, cell_y[c] as f64 * 2.8 - 6.1, 2) * 1.4) as f32;
    }

    TectonicTopologyFindNearestCell {
        args,
        tpl,
        regime,
        mesh,
        n,
        r,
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
        plate_cells,
        boundary_edge_segs,
        sub_ocean_field,
        sub_cont_field,
        sub_arc_field,
        collision_field,
        ridge_field,
        rift_field,
        transform_field,
        rift_clear_field,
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
