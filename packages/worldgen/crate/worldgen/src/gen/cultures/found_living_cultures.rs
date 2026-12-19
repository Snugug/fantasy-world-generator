//! The living peoples of Epoch 1: the minority origins in their niches, and the Early Settler
//! culture founded at each planned origin, inheriting its macro sphere's style.
//! (Port of the first part of packages/generator/src/cultures/culture-by-id.ts.)

use super::culture_stage_setup::CultureStage;
use super::is_style_biomically_plausible::{
    inspect_cell_neighborhood, is_forest_biome, is_hard_biome_style, is_style_biomically_plausible, CellNeighborhood,
    NICHE_ORDER,
};
use super::plan_peoples::PeoplesPlan;
use super::score_cell_habitability::is_cell_too_close;
use super::score_style_ecological_fit::{derive_culture_type, score_style_ecological_fit, select_namebase_id_for_style};
use crate::core::{ArchitecturalStyle, Biome, Culture, CultureStatus, Prng, WorldState, BIOMES, CULTURE_PALETTE};

/// Plans the origin of each minority people still needed: the best free cell of a niche (the
/// niches taken in turn), else the most habitable free cell, spaced from the origins so far.
pub(super) fn place_minority_origins(state: &WorldState, ac: &mut PeoplesPlan) {
    for m in 0..ac.minority_needed {
        let chosen_cell = pick_niche_origin(state, ac, m).or_else(|| pick_spaced_origin(state, ac));
        if let Some(c) = chosen_cell {
            ac.placed_origins.push(c);
            ac.placed_origin_set.insert(c);
            ac.planned_origins.push((c, false));
        }
    }
}

/// The best free cell of the first niche (from minority `m`'s turn on) that has one far enough
/// from the origins so far, the spacing relaxed step by step.
fn pick_niche_origin(state: &WorldState, ac: &PeoplesPlan, m: usize) -> Option<usize> {
    let planet_radius = state.meta.planet_radius_meters;
    for offset in 0..NICHE_ORDER.len() {
        let niche_idx = (ac.start_niche_idx + m + offset) % NICHE_ORDER.len();
        let bucket = &ac.niche_buckets[niche_idx];
        if bucket.is_empty() {
            continue;
        }
        for factor in [1.0, 0.65, 0.35, 0.0] {
            let spacing = ac.minority_spacing * factor;
            for entry in bucket {
                if ac.placed_origin_set.contains(&entry.cell_id) {
                    continue;
                }
                if is_cell_too_close(&state.mesh, entry.cell_id, &ac.placed_origins, spacing, planet_radius) {
                    continue;
                }
                return Some(entry.cell_id);
            }
        }
    }
    None
}

/// The most habitable free unpinned dry cell far enough from the origins so far, the spacing
/// relaxed step by step.
fn pick_spaced_origin(state: &WorldState, ac: &PeoplesPlan) -> Option<usize> {
    let planet_radius = state.meta.planet_radius_meters;
    for factor in [0.65, 0.3, 0.0] {
        let spacing = ac.minority_spacing * factor;
        for &c in &ac.unpinned_dry_cells {
            if ac.placed_origin_set.contains(&c) {
                continue;
            }
            if is_cell_too_close(&state.mesh, c, &ac.placed_origins, spacing, planet_radius) {
                continue;
            }
            return Some(c);
        }
    }
    None
}

/// The land at a planned origin, as the style fit reads it.
struct OriginSite {
    elev: f64,
    biome: Biome,
    temp: f64,
    precip: f64,
    flux: f64,
    hood: CellNeighborhood,
}

impl OriginSite {
    fn at(state: &WorldState, ac: &PeoplesPlan, cell_id: usize) -> Self {
        let cells = &state.cells;
        OriginSite {
            elev: cells.elevation_meters[cell_id] as f64,
            biome: BIOMES[cells.biome_id[cell_id] as usize],
            temp: cells.temp_mean_c[cell_id] as f64,
            precip: cells.precip_mm[cell_id] as f64,
            flux: cells.runoff_flux[cell_id] as f64,
            hood: ac.neighborhoods[cell_id].unwrap_or_else(|| inspect_cell_neighborhood(state, cell_id)),
        }
    }

    fn is_plausible(&self, style: ArchitecturalStyle) -> bool {
        is_style_biomically_plausible(style, self.elev, self.biome, self.temp, self.precip, self.flux, &self.hood)
    }

    fn fit(&self, style: ArchitecturalStyle) -> f64 {
        score_style_ecological_fit(style, self.elev, self.biome, self.temp, self.precip, self.flux, &self.hood)
    }

    /// A minority's site, or land that asks for a style of its own: heights, deserts, wetlands,
    /// forests and small islands.
    fn is_specialist(&self, is_major: bool) -> bool {
        let (elev, biome, hood) = (self.elev, self.biome, &self.hood);
            !is_major
                || elev > 850.0
                || hood.max_relief > 260.0
                || biome == Biome::Alpine
                || biome == Biome::Desert
                || biome == Biome::Wetland
                || is_forest_biome(biome)
                || (hood.ocean_neighbors > 0 && hood.land_neighbors <= 2)
    }
}

