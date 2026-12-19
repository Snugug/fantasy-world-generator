//! Port of packages/generator/src/city/station-layout/layout-station-once-args.ts.
//!
//! `layoutStationOnce` was split into parts that pass their locals and closures on; here it is one
//! state struct, `LayoutStationOnce`, holding every part's locals (`{ now: x }` boxes are plain
//! fields). Each part is an `impl` block in its part's mirror file; the constructor is the first part
//! (`lay_platform_tracks.rs`).

use super::station_calls::{Lane, PlatformBox, StationLayoutInput};
use super::station_layout::{StationServicePath, StationTrack, AB};
use super::station_state::{FreightTracks, GoodsChoice, GoodsSizes, StationFeatures, StationGround, StationThroats};
use crate::core::{RailEraParams, StationCall, StationPlan, StationPlanGoods};
use crate::gen::city::geom_helpers::Pt;

/// The state of one `layoutStationOnce(input)` call.
pub struct LayoutStationOnce<'s, 'a> {
    pub input: &'s StationLayoutInput<'a>,
    // ---- lay-platform-tracks
    pub params: RailEraParams,
    pub hub: Pt,
    pub terminus: bool,
    pub axis_rad: f64,
    pub u: Pt,
    pub l: Pt,
    pub town_side: f64,
    pub far_side: f64,
    pub goods_tonnes_per_day: f64,
    pub calls: Vec<StationCall>,
    pub plan: StationPlan,
    pub d: f64,
    /// `N`: the station turnout number.
    pub n_turn: f64,
    /// `L`: the platform length.
    pub len_l: f64,
    pub side_edge: f64,
    pub side_w: f64,
    pub island_sp: f64,
    pub island_edge: f64,
    pub ladder_gap: f64,
    pub lanes: Vec<Lane>,
    pub boxes: Vec<PlatformBox>,
    pub half_l: f64,
    pub double_at: AB<bool>,
    pub double_track: bool,
    pub plat_end_a: f64,
    pub plat_end_b: f64,
    pub goods: StationPlanGoods,
    pub p2p: f64,
    pub zone_a: f64,
    pub zone_b: f64,
    pub tracks_out: Vec<StationTrack>,    // ---- the later parts (see `station_state.rs`)
    pub goods_sizes: GoodsSizes,
    pub goods_choice: GoodsChoice,
    pub throats: StationThroats,
    pub features: StationFeatures,
    pub freight: FreightTracks,
    pub ground: StationGround,
    pub tracks_before_assign: usize,
    pub service_paths: Vec<StationServicePath>,
    pub local_box: [f64; 4],
}
