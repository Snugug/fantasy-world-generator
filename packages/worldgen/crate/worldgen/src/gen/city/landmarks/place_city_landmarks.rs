//! Entry point, shared placement state (`LandmarkPlacer`), and institution tier predicates
//! for city landmark generation.

use super::landmarks_init::init_landmark_placer;
use super::street_segment_index::{PendingInstitution, StreetSegmentIndex};
use crate::core::{
    ArchitecturalStyle, CityLandmarkFeature, InstitutionKind, InstitutionScale, Prng, Ward,
};
use crate::gen::city::geom_helpers::{CircleOccupancyGrid, Pt};
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::street_networks::StreetNetworkResult;
use crate::gen::city::style_profiles::CityStyleProfile;
use crate::gen::city::walls_and_water::WallsAndWaterResult;
use crate::gen::city::wards_and_blocks::WardPartitionResult;
use rustc_hash::FxHashMap;

/// Water-area polygon mask with precomputed bounding box for fast clearance rejection.
pub(super) struct WaterRingEntry<'s> {
    pub ring: &'s [Pt],
    pub hole: Option<&'s [Pt]>,
    pub bbox: [f64; 4],
}

/// Candidate street midpoint anchor along an arterial, secondary street, or causeway.
#[derive(Clone, Copy, Debug)]
pub(super) struct StreetAnchor {
    pub pos: Pt,
    pub angle_rad: f64,
    pub dist_from_center: f64,
    pub half_w: f64,
    pub is_main_road: bool,
}

/// Cached origin-centered outline rings and maximum radial reach for a landmark kind and scale.
pub(super) struct LocalRings {
    pub rings: Vec<Vec<Pt>>,
    pub reach: f64,
}

/// Shared state and spatial indices used while placing all institutions and ruins in a city.
pub(super) struct LandmarkPlacer<'s, 'a> {
    pub ctx: &'s CitySiteContext<'a>,
    pub ward_part: &'s WardPartitionResult,
    #[allow(dead_code)]
    pub streets: &'s StreetNetworkResult,
    #[allow(dead_code)]
    pub walls_water: &'s WallsAndWaterResult,
    pub occupancy: &'s mut CircleOccupancyGrid,
    pub rng: &'s mut Prng,
    pub water_ring_entries: Vec<WaterRingEntry<'s>>,
    pub wall_segs: Vec<[f64; 5]>,
    pub street_index: StreetSegmentIndex,
    pub local_rings: FxHashMap<(ArchitecturalStyle, InstitutionKind, InstitutionScale), LocalRings>,
    pub street_anchors: Vec<StreetAnchor>,
    pub main_street_anchors: Vec<StreetAnchor>,
    pub pending: Vec<PendingInstitution>,
    pub landmarks: Vec<CityLandmarkFeature>,
    pub lm_seq: u32,
}

impl<'s, 'a> LandmarkPlacer<'s, 'a> {
    /// Looks up a ward by id, keeping the last matching ward if ids repeat.
    pub(super) fn ward_by_id(&self, id: &str) -> Option<&'a Ward> {
        self.ctx.settlement.wards.iter().rev().find(|w| w.id == id)
    }
}

/// Returns whether an institution kind belongs in the inner urban core near the central plaza.
pub(super) fn is_core_kind(kind: InstitutionKind) -> bool {
    use InstitutionKind as K;
    matches!(
        kind,
        K::Palace
            | K::Parliament
            | K::TownHall
            | K::Temple
            | K::Shrine
            | K::Monastery
            | K::Market
            | K::Bank
            | K::Guildhall
            | K::University
            | K::Bathhouse
            | K::Theater
            | K::Observatory
            | K::ArcaneSpire
    )
}

/// Returns whether an institution kind belongs in the outer ring of the settlement.
pub(super) fn is_outer_kind(kind: InstitutionKind) -> bool {
    use InstitutionKind as K;
    matches!(
        kind,
        K::Barracks | K::Citadel | K::Necropolis | K::Racecourse | K::Arena | K::Manufactory | K::Warehouse
    )
}

/// Places all city institution landmarks and reoccupied-ruin monuments, reserving their
/// footprints in `occupancy`.
pub fn place_city_landmarks(
    ctx: &CitySiteContext,
    _profile: &CityStyleProfile,
    ward_part: &WardPartitionResult,
    streets: &StreetNetworkResult,
    walls_water: &WallsAndWaterResult,
    occupancy: &mut CircleOccupancyGrid,
    rng: &mut Prng,
) -> Vec<CityLandmarkFeature> {
    let mut placer = init_landmark_placer(ctx, ward_part, streets, walls_water, occupancy, rng);
    let mut i = 0;
    while i < placer.pending.len() {
        placer.place_institution(i);
        i += 1;
    }
    placer.place_precursor_ruins();
    placer.landmarks
}
