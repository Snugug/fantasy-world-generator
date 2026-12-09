//! Port of packages/generator/src/rail/services-rules.ts.
//!
//! The rules services are read off the track by (see the TS file for the full rule text:
//! reports/Train service planning rules.md; owner rulings 2026-11-19).

use crate::core::Route;

/// `SERVICE_LENGTH_RULES` (R7/R15).
pub struct ServiceLengthRules {
    pub max_stations: f64,
    pub max_share_of_span: f64,
    /// Owner, 2026-11-19: no one- or two-stop services.
    pub min_stations: f64,
}

/// R7/R15: at most 20 calls and 2√n of the n stations on its piece of network, within 40% of that
/// piece's span; at least 4 stations.
pub const SERVICE_LENGTH_RULES: ServiceLengthRules = ServiceLengthRules { max_stations: 20.0, max_share_of_span: 0.4, min_stations: 4.0 };

/// `SERVICE_LENGTH_RULES.minStations` as a count (it is an integer).
pub const MIN_STATIONS: usize = 4;

/// A line carries on from one track into another turning at most this far, degrees.
pub const THROUGH_RUNNING_MAX_TURN_DEG: f64 = 60.0;

/// How far out a line's heading is read to rank the ways on at a station, km.
pub const HEADING_SIGHT_KM: f64 = 15.0;

/// How far out the way a track faces is read for whether trains can run on at a junction, km.
pub const FACING_SIGHT_KM: f64 = 3.0;

/// More than this far back from the way a track faces needs a reversal or a triangle.
pub const JUNCTION_RUN_ON_MAX_TURN_DEG: f64 = 90.0;

/// A chord's pairing counts this many degrees worse than the direct track's (it is the secondary way).
pub const CHORD_RANK_DEG: f64 = 15.0;

/// A branch joining a line turns at most this far at the junction (a right angle).
pub const BRANCH_JOIN_MAX_TURN_DEG: f64 = 90.0;

pub struct Stretch<'a> {
    pub route: &'a Route,
    pub a: u32,
    pub b: u32,
    pub km: f64,
}
