//! Port of packages/generator/src/topology/generate-topology.ts.
//!
//! `PreviewCacheEntry` / `previewMeshCache` belong to the template preview renderer, which is not
//! ported.

use super::get_blob_power::{clamp, is_boundary_open};
use super::heightmap_generator::{HeightmapGenerator, ModifyTarget};
use super::run_template_script::run_template_script;
use crate::core::{create_prng, derive_seed, LandmassTemplate as T, MeshGraph, WorldMeta, WorldState, PIN_ELEVATION};
use crate::gen::noise::create_noise_2d;
use crate::gen::tectonics::generate_tectonic_topology_args::GenerateTectonicTopologyArgs;
use crate::gen::tectonics::{finalize_tectonic_volcanoes, generate_tectonic_topology, is_tectonic_template};


fn calibrate_sea_contour(gen: &mut HeightmapGenerator<'_>, mesh: &MeshGraph, min_frac: f64, max_frac: f64, boundary_open: bool) {
    let n = mesh.cell_count as usize;
    let mut land_count = 0usize;
    for c in 0..n {
        if !boundary_open && mesh.cell_boundary_flags[c] == 1 {
            continue;
        }
        if gen.h[c] as f64 >= 20.0 {
            land_count += 1;
        }
    }
    let frac = land_count as f64 / n as f64;
    if frac >= min_frac && frac <= max_frac {
        return;
    }

    let target_frac =
        if frac < min_frac { min_frac + (max_frac - min_frac) * 0.22 } else { max_frac - (max_frac - min_frac) * 0.22 };
    let mut interior: Vec<f64> = Vec::new();
    for c in 0..n {
        if !boundary_open && mesh.cell_boundary_flags[c] == 1 {
            continue;
        }
        interior.push(gen.h[c] as f64);
    }
    if interior.is_empty() {
        return;
    }
    let len = interior.len() as f64;
    let idx = clamp(((1.0 - target_frac) * len).floor(), 0.0, len - 1.0) as usize;
    let (_, raw_sea_h_ref, _) = interior.select_nth_unstable_by(idx, |a, b| a.total_cmp(b));
    let raw_sea_h = *raw_sea_h_ref;
    if raw_sea_h <= 1.5 {
        if raw_sea_h <= 0.05 {
            let shift = 20.0 - raw_sea_h;
            for c in 0..n {
                if !boundary_open && mesh.cell_boundary_flags[c] == 1 {
                    continue;
                }
                if gen.h[c] as f64 > 0.05 {
                    gen.h[c] = clamp(gen.h[c] as f64 + shift, 0.0, 99.0) as f32;
                }
            }
            return;
        }
        let shift = 20.0 - raw_sea_h;
        let ocean_scale = 18.0 / raw_sea_h;
        for c in 0..n {
            if !boundary_open && mesh.cell_boundary_flags[c] == 1 {
                continue;
            }
            let v = gen.h[c] as f64;
            if v >= raw_sea_h {
                gen.h[c] = clamp(v + shift, 0.0, 99.0) as f32;
            } else {
                gen.h[c] = clamp(v * ocean_scale, 0.0, 18.0) as f32;
            }
        }
        return;
    }
    let current_sea_h = f64::max(2.0, raw_sea_h);
    let scale = 20.0 / current_sea_h;

    for c in 0..n {
        if !boundary_open && mesh.cell_boundary_flags[c] == 1 {
            continue;
        }
        let v = gen.h[c] as f64;
        if v < current_sea_h * 1.5 {
            gen.h[c] = clamp(v * scale, 0.0, 99.0) as f32;
        } else {
            gen.h[c] = clamp(v + (20.0 - current_sea_h) * 0.55, 0.0, 99.0) as f32;
        }
    }
}

