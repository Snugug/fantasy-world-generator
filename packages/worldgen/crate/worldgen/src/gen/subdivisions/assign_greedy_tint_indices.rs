//! Port of packages/generator/src/subdivisions/assign-greedy-tint-indices.ts.

use crate::core::{Biome, Municipality, Province, BIOMES, SUBDIVISION_TINT_COUNT};
use rustc_hash::{FxHashMap, FxHashSet};

/// `BIOME_MULT_TABLE` (a `Float32Array`).
pub fn biome_mult_table() -> [f32; 15] {
    let mut arr = [0f32; 15];
    for (i, &b) in BIOMES.iter().enumerate() {
        arr[i] = if b == Biome::TemperateGrassland
            || b == Biome::TemperateDeciduousForest
            || b == Biome::MediterraneanScrub
            || b == Biome::Savanna
        {
            0.9
        } else if b == Biome::Desert || b == Biome::Tundra || b == Biome::Wetland {
            1.75
        } else if b == Biome::Ice || b == Biome::Alpine {
            3.2
        } else {
            1.0
        };
    }
    arr
}

/// What `assignGreedyTintIndices` needs of an entity: `{ id, tintIndex, pinned }`.
pub trait Tintable {
    fn id(&self) -> u32;
    fn tint_index(&self) -> u32;
    fn set_tint_index(&mut self, t: u32);
    fn pinned(&self) -> bool;
}

impl Tintable for Province {
    fn id(&self) -> u32 {
        self.id
    }
    fn tint_index(&self) -> u32 {
        self.tint_index
    }
    fn set_tint_index(&mut self, t: u32) {
        self.tint_index = t;
    }
    fn pinned(&self) -> bool {
        self.pinned
    }
}

impl Tintable for Municipality {
    fn id(&self) -> u32 {
        self.id
    }
    fn tint_index(&self) -> u32 {
        self.tint_index
    }
    fn set_tint_index(&mut self, t: u32) {
        self.tint_index = t;
    }
    fn pinned(&self) -> bool {
        self.pinned
    }
}

/// `assignGreedyTintIndices`: `entities` are indices into `arena`.
pub fn assign_greedy_tint_indices<T: Tintable>(
    arena: &mut [T],
    entities: &[usize],
    adjacency: &FxHashMap<u32, FxHashSet<u32>>,
    anchor_entity_id: Option<u32>,
) {
    let mut tint_by_id: FxHashMap<u32, u32> = FxHashMap::default();
    for &e in entities {
        if arena[e].pinned() {
            tint_by_id.insert(arena[e].id(), arena[e].tint_index());
        }
    }
    if let Some(anchor_id) = anchor_entity_id {
        if !tint_by_id.contains_key(&anchor_id) {
            if let Some(&anchor) = entities.iter().find(|&&e| arena[e].id() == anchor_id) {
                arena[anchor].set_tint_index(0);
                tint_by_id.insert(anchor_id, 0);
            }
        }
    }

    let degree = |id: u32| -> f64 { adjacency.get(&id).map_or(0, |s| s.len()) as f64 };
    let mut uncolored: Vec<usize> = entities.iter().copied().filter(|&e| !tint_by_id.contains_key(&arena[e].id())).collect();
    fmg_js::sort::v8_sort_copy(&mut uncolored, |a, b| {
        let (ida, idb) = (arena[a].id(), arena[b].id());
        let deg_diff = degree(idb) - degree(ida);
        if deg_diff != 0.0 {
            deg_diff
        } else {
            ida as f64 - idb as f64
        }
    });

    let count = SUBDIVISION_TINT_COUNT as usize;
    let mut neighbor_counts = vec![0u16; count];
    for e in uncolored {
        neighbor_counts.fill(0);
        if let Some(nbs) = adjacency.get(&arena[e].id()) {
            for nb_id in nbs {
                if let Some(&nb_tint) = tint_by_id.get(nb_id) {
                    if (nb_tint as usize) < count {
                        neighbor_counts[nb_tint as usize] = neighbor_counts[nb_tint as usize].wrapping_add(1);
                    }
                }
            }
        }

        let mut best_slot = 0usize;
        let mut best_count = neighbor_counts[0];
        for (slot, &cnt) in neighbor_counts.iter().enumerate() {
            if cnt == 0 {
                best_slot = slot;
                break;
            }
            if cnt < best_count {
                best_count = cnt;
                best_slot = slot;
            }
        }
        arena[e].set_tint_index(best_slot as u32);
        tint_by_id.insert(arena[e].id(), best_slot as u32);
    }
}
