//! Implements `generate_topology` for topology.

use super::get_blob_power::{clamp, is_boundary_open};
use super::heightmap_generator::{HeightmapGenerator, ModifyTarget};
use super::elevation_meters::write_elevation_meters;
use super::landlocked_seas::fill_landlocked_seas;
use super::run_template_script::run_template_script;
use crate::core::{
    create_prng, derive_seed, LandmassTemplate as T, MeshGraph, TectonicBoundary, TectonicPlate, Volcano, WorldCells,
    WorldMeta, WorldState,
};
use crate::gen::noise::create_noise_2d;
use crate::gen::tectonics::{
    finalize_tectonic_volcanoes, generate_tectonic_topology, is_tectonic_template, GenerateTectonicTopologyArgs,
};


/// Shifts the heightmap so that between `min_frac` and `max_frac` of the counted cells (all, or
/// all off the map edge when it is closed) are land, aiming 22% inside the range.
fn calibrate_sea_contour(gen: &mut HeightmapGenerator<'_>, mesh: &MeshGraph, min_frac: f64, max_frac: f64, boundary_open: bool) {
    let counted = |c: usize| boundary_open || mesh.cell_boundary_flags[c] != 1;
    let n = mesh.cell_count as usize;
    let land_count = (0..n).filter(|&c| counted(c) && gen.h[c] as f64 >= 20.0).count();
    let frac = land_count as f64 / n as f64;
    if frac >= min_frac && frac <= max_frac {
        return;
    }
    let target_frac =
        if frac < min_frac { min_frac + (max_frac - min_frac) * 0.22 } else { max_frac - (max_frac - min_frac) * 0.22 };
    let mut interior: Vec<f64> = (0..n).filter(|&c| counted(c)).map(|c| gen.h[c] as f64).collect();
    if interior.is_empty() {
        return;
    }
    let len = interior.len() as f64;
    let idx = clamp(((1.0 - target_frac) * len).floor(), 0.0, len - 1.0) as usize;
    let (_, raw_sea_h_ref, _) = interior.select_nth_unstable_by(idx, |a, b| a.total_cmp(b));
    let rescale = SeaRescale::new(*raw_sea_h_ref, boundary_open);
    for (c, h) in gen.h.iter_mut().enumerate().take(n) {
        if counted(c) {
            *h = rescale.apply(*h as f64) as f32;
        }
    }
}

/// How each counted height moves so that the chosen height becomes sea level (20).
enum SeaRescale {
    /// Sea at (nearly) zero: everything above it rises by `shift`.
    Lift { shift: f64 },
    /// A very low sea: land rises by `shift`, water stretches by `ocean_scale`.
    LiftAndStretch { sea_h: f64, shift: f64, ocean_scale: f64 },
    /// Closed-boundary legacy scaling preserved bit-identically when `sea_h` does not create a
    /// rim cliff.
    ClosedLegacy { sea_h: f64, scale: f64 },
    /// Heights up to `sea_h` map linearly onto `[0, 20]` (ocean); heights above `sea_h` map
    /// continuously and monotonically onto `[20, 100]` (land) with zero cliff discontinuity.
    Scale { sea_h: f64, ocean_scale: f64, land_scale: f64 },
}

impl SeaRescale {
    fn new(raw_sea_h: f64, boundary_open: bool) -> Self {
        if raw_sea_h <= 0.05 {
            return Self::Lift { shift: 20.0 - raw_sea_h };
        }
        if raw_sea_h <= 1.5 {
            return Self::LiftAndStretch { sea_h: raw_sea_h, shift: 20.0 - raw_sea_h, ocean_scale: 18.0 / raw_sea_h };
        }
        let sea_h = f64::max(2.0, raw_sea_h);
        if !boundary_open {
            return Self::ClosedLegacy { sea_h, scale: 20.0 / sea_h };
        }
        Self::Scale {
            sea_h,
            ocean_scale: 20.0 / sea_h,
            // Raising sea level shifts land down with slope 1.0 (preserving true terrain slopes
            // and relief without exaggerating mountains); lowering sea level compresses [sea_h, 100]
            // continuously into [20, 100] with zero cliff discontinuity.
            land_scale: f64::min(1.0, 80.0 / f64::max(1.0, 100.0 - sea_h)),
        }
    }

    fn apply(&self, v: f64) -> f64 {
        match *self {
            Self::Lift { shift } => {
                if v > 0.05 {
                    clamp(v + shift, 0.0, 99.0)
                } else {
                    v
                }
            }
            Self::LiftAndStretch { sea_h, shift, ocean_scale } => {
                if v >= sea_h {
                    clamp(v + shift, 0.0, 99.0)
                } else {
                    clamp(v * ocean_scale, 0.0, 18.0)
                }
            }
            Self::ClosedLegacy { sea_h, scale } => {
                if v < sea_h * 1.5 {
                    clamp(v * scale, 0.0, 99.0)
                } else {
                    clamp(v + (20.0 - sea_h) * 0.55, 0.0, 99.0)
                }
            }
            Self::Scale { sea_h, ocean_scale, land_scale } => {
                if v <= sea_h {
                    clamp(v * ocean_scale, 0.0, 20.0)
                } else {
                    clamp(20.0 + (v - sea_h) * land_scale, 20.0, 99.0)
                }
            }
        }
    }
}

