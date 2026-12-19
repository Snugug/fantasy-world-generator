//! Port of packages/generator/src/polities/generate-settlements-and-polities.ts.

use super::place_candidate_burg::settlements_and_polities_place_candidate_burg;
use super::promote_inland_seats::settlements_and_polities_promote_inland_seats;
use super::try_place_capital::settlements_and_polities_try_place_capital;
use crate::core::WorldState;

/// `generateSettlementsAndPolities`.
pub fn generate_settlements_and_polities(state: &mut WorldState) {
    let mut try_place_capital_part = settlements_and_polities_try_place_capital(state);
    let place_candidate_burg_part = settlements_and_polities_place_candidate_burg(state, &mut try_place_capital_part);
    settlements_and_polities_promote_inland_seats(state, try_place_capital_part, place_candidate_burg_part);
}
