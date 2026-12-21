//! Multi-share hatched world polygon overlays (`religions`, `languages`, `cultures`) using
//! exact 16×4-bit nibble packing into `[cat, scalar_a, scalar_b]` (`20 + 20 + 24 = 64` exact
//! integer bits in IEEE-754 `f32`) matching `polygon-default-fragment-glsl.ts`.

use super::overlay_chains::extract_smoothed_region_graph;
use super::overlay_voronoi::OverlayVoronoi;
use super::world_scene::{ChunkedPolyLayer, WorldChunkGrid};
use super::world_scene_polys::build_raw_poly_layer;
use crate::core::ontology::{CULTURE_PALETTE, LANGUAGE_PALETTE, RELIGION_PALETTE};
use crate::core::{derive_seed, WorldState};
use rustc_hash::FxHashMap;

const OVERLAY_STRIPE_MIN_SHARE: f64 = 0.1;

/// Packs 16 quantized 4-bit proportional shares (`0..=10`) into 3 exact IEEE-754 `f32` integers
/// (`20 + 20 + 24 = 64` bits) matching `packages/tiles/src/world-geojson/build-share-overlay-geo-json-source.ts`
/// and `packages/renderer/src/default-shaders/polygon-default-fragment-glsl.ts`.
pub fn pack_share_nibbles(q: &[u8; 16]) -> [u32; 3] {
    let w0 = u32::from(q[0])
        | (u32::from(q[1]) << 4)
        | (u32::from(q[2]) << 8)
        | (u32::from(q[3]) << 12)
        | (u32::from(q[4]) << 16);
    let w1 = u32::from(q[5])
        | (u32::from(q[6]) << 4)
        | (u32::from(q[7]) << 8)
        | (u32::from(q[8]) << 12)
        | (u32::from(q[9]) << 16);
    let w2 = u32::from(q[10])
        | (u32::from(q[11]) << 4)
        | (u32::from(q[12]) << 8)
        | (u32::from(q[13]) << 12)
        | (u32::from(q[14]) << 16)
        | (u32::from(q[15]) << 20);
    [w0, w1, w2]
}

struct ShareInputs<'a> {
    slot_by_id: FxHashMap<u32, usize>,
    primary: &'a [u16],
    offsets: &'a [u32],
    ids: &'a [u16],
    weights: &'a [u8],
    seed_key: &'static str,
}

fn make_slot_map<'a>(palette: &[&str], entities: impl Iterator<Item = (u32, &'a str)>) -> FxHashMap<u32, usize> {
    let pal: FxHashMap<String, usize> = palette.iter().enumerate().map(|(i, s)| (s.to_ascii_lowercase(), i)).collect();
    entities
        .map(|(id, hex)| {
            let slot = pal.get(&hex.to_ascii_lowercase()).copied().unwrap_or(((id.wrapping_sub(1)) & 15) as usize);
            (id, slot)
        })
        .collect()
}

fn pack_cell_shares(c: usize, primary_id: u32, inp: &ShareInputs<'_>, has_csr: bool) -> [u32; 3] {
    let mut shares = [0.0_f64; 16];
    if has_csr {
        let (s, e) = (inp.offsets[c] as usize, inp.offsets[c + 1] as usize);
        for k in s..e {
            let eid = u32::from(inp.ids[k]);
            let w = f64::from(inp.weights[k]) / 255.0;
            if eid > 0 && w > 0.0 {
                let slot = inp.slot_by_id.get(&eid).copied().unwrap_or(((eid.wrapping_sub(1)) & 15) as usize);
                shares[slot] += w;
            }
        }
    }
    let mut best_slot = inp.slot_by_id.get(&primary_id).copied().unwrap_or(((primary_id.wrapping_sub(1)) & 15) as usize);
    let mut best_val = shares[best_slot];
    if best_val <= 0.0 {
        shares[best_slot] = 1.0;
        best_val = 1.0;
    }
    let (mut quant, mut any) = ([0u8; 16], false);
    for (s, &sh) in shares.iter().enumerate() {
        if sh > best_val {
            best_val = sh;
            best_slot = s;
        }
        if sh >= OVERLAY_STRIPE_MIN_SHARE {
            quant[s] = (sh * 10.0).round().clamp(1.0, 10.0) as u8;
            any = true;
        }
    }
    if !any {
        quant[best_slot] = 10;
    }
    pack_share_nibbles(&quant)
}

