//! Named natural landmarks: every lake, prominent mountain peak and forest tract (large forests
//! subdivided by a multi-source Dijkstra search over distance and relief), with smoothed outlines
//! and areas, and the curated few that each religion holds sacred.
//!
//! The order of the steps is the order the shared naming random stream is drawn in: lakes, peaks,
//! forest tract seeds and stems, sacred selection, then forest names (a forest's name depends on
//! whether it was made sacred).

mod context;
mod forest_bank;
mod forest_names;
mod forest_split;
mod forest_tracts;
mod forests;
mod lakes;
mod outline;
mod ownership;
mod peaks;
mod sacred;
mod sacred_score;
mod types;

pub use outline::{cells_boundary_rings, rings_area_km2, rings_bounds};
pub use types::{NaturalLandmark, NaturalLandmarkKind, NaturalLandmarks};

use crate::core::{MeshGraph, WorldState};
use context::LandmarkContext;
use sacred::{SacredCandidate, SacredTarget};

/// The neighbours of cell `c`.
pub(crate) fn neighbors(mesh: &MeshGraph, c: usize) -> &[u32] {
    let s = mesh.cell_neighbor_offsets[c] as usize;
    let e = mesh.cell_neighbor_offsets[c + 1] as usize;
    &mesh.cell_neighbor_ids[s..e]
}

/// Whether cell `c` is dry land (at or above sea level and under no waterbody).
pub(crate) fn is_dry_land(state: &WorldState, c: usize) -> bool {
    state.cells.elevation_meters[c] >= 0.0 && state.cells.waterbody_id[c] == -1
}

/// Landmarks found so far, the forests still waiting for their names, and the sites a religion
/// may choose to hold sacred.
#[derive(Default)]
pub(crate) struct LandmarkBuild {
    pub landmarks: Vec<NaturalLandmark>,
    pub forests: Vec<forests::PendingForest>,
    pub candidates: Vec<SacredCandidate>,
    pub lake_names: Vec<(u32, String)>,
    pub lake_outlines: Vec<(u32, Vec<Vec<f64>>)>,
    pub volcano_sacred: Vec<(u32, Vec<u32>)>,
}

impl LandmarkBuild {
    /// The landmark a sacred candidate stands for (`None` for a volcano).
    fn target_mut(&mut self, target: SacredTarget) -> Option<&mut NaturalLandmark> {
        match target {
            SacredTarget::Landmark(i) => Some(&mut self.landmarks[i]),
            SacredTarget::Forest(i) => Some(&mut self.forests[i].landmark),
            SacredTarget::Volcano(_) => None,
        }
    }
}

/// Every named natural landmark of `state`, the lake names and outlines, and the religions that
/// hold each volcano sacred.
pub fn extract_natural_landmarks(state: &WorldState) -> NaturalLandmarks {
    let mut ctx = LandmarkContext::new(state);
    let mut build = LandmarkBuild::default();
    lakes::collect_lakes(&mut ctx, &mut build);
    peaks::collect_peaks(&mut ctx, &mut build);
    peaks::collect_volcano_candidates(&ctx, &mut build);
    forest_tracts::collect_forests(&mut ctx, &mut build);
    sacred::assign_sacred_landmarks(&ctx, &mut build);
    forest_names::name_forests(&mut ctx, &mut build);
    NaturalLandmarks {
        natural_landmarks: build.landmarks,
        lake_names: crate::numbered_record(build.lake_names),
        lake_outlines: crate::numbered_record(build.lake_outlines),
        volcano_sacred_religion_ids: crate::numbered_record(build.volcano_sacred),
    }
}