fn clean_up_coastline(gen: &mut HeightmapGenerator<'_>, mesh: &MeshGraph) {
    let n = mesh.cell_count as usize;
    for _ in 0..2 {
        let mut next = gen.h.clone();
        for c in 0..n {
            let s = mesh.cell_neighbor_offsets[c] as usize;
            let e = mesh.cell_neighbor_offsets[c + 1] as usize;
            let deg = e - s;
            if deg < 3 {
                continue;
            }
            let mut land_nb = 0;
            for i in s..e {
                if gen.h[mesh.cell_neighbor_ids[i] as usize] as f64 >= 20.0 {
                    land_nb += 1;
                }
            }
            let is_land = gen.h[c] as f64 >= 20.0;
            if is_land && land_nb <= 1 {
                next[c] = 17.0;
            } else if !is_land && mesh.cell_boundary_flags[c] != 1 && deg >= 4 && land_nb + 1 >= deg {
                next[c] = 22.0;
            }
        }
        gen.h.copy_from_slice(&next);
    }

    for _ in 0..6 {
        let mut changed = false;
        for c in 0..n {
            if (gen.h[c] as f64) < 20.0 {
                continue;
            }
            let s = mesh.cell_neighbor_offsets[c] as usize;
            let e = mesh.cell_neighbor_offsets[c + 1] as usize;
            let mut land_nb = 0;
            for i in s..e {
                if gen.h[mesh.cell_neighbor_ids[i] as usize] as f64 >= 20.0 {
                    land_nb += 1;
                }
            }
            if land_nb <= 1 {
                gen.h[c] = 17.0;
                changed = true;
            }
        }
        if !changed {
            break;
        }
    }
}

pub fn generate_topology(state: &mut WorldState) {
    let WorldState { meta, mesh, cells, tectonic_plates, tectonic_boundaries, volcanoes, .. } = state;
    generate_topology_parts(meta, mesh, cells, tectonic_plates, tectonic_boundaries, volcanoes);
}

/// Runs topology generation directly against a borrowed `MeshGraph` and mutable cell/tectonic
/// buffers (used by both full worldgen and full-resolution template previews without cloning mesh).
pub(crate) fn generate_topology_parts(
    meta: &WorldMeta,
    mesh: &MeshGraph,
    cells: &mut WorldCells,
    tectonic_plates: &mut Vec<TectonicPlate>,
    tectonic_boundaries: &mut Vec<TectonicBoundary>,
    volcanoes: &mut Vec<Volcano>,
) {
    let tpl = meta.params.template;
    let boundary_open = is_boundary_open(tpl);

    let rng = create_prng(derive_seed(meta.world_seed as f64, "stage:topology"));
    let micro_noise = create_noise_2d(derive_seed(meta.world_seed as f64, "stage:topology-detail"));

    // Reset tectonic metadata cleanly before generating
    tectonic_plates.clear();
    tectonic_boundaries.clear();
    volcanoes.clear();
    cells.plate_id.fill(0);
    cells.crust_type.fill(0);
    cells.seismic_hazard.fill(0);

    let mut gen = HeightmapGenerator::new(mesh, meta, rng);
    let [min_frac, max_frac] = if is_tectonic_template(tpl) {
        generate_tectonic_topology(GenerateTectonicTopologyArgs {
            cells: &mut *cells,
            tectonic_plates: &mut *tectonic_plates,
            tectonic_boundaries: &mut *tectonic_boundaries,
            volcanoes: &mut *volcanoes,
            gen: &mut gen,
            meta,
        })
    } else {
        run_template_script(&mut gen)
    };
    calibrate_sea_contour(&mut gen, mesh, min_frac, max_frac, boundary_open);
    fill_landlocked_seas(&mut gen, mesh, tpl, &micro_noise);
    shape_coasts(&mut gen, mesh, tpl, boundary_open);
    write_elevation_meters(&gen, mesh, meta, cells, &micro_noise, boundary_open);

    if is_tectonic_template(tpl) {
        finalize_tectonic_volcanoes(meta, mesh, cells, volcanoes);
    }
}

/// Keeps straits and islands of inland seas, sinks a closed map edge, cleans up the coastline,
/// then lowers or raises the land of island templates.
fn shape_coasts(gen: &mut HeightmapGenerator<'_>, mesh: &MeshGraph, tpl: T, boundary_open: bool) {
    if tpl == T::Mediterranean || tpl == T::InlandSea {
        gen.preserve_strait_and_islands();
    }
    if !boundary_open {
        for c in 0..mesh.cell_count as usize {
            if mesh.cell_boundary_flags[c] == 1 {
                gen.h[c] = f64::min(gen.h[c] as f64, 10.0) as f32;
            }
        }
    }
    if !(tpl == T::Atoll && mesh.cell_count < 4000) {
        clean_up_coastline(gen, mesh);
    }
    if tpl == T::Mediterranean || tpl == T::InlandSea {
        gen.preserve_strait_and_islands();
    }
    if tpl == T::LowIsland {
        gen.modify(ModifyTarget::Land, 6.0, 0.78);
    } else if tpl == T::HighIsland {
        gen.modify(ModifyTarget::Land, 6.0, 1.38);
    }
}
