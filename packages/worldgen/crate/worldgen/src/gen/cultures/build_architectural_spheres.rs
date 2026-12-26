//! Build architectural spheres helpers (`build_architectural_spheres`, `pick_palette_color_for_culture`) for cultures.

use super::culture_step_multiplier::{find_major_landmass_anchors, LandmassAnchor};
use super::is_style_biomically_plausible::{inspect_cell_neighborhood, is_hard_biome_style, is_style_biomically_plausible, CellNeighborhood};
use super::score_cell_habitability::is_cell_too_close;
use super::score_style_ecological_fit::score_regional_ecological_fit;
use crate::core::{ArchitecturalSphere, ArchitecturalStyle, Prng, WorldState, BIOMES, CULTURE_PALETTE, DEFAULT_MAP_WIDTH_KM};
use crate::gen::min_heap::MinHeap;
use rustc_hash::FxHashSet;

/// The land architectural spheres spread over: which cells are dry, how habitable each is, each
/// cell's neighbourhood, the dry cells no culture is pinned to, the map's diagonal and each
/// half-edge's length.
#[derive(Clone, Copy)]
pub struct SphereLand<'p> {
    pub dry_land_mask: &'p [u8],
    pub habitability: &'p [f32],
    pub neighborhoods: &'p [Option<CellNeighborhood>],
    pub unpinned_dry_cells: &'p [usize],
    pub diag_meters: f64,
    pub half_edge_meters: &'p [f64],
}

/// `buildArchitecturalSpheres`: `(spheres, cellSphereId)`.
pub fn build_architectural_spheres(
    state: &WorldState,
    land: SphereLand<'_>,
    style_pool: &[ArchitecturalStyle],
    rng: &mut Prng,
) -> (Vec<ArchitecturalSphere>, Vec<u8>) {
    let SphereLand {
        dry_land_mask, habitability, neighborhoods, unpinned_dry_cells, diag_meters, half_edge_meters,
    } = land;
    let landmasses = find_major_landmass_anchors(state, dry_land_mask, habitability);
    let sphere_count = sphere_count_for(state, landmasses.len(), unpinned_dry_cells.len());
    let anchor_cells = pick_sphere_anchors(state, &landmasses, habitability, unpinned_dry_cells, diag_meters, sphere_count);

    let mut used_sphere_styles: Vec<ArchitecturalStyle> = Vec::new();
    let mut spheres: Vec<ArchitecturalSphere> = Vec::new();
    for (i, &anchor) in anchor_cells.iter().enumerate() {
        let best_style = pick_sphere_style(state, dry_land_mask, neighborhoods, anchor, style_pool, &used_sphere_styles, rng);
        if !used_sphere_styles.contains(&best_style) {
            used_sphere_styles.push(best_style);
        }
        spheres.push(ArchitecturalSphere { id: (i + 1) as u32, architectural_style: best_style, origin_cell_id: anchor as u32 });
    }

    let cell_sphere_id = assign_cells_to_spheres(state, dry_land_mask, half_edge_meters, &spheres);
    (spheres, cell_sphere_id)
}

/// How many spheres (1-5) a map this wide, with this many polities and major landmasses, holds.
fn sphere_count_for(state: &WorldState, landmass_count: usize, unpinned_dry_cell_count: usize) -> usize {
    let meta = &state.meta;
    let map_width_km = meta.params.map_width_km.unwrap_or(DEFAULT_MAP_WIDTH_KM);
    let polity_count = f64::max(1.0, meta.params.polity_count as f64);

    let raw_count: f64 = if polity_count <= 1.0 && landmass_count <= 1 {
        1.0
    } else if map_width_km < 1_200.0 || polity_count <= 2.0 {
        2.0
    } else if map_width_km < 4_500.0 {
        if landmass_count >= 3 || polity_count >= 10.0 {
            4.0
        } else {
            3.0
        }
    } else if landmass_count >= 3 || polity_count >= 12.0 {
        5.0
    } else {
        4.0
    };
    f64::max(1.0, f64::min(f64::min(5.0, raw_count), unpinned_dry_cell_count as f64)) as usize
}

