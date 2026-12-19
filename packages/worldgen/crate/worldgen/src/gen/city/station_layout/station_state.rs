//! The state the later parts of `layoutStationOnce` fill in, grouped by what it describes. Every group
//! starts empty (`{ now: x }` boxes of the TS are plain fields).

use super::exchange_choice::ExchangeChoice;
use super::fan_at::EndFan;
use super::station_layout::{
    DepotPlan, FootprintSeg, StationBuilding, StationGoodsLayout, StationPlatformArea, StationRect, StationTurntable, AB,
};
use super::yard_choice::YardChoice;
use crate::gen::city::geom_helpers::{Pt, SegmentClearanceGrid};

/// The lengths and counts the goods tracks are sized by (fan-at, yard-choice).
#[derive(Default)]
pub struct GoodsSizes {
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

/// How the station's goods are handled and where: its layout, its depot, its yard and its exchange sidings.
pub struct GoodsChoice {
    pub goods_layout: StationGoodsLayout,
    pub goods_fallback: Option<String>,
    pub depot: Option<DepotPlan>,
    pub yard_choice: Option<YardChoice>,
    pub exchange_choice: Option<ExchangeChoice>,
    pub exchange_fallback: Option<String>,
}

impl GoodsChoice {
    /// No goods handled, nothing chosen yet.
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

/// The throats at the two ends: their fans, their lengths, the refuge loops and each lane's track through them.
pub struct StationThroats {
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
    /// `laneIndexToTrack`, by lane index (−1: none).
    pub lane_index_to_track: Vec<i64>,
    /// `laneLocal`, by lane index.
    pub lane_local: Vec<Vec<[f64; 2]>>,
    pub straight_a: Vec<usize>,
    pub straight_b: Vec<usize>,
}

impl StationThroats {
    /// No throat laid yet.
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

/// What stands at the station beside its tracks: platforms, cart roads, the goods shed, the building and the turntable.
pub struct StationFeatures {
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
    /// Nothing laid yet; the building's side is the town's until a building is placed.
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

/// The tracks goods trains work, by index into the layout's tracks.
#[derive(Default)]
pub struct FreightTracks {
    /// `branchTracks` (a Set, in insertion order).
    pub branch_tracks: Vec<usize>,
    pub exchange_tracks: Vec<usize>,
    pub exchange_siding_tracks: Vec<usize>,
}

/// The ground the station takes: its footprint grids and segments, and their bounding box.
pub struct StationGround {
    /// The station's rectangles in station coordinates.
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
    /// No ground taken: empty grids and an empty bounding box.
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
