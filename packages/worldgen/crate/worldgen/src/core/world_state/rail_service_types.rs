//! Rail service data types extracted from `create_default_generation_params.rs`.

use crate::core::rail_stations::RailServiceKind;
use crate::string_enum;
use serde::{Deserialize, Serialize};

/// A train service: its trains call at `stationIds` in order, running over the rail routes
/// `routeIds` (one per stretch between consecutive stations). Several services may share a route.
///
/// Key order: an express is created with `pattern` after `trainsPerDay`; `shortWorkings` and
/// `throughPortions` are added later, to all-stations and goods services only.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct RailService {
    pub id: u32,
    pub station_ids: Vec<u32>,
    pub route_ids: Vec<u32>,
    /// Passengers or goods; both run over the same track (rail-stations.ts).
    pub kind: RailServiceKind,
    /// Trains a day in each direction, the same both ways (Victorian all-day service, no rush hour).
    pub trains_per_day: f64,
    /// How its trains stop (rail-service-patterns.ts).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub pattern: Option<RailServicePattern>,
    /// Shorter services folded into this one (rule 1 of rail-service-patterns.ts).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub short_workings: Option<Vec<RailShortWorking>>,
    /// Through carriages onto this branch (rule 3 of rail-service-patterns.ts).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub through_portions: Option<Vec<RailThroughPortion>>,
}

string_enum! {
    /// A train service's stopping pattern (see `RailService.pattern`).
    pub enum RailServicePattern {
        Stopping = "stopping",
        Express = "express",
    }
}

/// A short working folded into its parent line (see `RailService.shortWorkings`).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct RailShortWorking {
    /// Every station it calls at, in order (all stations along its routes).
    pub station_ids: Vec<u32>,
    /// Its stretches, `routeIds[k]` joining `stationIds[k]` and `stationIds[k + 1]`.
    pub route_ids: Vec<u32>,
    /// Trains a day each way it adds over its stretches, beyond the parent's.
    pub trains_per_day: f64,
}

/// Through carriages from a main-line service onto a branch (see `RailService.throughPortions`).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct RailThroughPortion {
    /// The main-line service (express or all-stations) whose trains carry the carriages.
    pub service_id: u32,
    /// The junction station where the carriages leave the main-line train for the branch.
    pub junction_id: u32,
    /// Trains a day each way, of the main-line service's, carrying a through carriage for the branch.
    pub trains_per_day: f64,
}
