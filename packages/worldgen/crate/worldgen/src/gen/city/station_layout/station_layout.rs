//! A service using a station track, and which way along the axis it travels on it.

use crate::core::{RailEraParams, StationCall, StationPlan};
use crate::gen::city::geom_helpers::{Pt, SegmentClearanceGrid};
use fmg_js::js_string_enum;
use std::collections::BTreeMap;

js_string_enum! {
    pub enum StationTrackRole {
        Running = "running",
        Platform = "platform",
        Bay = "bay",
        Through = "through",
        RunRound = "run-round",
        Crossover = "crossover",
        Junction = "junction",
        GoodsLead = "goods-lead",
        Headshunt = "headshunt",
        Siding = "siding",
        GoodsBranch = "goods-branch",
        Refuge = "refuge",
        /// The road from a station track to its engine turntable (rule 14).
        EngineRoad = "engine-road",
        /// The turntable's bridge (rule 14): the track across its pit.
        Turntable = "turntable",
    }
}

js_string_enum! {
    /// `'aToB' | 'bToA'`.
    pub enum StationDir {
        AToB = "aToB",
        BToA = "bToA",
    }
}

js_string_enum! {
    /// A station end, `'a' | 'b'`.
    pub enum StationEnd {
        A = "a",
        B = "b",
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct StationTrack {
    pub role: StationTrackRole,
    /// Local metres (world frame of the city).
    pub pts: Vec<Pt>,
    /// Pieces of the track carried over a river on a bridge (a freight branch's crossing, rule 9d), each a straight [from, to] on `pts`.
    pub bridges: Option<Vec<Vec<Pt>>>,
    /// The train services assigned to this track (`assignStationServices`).
    pub services: Option<Vec<StationTrackService>>,
}

/// A service using a station track, and which way along the axis it travels on it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct StationTrackService {
    pub service_id: u32,
    pub dir: StationDir,
}

js_string_enum! {
    /// `StationServicePath.role`.
    pub enum StationServicePathRole {
        Through = "through",
        In = "in",
        Out = "out",
        Branch = "branch",
    }
}

/// `StationServicePath.endBands`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct StationServicePathEndBands {
    pub from: Option<[f64; 2]>,
    pub to: Option<[f64; 2]>,
}

/// One service's way through the station on its assigned track, for drawing (`assignStationServices`).
#[derive(Clone, Debug, PartialEq)]
pub struct StationServicePath {
    pub service_id: u32,
    pub dir: StationDir,
    pub role: StationServicePathRole,
    pub track: usize,
    pub from: Option<StationEnd>,
    pub to: Option<StationEnd>,
    pub pts: Vec<Pt>,
    pub end_weights: Vec<f64>,
    pub bands: Vec<[f64; 2]>,
    pub track_band: [f64; 2],
    /// A goods or trip train's move (role 'branch'): whether its engine leads.
    pub engine_leads: Option<bool>,
    pub end_bands: StationServicePathEndBands,
}

