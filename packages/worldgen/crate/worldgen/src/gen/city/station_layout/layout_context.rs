//! Working state shared across the stages of a single station layout pass.

use super::exchange_choice::ExchangeChoice;
use super::station_calls::{Lane, PlatformBox, StationLayoutInput};
use super::station_layout::{
    DepotPlan, FootprintSeg, StationBuilding, StationGoodsLayout, StationPlatformArea, StationRect, StationServicePath,
    StationTrack, StationTurntable, AB,
};
use super::throat_fan::EndFan;
use super::yard_choice::YardChoice;
use crate::core::{RailEraParams, StationCall, StationPlan, StationPlanGoods};
use crate::gen::city::geom_helpers::{Pt, SegmentClearanceGrid};

/// Working state for one `layout_station_once` pass.
pub(super) struct StationLayoutContext<'s, 'a> {
    pub input: &'s StationLayoutInput<'a>,
    // Stage 1: platform tracks and station frame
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
    /// Station turnout number (`N`).
    pub n_turn: f64,
    /// Platform length (`L`).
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
    // Stage 2–7 state groups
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

/// Lengths and siding counts used to size the goods yard, depot, and exchange sidings.
#[derive(Default)]
pub(super) struct GoodsSizes {
    pub yard_len: f64,
    pub sidings: i64,
    pub goods_train_m: f64,
    pub loop_ramp_m: f64,
    pub loop_len_m: f64,
    pub trip_train_m: f64,
    pub depot_fan_len: f64,
    pub engine_room_m: f64,
    pub depot_yard_len: f64,
    pub yard_width: f64,
    pub exchange_n: i64,
    pub exchange_len_m: f64,
}

/// Chosen goods arrangement: layout kind, freight depot plan, on-site yard, and exchange sidings.
pub(super) struct GoodsChoice {
    pub goods_layout: StationGoodsLayout,
    pub goods_fallback: Option<String>,
    pub depot: Option<DepotPlan>,
    pub yard_choice: Option<YardChoice>,
    pub exchange_choice: Option<ExchangeChoice>,
    pub exchange_fallback: Option<String>,
}

impl GoodsChoice {
    /// No goods handled and nothing chosen yet.
    pub fn none() -> Self {
        GoodsChoice {
            goods_layout: StationGoodsLayout::None,
            goods_fallback: None,
            depot: None,
            yard_choice: None,
            exchange_choice: None,
            exchange_fallback: None,
        }
    }
}

/// Throat fans, throat lengths, refuge loops, and per-lane track polylines through each end.
pub(super) struct StationThroats {
    pub lead_reach: AB<f64>,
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
    /// Track index per lane index (`-1`: none).
    pub lane_index_to_track: Vec<i64>,
    /// Local polyline per lane index.
    pub lane_local: Vec<Vec<[f64; 2]>>,
    pub straight_a: Vec<usize>,
    pub straight_b: Vec<usize>,
}

impl StationThroats {
    /// Empty throat state before fans or tracks are laid.
    pub fn unlaid() -> Self {
        StationThroats {
            lead_reach: AB { a: 0.0, b: 0.0 },
            fan_a: EndFan::default(),
            fan_b: None,
            xover_len: 0.0,
            throat_a0: 0.0,
            throat_b0: 0.0,
            refuge_x: 0.0,
            refuge_len: 0.0,
            refuge_at_a: 0.0,
            refuge_at_b: 0.0,
            tt_add: 0.0,
            throat_a: 0.0,
            throat_b: 0.0,
            lane_index_to_track: Vec::new(),
            lane_local: Vec::new(),
            straight_a: Vec::new(),
            straight_b: Vec::new(),
        }
    }
}

/// Non-track station structures: platforms, cart roads, goods shed, station building, and turntable.
pub(super) struct StationFeatures {
    pub platforms: Vec<StationPlatformArea>,
    pub depot_platforms_from: i64,
    pub yard_roads: Vec<Vec<Pt>>,
    pub goods_shed: Option<Vec<Pt>>,
    pub building: Option<StationBuilding>,
    pub building_side: f64,
    pub turntable: Option<StationTurntable>,
    pub turntable_fallback: Option<String>,
}

impl StationFeatures {
    /// Empty structures state; defaults `building_side` to the town side until a building is placed.
    pub fn none(town_side: f64) -> Self {
        StationFeatures {
            platforms: Vec::new(),
            depot_platforms_from: -1,
            yard_roads: Vec::new(),
            goods_shed: None,
            building: None,
            building_side: town_side,
            turntable: None,
            turntable_fallback: None,
        }
    }
}

/// Track indexes worked by goods trains (branch, depot, and exchange sidings).
#[derive(Default)]
pub(super) struct FreightTracks {
    /// Freight branch and depot tracks, in insertion order.
    pub branch_tracks: Vec<usize>,
    pub exchange_tracks: Vec<usize>,
    pub exchange_siding_tracks: Vec<usize>,
}

/// Footprint clearance grids, segment lists, and world bounding box occupied by the station.
pub(super) struct StationGround {
    /// Station rectangles in station coordinates.
    pub rects: Vec<StationRect>,
    pub footprint: SegmentClearanceGrid,
    pub street_cut: SegmentClearanceGrid,
    pub street_block: SegmentClearanceGrid,
    pub platform_block: SegmentClearanceGrid,
    pub footprint_segs: Vec<FootprintSeg>,
    pub bridge_segs: Vec<FootprintSeg>,
    pub core_segs: Vec<FootprintSeg>,
    pub exchange_segs: Vec<FootprintSeg>,
    pub bx0: f64,
    pub by0: f64,
    pub bx1: f64,
    pub by1: f64,
}

impl StationGround {
    /// Empty clearance grids and an empty bounding box.
    pub fn empty() -> Self {
        StationGround {
            rects: Vec::new(),
            footprint: SegmentClearanceGrid::new(48.0),
            street_cut: SegmentClearanceGrid::new(48.0),
            street_block: SegmentClearanceGrid::new(48.0),
            platform_block: SegmentClearanceGrid::new(48.0),
            footprint_segs: Vec::new(),
            bridge_segs: Vec::new(),
            core_segs: Vec::new(),
            exchange_segs: Vec::new(),
            bx0: f64::INFINITY,
            by0: f64::INFINITY,
            bx1: f64::NEG_INFINITY,
            by1: f64::NEG_INFINITY,
        }
    }
}
