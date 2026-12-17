//! Port of packages/core/src/rail-stations/max-goods-sidings.ts.
//!
//! See the TS file for the station layout rules (1–14) and their sources.

use super::rail_era_params::RailServiceKind;
use crate::core::RailServicePattern;
use crate::gen::city::station_layout::StationEnd;
use rustc_hash::FxHashSet;

/// One service's use of a station, as the station calculation needs it. Directions are along the
/// station's axis: `a` is the end of the station one way, `b` the other.
#[derive(Clone, Debug, PartialEq)]
pub struct StationCall {
    pub service_id: u32,
    pub kind: RailServiceKind,
    /// Trains a day in each direction.
    pub trains_per_day: f64,
    /// Ends of the station the service's trains come in and go out by: [a, b] runs through, [a] turns back at the a end.
    pub ends: Vec<StationEnd>,
    /// Whether its trains stop here.
    pub stops: bool,
    /// Whether its trains are main-line trains (branch length when absent).
    pub main_line: Option<bool>,
}

/// One entry of `stationsAlongService`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct StationAlong {
    pub station_id: u32,
    pub stops: bool,
}

/// The stations a service's trains run through, in order, and whether they stop at each. O(routes).
pub fn stations_along_service(
    station_ids: &[u32],
    route_ids: &[u32],
    pattern: Option<RailServicePattern>,
    route_ends: &dyn Fn(u32) -> Option<[u32; 2]>,
) -> Vec<StationAlong> {
    let first = match station_ids.first() {
        Some(&f) => f,
        None => return Vec::new(),
    };
    let express = pattern == Some(RailServicePattern::Express);
    // `new Set(service.stationIds)`: membership only (only built when it is read).
    let calls: Option<FxHashSet<u32>> = if express { Some(station_ids.iter().copied().collect()) } else { None };
    let mut out = vec![StationAlong { station_id: first, stops: true }];
    let mut at = first;
    for &id in route_ids {
        let ends = match route_ends(id) {
            Some(e) => e,
            None => break,
        };
        at = if ends[0] == at { ends[1] } else { ends[0] };
        out.push(StationAlong { station_id: at, stops: !express || calls.as_ref().unwrap().contains(&at) });
    }
    out
}

/// `StationPlan['platformTracks']`, `refugeLoops`: per direction.
#[derive(Clone, Copy, Debug, PartialEq, Default)]
pub struct DirCounts {
    pub a_to_b: f64,
    pub b_to_a: f64,
}

/// `StationPlan['bays']`: per end.
#[derive(Clone, Copy, Debug, PartialEq, Default)]
pub struct EndCounts {
    pub a: f64,
    pub b: f64,
}

/// `StationPlan['runRoundFor']`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RunRoundFor {
    pub turnback: bool,
    pub branch: bool,
}

/// `StationPlan['goods']['kind']`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GoodsKind {
    None,
    Yard,
    Separate,
}

/// `StationPlan['goods']['separateReason']` (non-null members).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SeparateReason {
    Sidings,
    Dock,
}

/// `StationPlan['goods']`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct StationPlanGoods {
    pub kind: GoodsKind,
    pub separate_reason: Option<SeparateReason>,
    pub sidings: f64,
    pub shed: bool,
    pub cattle_dock: bool,
    /// Sidings are entered by reversing from a headshunt or the running line.
    pub reversing_access: bool,
}

/// What a station is built with, from the trains that use it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct StationPlan {
    /// Platform tracks for trains travelling from the a end towards b, and from b towards a.
    pub platform_tracks: DirCounts,
    /// Bay platforms (dead-end platform tracks) at each end, for trains that turn back.
    pub bays: EndCounts,
    /// Through (non-platform) tracks per direction.
    pub through_tracks: f64,
    pub run_round: bool,
    pub run_round_for: RunRoundFor,
    /// Platform length, metres: the longest train plus the margin.
    pub platform_length_m: f64,
    /// Island platforms rather than side platforms.
    pub island: bool,
    pub goods: StationPlanGoods,
    /// Refuge loops per direction of travel out of the station.
    pub refuge_loops: DirCounts,
}

/// Where a station stands, as far as its plan depends on it.
#[derive(Clone, Copy, Debug, PartialEq, Default)]
pub struct StationSite {
    /// Metres from the station to its town's quays, or null for a town without a harbour.
    pub quay_distance_m: Option<f64>,
    /// Refuge loops the stretches out of the station ask of it, per direction (`stretchCapacity`).
    pub refuge_loops: Option<DirCounts>,
}

/// Most sidings at one goods yard or goods station. E.
pub const MAX_GOODS_SIDINGS: f64 = 30.0;

/// Goods tonnes a day at or below which a station handles no goods. E.
pub const NO_GOODS_TONNES_PER_DAY: f64 = 0.5;

pub const DEFAULT_ENGINE_LENGTH_M: f64 = 15.0;