fn build_share_overlay(
    state: &WorldState,
    vor: &OverlayVoronoi,
    world_bounds: [f64; 4],
    inp: &ShareInputs<'_>,
) -> ChunkedPolyLayer {
    let n = state.mesh.cell_count as usize;
    if inp.slot_by_id.is_empty() || n == 0 {
        return ChunkedPolyLayer::default();
    }
    let has_csr = inp.offsets.len() == n + 1;
    let mut cell_reg = vec![0i32; n];
    let mut mix_to_reg: FxHashMap<[u32; 3], i32> = FxHashMap::default();
    let mut reg_packed: Vec<[u32; 3]> = vec![[0, 0, 0]];
    for c in 0..n {
        if state.cells.elevation_meters[c] < 0.0 || state.cells.waterbody_id[c] != -1 {
            continue;
        }
        let pid = u32::from(inp.primary[c]);
        if pid == 0 {
            continue;
        }
        let packed = pack_cell_shares(c, pid, inp, has_csr);
        let reg_id = *mix_to_reg.entry(packed).or_insert_with(|| {
            let id = reg_packed.len() as i32;
            reg_packed.push(packed);
            id
        });
        cell_reg[c] = reg_id;
    }
    for c in 0..n {
        if state.cells.waterbody_id[c] >= 1 {
            let src = vor.fill_owner[c];
            cell_reg[c] = if src >= 0 { cell_reg[src as usize] } else { 0 };
        }
    }
    let seed = derive_seed(state.meta.world_seed as f64, inp.seed_key);
    let g = extract_smoothed_region_graph(state, vor, |c| cell_reg[c], seed);
    let mut regs: Vec<i32> = g.polygons_by_region.keys().copied().collect();
    regs.sort_unstable();
    let mut raw = Vec::new();
    for reg in regs {
        let [w0, w1, w2] = reg_packed.get(reg as usize).copied().unwrap_or([0, 0, 0]);
        for rings in &g.polygons_by_region[&reg] {
            raw.push(([(raw.len() + 1) as f32, w0 as f32, w1 as f32, w2 as f32], rings.clone()));
        }
    }
    let mut grid = WorldChunkGrid::new(world_bounds);
    build_raw_poly_layer(&mut grid, &raw)
}

pub(super) fn build_religions_overlay(state: &WorldState, vor: &OverlayVoronoi, wb: [f64; 4]) -> ChunkedPolyLayer {
    let inp = ShareInputs {
        slot_by_id: make_slot_map(RELIGION_PALETTE, state.religions.iter().map(|r| (r.id, r.color_hex.as_str()))),
        primary: &state.cells.religion_id[..],
        offsets: &state.cells.religion_share_offsets[..],
        ids: &state.cells.religion_share_ids[..],
        weights: &state.cells.religion_share_weights[..],
        seed_key: "tiles:religions",
    };
    build_share_overlay(state, vor, wb, &inp)
}

pub(super) fn build_languages_overlay(state: &WorldState, vor: &OverlayVoronoi, wb: [f64; 4]) -> ChunkedPolyLayer {
    let inp = ShareInputs {
        slot_by_id: make_slot_map(&LANGUAGE_PALETTE, state.languages.iter().map(|l| (l.id, l.color_hex.as_str()))),
        primary: &state.cells.language_id[..],
        offsets: &state.cells.language_share_offsets[..],
        ids: &state.cells.language_share_ids[..],
        weights: &state.cells.language_share_weights[..],
        seed_key: "tiles:languages",
    };
    build_share_overlay(state, vor, wb, &inp)
}

pub(super) fn build_cultures_overlay(state: &WorldState, vor: &OverlayVoronoi, wb: [f64; 4]) -> ChunkedPolyLayer {
    let inp = ShareInputs {
        slot_by_id: make_slot_map(&CULTURE_PALETTE, state.cultures.iter().map(|c| (c.id, c.color_hex.as_str()))),
        primary: &state.cells.culture_id[..],
        offsets: &state.cells.culture_share_offsets[..],
        ids: &state.cells.culture_share_ids[..],
        weights: &state.cells.culture_share_weights[..],
        seed_key: "tiles:cultures",
    };
    build_share_overlay(state, vor, wb, &inp)
}
