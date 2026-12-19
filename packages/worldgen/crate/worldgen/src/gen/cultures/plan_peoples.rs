//! The plan every later step of `generateCultures` works from: the culture arena and id
//! allocator, the surveyed dry land, the architectural spheres, the extinct precursors and the
//! planned origins of the living peoples.
//! (Port of packages/generator/src/cultures/alloc-culture-id.ts.)
//!
//! The TS keeps culture objects in several arrays at once (`livingCultures`, `extinctCultures`,
//! `cultureById`, …) and mutates them through any of them. Here every culture lives once in
//! `arena`; the arrays hold arena indices.

use super::build_architectural_spheres::build_architectural_spheres;
use super::extinct_precursors::{place_extinct_precursors, PrecursorInputs};
use super::is_style_biomically_plausible::{inspect_cell_neighborhood, is_forest_biome, CellNeighborhood, NICHE_ORDER};
use super::culture_stage_setup::CultureStage;
use super::score_cell_habitability::{is_cell_too_close, score_cell_habitability};
use crate::core::geo::haversine_meters;
use crate::core::{
    get_styles_for_tone, is_living_culture, ArchitecturalSphere, ArchitecturalStyle, Biome, Culture, WorldState, BIOMES,
    DEFAULT_MAP_WIDTH_KM, DEFAULT_WORLD_TONE, PIN_CULTURE,
};
use rayon::prelude::*;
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

