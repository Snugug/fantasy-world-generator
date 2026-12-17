//! Port of packages/generator/src/city/station-layout/layout-station-once-args.ts.
//!
//! `layoutStationOnce` was split into parts that pass their locals and closures on; here it is one
//! state struct, `LayoutStationOnce`, holding every part's locals (`{ now: x }` boxes are plain
//! fields). Each part is an `impl` block in its part's mirror file; the constructor is the first part
//! (`lay_platform_tracks.rs`).

use super::fan_at::EndFan;
use super::station_calls::{Lane, PlatformBox, StationLayoutInput};
use super::station_layout::{
    DepotPlan, FootprintSeg, StationBuilding, StationGoodsLayout, StationPlatformArea, StationRect, StationServicePath,
    StationTrack, StationTurntable, AB,
};
use super::exchange_choice::ExchangeChoice;
use super::yard_choice::YardChoice;
use crate::core::{RailEraParams, StationCall, StationPlan, StationPlanGoods};
use crate::gen::city::geom_helpers::{Pt, SegmentClearanceGrid};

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
    pub tracks_out: Vec<StationTrack>,
    // ---- fan-at
    pub rects: Vec<StationRect>,
    pub lead_reach: AB<f64>,
    pub yard_len: f64,
    pub goods_layout: StationGoodsLayout,
    pub goods_fallback: Option<String>,
    pub sidings: i64,
    pub goods_train_m: f64,
    pub loop_ramp_m: f64,
    pub loop_len_m: f64,
    pub trip_train_m: f64,
    pub depot_fan_len: f64,
    pub engine_room_m: f64,
    pub depot_yard_len: f64,
    // ---- plan-depot
    pub depot: Option<DepotPlan>,
    // ---- yard-choice
    pub yard_width: f64,
    pub yard_choice: Option<YardChoice>,
    pub exchange_choice: Option<ExchangeChoice>,
    pub exchange_fallback: Option<String>,
    pub exchange_n: i64,
    pub exchange_len_m: f64,
    pub fan_a: EndFan,
    pub fan_b: Option<EndFan>,
    pub xover_len: f64,
    pub throat_a0: f64,
    pub throat_b0: f64,
    pub refuge_x: f64,
    pub refuge_len: f64,
    pub refuge_at_a: f64,
    pub refuge_at_b: f64,
    pub tt_add: f64,
    pub throat_a: f64,
    pub throat_b: f64,
    /// `laneIndexToTrack`, by lane index (−1: none).
    pub lane_index_to_track: Vec<i64>,
    /// `laneLocal`, by lane index.
    pub lane_local: Vec<Vec<[f64; 2]>>,
    pub straight_a: Vec<usize>,
    pub straight_b: Vec<usize>,
    // ---- lay-yard
    pub platforms: Vec<StationPlatformArea>,
    pub yard_roads: Vec<Vec<Pt>>,
    pub goods_shed: Option<Vec<Pt>>,
    /// `branchTracks` (a Set, in insertion order).
    pub branch_tracks: Vec<usize>,
    pub exchange_tracks: Vec<usize>,
    pub exchange_siding_tracks: Vec<usize>,
    pub depot_platforms_from: i64,
    pub footprint: SegmentClearanceGrid,
    pub street_cut: SegmentClearanceGrid,
    pub street_block: SegmentClearanceGrid,
    pub platform_block: SegmentClearanceGrid,
    pub footprint_segs: Vec<FootprintSeg>,
    pub bridge_segs: Vec<FootprintSeg>,
    pub core_segs: Vec<FootprintSeg>,
    pub bx0: f64,
    pub by0: f64,
    pub bx1: f64,
    pub by1: f64,
    // ---- add-seg
    pub exchange_segs: Vec<FootprintSeg>,
    pub building: Option<StationBuilding>,
    pub turntable: Option<StationTurntable>,
    pub turntable_fallback: Option<String>,
    pub building_side: f64,
    pub tracks_before_assign: usize,
    // ---- service-paths
    pub service_paths: Vec<StationServicePath>,
    pub local_box: [f64; 4],
}
