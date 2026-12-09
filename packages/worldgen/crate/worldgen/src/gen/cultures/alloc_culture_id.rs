//! Port of packages/generator/src/cultures/alloc-culture-id.ts.
//!
//! The TS keeps culture objects in several arrays at once (`livingCultures`, `extinctCultures`,
//! `cultureById`, …) and mutates them through any of them. Here every culture lives once in
//! `arena`; the arrays hold arena indices.

use super::build_architectural_spheres::build_architectural_spheres;
use super::is_style_biomically_plausible::{
    inspect_cell_neighborhood, is_ancient_monumental_style, is_forest_biome, is_hard_biome_style,
    is_style_biomically_plausible, CellNeighborhood, NICHE_ORDER,
};
use super::pinned_cultures::CulturesPinnedCultures;
use super::score_cell_habitability::{is_cell_too_close, score_cell_habitability};
use super::score_style_ecological_fit::{derive_culture_type, score_regional_ecological_fit, select_namebase_id_for_style};
use crate::core::{
    get_styles_for_tone, is_living_culture, ArchitecturalSphere, ArchitecturalStyle, Biome, Culture, CultureStatus,
    WorldState, BIOMES, CULTURE_PALETTE, DEFAULT_MAP_WIDTH_KM, DEFAULT_WORLD_TONE, PIN_CULTURE,
};
use crate::gen::det_geo::haversine_meters;
use crate::gen::det_math::det_exp;
use crate::gen::min_heap::MinHeap;
use fmg_js::{max, min, round};
use rustc_hash::{FxHashMap, FxHashSet};

/// `allocCultureId`.
pub struct CultureIdAllocator {
    next: u32,
    reserved: FxHashSet<u32>,
}

impl CultureIdAllocator {
    pub fn alloc(&mut self) -> u32 {
        while self.reserved.contains(&self.next) {
            self.next += 1;
        }
        self.reserved.insert(self.next);
        let id = self.next;
        self.next += 1;
        id
    }
}

/// An entry of `nicheBuckets`.
#[derive(Clone, Copy, Debug)]
pub struct NicheEntry {
    pub cell_id: usize,
    pub score: f64,
}

/// What `culturesAllocCultureId` hands on.
pub struct CulturesAllocCultureId {
    pub alloc: CultureIdAllocator,
    pub arena: Vec<Culture>,
    pub cell_sphere_id: Vec<u8>,
    pub diag_meters: f64,
    /// `haversineMeters` from each mesh cell to its neighbour, per half-edge (the step cost of
    /// the cultures' searches; computed once here instead of per search step).
    pub half_edge_meters: Vec<f64>,
    pub extinct_cultures: Vec<usize>,
    pub habitability: Vec<f32>,
    pub living_cultures: Vec<usize>,
    pub major_count: f64,
    pub minority_needed: usize,
    pub minority_spacing: f64,
    pub neighborhoods: Vec<Option<CellNeighborhood>>,
    /// `nicheBuckets`, indexed like `NICHE_ORDER`.
    pub niche_buckets: [Vec<NicheEntry>; 5],
    pub pinned_non_living: Vec<usize>,
    pub placed_origin_set: FxHashSet<usize>,
    pub placed_origins: Vec<usize>,
    /// `plannedOrigins`: `(cellId, isMajor)`.
    pub planned_origins: Vec<(usize, bool)>,
    /// `sphereById`: sphere id -> index into `spheres`.
    pub sphere_by_id: FxHashMap<u32, usize>,
    pub spheres: Vec<ArchitecturalSphere>,
    pub start_niche_idx: usize,
    pub style_pool: &'static [ArchitecturalStyle],
    pub unpinned_dry_cells: Vec<usize>,
}

/// `haversineMeters(lon[c], lat[c], lon[nb], lat[nb], radius)` for every half-edge `c -> nb`.
pub fn half_edge_haversine_meters(state: &WorldState, radius: f64) -> Vec<f64> {
    let mesh = &state.mesh;
    let mut out = vec![0.0; mesh.cell_neighbor_ids.len()];
    for c in 0..mesh.cell_count as usize {
        let s = mesh.cell_neighbor_offsets[c] as usize;
        let e = mesh.cell_neighbor_offsets[c + 1] as usize;
        for i in s..e {
            let nb = mesh.cell_neighbor_ids[i] as usize;
            out[i] = haversine_meters(mesh.cell_lon[c] as f64, mesh.cell_lat[c] as f64, mesh.cell_lon[nb] as f64, mesh.cell_lat[nb] as f64, radius);
        }
    }
    out
}