/// Instantiate Early Settler living cultures inheriting macro sphere styles
pub(super) fn found_living_cultures(state: &WorldState, pc: &mut CultureStage, ac: &mut PeoplesPlan) {
    for i in 0..ac.planned_origins.len() {
        let (cell_id, is_major) = ac.planned_origins[i];
        found_culture_at(state, &mut pc.epoch_rng, ac, cell_id, is_major);
    }
}

/// The id of the sphere holding `cell_id` (the first sphere's, or 1, for a cell in none).
fn sphere_id_at(ac: &PeoplesPlan, cell_id: usize) -> u32 {
    let cs = ac.cell_sphere_id[cell_id] as u32;
    if cs != 0 {
        cs
    } else {
        match ac.spheres.first().map(|s| s.id) {
            Some(id) if id != 0 => id,
            _ => 1,
        }
    }
}

/// Founds the living culture rising at `cell_id` and lists it among the living.
fn found_culture_at(state: &WorldState, epoch_rng: &mut Prng, ac: &mut PeoplesPlan, cell_id: usize, is_major: bool) {
    let site = OriginSite::at(state, ac, cell_id);
    let sid = sphere_id_at(ac, cell_id);
    let sphere = match ac.sphere_by_id.get(&sid) {
        Some(&i) => &ac.spheres[i],
        None => &ac.spheres[0],
    };
    let architectural_style = settler_style(&site, sphere.architectural_style, is_major, ac.style_pool, epoch_rng);

    let culture_type = derive_culture_type(state, cell_id, &site.hood, architectural_style, epoch_rng);
    let namebase_id = select_namebase_id_for_style(state, architectural_style, epoch_rng);
    let expansionism = if is_major { epoch_rng.range(1.15, 1.75) } else { epoch_rng.range(0.35, 0.65) };
    let id = ac.alloc.alloc();

    ac.arena.push(Culture {
        id,
        name: String::new(),
        status: Some(CultureStatus::Living),
        sphere_id: Some(sid),
        primary_language_id: 0,
        namebase_id,
        architectural_style,
        culture_type,
        expansionism,
        color_hex: CULTURE_PALETTE[0].to_string(),
        origin_cell_id: cell_id as u32,
        pinned: false,
        parent_culture_id: None,
        subsumed_by_culture_id: None,
        secondary_language_ids: None,
    });
    ac.living_cultures.push(ac.arena.len() - 1);
}

/// The style of the people founded at `site`: its sphere's, unless that is implausible there, or
/// a specialist site prefers a much better-fitting one from the pool on one draw of `epoch_rng`.
fn settler_style(
    site: &OriginSite,
    sphere_style: ArchitecturalStyle,
    is_major: bool,
    style_pool: &[ArchitecturalStyle],
    epoch_rng: &mut Prng,
) -> ArchitecturalStyle {
    let mut architectural_style = sphere_style;
    let inherited_plausible = site.is_plausible(architectural_style);
    let is_specialist_site = site.is_specialist(is_major);

    if (!inherited_plausible || is_specialist_site) && style_pool.len() > 1 {
        let sphere_fit = if inherited_plausible { site.fit(architectural_style) } else { -10.0 };
        let (best_alt, best_alt_fit) =
            best_alternative_style(site, architectural_style, inherited_plausible, is_major, style_pool);
        if !inherited_plausible && best_alt_fit > f64::NEG_INFINITY {
            architectural_style = best_alt;
        } else if best_alt != architectural_style
            && best_alt_fit >= sphere_fit + 0.75
            && epoch_rng.next() < (if is_major { 0.3 } else { 0.55 })
        {
            architectural_style = best_alt;
        }
    }
    architectural_style
}

/// The plausible style of the pool fitting the site best (hard-biome styles favoured for a
/// minority), other than a plausible inherited one, and its fit.
fn best_alternative_style(
    site: &OriginSite,
    architectural_style: ArchitecturalStyle,
    inherited_plausible: bool,
    is_major: bool,
    style_pool: &[ArchitecturalStyle],
) -> (ArchitecturalStyle, f64) {
    let mut best_alt = architectural_style;
    let mut best_alt_fit = f64::NEG_INFINITY;
    for &candidate in style_pool {
        if !site.is_plausible(candidate) {
            continue;
        }
        if inherited_plausible && candidate == architectural_style {
            continue;
        }
        let mut fit = site.fit(candidate);
        if !is_major && is_hard_biome_style(candidate) {
            fit += 0.45;
        }
        if fit > best_alt_fit {
            best_alt_fit = fit;
            best_alt = candidate;
        }
    }
    (best_alt, best_alt_fit)
}
