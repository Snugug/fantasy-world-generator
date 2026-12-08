//! Port of packages/generator/src/city/street-networks/street-network-cut-line-args.ts.
//!
//! `StreetNetworkCutLineArgs` bundles the street network's parts for `streetNetworkCutLine`'s own
//! parts. Here it is [`CutLineState`]: the closure state of `streetNetworkCutLine` (its parts'
//! locals), holding the street network state it works on. TS object identity of raw lines (`out`,
//! `pieces`, `links`, `dropped`, `targets`, `yardRoadLines`) is kept by indexes into one arena,
//! `lines`, which starts as the network's `rawLines` (so a raw line's arena index is its raw index).

use rustc_hash::FxHashSet;

use super::generate_street_network::{RailHit, StreetNetworkState};
use super::raw_street_line::RawStreetLine;
use crate::gen::city::geom_helpers::Pt;
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::station_layout::StationLayout;

/// `ValidBypass['crossings'][number]`.
#[derive(Clone, Debug)]
pub(crate) struct BypassCrossing {
    pub from: Pt,
    pub to: Pt,
    pub bridge: bool,
    pub rails: Vec<RailHit>,
}

/// `ValidBypass`.
#[derive(Clone, Debug)]
pub(crate) struct ValidBypass {
    pub pts: Vec<Pt>,
    pub crossings: Vec<BypassCrossing>,
    pub score: f64,
}

/// `Join` (`null` is `None` of an `Option<Join>`).
#[derive(Clone, Debug)]
pub(crate) enum Join {
    Joined,
    Link(Pt),
    Bypass(ValidBypass),
    Trim(Vec<Pt>),
}

/// `pieces[]`.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Piece {
    pub line: usize,
    pub cut_start: bool,
    pub cut_end: bool,
}

/// No line (the `{ tier: 'arterial', pts: [], widthM: 0 }` stand-in `nearestOn` is given).
pub(crate) const NO_LINE: usize = usize::MAX;

pub(crate) struct CutLineState<'n, 'c> {
    pub net: &'n mut StreetNetworkState,
    pub ctx: &'n CitySiteContext<'c>,
    pub station: &'n StationLayout,
    // ---- routeMainBypass part
    pub sb: [f64; 4],
    pub block_m: f64,
    pub max_station_crossing_m: f64,
    pub lines: Vec<RawStreetLine>,
    pub out: Vec<usize>,
    pub pieces: Vec<Piece>,
    pub is_yard: FxHashSet<usize>,
    pub b_s0: f64,
    pub b_s1: f64,
    pub b_y0: f64,
    pub b_y1: f64,
    // ---- tailToJunction part
    pub approach: Option<Pt>,
    pub dropped: FxHashSet<usize>,
    pub links: Vec<usize>,
    pub targets: Vec<usize>,
    pub approach_joined: bool,
    /// `mainTracks` (station track indexes).
    pub main_tracks: Vec<usize>,
}