/// Part of `generateCultures`: `nextCultureId`, `allocCultureId`, `habitability`, `neighborhoods`,
/// `unpinnedDryCells`, `diagMeters` and what goes with them.
pub fn cultures_alloc_culture_id(state: &mut WorldState, part: &mut CulturesPinnedCultures) -> CulturesAllocCultureId {
    let n = part.n;
    let mut alloc = CultureIdAllocator { next: 1, reserved: std::mem::take(&mut part.reserved_ids) };
    let mut habitability = vec![0f32; n];
    let mut neighborhoods: Vec<Option<CellNeighborhood>> = vec![None; n];
    let mut unpinned_dry_cells: Vec<usize> = Vec::new();
    for c in 0..n {
        if part.dry_land_mask[c] == 0 {
            continue;
        }
        habitability[c] = score_cell_habitability(state, c) as f32;
        neighborhoods[c] = Some(inspect_cell_neighborhood(state, c));
        if (state.cells.pinned_mask[c] & PIN_CULTURE) == 0 {
            unpinned_dry_cells.push(c);
        }
    }
    fmg_js::sort::v8_sort_copy(&mut unpinned_dry_cells, |a, b| {
        let diff = habitability[b] as f64 - habitability[a] as f64;
        if diff != 0.0 {
            diff
        } else {
            a as f64 - b as f64
        }
    });
    let meta = &state.meta;
    let planet_radius = meta.planet_radius_meters;
    let diag_meters =
        haversine_meters(meta.bounds.min_lon, meta.bounds.min_lat, meta.bounds.max_lon, meta.bounds.max_lat, planet_radius);
    let half_edge_meters = half_edge_haversine_meters(state, planet_radius);
    let map_width_km = meta.params.map_width_km.unwrap_or(DEFAULT_MAP_WIDTH_KM);
    let polity_count = meta.params.polity_count as f64;
    let style_pool = get_styles_for_tone(meta.params.world_tone.unwrap_or(DEFAULT_WORLD_TONE));
    // 1. Macro Architectural Spheres (2-5 per map)
    let (spheres, cell_sphere_id) = build_architectural_spheres(
        state,
        &part.dry_land_mask,
        &habitability,
        &neighborhoods,
        &unpinned_dry_cells,
        diag_meters,
        &half_edge_meters,
        style_pool,
        &mut part.sphere_rng,
    );
    state.architectural_spheres = Some(spheres.clone());
    let mut sphere_by_id: FxHashMap<u32, usize> = FxHashMap::default();
    for (i, sp) in spheres.iter().enumerate() {
        sphere_by_id.insert(sp.id, i);
    }
    // 2. Epoch 0 — Extinct Precursors (0-2 per map) & Ward-Perkins survival gradient
    let mut arena: Vec<Culture> = std::mem::take(&mut part.pinned_cultures);
    let pinned_len = arena.len();
    let mut extinct_cultures: Vec<usize> = Vec::new();
    let mut extinct_target = 0;
    let dry_land_count = part.dry_land_count;
    if map_width_km >= 900.0 && polity_count >= 3.0 && dry_land_count >= 250 {
        extinct_target = if map_width_km >= 4_500.0 && polity_count >= 8.0 && dry_land_count >= 800 { 2 } else { 1 };
    }
    let mut extinct_origins: Vec<usize> = Vec::new();
    let extinct_spacing = diag_meters * 0.34;
    for _k in 0..extinct_target {
        let mut origin: Option<usize> = None;
        for factor in [1.0, 0.6, 0.25, 0.0] {
            for &c in &unpinned_dry_cells {
                if (habitability[c] as f64) < 0.45 && factor > 0.0 {
                    break;
                }
                if is_cell_too_close(&state.mesh, c, &extinct_origins, extinct_spacing * factor, planet_radius) {
                    continue;
                }
                origin = Some(c);
                break;
            }
            if origin.is_some() {
                break;
            }
        }
        let Some(origin) = origin else {
            break;
        };
        extinct_origins.push(origin);

        let sphere_style = sphere_by_id.get(&(cell_sphere_id[origin] as u32)).map(|&i| spheres[i].architectural_style);
        let cells = &state.cells;
        let o_elev = cells.elevation_meters[origin] as f64;
        let o_biome = BIOMES[cells.biome_id[origin] as usize];
        let o_temp = cells.temp_mean_c[origin] as f64;
        let o_precip = cells.precip_mm[origin] as f64;
        let o_flux = cells.runoff_flux[origin] as f64;
        let o_hood = neighborhoods[origin].unwrap_or_else(|| inspect_cell_neighborhood(state, origin));
        let mut best_style = style_pool[0];
        let mut best_score = f64::NEG_INFINITY;
        for &style in style_pool {
            let mut score = score_regional_ecological_fit(state, style, origin, &part.dry_land_mask, &neighborhoods);
            if is_hard_biome_style(style)
                && !is_style_biomically_plausible(style, o_elev, o_biome, o_temp, o_precip, o_flux, &o_hood)
            {
                score -= 5.0;
            }
            if style_pool.len() > 1 && Some(style) == sphere_style {
                score -= 4.0;
            }
            if is_ancient_monumental_style(style) {
                score += 0.5;
            }
            score += part.epoch_rng.range(0.0, 0.5);
            if score > best_score {
                best_score = score;
                best_style = style;
            }
        }

        let hood = neighborhoods[origin].unwrap_or_else(|| inspect_cell_neighborhood(state, origin));
        let culture_type = derive_culture_type(state, origin, &hood, best_style, &mut part.epoch_rng);
        let namebase_id = select_namebase_id_for_style(state, best_style, &mut part.epoch_rng);
        let id = alloc.alloc();
        let sphere_id = cell_sphere_id[origin];
        let precursor = Culture {
            id,
            name: String::new(),
            status: Some(CultureStatus::Extinct),
            // `cellSphereId[origin] || undefined`
            sphere_id: if sphere_id != 0 { Some(sphere_id as u32) } else { None },
            primary_language_id: 0,
            namebase_id,
            architectural_style: best_style,
            culture_type,
            expansionism: part.epoch_rng.range(1.1, 1.5),
            color_hex: CULTURE_PALETTE[0].to_string(),
            origin_cell_id: origin as u32,
            pinned: false,
            parent_culture_id: None,
            subsumed_by_culture_id: None,
            secondary_language_ids: None,
        };
        let precursor_id = precursor.id;
        arena.push(precursor);
        extinct_cultures.push(arena.len() - 1);

        // Bounded Ward-Perkins core-to-frontier expansion
        let max_cost = diag_meters * part.epoch_rng.range(0.15, 0.22);
        let mut dist = vec![1e15f64; n];
        let mut p_heap = MinHeap::new();
        dist[origin] = 0.0;
        p_heap.push(origin as u32, 0.0);

        let mesh = &state.mesh;
        let cells = &mut state.cells;
        while let Some((curr, key)) = p_heap.pop() {
            let curr = curr as usize;
            if key > dist[curr] + 1e-4 {
                continue;
            }
            if part.dry_land_mask[curr] == 1 && (cells.pinned_mask[curr] & PIN_CULTURE) == 0 {
                let norm = min(1.0, key / max(1.0, max_cost));
                let strength = max(36.0, min(255.0, round(255.0 * det_exp(-1.85 * norm * norm))));
                if strength > cells.substrate_strength[curr] as f64 {
                    cells.substrate_culture_id[curr] = precursor_id as u16;
                    cells.substrate_strength[curr] = fmg_js::to_uint8(strength);
                }
            }

            let s = mesh.cell_neighbor_offsets[curr] as usize;
            let e = mesh.cell_neighbor_offsets[curr + 1] as usize;
            for i in s..e {
                let nb = mesh.cell_neighbor_ids[i] as usize;
                if part.dry_land_mask[nb] == 0 && cells.waterbody_id[nb] != 0 {
                    continue;
                }
                let step = half_edge_meters[i];
                let mult = if part.dry_land_mask[nb] == 1 {
                    if cells.elevation_meters[nb] as f64 > 850.0 {
                        2.2
                    } else if cells.runoff_flux[nb] as f64 > 6.0 {
                        0.85
                    } else {
                        1.0
                    }
                } else {
                    2.8
                };
                let next_cost = key + step * mult;
                if next_cost <= max_cost && next_cost < dist[nb] {
                    dist[nb] = next_cost;
                    p_heap.push(nb as u32, next_cost);
                }
            }
        }
    }
    // 3. Epoch 1 — Living Peoples, Expansion/Conquest Waves & Refugia
    let living_cultures: Vec<usize> = (0..pinned_len).filter(|&i| is_living_culture(&arena[i])).collect();
    let pinned_non_living: Vec<usize> = (0..pinned_len).filter(|&i| !is_living_culture(&arena[i])).collect();
    let major_count = max(1.0, polity_count);
    let minority_count = max(2.0, (major_count * 0.5).ceil());
    let target_total_count = major_count + minority_count;
    let mut placed_origins: Vec<usize> = Vec::new();
    let mut placed_origin_set: FxHashSet<usize> = FxHashSet::default();
    for &i in &living_cultures {
        let pc = &arena[i];
        let oc = pc.origin_cell_id as usize;
        if oc < n && part.dry_land_mask[oc] == 1 {
            placed_origins.push(oc);
            placed_origin_set.insert(oc);
        }
    }
    let major_needed = max(0.0, major_count - living_cultures.len() as f64);
    let minority_needed = max(0.0, target_total_count - living_cultures.len() as f64 - major_needed);
    let mut planned_origins: Vec<(usize, bool)> = Vec::new();
    let major_spacing = diag_meters / max(2.5, major_count * 1.15);
    for factor in [1.0, 0.7, 0.45, 0.25, 0.0] {
        if planned_origins.len() as f64 >= major_needed {
            break;
        }
        let spacing = major_spacing * factor;
        for &c in &unpinned_dry_cells {
            if planned_origins.len() as f64 >= major_needed {
                break;
            }
            if placed_origin_set.contains(&c) {
                continue;
            }
            if factor > 0.0 && habitability[c] as f64 <= 0.12 {
                break;
            }
            if is_cell_too_close(&state.mesh, c, &placed_origins, spacing, planet_radius) {
                continue;
            }
            placed_origins.push(c);
            placed_origin_set.insert(c);
            planned_origins.push((c, true));
        }
    }
    let mut niche_buckets: [Vec<NicheEntry>; 5] = Default::default();
    let cells = &state.cells;
    for &c in &unpinned_dry_cells {
        if placed_origin_set.contains(&c) {
            continue;
        }
        let hood = neighborhoods[c].unwrap();
        let elev = cells.elevation_meters[c] as f64;
        let biome = BIOMES[cells.biome_id[c] as usize];
        let flux = cells.runoff_flux[c] as f64;
        let hab = habitability[c] as f64;

        if elev > 800.0 || hood.max_relief > 240.0 || biome == Biome::Alpine {
            niche_buckets[0].push(NicheEntry {
                cell_id: c,
                score: hab + (if elev > 900.0 { 0.55 } else { 0.25 }) + min(0.8, hood.max_relief / 400.0),
            });
        } else if is_forest_biome(biome) {
            niche_buckets[1].push(NicheEntry { cell_id: c, score: hab + min(0.6, cells.precip_mm[c] as f64 / 2000.0) });
        } else if hood.ocean_neighbors > 0 || biome == Biome::Wetland {
            let is_island = hood.ocean_neighbors > 0 && hood.land_neighbors <= 2;
            niche_buckets[2].push(NicheEntry {
                cell_id: c,
                score: hab + (if is_island { 0.65 } else { 0.2 }) + (if biome == Biome::Wetland { 0.5 } else { 0.0 }),
            });
        } else if biome == Biome::Desert || biome == Biome::Savanna || biome == Biome::MediterraneanScrub {
            niche_buckets[3].push(NicheEntry { cell_id: c, score: hab + (if flux > 3.0 { 0.45 } else { 0.15 }) });
        } else if biome == Biome::TemperateGrassland || biome == Biome::Tundra {
            niche_buckets[4]
                .push(NicheEntry { cell_id: c, score: hab + (if hood.ocean_neighbors == 0 { 0.35 } else { 0.1 }) });
        }
    }
    for bucket in niche_buckets.iter_mut() {
        fmg_js::sort::v8_sort_copy(bucket, |a, b| {
            if b.score != a.score {
                b.score - a.score
            } else {
                a.cell_id as f64 - b.cell_id as f64
            }
        });
    }
    let minority_spacing = diag_meters / max(4.0, target_total_count * 1.4);
    let start_niche_idx = part.epoch_rng.int(0.0, NICHE_ORDER.len() as f64 - 1.0) as usize;
    CulturesAllocCultureId {
        half_edge_meters,
        alloc,
        arena,
        cell_sphere_id,
        diag_meters,
        extinct_cultures,
        habitability,
        living_cultures,
        major_count,
        minority_needed: minority_needed as usize,
        minority_spacing,
        neighborhoods,
        niche_buckets,
        pinned_non_living,
        placed_origin_set,
        placed_origins,
        planned_origins,
        sphere_by_id,
        spheres,
        start_niche_idx,
        style_pool,
        unpinned_dry_cells,
    }
}