/// The sphere anchors: the best cell of each major landmass, then the most habitable unpinned
/// dry cells, spaced apart, the spacing relaxed step by step.
fn pick_sphere_anchors(
    state: &WorldState,
    landmasses: &[LandmassAnchor],
    habitability: &[f32],
    unpinned_dry_cells: &[usize],
    diag_meters: f64,
    sphere_count: usize,
) -> Vec<usize> {
    let meta = &state.meta;
    let mesh = &state.mesh;
    let mut anchor_cells: Vec<usize> = Vec::new();
    let mut anchor_set = FxHashSet::<usize>::default();
    let min_spacing = diag_meters / f64::max(1.5, sphere_count as f64 * 1.05);

    for lm in landmasses {
        if anchor_cells.len() >= sphere_count {
            break;
        }
        if anchor_set.contains(&lm.best_cell) {
            continue;
        }
        if is_cell_too_close(mesh, lm.best_cell, &anchor_cells, min_spacing * 0.55, meta.planet_radius_meters) {
            continue;
        }
        anchor_cells.push(lm.best_cell);
        anchor_set.insert(lm.best_cell);
    }

    for factor in [1.0, 0.72, 0.45, 0.2, 0.0] {
        if anchor_cells.len() >= sphere_count {
            break;
        }
        let spacing = min_spacing * factor;
        for &c in unpinned_dry_cells {
            if anchor_cells.len() >= sphere_count {
                break;
            }
            if anchor_set.contains(&c) {
                continue;
            }
            if factor > 0.0 && habitability[c] as f64 <= 0.12 {
                break;
            }
            if is_cell_too_close(mesh, c, &anchor_cells, spacing, meta.planet_radius_meters) {
                continue;
            }
            anchor_cells.push(c);
            anchor_set.insert(c);
        }
    }
    anchor_cells
}

/// The style of the sphere anchored at `anchor`: the pool's best regional fit there, hard-biome
/// styles held to land that suits them, styles already used by a sphere disfavoured, with one
/// draw of jitter per style.
fn pick_sphere_style(
    state: &WorldState,
    dry_land_mask: &[u8],
    neighborhoods: &[Option<CellNeighborhood>],
    anchor: usize,
    style_pool: &[ArchitecturalStyle],
    used_sphere_styles: &[ArchitecturalStyle],
    rng: &mut Prng,
) -> ArchitecturalStyle {
    let mesh = &state.mesh;
    let mut sample_cells: Vec<usize> = vec![anchor];
    let ns = mesh.cell_neighbor_offsets[anchor] as usize;
    let ne = mesh.cell_neighbor_offsets[anchor + 1] as usize;
    for k in ns..ne {
        let nb = mesh.cell_neighbor_ids[k] as usize;
        if dry_land_mask[nb] == 1 {
            sample_cells.push(nb);
        }
    }

    let mut best_style = style_pool[0];
    let mut best_score = f64::NEG_INFINITY;
    for &style in style_pool {
        let mut score = score_regional_ecological_fit(state, style, anchor, dry_land_mask, neighborhoods);
        if is_hard_biome_style(style) {
            score -= hard_style_penalty(state, neighborhoods, anchor, &sample_cells, style);
        }
        if used_sphere_styles.contains(&style) {
            score -= 2.2;
        }
        score += rng.range(0.0, 0.55);
        if score > best_score {
            best_score = score;
            best_style = style;
        }
    }
    best_style
}

