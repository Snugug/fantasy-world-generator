//! Port of packages/generator/src/city/landmarks/place-city-landmarks-args.ts.
//!
//! `placeCityLandmarks` was split into parts that pass its locals and closures along; here it is one
//! state struct (`PlaceCityLandmarks`) holding the arguments and the locals of
//! `placeCityLandmarksIsBlockedSpot`, with the closures as methods in each part's mirror file.

use super::street_segment_index::{PendingInstitution, StreetSegmentIndex};
use crate::core::{ArchitecturalStyle, CityLandmarkFeature, InstitutionKind, InstitutionScale, Prng};
use crate::gen::city::geom_helpers::{CircleOccupancyGrid, Pt};
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::street_networks::StreetNetworkResult;
use crate::gen::city::walls_and_water::WallsAndWaterResult;
use crate::gen::city::wards_and_blocks::WardPartitionResult;
use rustc_hash::FxHashMap;

/// `waterRingEntries[]`.
pub struct WaterRingEntry<'s> {
    pub ring: &'s [Pt],
    pub hole: Option<&'s [Pt]>,
    pub bbox: [f64; 4],
}

/// `streetAnchors[]`.
#[derive(Clone, Copy, Debug)]
pub struct StreetAnchor {
    pub pos: Pt,
    pub angle_rad: f64,
    pub dist_from_center: f64,
    pub half_w: f64,
    pub is_main_road: bool,
}

/// `localRings` values: a kind's outline laid out once at the origin, unturned.
pub struct LocalRings {
    pub rings: Vec<Vec<Pt>>,
    pub reach: f64,
}

/// The arguments of `placeCityLandmarks` and the state its parts share.
pub struct PlaceCityLandmarks<'s, 'a> {
    // PlaceCityLandmarksArgs
    pub ctx: &'s CitySiteContext<'a>,
    pub ward_part: &'s WardPartitionResult,
    pub streets: &'s StreetNetworkResult,
    pub walls_water: &'s WallsAndWaterResult,
    pub occupancy: &'s mut CircleOccupancyGrid,
    pub rng: &'s mut Prng,
    // placeCityLandmarksIsBlockedSpot
    pub water_ring_entries: Vec<WaterRingEntry<'s>>,
    pub wall_segs: Vec<[f64; 5]>,
    pub street_index: StreetSegmentIndex,
    /// Keyed by `${lmStyle}|${kind}|${scale}`; pure lookups.
    pub local_rings: FxHashMap<(ArchitecturalStyle, InstitutionKind, InstitutionScale), LocalRings>,
    pub street_anchors: Vec<StreetAnchor>,
    pub main_street_anchors: Vec<StreetAnchor>,
    pub pending: Vec<PendingInstitution>,
    pub landmarks: Vec<CityLandmarkFeature>,
    pub lm_seq: u32,
}
