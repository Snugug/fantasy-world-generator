//! Part of alloc-culture-id.ts: Epoch 0 — the extinct precursor peoples (0–2 per map), each
//! leaving a Ward-Perkins survival gradient of substrate culture about its homeland.

use super::alloc_culture_id::CultureIdAllocator;
use super::is_style_biomically_plausible::{
    inspect_cell_neighborhood, is_ancient_monumental_style, is_hard_biome_style, is_style_biomically_plausible, CellNeighborhood,
};
use super::score_cell_habitability::is_cell_too_close;
use super::score_style_ecological_fit::{derive_culture_type, score_regional_ecological_fit, select_namebase_id_for_style};
use crate::core::{ArchitecturalSphere, ArchitecturalStyle, Culture, CultureStatus, Prng, WorldState, BIOMES, CULTURE_PALETTE, PIN_CULTURE};
use crate::gen::min_heap::MinHeap;
use rustc_hash::FxHashMap;

/// What placing the precursors reads.
pub(super) struct PrecursorInputs<'a> {
    pub(super) dry_land_mask: &'a [u8],
    pub(super) dry_land_count: usize,
    pub(super) habitability: &'a [f32],
    pub(super) neighborhoods: &'a [Option<CellNeighborhood>],
    pub(super) unpinned_dry_cells: &'a [usize],
    pub(super) diag_meters: f64,
    pub(super) half_edge_meters: &'a [f64],
    pub(super) style_pool: &'static [ArchitecturalStyle],
    pub(super) cell_sphere_id: &'a [u8],
    pub(super) sphere_by_id: &'a FxHashMap<u32, usize>,
    pub(super) spheres: &'a [ArchitecturalSphere],
    pub(super) map_width_km: f64,
    pub(super) polity_count: f64,
}

/// How many precursors a map this wide, with this many polities and dry cells, had.
fn extinct_target(inp: &PrecursorInputs<'_>) -> usize {
    let (map_width_km, polity_count, dry_land_count) = (inp.map_width_km, inp.polity_count, inp.dry_land_count);
    if map_width_km >= 900.0 && polity_count >= 3.0 && dry_land_count >= 250 {
        if map_width_km >= 4_500.0 && polity_count >= 8.0 && dry_land_count >= 800 {
            2
        } else {
            1
        }
    } else {
        0
    }
}

/// Places the precursors, appending them to `arena`; returns their arena indices.
pub(super) fn place_extinct_precursors(
    state: &mut WorldState,
    inp: &PrecursorInputs<'_>,
    rng: &mut Prng,
    alloc: &mut CultureIdAllocator,
    arena: &mut Vec<Culture>,
) -> Vec<usize> {
    let mut extinct_cultures: Vec<usize> = Vec::new();
    let mut extinct_origins: Vec<usize> = Vec::new();
    for _k in 0..extinct_target(inp) {
        let Some(origin) = pick_extinct_origin(state, inp, &extinct_origins) else {
            break;
        };
        extinct_origins.push(origin);
        let precursor = precursor_at(state, inp, rng, alloc, origin);
        let precursor_id = precursor.id;
        arena.push(precursor);
        extinct_cultures.push(arena.len() - 1);
        // Bounded Ward-Perkins core-to-frontier expansion
        let max_cost = inp.diag_meters * rng.range(0.15, 0.22);
        spread_substrate(state, inp, origin, precursor_id, max_cost);
    }
    extinct_cultures
}

/// The most habitable unpinned dry cell far enough from the precursors placed so far, the
/// spacing relaxed step by step.
fn pick_extinct_origin(state: &WorldState, inp: &PrecursorInputs<'_>, extinct_origins: &[usize]) -> Option<usize> {
    let extinct_spacing = inp.diag_meters * 0.34;
    let planet_radius = state.meta.planet_radius_meters;
    for factor in [1.0, 0.6, 0.25, 0.0] {
        for &c in inp.unpinned_dry_cells {
            if (inp.habitability[c] as f64) < 0.45 && factor > 0.0 {
                break;
            }
            if is_cell_too_close(&state.mesh, c, extinct_origins, extinct_spacing * factor, planet_radius) {
                continue;
            }
            return Some(c);
        }
    }
    None
}

