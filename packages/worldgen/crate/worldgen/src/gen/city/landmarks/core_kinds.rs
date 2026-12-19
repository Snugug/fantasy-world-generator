//! Core kinds helpers (`is_core_kind`, `is_outer_kind`) for landmarks.

use super::place_city_landmarks_args::PlaceCityLandmarks;
use crate::core::{InstitutionKind, Ward};

/// `CORE_KINDS.has(kind)`.
pub fn is_core_kind(kind: InstitutionKind) -> bool {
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

/// `OUTER_KINDS.has(kind)`.
pub fn is_outer_kind(kind: InstitutionKind) -> bool {
    use InstitutionKind as K;
    matches!(kind, K::Barracks | K::Citadel | K::Necropolis | K::Racecourse | K::Arena | K::Manufactory | K::Warehouse)
}

impl<'s, 'a> PlaceCityLandmarks<'s, 'a> {
    /// `wardById.get(id)`: a `Map` built from the wards, so a repeated id keeps its last ward.
    pub fn ward_by_id(&self, id: &str) -> Option<&'a Ward> {
        self.ctx.settlement.wards.iter().rev().find(|w| w.id == id)
    }
}
