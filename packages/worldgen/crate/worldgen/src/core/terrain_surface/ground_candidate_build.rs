//! Building one cell's ground candidates: the cells within `GROUND_CANDIDATE_RINGS` neighbor steps
//! of it, each packed as a `GroundCand` and sorted by ascending `slack`, then their land mode.

use super::compute_cell_elevation_gradients::{GroundField, GROUND_CANDIDATE_RINGS};
use super::ground_candidates_of::{classify_land_mode, upper_bound_elev, GroundCand, GroundCandidates, LandModeFold};
use crate::core::WorldState;

/// Room for the cells within `GROUND_CANDIDATE_RINGS` steps of a cell (about 37 on a typical mesh).
pub const RING_CELLS_CAPACITY: usize = 64;

/// Slots of the hash set `cells_within_rings` marks listed cells in (a power of two).
const SEEN_SLOTS: usize = 256;

/// Where candidates get their sites, reach, heights and gradients.
#[derive(Clone, Copy)]
pub struct GroundInputs<'a> {
    pub state: &'a WorldState,
    pub field: &'a GroundField,
    /// Cell heights.
    pub elev: &'a [f32],
}

impl GroundInputs<'_> {
    /// Cell `id` as a candidate of the cell whose site is (`near_lon`, `near_lat`).
    #[inline]
    pub fn candidate(&self, near_lon: f64, near_lat: f64, id: u32) -> GroundCand {
        let (mesh, field) = (&self.state.mesh, self.field);
        let c = id as usize;
        let cx = mesh.cell_lon[c] as f64;
        let cy = mesh.cell_lat[c] as f64;
        let r = field.reach[c] as f64;
        let dx_n = cx - near_lon;
        let dy_n = cy - near_lat;
        let apart = (dx_n * dx_n + dy_n * dy_n).sqrt();
        let x = apart - r * 1.000001;
        let slack = (x - x.abs() * 1e-6 - 1e-9) as f32;
        GroundCand {
            slack,
            cx: cx as f32,
            cy: cy as f32,
            r: r as f32,
            h0: self.elev[c],
            gx: field.grad_lon[c],
            gy: field.grad_lat[c],
            id,
        }
    }
}

/// Cell ids already listed, as an open-addressing hash set on the stack.
struct SeenSet {
    slots: [u32; SEEN_SLOTS],
}

impl SeenSet {
    const EMPTY: u32 = u32::MAX;

    fn new() -> Self {
        Self { slots: [Self::EMPTY; SEEN_SLOTS] }
    }

    /// Adds `id` (never `u32::MAX`; only while the set is at most half full); false when it was
    /// already in.
    #[inline]
    fn insert(&mut self, id: u32) -> bool {
        let mut i = (id.wrapping_mul(0x9E37_79B1) >> 24) as usize;
        loop {
            match self.slots[i] {
                s if s == id => return false,
                Self::EMPTY => {
                    self.slots[i] = id;
                    return true;
                }
                _ => i = (i + 1) & (SEEN_SLOTS - 1),
            }
        }
    }
}

/// `seen` becomes `nearest_cell` and the cells within `GROUND_CANDIDATE_RINGS` neighbor steps of
/// it, in breadth-first order.
fn cells_within_rings(state: &WorldState, nearest_cell: u32, seen: &mut Vec<u32>) {
    let mesh = &state.mesh;
    let mut set = SeenSet::new();
    set.insert(nearest_cell);
    seen.clear();
    seen.push(nearest_cell);
    let mut ring = 0..1;
    for _ in 0..GROUND_CANDIDATE_RINGS {
        let end = seen.len();
        for idx in ring {
            let c = seen[idx] as usize;
            let around = mesh.cell_neighbor_offsets[c] as usize..mesh.cell_neighbor_offsets[c + 1] as usize;
            for &nb in &mesh.cell_neighbor_ids[around] {
                // Past half full the set stops taking cells and the list itself is searched.
                let new = if seen.len() < SEEN_SLOTS / 2 { set.insert(nb) } else { !seen.contains(&nb) };
                if new {
                    seen.push(nb);
                }
            }
        }
        ring = end..seen.len();
    }
}

/// The sort key of `c`: ascending `slack` (in `f32::total_cmp` order), then ascending id.
#[inline]
fn slack_order_key(c: &GroundCand) -> u64 {
    let bits = c.slack.to_bits();
    // Negative floats flip every bit, others only the sign bit: unsigned order is total_cmp order.
    let ordered = if bits >> 31 == 1 { !bits } else { bits | 0x8000_0000 };
    ((ordered as u64) << 32) | c.id as u64
}

/// `out` becomes the candidates of `nearest_cell`, reusing its buffer; `ring_cells` is scratch.
pub fn build_ground_candidates_into(
    inputs: GroundInputs<'_>,
    nearest_cell: u32,
    ring_cells: &mut Vec<u32>,
    out: &mut GroundCandidates,
) {
    let mesh = &inputs.state.mesh;
    let near_lon = mesh.cell_lon[nearest_cell as usize] as f64;
    let near_lat = mesh.cell_lat[nearest_cell as usize] as f64;
    cells_within_rings(inputs.state, nearest_cell, ring_cells);
    let entries = &mut out.entries;
    entries.clear();
    entries.reserve(ring_cells.len());
    entries.extend(ring_cells.iter().map(|&id| inputs.candidate(near_lon, near_lat, id)));
    // A point at distance `d` from the nearest site lies outside the reach disk of every
    // candidate with `slack > d`: sorted by slack, an evaluation stops at the first such one.
    entries.sort_unstable_by_key(slack_order_key);
    out.land_mode = classify_land_mode(entries);
    out.max_elev = upper_bound_elev(entries, inputs.elev[nearest_cell as usize], out.land_mode);
}

/// Appends the candidate ids of `nearest_cell` to `ids`, in the order `build_ground_candidates_into`
/// sorts its candidates, and returns its land mode. Only the sort keys are sorted (each holds its
/// cell id, so no two are equal), not the 32-byte candidates; `ring_cells` and `keys` are scratch.
pub fn append_ground_candidate_ids(
    inputs: GroundInputs<'_>,
    nearest_cell: u32,
    ring_cells: &mut Vec<u32>,
    keys: &mut Vec<u64>,
    ids: &mut Vec<u32>,
) -> u8 {
    let mesh = &inputs.state.mesh;
    let near_lon = mesh.cell_lon[nearest_cell as usize] as f64;
    let near_lat = mesh.cell_lat[nearest_cell as usize] as f64;
    cells_within_rings(inputs.state, nearest_cell, ring_cells);
    keys.clear();
    let mut land = LandModeFold::new();
    for &id in ring_cells.iter() {
        let c = inputs.candidate(near_lon, near_lat, id);
        land.add(&c);
        keys.push(slack_order_key(&c));
    }
    keys.sort_unstable();
    ids.extend(keys.iter().map(|&k| k as u32));
    land.mode()
}
