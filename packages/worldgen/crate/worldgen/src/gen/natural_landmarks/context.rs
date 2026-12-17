//! What every landmark step shares: the naming random stream, the map's scale, the cells taken by
//! towns, rural sites and volcanoes, and the names already used.

use super::neighbors;
use crate::core::{create_prng, derive_seed, haversine_meters, Culture, Prng, Settlement, WorldState};
use crate::gen::naming::{generate_markov_word, NameSet};
use crate::js_round;
use crate::summaries::by_id::ById;
use rustc_hash::FxHashSet;

pub(crate) struct LandmarkContext<'a> {
    pub state: &'a WorldState,
    pub rng: Prng,
    pub settlement_by_id: ById<&'a Settlement>,
    /// Cells holding a town, rural site or volcano.
    pub occupied: Vec<bool>,
    /// Neighbours of occupied cells.
    pub near_occupied: Vec<bool>,
    pub min_lon: f64,
    pub max_lon: f64,
    pub min_lat: f64,
    pub max_lat: f64,
    pub planet_r: f64,
    pub width_km: f64,
    pub avg_cell_area_km2: f64,
    pub approx_cell_spacing_km: f64,
    pub min_forest_cells: usize,
    pub target_forest_cells: usize,
    pub max_forest_cells: usize,
    culture_by_id: ById<&'a Culture>,
    living_settlements: Vec<&'a Settlement>,
    used_words: NameSet,
    used_names: FxHashSet<String>,
}

/// Cells holding a town, rural site or volcano, and the neighbours of those cells.
fn occupancy(state: &WorldState) -> (Vec<bool>, Vec<bool>) {
    let n = state.mesh.cell_count as usize;
    let mut occupied = vec![false; n];
    let mut near = vec![false; n];
    let rural = state.rural_sites.as_deref().unwrap_or(&[]);
    let cells = state.settlements.iter().map(|s| s.cell_id).chain(rural.iter().map(|r| r.cell_id));
    for c in cells.chain(state.volcanoes.iter().map(|v| v.cell_id)) {
        let c = c as usize;
        if c < n {
            occupied[c] = true;
        }
    }
    for c in (0..n).filter(|&c| occupied[c]) {
        for &nb in neighbors(&state.mesh, c) {
            near[nb as usize] = true;
        }
    }
    (occupied, near)
}

impl<'a> LandmarkContext<'a> {
    pub fn new(state: &'a WorldState) -> Self {
        let b = &state.meta.bounds;
        let (mid_lon, mid_lat) = ((b.min_lon + b.max_lon) * 0.5, (b.min_lat + b.max_lat) * 0.5);
        let planet_r = state.meta.planet_radius_meters;
        let width_km = f64::max(10.0, haversine_meters(b.min_lon, mid_lat, b.max_lon, mid_lat, planet_r) / 1000.0);
        let height_km = f64::max(10.0, haversine_meters(mid_lon, b.min_lat, mid_lon, b.max_lat, planet_r) / 1000.0);
        let cell_count = f64::max(1.0, state.mesh.cell_count as f64);
        let avg = f64::max(10.0, (width_km * height_km) / cell_count);
        let cells_for = |km2: f64, min: f64| f64::max(min, js_round(km2 / avg)) as usize;
        let (occupied, near_occupied) = occupancy(state);
        Self {
            state,
            rng: create_prng(derive_seed(state.meta.world_seed as f64, "natural-landmarks")),
            settlement_by_id: state.settlements.iter().map(|s| (s.id, s)).collect(),
            occupied,
            near_occupied,
            min_lon: b.min_lon,
            max_lon: b.max_lon,
            min_lat: b.min_lat,
            max_lat: b.max_lat,
            planet_r,
            width_km,
            avg_cell_area_km2: avg,
            approx_cell_spacing_km: avg.sqrt(),
            min_forest_cells: cells_for(450.0, 2.0),
            target_forest_cells: cells_for(5_500.0, 3.0),
            max_forest_cells: cells_for(9_500.0, 6.0),
            culture_by_id: state.cultures.iter().map(|c| (c.id, c)).collect(),
            living_settlements: state.settlements.iter().filter(|s| s.culture_id > 0).collect(),
            used_words: NameSet::default(),
            used_names: state.volcanoes.iter().map(|v| v.name.clone()).collect(),
        }
    }

    /// Lon/lat of cell `c` as the mesh stores them.
    pub fn cell_lon_lat(&self, c: usize) -> (f64, f64) {
        (self.state.mesh.cell_lon[c] as f64, self.state.mesh.cell_lat[c] as f64)
    }

    /// The culture naming a feature at `cell` (the nearest living town's when the cell has none).
    fn naming_culture(&self, cell: usize, lon: f64, lat: f64) -> u32 {
        let cid = self.state.cells.culture_id.get(cell).map_or(0, |&c| c as u32);
        if cid > 0 || self.living_settlements.is_empty() {
            return cid;
        }
        let mut best = (f64::INFINITY, cid);
        for s in &self.living_settlements {
            let (dx, dy) = (s.lon - lon, s.lat - lat);
            let d = dx * dx + dy * dy;
            if d < best.0 {
                best = (d, s.culture_id);
            }
        }
        best.1
    }

    /// A fresh Markov word in the language of the culture at `cell` (or near `lon`/`lat`).
    pub fn pick_word(&mut self, cell: usize, lon: f64, lat: f64) -> String {
        let cid = self.naming_culture(cell, lon, lat);
        let nb_id = self.culture_by_id.get(cid).map(|c| c.namebase_id.as_str()).filter(|id| !id.is_empty());
        let namebases = &self.state.namebases;
        let nb = nb_id.and_then(|id| namebases.iter().rfind(|nb| nb.id == id)).or(namebases.first());
        let Some(nb) = nb else {
            return format!("Land{}", self.used_words.len() + 1);
        };
        let seed = self.rng.int(0.0, 2_147_483_647.0) as u32;
        let mut word_rng = create_prng(seed);
        generate_markov_word(nb, &mut word_rng, Some(&mut self.used_words))
    }

    /// `candidates` with one drawn by `weights` moved to the front.
    pub fn prioritize(&mut self, candidates: Vec<String>, weights: &[f64]) -> Vec<String> {
        if candidates.len() <= 1 {
            return candidates;
        }
        debug_assert_eq!(candidates.len(), weights.len());
        let total: f64 = weights.iter().fold(0.0, |a, w| a + w);
        let mut r = self.rng.next() * total;
        let mut idx = 0;
        for (i, w) in weights.iter().enumerate() {
            r -= w;
            if r <= 0.0 {
                idx = i;
                break;
            }
        }
        let mut out = Vec::with_capacity(candidates.len());
        out.push(candidates[idx].clone());
        out.extend(candidates.into_iter().enumerate().filter(|&(i, _)| i != idx).map(|(_, c)| c));
        out
    }

    /// The first unused name of `candidates`, else the first numbered (`"<first> 2"`, ...).
    pub fn unique_name(&mut self, candidates: Vec<String>) -> String {
        if let Some(c) = candidates.iter().find(|c| !self.used_names.contains(*c)) {
            self.used_names.insert(c.clone());
            return c.clone();
        }
        let base = &candidates[0];
        let resolved = (2..).map(|i| format!("{base} {i}")).find(|n| !self.used_names.contains(n)).unwrap();
        self.used_names.insert(resolved.clone());
        resolved
    }

    /// `forms` with `word` in place of each `_` (`"Lake _"` -> `"Lake Veln"`).
    pub fn named(word: &str, forms: &[&str]) -> Vec<String> {
        forms.iter().map(|f| f.replace('_', word)).collect()
    }
}
