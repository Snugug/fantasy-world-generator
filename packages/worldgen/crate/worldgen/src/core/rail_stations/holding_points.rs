//! Port of packages/core/src/rail-stations/holding-points.ts: where a stretch's holding points stand.

use super::rail_era_params::RailEraParams;
use super::stretch_capacity::goods_train_length_for;

/// Town density used to estimate a station town's radius from its population, people per km².
const TOWN_PEOPLE_PER_KM2: f64 = 3_200.0;
/// The town's own rail approach runs this many town radii out from its station.
const APPROACH_TOWN_RADII: f64 = 1.8;
/// Shortest and longest town rail approach, metres.
const MIN_APPROACH_M: f64 = 3_600.0;
const MAX_APPROACH_M: f64 = 4_800.0;
/// Each turnout of a holding point (the S-curve from the running line onto the loop or refuge), metres.
pub const HOLDING_POINT_TURNOUT_M: f64 = 36.0;
/// Longest stand of a single-track passing loop, metres.
const MAX_PASSING_LOOP_STAND_M: f64 = 200.0;

/// Length of line beyond a station's town centre that is the town's own rail approach, metres: the
/// town's map draws the line there, so no open-line holding point or macro bridge stands inside it.
pub fn station_approach_m(population: f64) -> f64 {
    let area_m2 = (f64::max(500.0, population) / TOWN_PEOPLE_PER_KM2) * 1_000_000.0;
    let town_radius_m = f64::max(160.0, (area_m2 / std::f64::consts::PI).sqrt());
    (town_radius_m * APPROACH_TOWN_RADII).clamp(MIN_APPROACH_M, MAX_APPROACH_M)
}

/// Train a holding point stands, metres: a passing loop (single track) or a refuge siding (double
/// track) holding a goods train.
pub fn holding_point_stand_m(single_track: bool, params: &RailEraParams) -> f64 {
    let goods_len_m = goods_train_length_for(params);
    if single_track {
        f64::min(MAX_PASSING_LOOP_STAND_M, goods_len_m)
    } else {
        goods_len_m
    }
}

/// Length of running line one holding point takes, metres: its stand and a turnout at each end.
pub fn holding_point_span_m(single_track: bool, params: &RailEraParams) -> f64 {
    holding_point_stand_m(single_track, params) + 2.0 * HOLDING_POINT_TURNOUT_M
}

/// Metres along a stretch to each of its `k` holding points. They divide the open line between the
/// two stations' approaches (`from_clear_m`, `to_clear_m` from each end) into equal sections, so
/// every holding point stands wholly on open line. Where the open line cannot hold all `k` (each
/// section at least one span `span_m` long, half a span past each approach), it holds as many as fit.
pub fn holding_points_along(k: f64, length_m: f64, from_clear_m: f64, to_clear_m: f64, span_m: f64) -> Vec<f64> {
    let open_m = length_m - from_clear_m - to_clear_m;
    let span = f64::max(span_m, 1e-9);
    if !(k > 0.0) || !(open_m >= span) {
        return Vec::new();
    }
    let n = f64::min(k.round(), f64::max(1.0, (open_m / span).floor() - 1.0));
    let count = n as usize;
    (0..count).map(|i| from_clear_m + (open_m * (i as f64 + 1.0)) / (n + 1.0)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::VICTORIAN_RAIL_PARAMS;

    #[test]
    fn holding_points_stand_on_the_open_line_between_the_approaches() {
        let span = holding_point_span_m(false, &VICTORIAN_RAIL_PARAMS);
        let along = holding_points_along(36.0, 102_000.0, 3_600.0, 3_600.0, span);
        assert_eq!(along.len(), 36);
        assert!(along[0] - span / 2.0 >= 3_600.0);
        assert!(along[35] + span / 2.0 <= 102_000.0 - 3_600.0);
        for w in along.windows(2) {
            assert!(w[1] - w[0] >= span);
        }
    }

    #[test]
    fn an_open_line_too_short_for_its_holding_points_holds_only_those_that_fit() {
        let span = holding_point_span_m(true, &VICTORIAN_RAIL_PARAMS);
        assert!(holding_points_along(2.0, 7_000.0, 3_600.0, 3_600.0, span).is_empty());
        assert_eq!(holding_points_along(2.0, 7_200.0 + span * 1.5, 3_600.0, 3_600.0, span).len(), 1);
    }
}
