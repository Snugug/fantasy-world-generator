//! Smelter candidates around placed ore mines (part of step 6 of
//! packages/generator/src/rural-economy/spur-priority.ts).

use super::is_too_close::SiteCandidate;
use super::place_rural_sites::RuralSitePlacer;
use super::resolve_mine_deposit::FOREST_BIOMES;
use crate::core::{RuralSiteKind, WorldState, BIOMES};
use rustc_hash::FxHashSet;
use std::collections::BTreeSet;

/// Whether a cell is above sea level and not part of a waterbody.
fn is_dry_cell(state: &WorldState, cell: u32) -> bool {
    state.cells.elevation_meters[cell as usize] as f64 >= 0.0 && state.cells.waterbody_id[cell as usize] == -1
}

impl RuralSitePlacer<'_> {
    /// Smelters / bloomeries are sited strictly within 1-2 cells of an actual placed ore mine
    pub(super) fn push_smelter_candidates(&mut self) {
        let state = self.state;
        let mesh = &state.mesh;
        let mut smelter_seen: FxHashSet<u32> = FxHashSet::default();
        for mi in 0..self.placed_ore_mine_cells.len() {
            let mine_cell = self.placed_ore_mine_cells[mi];
            let mut ring1: Vec<u32> = Vec::new();
            let s1 = mesh.cell_neighbor_offsets[mine_cell as usize] as usize;
            let e1 = mesh.cell_neighbor_offsets[mine_cell as usize + 1] as usize;
            for k in s1..e1 {
                let nb = mesh.cell_neighbor_ids[k];
                if is_dry_cell(state, nb) {
                    ring1.push(nb);
                }
            }
            let mut candidates2: BTreeSet<u32> = ring1.iter().copied().collect();
            for &r1 in &ring1 {
                let s2 = mesh.cell_neighbor_offsets[r1 as usize] as usize;
                let e2 = mesh.cell_neighbor_offsets[r1 as usize + 1] as usize;
                for k in s2..e2 {
                    let nb2 = mesh.cell_neighbor_ids[k];
                    if is_dry_cell(state, nb2) {
                        candidates2.insert(nb2);
                    }
                }
            }
            for &c in &candidates2 {
                if c == mine_cell
                    || smelter_seen.contains(&c)
                    || self.used_site_cells.contains(&c)
                    || self.b_part.is_settlement_cell[c as usize] == 1
                {
                    continue;
                }
                smelter_seen.insert(c);
                self.push_smelter_candidate(c, ring1.contains(&c));
            }
        }
    }

    /// Scores one free cell near an ore mine as a smelter site, if it has fuel, water or a road.
    fn push_smelter_candidate(&mut self, c: u32, is_adj1: bool) {
        let (cells, b_part) = (&self.state.cells, &mut *self.b_part);
        let b_name = BIOMES[cells.biome_id[c as usize] as usize];
        let is_wooded = FOREST_BIOMES.contains(&b_name);
        let has_stream = cells.runoff_flux[c as usize] as f64 >= 5.0;
        if !is_wooded && !has_stream && b_part.on_land_route[c as usize] != 1 {
            return;
        }
        let score = (if is_adj1 { 1.3 } else { 0.95 })
            + (if is_wooded { 0.35 } else { 0.0 })
            + (if has_stream { 0.35 } else { 0.0 })
            + (if b_part.on_land_route[c as usize] == 1 { 0.25 } else { 0.0 })
            + b_part.rng.next() * 0.2;
        self.buckets[RuralSiteKind::Smelter as usize].push(SiteCandidate { cell_id: c, kind: RuralSiteKind::Smelter, score });
    }
}