/// The style best fitting the precursor's homeland: ecologically plausible, unlike its sphere's,
/// ancient monumental styles favoured.
fn precursor_style(state: &WorldState, inp: &PrecursorInputs<'_>, rng: &mut Prng, origin: usize) -> ArchitecturalStyle {
    let style_pool = inp.style_pool;
    let sphere_style = inp.sphere_by_id.get(&(inp.cell_sphere_id[origin] as u32)).map(|&i| inp.spheres[i].architectural_style);
    let cells = &state.cells;
    let o_elev = cells.elevation_meters[origin] as f64;
    let o_biome = BIOMES[cells.biome_id[origin] as usize];
    let o_temp = cells.temp_mean_c[origin] as f64;
    let o_precip = cells.precip_mm[origin] as f64;
    let o_flux = cells.runoff_flux[origin] as f64;
    let o_hood = inp.neighborhoods[origin].unwrap_or_else(|| inspect_cell_neighborhood(state, origin));
    let mut best_style = style_pool[0];
    let mut best_score = f64::NEG_INFINITY;
    for &style in style_pool {
        let mut score = score_regional_ecological_fit(state, style, origin, inp.dry_land_mask, inp.neighborhoods);
        if is_hard_biome_style(style) && !is_style_biomically_plausible(style, o_elev, o_biome, o_temp, o_precip, o_flux, &o_hood) {
            score -= 5.0;
        }
        if style_pool.len() > 1 && Some(style) == sphere_style {
            score -= 4.0;
        }
        if is_ancient_monumental_style(style) {
            score += 0.5;
        }
        score += rng.range(0.0, 0.5);
        if score > best_score {
            best_score = score;
            best_style = style;
        }
    }
    best_style
}

/// The extinct precursor culture rising at `origin`.
fn precursor_at(state: &WorldState, inp: &PrecursorInputs<'_>, rng: &mut Prng, alloc: &mut CultureIdAllocator, origin: usize) -> Culture {
    let best_style = precursor_style(state, inp, rng, origin);
    let hood = inp.neighborhoods[origin].unwrap_or_else(|| inspect_cell_neighborhood(state, origin));
    let culture_type = derive_culture_type(state, origin, &hood, best_style, rng);
    let namebase_id = select_namebase_id_for_style(state, best_style, rng);
    let id = alloc.alloc();
    let sphere_id = inp.cell_sphere_id[origin];
    Culture {
        id,
        name: String::new(),
        status: Some(CultureStatus::Extinct),
        // `cellSphereId[origin] || undefined`
        sphere_id: if sphere_id != 0 { Some(sphere_id as u32) } else { None },
        primary_language_id: 0,
        namebase_id,
        architectural_style: best_style,
        culture_type,
        expansionism: rng.range(1.1, 1.5),
        color_hex: CULTURE_PALETTE[0].to_string(),
        origin_cell_id: origin as u32,
        pinned: false,
        parent_culture_id: None,
        subsumed_by_culture_id: None,
        secondary_language_ids: None,
    }
}

/// The cost of stepping onto `nb`: highlands slow, rivers speed, open water barely crossed.
fn step_multiplier(state: &WorldState, dry_land_mask: &[u8], nb: usize) -> f64 {
    let cells = &state.cells;
    if dry_land_mask[nb] == 1 {
        if cells.elevation_meters[nb] as f64 > 850.0 {
            2.2
        } else if cells.runoff_flux[nb] as f64 > 6.0 {
            0.85
        } else {
            1.0
        }
    } else {
        2.8
    }
}

/// Writes the precursor's substrate over the unpinned dry land within `max_cost` of `origin`,
/// strong at the core and fading to the frontier, wherever it is stronger than what is there.
fn spread_substrate(state: &mut WorldState, inp: &PrecursorInputs<'_>, origin: usize, precursor_id: u32, max_cost: f64) {
    let dry_land_mask = inp.dry_land_mask;
    let mut dist = vec![1e15f64; dry_land_mask.len()];
    let mut p_heap = MinHeap::new();
    dist[origin] = 0.0;
    p_heap.push(origin as u32, 0.0);
    while let Some((curr, key)) = p_heap.pop() {
        let curr = curr as usize;
        if key > dist[curr] + 1e-4 {
            continue;
        }
        let cells = &mut state.cells;
        if dry_land_mask[curr] == 1 && (cells.pinned_mask[curr] & PIN_CULTURE) == 0 {
            let norm = f64::min(1.0, key / f64::max(1.0, max_cost));
            let strength = f64::max(36.0, f64::min(255.0, (255.0 * f64::exp(-1.85 * norm * norm)).round()));
            if strength > cells.substrate_strength[curr] as f64 {
                cells.substrate_culture_id[curr] = precursor_id as u16;
                cells.substrate_strength[curr] = strength as i64 as u8;
            }
        }
        let mesh = &state.mesh;
        let s = mesh.cell_neighbor_offsets[curr] as usize;
        let e = mesh.cell_neighbor_offsets[curr + 1] as usize;
        for i in s..e {
            let nb = mesh.cell_neighbor_ids[i] as usize;
            if dry_land_mask[nb] == 0 && state.cells.waterbody_id[nb] != 0 {
                continue;
            }
            let next_cost = key + inp.half_edge_meters[i] * step_multiplier(state, dry_land_mask, nb);
            if next_cost <= max_cost && next_cost < dist[nb] {
                dist[nb] = next_cost;
                p_heap.push(nb as u32, next_cost);
            }
        }
    }
}