/// What the plan hands on.
pub struct PeoplesPlan {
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

/// `haversineMeters(lon[c], lat[c], lon[nb], lat[nb], radius)` for every half-edge `c -> nb`, in parallel.
pub fn half_edge_haversine_meters(state: &WorldState, radius: f64) -> Vec<f64> {
    let mesh = &state.mesh;
    let offsets = &mesh.cell_neighbor_offsets[..=mesh.cell_count as usize];
    let mut out = vec![0.0; mesh.cell_neighbor_ids.len()];
    out.par_iter_mut().enumerate().for_each(|(i, d)| {
        // The cell half-edge `i` leaves: the last whose neighbours start at or before `i`.
        let c = offsets.partition_point(|&o| o as usize <= i) - 1;
        let nb = mesh.cell_neighbor_ids[i] as usize;
        *d = haversine_meters(mesh.cell_lon[c] as f64, mesh.cell_lat[c] as f64, mesh.cell_lon[nb] as f64, mesh.cell_lat[nb] as f64, radius);
    });
    out
}

/// Each dry cell's habitability and neighbourhood (worked out in parallel), and the unpinned dry
/// cells, most habitable first.
fn survey_dry_land(state: &WorldState, part: &CultureStage) -> (Vec<f32>, Vec<Option<CellNeighborhood>>, Vec<usize>) {
    let n = part.n;
    let mut habitability = vec![0f32; n];
    let mut neighborhoods: Vec<Option<CellNeighborhood>> = vec![None; n];
    let dry_land_mask = &part.dry_land_mask;
    habitability.par_iter_mut().zip(neighborhoods.par_iter_mut()).enumerate().for_each(|(c, (hab, hood))| {
        if dry_land_mask[c] != 0 {
            *hab = score_cell_habitability(state, c) as f32;
            *hood = Some(inspect_cell_neighborhood(state, c));
        }
    });
    let mut unpinned_dry_cells: Vec<usize> =
        (0..n).filter(|&c| part.dry_land_mask[c] != 0 && (state.cells.pinned_mask[c] & PIN_CULTURE) == 0).collect();
    unpinned_dry_cells.sort_by(|&a, &b| habitability[b].total_cmp(&habitability[a]).then(a.cmp(&b)));
    (habitability, neighborhoods, unpinned_dry_cells)
}

/// The origins of the living pinned cultures, then the planned origins of the major peoples
/// still needed: the most habitable unpinned dry cells, spaced apart, the spacing relaxed step by step.
struct OriginPlan {
    placed_origins: Vec<usize>,
    placed_origin_set: FxHashSet<usize>,
    planned_origins: Vec<(usize, bool)>,
}

fn plan_major_origins(
    state: &WorldState,
    dry_land_mask: &[u8],
    (living, arena): (&[usize], &[Culture]),
    (habitability, unpinned_dry_cells): (&[f32], &[usize]),
    major_needed: f64,
    major_spacing: f64,
) -> OriginPlan {
    let mut plan = OriginPlan { placed_origins: Vec::new(), placed_origin_set: FxHashSet::default(), planned_origins: Vec::new() };
    for &i in living {
        let oc = arena[i].origin_cell_id as usize;
        if oc < dry_land_mask.len() && dry_land_mask[oc] == 1 {
            plan.placed_origins.push(oc);
            plan.placed_origin_set.insert(oc);
        }
    }
    let planet_radius = state.meta.planet_radius_meters;
    for factor in [1.0, 0.7, 0.45, 0.25, 0.0] {
        if plan.planned_origins.len() as f64 >= major_needed {
            break;
        }
        let spacing = major_spacing * factor;
        for &c in unpinned_dry_cells {
            if plan.planned_origins.len() as f64 >= major_needed {
                break;
            }
            if plan.placed_origin_set.contains(&c) {
                continue;
            }
            if factor > 0.0 && habitability[c] as f64 <= 0.12 {
                break;
            }
            if is_cell_too_close(&state.mesh, c, &plan.placed_origins, spacing, planet_radius) {
                continue;
            }
            plan.placed_origins.push(c);
            plan.placed_origin_set.insert(c);
            plan.planned_origins.push((c, true));
        }
    }
    plan
}

/// The niche a minority people may hold at `c` (indexed like `NICHE_ORDER`: highland, forest,
/// coast/wetland, arid, steppe) and how well it suits them there.
fn niche_of(state: &WorldState, c: usize, hood: &CellNeighborhood, hab: f64) -> Option<(usize, f64)> {
    let cells = &state.cells;
    let elev = cells.elevation_meters[c] as f64;
    let biome = BIOMES[cells.biome_id[c] as usize];
    let flux = cells.runoff_flux[c] as f64;
    if elev > 800.0 || hood.max_relief > 240.0 || biome == Biome::Alpine {
        Some((0, hab + (if elev > 900.0 { 0.55 } else { 0.25 }) + f64::min(0.8, hood.max_relief / 400.0)))
    } else if is_forest_biome(biome) {
        Some((1, hab + f64::min(0.6, cells.precip_mm[c] as f64 / 2000.0)))
    } else if hood.ocean_neighbors > 0 || biome == Biome::Wetland {
        let is_island = hood.ocean_neighbors > 0 && hood.land_neighbors <= 2;
        Some((2, hab + (if is_island { 0.65 } else { 0.2 }) + (if biome == Biome::Wetland { 0.5 } else { 0.0 })))
    } else if biome == Biome::Desert || biome == Biome::Savanna || biome == Biome::MediterraneanScrub {
        Some((3, hab + (if flux > 3.0 { 0.45 } else { 0.15 })))
    } else if biome == Biome::TemperateGrassland || biome == Biome::Tundra {
        Some((4, hab + (if hood.ocean_neighbors == 0 { 0.35 } else { 0.1 })))
    } else {
        None
    }
}

/// `nicheBuckets`: the unplaced unpinned dry cells by niche, best first.
fn niche_buckets_of(
    state: &WorldState,
    unpinned_dry_cells: &[usize],
    placed_origin_set: &FxHashSet<usize>,
    habitability: &[f32],
    neighborhoods: &[Option<CellNeighborhood>],
) -> [Vec<NicheEntry>; 5] {
    let mut niche_buckets: [Vec<NicheEntry>; 5] = Default::default();
    for &c in unpinned_dry_cells {
        if placed_origin_set.contains(&c) {
            continue;
        }
        let hood = neighborhoods[c].unwrap();
        if let Some((niche, score)) = niche_of(state, c, &hood, habitability[c] as f64) {
            niche_buckets[niche].push(NicheEntry { cell_id: c, score });
        }
    }
    for bucket in niche_buckets.iter_mut() {
        bucket.sort_by(|a, b| b.score.total_cmp(&a.score).then(a.cell_id.cmp(&b.cell_id)));
    }
    niche_buckets
}

/// How many peoples the map holds: majors (one per polity), minorities, and their spacings.
struct PeopleCounts {
    major_count: f64,
    major_needed: f64,
    minority_needed: f64,
    major_spacing: f64,
    minority_spacing: f64,
}

impl PeopleCounts {
    fn new(polity_count: f64, living: f64, diag_meters: f64) -> Self {
        let major_count = f64::max(1.0, polity_count);
        let minority_count = f64::max(2.0, (major_count * 0.5).ceil());
        let target_total_count = major_count + minority_count;
        let major_needed = f64::max(0.0, major_count - living);
        PeopleCounts {
            major_count,
            major_needed,
            minority_needed: f64::max(0.0, target_total_count - living - major_needed),
            major_spacing: diag_meters / f64::max(2.5, major_count * 1.15),
            minority_spacing: diag_meters / f64::max(4.0, target_total_count * 1.4),
        }
    }
}

/// The macro architectural spheres (recorded on the world) and each cell's sphere.
fn build_spheres(
    state: &mut WorldState,
    part: &mut CultureStage,
    (habitability, neighborhoods, unpinned_dry_cells): (&[f32], &[Option<CellNeighborhood>], &[usize]),
    (diag_meters, half_edge_meters): (f64, &[f64]),
    style_pool: &'static [ArchitecturalStyle],
) -> (Vec<ArchitecturalSphere>, Vec<u8>) {
    let (spheres, cell_sphere_id) = build_architectural_spheres(
        state,
        &part.dry_land_mask,
        habitability,
        neighborhoods,
        unpinned_dry_cells,
        diag_meters,
        half_edge_meters,
        style_pool,
        &mut part.sphere_rng,
    );
    state.architectural_spheres = Some(spheres.clone());
    (spheres, cell_sphere_id)
}

/// Surveys the dry land, builds the spheres, places the extinct precursors and plans the origins
/// of the major peoples.
pub fn plan_peoples(state: &mut WorldState, part: &mut CultureStage) -> PeoplesPlan {
    let mut alloc = CultureIdAllocator { next: 1, reserved: std::mem::take(&mut part.reserved_ids) };
    let (habitability, neighborhoods, unpinned_dry_cells) = survey_dry_land(state, part);
    let meta = &state.meta;
    let planet_radius = meta.planet_radius_meters;
    let diag_meters =
        haversine_meters(meta.bounds.min_lon, meta.bounds.min_lat, meta.bounds.max_lon, meta.bounds.max_lat, planet_radius);
    let half_edge_meters = half_edge_haversine_meters(state, planet_radius);
    let polity_count = meta.params.polity_count as f64;
    let style_pool = get_styles_for_tone(meta.params.world_tone.unwrap_or(DEFAULT_WORLD_TONE));
    // 1. Macro Architectural Spheres (2-5 per map)
    let dry = (&habitability[..], &neighborhoods[..], &unpinned_dry_cells[..]);
    let (spheres, cell_sphere_id) = build_spheres(state, part, dry, (diag_meters, &half_edge_meters), style_pool);
    let sphere_by_id: FxHashMap<u32, usize> = spheres.iter().enumerate().map(|(i, sp)| (sp.id, i)).collect();
    // 2. Epoch 0 — Extinct Precursors (0-2 per map) & Ward-Perkins survival gradient
    let mut arena: Vec<Culture> = std::mem::take(&mut part.pinned_cultures);
    let pinned_len = arena.len();
    let precursors = PrecursorInputs {
        dry_land_mask: &part.dry_land_mask,
        dry_land_count: part.dry_land_count,
        habitability: &habitability,
        neighborhoods: &neighborhoods,
        unpinned_dry_cells: &unpinned_dry_cells,
        diag_meters,
        half_edge_meters: &half_edge_meters,
        style_pool,
        cell_sphere_id: &cell_sphere_id,
        sphere_by_id: &sphere_by_id,
        spheres: &spheres,
        map_width_km: state.meta.params.map_width_km.unwrap_or(DEFAULT_MAP_WIDTH_KM),
        polity_count,
    };
    let extinct_cultures = place_extinct_precursors(state, &precursors, &mut part.epoch_rng, &mut alloc, &mut arena);
    // 3. Epoch 1 — Living Peoples, Expansion/Conquest Waves & Refugia
    let (living_cultures, pinned_non_living): (Vec<usize>, Vec<usize>) = (0..pinned_len).partition(|&i| is_living_culture(&arena[i]));
    let pc = PeopleCounts::new(polity_count, living_cultures.len() as f64, diag_meters);
    let (living, dry) = ((&living_cultures[..], &arena[..]), (&habitability[..], &unpinned_dry_cells[..]));
    let plan = plan_major_origins(state, &part.dry_land_mask, living, dry, pc.major_needed, pc.major_spacing);
    let niche_buckets = niche_buckets_of(state, &unpinned_dry_cells, &plan.placed_origin_set, &habitability, &neighborhoods);
    let start_niche_idx = part.epoch_rng.int(0.0, NICHE_ORDER.len() as f64 - 1.0) as usize;
    PeoplesPlan {
        half_edge_meters,
        alloc,
        arena,
        cell_sphere_id,
        diag_meters,
        extinct_cultures,
        habitability,
        living_cultures,
        major_count: pc.major_count,
        minority_needed: pc.minority_needed as usize,
        minority_spacing: pc.minority_spacing,
        neighborhoods,
        niche_buckets,
        pinned_non_living,
        placed_origin_set: plan.placed_origin_set,
        placed_origins: plan.placed_origins,
        planned_origins: plan.planned_origins,
        sphere_by_id,
        spheres,
        start_niche_idx,
        style_pool,
        unpinned_dry_cells,
    }
}
