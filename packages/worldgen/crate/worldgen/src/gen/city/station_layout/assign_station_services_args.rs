//! Port of packages/generator/src/city/station-layout/assign-station-services-args.ts.
//!
//! `assignStationServices` was split into parts; here it is one state struct holding every part's
//! locals, with each part an `impl` block in its mirror file.

use super::station_layout::{StationDir, StationEnd, StationServicePath, StationTrack, StationTrackRole, AB};
use crate::core::{RailEraParams, StationCall};
use crate::gen::city::geom_helpers::Pt;
use rustc_hash::FxHashSet;

/// The state of one `assignStationServices(inp)` call.
pub struct AssignStationServices<'t> {
    pub inp: AssignInput<'t>,
    pub d: f64,
    /// `N`: the turnout number.
    pub n_turn: f64,
    /// `load`, by lane index (`load.get(i) ?? 0`).
    pub load: Vec<f64>,
    pub branch_track: Option<usize>,
    pub g_side: f64,
    pub facing_laid: Vec<StationEnd>,
    pub paths: Vec<StationServicePath>,
    /// Object identity of each entry of `paths` (TS compares paths by identity).
    pub path_uids: Vec<usize>,
    pub next_uid: usize,
    /// `onTrack`: `${li}|${dir}|${serviceId}`.
    pub on_track: FxHashSet<(usize, StationDir, u32)>,
    pub goods_calling: Vec<u32>,
    pub exchange: Vec<usize>,
}

/// A main-line lane of the layout as `assignStationServices` reads it (station coordinates).
#[derive(Clone, Debug)]
pub struct AssignLane {
    pub y: f64,
    pub role: StationTrackRole,
    pub conn_a: bool,
    pub conn_b: bool,
    /// Index into the layout's tracks (−1: none).
    pub track: i64,
    /// The lane's polyline, a side to b side.
    pub pts: Vec<[f64; 2]>,
    /// The running line it leaves at each end (its own y where it continues one straight).
    pub run_y: AB<f64>,
}

pub struct AssignInput<'t> {
    pub calls: &'t [StationCall],
    pub params: &'t RailEraParams,
    pub terminus: bool,
    pub lanes: Vec<AssignLane>,
    pub tracks: &'t mut Vec<StationTrack>,
    pub freight_tracks: Vec<usize>,
    /// Tracks the goods depot's loading bank and cattle dock serve.
    pub goods_platform_tracks: Option<Vec<usize>>,
    pub double_at: AB<bool>,
    pub track_spacing_m: f64,
    pub turnout_n: f64,
    pub throat_ends_m: AB<f64>,
    /// |s| of each end's platform zone edge.
    pub zone_m: AB<f64>,
    /// |s| of the inner end of each throat's crossover.
    pub crossover_m: AB<f64>,
    pub platform_ends_m: AB<f64>,
    pub platform_half_m: f64,
    /// Side (sign of y) of the goods yard (or a depot station's exchange yard) beside the platforms, or null.
    pub goods_side: Option<f64>,
    /// A depot station's exchange sidings.
    pub exchange_sidings: Option<Vec<usize>>,
    /// The service id its trip train is drawn under (`tripServiceIdFor`).
    pub trip_service_id: Option<u32>,
    /// The way of travel along the axis for which the exchange lead trails.
    pub exchange_trailing: Option<StationDir>,
    /// Side of the station building (the town side where it has none).
    pub building_side: f64,
    pub to_world: &'t dyn Fn(f64, f64) -> Pt,
}
