//! Railway station track, platform, goods yard/depot, building, turntable, and service-path layout.
//!
//! # Architecture
//!
//! Stations are laid out in local station coordinates `(s, y)` — `s` along the track axis from end `A`
//! (`s < 0`) toward end `B` (`s > 0`), and `y` perpendicular to it (`+y` left of `A -> B`) — then
//! transformed into city world metres via `hub + u * s + l * y`.
//!
//! The public entry point [`layout_station`] runs [`layout_station_once::layout_station_once`] and,
//! when an engine turntable (plan rule 14) does not fit within the natural throat ends, retries with a
//! lengthened throat end. Each single pass executes seven sequential stages on
//! `layout_context::StationLayoutContext`:
//!
//! 1. **Platform tracks & stretch requirements** (`lay_platform_tracks`, `platform_faces`): derives
//!    traffic calls, core `StationPlan`, single/double-track ends, refuge-loop counts, and platform
//!    lanes/boxes for through stations, bays, or termini.
//! 2. **Throat fans & goods sizing** (`throat_fan`): provides turnout ladder fan math and computes
//!    goods yard, run-round loop, and depot dimensions.
//! 3. **Freight depot search** (`plan_depot`, `depot_branch`, `depot_site`): routes a separate freight
//!    branch (with up to one river bridge) to a dry depot site when a depot layout is planned.
//! 4. **Goods yard, exchange sidings & throat sizing** (`yard_choice`, `exchange_choice`): falls back
//!    from depot to on-site yard when needed, selects yard or exchange-siding placement, and finalizes
//!    throat lengths with crossovers, refuge loops, and optional turntable extension.
//! 5. **Track laying** (`lay_yard`, `lay_lane_tracks`, `lay_goods_tracks`): converts platform lanes,
//!    running stubs, throat crossovers, refuge loops, goods yard/depot, and exchange sidings into
//!    world-coordinate tracks and platform areas.
//! 6. **Footprints, building & turntable** (`building_and_turntable`, `lay_turntable`): populates
//!    clearance grids, places the station building and forecourt (rule 12), and searches/lays an engine
//!    turntable (rule 14).
//! 7. **Service assignment & routing** (`service_paths`, `service_assignment_state`,
//!    `service_track_assignment`, `lane_paths`, `service_bands_and_goods`, `goods_working`,
//!    `depot_working`, `route_train`, `track_graph`): assigns main-line services to lanes, lays facing
//!    crossovers as needed, routes goods/exchange/depot workings over the track graph, assigns drawing
//!    stripe bands, and computes the final `local_box`.
//!
//! Spatial queries for city street/building clearance live in `segment_near_station`, and turnout
//! diverging curve geometry lives in `turnout_curve`.

// Publicly imported submodules (preserved for external callers)
pub mod station_calls;
pub mod station_layout;

// Geometry & spatial queries
mod segment_near_station;
mod turnout_curve;

// Layout pipeline state & single-pass orchestrator
mod layout_context;
mod layout_station_once;

// Stage 1: platform faces & stretch requirements
mod lay_platform_tracks;
mod platform_faces;

// Stage 2: throat fans & goods sizing
mod throat_fan;

// Stage 3: freight branch & depot site search
mod depot_branch;
mod depot_site;
mod plan_depot;

// Stage 4: goods yard, exchange sidings & throat sizing
mod exchange_choice;
mod yard_choice;

// Stage 5: track & yard laying
mod lay_goods_tracks;
mod lay_lane_tracks;
mod lay_yard;

// Stage 6: footprints, building & engine turntable
mod building_and_turntable;
mod lay_turntable;

// Stage 7: service track assignment, goods/depot working & train routing
mod depot_working;
mod goods_working;
mod lane_paths;
mod route_train;
mod service_assignment_state;
mod service_bands_and_goods;
mod service_paths;
mod service_track_assignment;
mod track_graph;

pub use segment_near_station::{
    footprint_outline_samples, on_station_footprint, on_station_platform, on_station_street_block, segment_near_station,
};
pub use station_calls::{
    layout_station, DepotTargets, StationApproach, StationLayoutInput,
};
pub use station_layout::{
    FootprintSeg, StationEnd, StationLayout, StationPlatformKind, StationTrackRole, STATION_BANK_CLEARANCE_M, STATION_TRACK_DRAW_WIDTH_M,
};