fn fmg_height_to_meters(h: f64) -> f64 {
    if h >= 20.0 {
        let t = f64::min(1.0, (h - 20.0) / 80.0);
        return 6.0 + t.powf(2.2) * 4080.0;
    }
    let d = f64::min(1.0, (20.0 - h) / 20.0);
    if d <= 0.25 {
        return -15.0 - (d / 0.25) * 225.0;
    }
    if d <= 0.6 {
        return -240.0 - ((d - 0.25) / 0.35) * 1560.0;
    }
    -1800.0 - ((d - 0.6) / 0.4) * 2150.0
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
    let meta: &WorldMeta = meta;
    let mesh: &MeshGraph = mesh;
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
    let n = mesh.cell_count as usize;
    if tpl == T::Continents || tpl == T::Continent || tpl == T::Pangea {
        let mut ocean_reach = vec![0u8; n];
        let mut oq: Vec<usize> = Vec::new();
        for c in 0..n {
            if mesh.cell_boundary_flags[c] == 1 && (gen.h[c] as f64) < 20.0 {
                ocean_reach[c] = 1;
                oq.push(c);
            }
        }
        let mut qi = 0;
        while qi < oq.len() {
            let u = oq[qi];
            qi += 1;
            let s = mesh.cell_neighbor_offsets[u] as usize;
            let e = mesh.cell_neighbor_offsets[u + 1] as usize;
            for i in s..e {
                let nb = mesh.cell_neighbor_ids[i] as usize;
                if ocean_reach[nb] == 0 && (gen.h[nb] as f64) < 20.0 {
                    ocean_reach[nb] = 1;
                    oq.push(nb);
                }
            }
        }
        if tpl == T::Pangea {
            let mut seen = vec![0u8; n];
            let max_puddle = (n as f64 * 0.02).floor() as usize;
            for c in 0..n {
                if (gen.h[c] as f64) >= 20.0 || ocean_reach[c] != 0 || seen[c] != 0 {
                    continue;
                }
                let mut comp: Vec<usize> = vec![c];
                seen[c] = 1;
                let mut ci = 0;
                while ci < comp.len() {
                    let u = comp[ci];
                    ci += 1;
                    let s = mesh.cell_neighbor_offsets[u] as usize;
                    let e = mesh.cell_neighbor_offsets[u + 1] as usize;
                    for i in s..e {
                        let nb = mesh.cell_neighbor_ids[i] as usize;
                        if seen[nb] == 0 && ocean_reach[nb] == 0 && (gen.h[nb] as f64) < 20.0 {
                            seen[nb] = 1;
                            comp.push(nb);
                        }
                    }
                }
                if comp.len() <= max_puddle {
                    for cc in comp {
                        let nx = gen.raw_nx[cc] as f64;
                        let ny = gen.raw_ny[cc] as f64;
                        gen.h[cc] = (22.4 + f64::max(0.0, micro_noise.fbm(nx * 8.0, ny * 8.0, 2) * 2.6)) as f32;
                    }
                }
            }
        } else {
            for c in 0..n {
                if (gen.h[c] as f64) < 20.0 && ocean_reach[c] == 0 {
                    let nx = gen.raw_nx[c] as f64;
                    let ny = gen.raw_ny[c] as f64;
                    gen.h[c] = (22.4 + f64::max(0.0, micro_noise.fbm(nx * 8.0, ny * 8.0, 2) * 2.6)) as f32;
                }
            }
        }
    }
    if tpl == T::Mediterranean || tpl == T::InlandSea {
        gen.preserve_strait_and_islands();
    }
    if !boundary_open {
        for c in 0..n {
            if mesh.cell_boundary_flags[c] == 1 {
                gen.h[c] = f64::min(gen.h[c] as f64, 10.0) as f32;
            }
        }
    }
    if !(tpl == T::Atoll && mesh.cell_count < 4000) {
        clean_up_coastline(&mut gen, mesh);
    }
    if tpl == T::Mediterranean || tpl == T::InlandSea {
        gen.preserve_strait_and_islands();
    }

    if tpl == T::LowIsland {
        gen.modify(ModifyTarget::Land, 6.0, 0.78);
    } else if tpl == T::Atoll {
        gen.modify(ModifyTarget::Land, 1.0, 0.48);
    } else if tpl == T::HighIsland || tpl == T::Volcano {
        gen.modify(ModifyTarget::Land, 6.0, 1.38);
    }

    let mut coast_hops = vec![u16::MAX; n];
    let mut coast_q: Vec<usize> = Vec::with_capacity(n / 2);
    for c in 0..n {
        let is_sea = (gen.h[c] as f64) < 20.0 || (!boundary_open && mesh.cell_boundary_flags[c] == 1);
        if is_sea {
            coast_hops[c] = 0;
            coast_q.push(c);
        }
    }
    let mut cqi = 0usize;
    while cqi < coast_q.len() {
        let u = coast_q[cqi];
        cqi += 1;
        let next_hop = coast_hops[u].saturating_add(1);
        if next_hop > 16 {
            continue;
        }
        let s = mesh.cell_neighbor_offsets[u] as usize;
        let e = mesh.cell_neighbor_offsets[u + 1] as usize;
        for i in s..e {
            let nb = mesh.cell_neighbor_ids[i] as usize;
            if coast_hops[nb] == u16::MAX {
                coast_hops[nb] = next_hop;
                coast_q.push(nb);
            }
        }
    }
    let avg_cell_km = meta.params.map_width_km.unwrap_or(3200.0) / (n as f64).sqrt().max(10.0);

    let sea_off = meta.params.sea_level_offset_meters;
    let raw_nx: &[f32] = &gen.raw_nx;
    let raw_ny: &[f32] = &gen.raw_ny;
    let h_slice: &[f32] = &gen.h;
    let bflags: &[u8] = &mesh.cell_boundary_flags;
    let pinned: &[u16] = &cells.pinned_mask;
    let elev_slice: &mut [f32] = &mut cells.elevation_meters;
    for c in 0..n {
        if (pinned[c] & PIN_ELEVATION) != 0 {
            continue;
        }
        let nx = raw_nx[c] as f64;
        let ny = raw_ny[c] as f64;
        let detail = micro_noise.fbm(nx * 16.0, ny * 16.0, 3);
        let ridge_detail = micro_noise.ridge(nx * 22.0 + 3.7, ny * 22.0 - 4.9, 3);

        let mut h_val = h_slice[c] as f64;
        if !boundary_open && bflags[c] == 1 {
            h_val = f64::min(h_val, 12.0);
        }

        let base_meters = fmg_height_to_meters(h_val);
        let mountain_relief = if base_meters > 900.0 { (ridge_detail - 0.35) * 260.0 } else { 0.0 };
        let land_detail_amp = 3.0 + (base_meters / 300.0).clamp(0.0, 1.0) * 23.0;
        let coastal_macro_slope = if h_val >= 20.0 && base_meters < 80.0 && coast_hops[c] != u16::MAX {
            let fade = ((80.0 - base_meters) / 80.0).clamp(0.0, 1.0);
            let inland_km = (coast_hops[c].min(9) as f64) * avg_cell_km;
            inland_km * 0.16 * fade
        } else {
            0.0
        };
        let mut elev_meters = base_meters
            + coastal_macro_slope
            + (if base_meters >= 0.0 { detail * land_detail_amp + mountain_relief } else { detail * 90.0 })
            + sea_off;

        if h_val >= 20.0 && sea_off >= 0.0 && elev_meters < 5.0 {
            elev_meters = 5.0;
        } else if h_val < 20.0 && sea_off <= 0.0 && elev_meters > -8.0 {
            elev_meters = -8.0;
        }

        if !boundary_open && bflags[c] == 1 {
            elev_meters = f64::min(elev_meters, -120.0);
        }

        elev_slice[c] = elev_meters as f32;
    }

    if is_tectonic_template(tpl) {
        finalize_tectonic_volcanoes(meta, mesh, cells, volcanoes);
    }
}
