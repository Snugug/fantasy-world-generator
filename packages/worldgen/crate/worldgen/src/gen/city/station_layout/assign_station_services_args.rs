//! Port of packages/generator/src/city/station-layout/assign-station-services-args.ts.
//!
//! `assignStationServices` was split into parts; here it is one state struct holding every part's
//! locals, with each part an `impl` block in its mirror file.

use super::route_train::AssignInput;
use super::station_layout::{StationDir, StationEnd, StationServicePath};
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