js_string_enum! {
    pub enum StationPlatformKind {
        Side = "side",
        Island = "island",
        Concourse = "concourse",
        LoadingBank = "loading-bank",
        CattleDock = "cattle-dock",
        TurntablePit = "turntable-pit",
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct StationPlatformArea {
    pub ring: Vec<Pt>,
    /// Indexes into `tracks` of the tracks whose faces it serves.
    pub tracks: Vec<usize>,
    pub kind: StationPlatformKind,
}

/// A rectangle in station coordinates [s0, s1, y0, y1].
pub type StationRect = [f64; 4];

/// The station building and its forecourt (rule 12 of core rail-stations.ts), in world metres.
#[derive(Clone, Debug, PartialEq)]
pub struct StationBuilding {
    pub center: Pt,
    /// Angle whose local +y faces the town (away from the tracks), local −y the platforms.
    pub angle_rad: f64,
    pub length_m: f64,
    pub depth_m: f64,
    pub forecourt_depth_m: f64,
    /// Platform faces the size was taken from.
    pub faces: f64,
    pub ring: Vec<Pt>,
    pub forecourt: Vec<Pt>,
    /// Point in front of the forecourt where the station approach starts.
    pub approach: Pt,
}

/// `{ a: T; b: T }`.
#[derive(Clone, Copy, Debug, PartialEq, Default)]
pub struct AB<T> {
    pub a: T,
    pub b: T,
}

js_string_enum! {
    pub enum StationGoodsLayout {
        None = "none",
        Yard = "yard",
        Depot = "depot",
    }
}

/// `StationLayout.turntable`.
#[derive(Clone, Debug, PartialEq)]
pub struct StationTurntable {
    pub center: Pt,
    pub diameter_m: f64,
    pub tracks: Vec<usize>,
}

/// A footprint segment `[ax, ay, bx, by, halfWidth]`.
pub type FootprintSeg = [f64; 5];

#[derive(Clone, Debug)]
pub struct StationLayout {
    pub plan: StationPlan,
    pub calls: Vec<StationCall>,
    pub goods_tonnes_per_day: f64,
    pub params: RailEraParams,
    pub hub: Pt,
    pub axis_rad: f64,
    /// Unit vectors along (a→b) and across (left of a→b) the axis.
    pub u: Pt,
    pub l: Pt,
    /// +1 when the town lies on the +y side of the axis, −1 otherwise.
    pub town_side: f64,
    pub terminus: bool,
    /// Double track at both ends (a terminus: at its a end).
    pub double_track: bool,
    /// Double running lines at each throat end.
    pub double_track_at: AB<bool>,
    /// Metres out along the axis from the hub to each throat end (0: no throat at that end).
    pub throat_ends_m: AB<f64>,
    /// The end each stretch of track coming in to the station comes in by, by route id.
    pub route_ends: BTreeMap<u32, StationEnd>,
    /// Platform zone end at each end (|s| of the outermost platform end).
    pub platform_ends_m: AB<f64>,
    pub tracks: Vec<StationTrack>,
    pub platforms: Vec<StationPlatformArea>,
    pub goods_shed: Option<Vec<Pt>>,
    pub yard_roads: Vec<Vec<Pt>>,
    pub building: Option<StationBuilding>,
    pub goods_layout: StationGoodsLayout,
    pub goods_fallback: Option<String>,
    pub freight_tracks: Vec<usize>,
    pub exchange_tracks: Vec<usize>,
    pub exchange_siding_tracks: Vec<usize>,
    pub exchange_fallback: Option<String>,
    pub turntable: Option<StationTurntable>,
    pub turntable_fallback: Option<String>,
    pub service_paths: Vec<StationServicePath>,
    /// Set by site-context.
    pub on_dry_land: Option<bool>,
    pub moved_m: Option<f64>,
    pub rects: Vec<StationRect>,
    pub footprint: SegmentClearanceGrid,
    pub street_cut: SegmentClearanceGrid,
    pub street_block: SegmentClearanceGrid,
    pub platform_block: SegmentClearanceGrid,
    pub footprint_segs: Vec<FootprintSeg>,
    pub bridge_segs: Vec<FootprintSeg>,
    pub core_segs: Vec<FootprintSeg>,
    pub exchange_segs: Vec<FootprintSeg>,
    pub bbox: [f64; 4],
    /// Extent in station coordinates [s0, s1, y0, y1] of everything in the footprint.
    pub local_box: [f64; 4],
}

/// Half the width a track takes (sleepers ~2.7 m plus a shoulder of ballast), metres. E.
pub const TRACK_HALF_WIDTH_M: f64 = 2.0;

/// Ground kept between a river's bank and anything of the station, metres. E.
pub const STATION_BANK_CLEARANCE_M: f64 = 6.0;

/// Width drawn for one station track (the sleeper length, 9 ft). S.
pub const STATION_TRACK_DRAW_WIDTH_M: f64 = 2.7;

pub use super::turnout_curve::{diverge_length, diverge_pts, ladder_toes};

/// Most sidings drawn at one yard or depot (beyond this a yard would be a marshalling yard). E.
pub const MAX_DRAWN_SIDINGS: usize = 12;

/// A freight branch and its depot, in station coordinates.
#[derive(Clone, Debug, PartialEq)]
pub struct DepotPlan {
    pub end: StationEnd,
    /// The whole branch from its toe on the station track to the depot neck.
    pub branch: Vec<[f64; 2]>,
    /// Points of `branch` that are its lead off the station track.
    pub lead_pts: usize,
    /// By a reversal: the lead off the station track running on to the reversing neck.
    pub neck: Option<Vec<[f64; 2]>>,
    /// Depot neck, the direction along the depot (towards the headshunt) and across (towards the sidings).
    #[allow(non_snake_case)]
    pub J: [f64; 2],
    pub hd: [f64; 2],
    pub n: [f64; 2],
    pub hs_len: f64,
    pub lead_reach: f64,
    /// The depot's run-round loop road beside the branch's approach (rule 9c), in station coordinates.
    pub loop_: Vec<[f64; 2]>,
    /// Pieces of the branch over a river (rule 9d), [from, to] in station coordinates.
    pub bridges: Vec<[[f64; 2]; 2]>,
    /// The station's run-round loop for the branch (plan rule 6), or null.
    pub station_loop: Option<Vec<[f64; 2]>>,
}
