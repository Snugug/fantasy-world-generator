//! What the cultures stage starts from: its PRNG streams, the pinned cultures, the dry-land mask
//! and cells cleared of every unpinned culture.
//! (Port of packages/generator/src/cultures/pinned-cultures.ts.)

use crate::core::{create_prng, derive_seed, Culture, CultureStatus, Prng, WorldState, PIN_CULTURE};
use rustc_hash::FxHashSet;

/// What the set-up hands on (`meta`, `mesh`, `cells` are read from the state).
pub struct CultureStage {
    pub dry_land_count: usize,
    pub dry_land_mask: Vec<u8>,
    pub epoch_rng: Prng,
    pub n: usize,
    pub name_rng: Prng,
    pub pinned_cultures: Vec<Culture>,
    pub reserved_ids: FxHashSet<u32>,
    pub sphere_rng: Prng,
}

/// Seeds the stage's PRNG streams, keeps the pinned cultures and clears the rest off the cells.
pub fn set_up_culture_stage(state: &mut WorldState) -> CultureStage {
    let seed = state.meta.world_seed as f64;
    let n = state.mesh.cell_count as usize;
    let sphere_rng = create_prng(derive_seed(seed, "stage:cultures:spheres"));
    let epoch_rng = create_prng(derive_seed(seed, "stage:cultures:epochs"));
    let name_rng = create_prng(derive_seed(seed, "stage:cultures:names"));
    // `{ ...c, status: c.status ?? 'living' }` (a pinned culture without `status` would get the key
    // last in JS; the `Culture` struct keeps its declared order).
    let pinned_cultures: Vec<Culture> = state
        .cultures
        .iter()
        .filter(|c| c.pinned)
        .map(|c| {
            let mut c = c.clone();
            c.status = Some(c.status.unwrap_or(CultureStatus::Living));
            c
        })
        .collect();
    let mut reserved_ids: FxHashSet<u32> = pinned_cultures.iter().map(|c| c.id).collect();
    let mut dry_land_mask = vec![0u8; n];
    let mut dry_land_count = 0usize;
    let cells = &mut state.cells;
    for c in 0..n {
        let is_dry_land = cells.elevation_meters[c] as f64 >= 0.0 && cells.waterbody_id[c] == -1;
        if !is_dry_land {
            cells.culture_id[c] = 0;
            cells.substrate_culture_id[c] = 0;
            cells.substrate_strength[c] = 0;
            continue;
        }
        dry_land_mask[c] = 1;
        dry_land_count += 1;
        if (cells.pinned_mask[c] & PIN_CULTURE) == 0 {
            cells.culture_id[c] = 0;
            cells.substrate_culture_id[c] = 0;
            cells.substrate_strength[c] = 0;
        } else if cells.culture_id[c] > 0 {
            reserved_ids.insert(cells.culture_id[c] as u32);
        }
    }
    CultureStage {
        dry_land_count,
        dry_land_mask,
        epoch_rng,
        n,
        name_rng,
        pinned_cultures,
        reserved_ids,
        sphere_rng,
    }
}