/// What a hard-biome `style` loses at `anchor`: most when the anchor itself is implausible for
/// it, less when under three quarters of the anchor and its dry neighbours are, least otherwise.
fn hard_style_penalty(
    state: &WorldState,
    neighborhoods: &[Option<CellNeighborhood>],
    anchor: usize,
    sample_cells: &[usize],
    style: ArchitecturalStyle,
) -> f64 {
    let cells = &state.cells;
    let a_elev = cells.elevation_meters[anchor] as f64;
    let a_biome = BIOMES[cells.biome_id[anchor] as usize];
    let a_temp = cells.temp_mean_c[anchor] as f64;
    let a_precip = cells.precip_mm[anchor] as f64;
    let a_flux = cells.runoff_flux[anchor] as f64;
    let a_hood = neighborhoods[anchor].unwrap_or_else(|| inspect_cell_neighborhood(state, anchor));
    let anchor_ok = is_style_biomically_plausible(style, a_elev, a_biome, a_temp, a_precip, a_flux, &a_hood);
    let mut match_count = 0;
    for &sc in sample_cells {
        let sh = neighborhoods[sc].unwrap_or_else(|| inspect_cell_neighborhood(state, sc));
        if is_style_biomically_plausible(
            style,
            cells.elevation_meters[sc] as f64,
            BIOMES[cells.biome_id[sc] as usize],
            cells.temp_mean_c[sc] as f64,
            cells.precip_mm[sc] as f64,
            cells.runoff_flux[sc] as f64,
            &sh,
        ) {
            match_count += 1;
        }
    }
    let match_ratio = match_count as f64 / f64::max(1.0, sample_cells.len() as f64);
    if !anchor_ok {
        5.0
    } else if match_ratio < 0.75 {
        2.6
    } else {
        0.85
    }
}

/// Each cell's sphere: the one whose anchor is cheapest to reach (heights and water cost more).
fn assign_cells_to_spheres(
    state: &WorldState,
    dry_land_mask: &[u8],
    half_edge_meters: &[f64],
    spheres: &[ArchitecturalSphere],
) -> Vec<u8> {
    let mesh = &state.mesh;
    let cells = &state.cells;
    let n = mesh.cell_count as usize;
    let mut cell_sphere_id = vec![0u8; n];
    let mut best_cost = vec![1e15f64; n];
    let mut heap = MinHeap::new();
    for sp in spheres {
        best_cost[sp.origin_cell_id as usize] = 0.0;
        cell_sphere_id[sp.origin_cell_id as usize] = sp.id as u8;
        heap.push(sp.origin_cell_id, 0.0);
    }

    while let Some((c, key)) = heap.pop() {
        let c = c as usize;
        if key > best_cost[c] + 1e-4 {
            continue;
        }
        let sid = cell_sphere_id[c];
        let s = mesh.cell_neighbor_offsets[c] as usize;
        let e = mesh.cell_neighbor_offsets[c + 1] as usize;
        for i in s..e {
            let nb = mesh.cell_neighbor_ids[i] as usize;
            let step = half_edge_meters[i];
            let is_dry = dry_land_mask[nb] == 1;
            let mult = if is_dry {
                if cells.elevation_meters[nb] as f64 > 1100.0 {
                    1.9
                } else {
                    1.0
                }
            } else {
                2.8
            };
            let next = key + step * mult;
            if next < best_cost[nb] {
                best_cost[nb] = next;
                cell_sphere_id[nb] = sid;
                heap.push(nb as u32, next);
            }
        }
    }

    cell_sphere_id
}

/// `pickPaletteColorForCulture`.
pub fn pick_palette_color_for_culture(
    neighbor_colors: &FxHashSet<String>,
    slot_counts: &mut [i32],
    seed_offset: usize,
) -> &'static str {
    let len = CULTURE_PALETTE.len();
    let mut best_slot: i64 = -1;
    let mut best_count = f64::INFINITY;
    for i in 0..len {
        let slot = (seed_offset + i) % len;
        let hex = CULTURE_PALETTE[slot].to_lowercase();
        if neighbor_colors.contains(&hex) {
            continue;
        }
        if (slot_counts[slot] as f64) < best_count {
            best_count = slot_counts[slot] as f64;
            best_slot = slot as i64;
        }
    }
    if best_slot < 0 {
        best_slot = (seed_offset % len) as i64;
        best_count = slot_counts[best_slot as usize] as f64;
        for i in 0..len {
            let slot = (seed_offset + i) % len;
            if (slot_counts[slot] as f64) < best_count {
                best_count = slot_counts[slot] as f64;
                best_slot = slot as i64;
            }
        }
    }
    let b = best_slot as usize;
    slot_counts[b] += 1;
    CULTURE_PALETTE[b]
}
