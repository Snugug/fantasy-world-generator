//! Biome paint: a `WorldEdit::PaintBiome` record applied to a world whose land is settled
//! (after climate and hydrology) and whose biomes are not yet classified.

use crate::core::{Biome, EditReport, WorldEdit, WorldState, BIOMES, PIN_BIOME};

fn is_dry(state: &WorldState, c: usize) -> bool {
    state.cells.elevation_meters[c] >= 0.0 && state.cells.waterbody_id[c] == -1
}

/// The fingerprint of `state`'s land: 16 hex digits of FNV-1a 64 over the cell count (u32,
/// little-endian) and then one byte per cell, 1 where the cell is dry land. It names which cells
/// can be painted, and ignores where they are.
pub fn land_fingerprint(state: &WorldState) -> String {
    const PRIME: u64 = 0x0000_0100_0000_01b3;
    let n = state.mesh.cell_count;
    let cells = (0..n as usize).map(|c| u8::from(is_dry(state, c)));
    let hash = n.to_le_bytes().into_iter().chain(cells).fold(0xcbf2_9ce4_8422_2325_u64, |h, b| (h ^ u64::from(b)).wrapping_mul(PRIME));
    format!("{hash:016x}")
}

/// Whether paint record `(land, cells, biomes)` fits `state`: made for this land, every cell one
/// of the world's, every biome a land biome.
fn fits(state: &WorldState, land: &str, cells: &[u32], biomes: &[u8]) -> bool {
    let is_land_biome = |b: u8| BIOMES.get(b as usize).is_some_and(|&x| x != Biome::Ocean && x != Biome::Lake);
    cells.len() == biomes.len()
        && cells.iter().all(|&c| c < state.mesh.cell_count)
        && biomes.iter().all(|&b| is_land_biome(b))
        && land == land_fingerprint(state)
}

/// Applies the paint record among `edits`, if there is one, to a world about to have its biomes
/// classified: each painted dry cell takes its biome and the biome pin, which the biome step and
/// every later re-run of it leave alone; painted water stays water. A record that does not fit
/// the world is applied nowhere and its index is reported. Other records are passed over.
pub fn apply_paint(state: &mut WorldState, edits: &[WorldEdit]) -> EditReport {
    let mut report = EditReport::default();
    for (i, edit) in edits.iter().enumerate() {
        let WorldEdit::PaintBiome { land, cells, biomes } = edit else { continue };
        if !fits(state, land, cells, biomes) {
            report.orphaned.push(i as u32);
            continue;
        }
        for (&c, &b) in cells.iter().zip(biomes) {
            let c = c as usize;
            if is_dry(state, c) {
                state.cells.biome_id[c] = b;
                state.cells.pinned_mask[c] |= PIN_BIOME;
            }
        }
        state.meta.painted_land = Some(land.clone());
    }
    report
}
