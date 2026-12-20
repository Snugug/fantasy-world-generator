//! Station-footprint street cutting orchestrator and working state (`CutLineState`).

use rustc_hash::FxHashSet;

use super::generate_street_network::{RailHit, StreetNetworkState};
use super::raw_street_line::RawStreetLine;
use crate::gen::city::geom_helpers::Pt;
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::station_layout::StationLayout;

/// One track crossing required by a validated station bypass.
#[derive(Clone, Debug)]
pub(crate) struct BypassCrossing {
    pub from: Pt,
    pub to: Pt,
    pub bridge: bool,
    pub rails: Vec<RailHit>,
}

/// Validated bypass route around or over a rail station footprint.
#[derive(Clone, Debug)]
pub(crate) struct ValidBypass {
    pub pts: Vec<Pt>,
    pub crossings: Vec<BypassCrossing>,
    pub score: f64,
}

/// Strategy for reconnecting a street end severed at the rail station.
#[derive(Clone, Debug)]
pub(crate) enum Join {
    Joined,
    Link(Pt),
    Bypass(ValidBypass),
    Trim(Vec<Pt>),
}

/// Tracked street piece with one or both endpoints cut at the station footprint.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Piece {
    pub line: usize,
    pub cut_start: bool,
    pub cut_end: bool,
}

/// Sentinel line index meaning "no excluded line" when querying nearest streets.
pub(crate) const NO_LINE: usize = usize::MAX;

/// Mutable working state for cutting, bypassing, and rejoining streets around a rail station.
pub(crate) struct CutLineState<'n, 'c> {
    pub net: &'n mut StreetNetworkState,
    pub ctx: &'n CitySiteContext<'c>,
    pub station: &'n StationLayout,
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
    pub approach: Option<Pt>,
    pub dropped: FxHashSet<usize>,
    pub links: Vec<usize>,
    pub targets: Vec<usize>,
    pub approach_joined: bool,
    /// Station running-line track indices (excluding freight branches and sidings).
    pub main_tracks: Vec<usize>,
}

impl StreetNetworkState {
    /// Cuts streets around the rail station footprint, routes arterial bypasses and crossings,
    /// rejoins severed ends, and links goods-yard cart roads back into the street network.
    pub(crate) fn cut_streets_at_station(&mut self, ctx: &CitySiteContext) {
        let station = ctx.station.as_ref().expect("cut_streets_at_station needs a station");
        let lines = std::mem::take(&mut self.raw_lines);
        let is_yard: FxHashSet<usize> = self.yard_road_lines.iter().copied().collect();
        let block_m = self.profile.block_size_m;
        let mut st = CutLineState {
            net: self,
            ctx,
            station,
            sb: station.bbox,
            block_m,
            max_station_crossing_m: 240.0,
            lines,
            out: Vec::new(),
            pieces: Vec::new(),
            is_yard,
            b_s0: f64::INFINITY,
            b_s1: f64::NEG_INFINITY,
            b_y0: f64::INFINITY,
            b_y1: f64::NEG_INFINITY,
            approach: None,
            dropped: FxHashSet::default(),
            links: Vec::new(),
            targets: Vec::new(),
            approach_joined: false,
            main_tracks: Vec::new(),
        };
        st.init_station_building_bounds();
        st.cut_all_streets();
        st.rejoin_cut_street_ends();
        st.connect_yard_roads_and_rebuild();
    }
}
