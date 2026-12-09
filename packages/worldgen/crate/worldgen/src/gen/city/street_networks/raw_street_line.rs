//! Port of packages/generator/src/city/street-networks/raw-street-line.ts.
//!
//! INTERFACE SETTLED BY THE CITY LEAD: `StreetNetworkResult`'s public fields and
//! `connect_key_landmarks` are what walls, landmarks, buildings, wards and peri-urban read. The
//! street-network port defines `StreetNetworkState` (the closure state `connectKeyLandmarks`
//! continues from) and may add private fields here.

use crate::core::{CityLandmarkFeature, CityRailCrossing, CityStreetSegment, CityStreetTier};
use crate::gen::city::geom_helpers::Pt;
use crate::gen::city::site_context::CitySiteContext;
use fmg_js::{js_string_enum, math};

/// Width of a railway bridge's parapet and the deck beside the track, each side, metres. E.
pub const RAIL_BRIDGE_PARAPET_M: f64 = 1.5;

js_string_enum! {
    /// `RailStationAnchor.mode`.
    pub enum RailAnchorMode {
        Terminus = "terminus",
        Through = "through",
        Central = "central",
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct RailStationAnchor {
    pub pos: Pt,
    pub angle_rad: f64,
    pub is_through: bool,
    pub mode: RailAnchorMode,
    pub side_normal: Pt,
}

/// A street line as laid out, in local metres.
#[derive(Clone, Debug, PartialEq)]
pub struct RawStreetLine {
    pub tier: CityStreetTier,
    pub pts: Vec<Pt>,
    pub width_m: f64,
    pub freight: Option<bool>,
    /// Drawn over a railway the street crosses; `carries`: the tier of the street it carries.
    pub rail_crossing: Option<CityRailCrossing>,
    pub carries: Option<CityStreetTier>,
}

/// `StreetNetworkResult.gatePoints[]`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct GatePoint {
    pub pos: Pt,
    pub angle_rad: f64,
}

pub struct StreetNetworkResult {
    pub streets: Vec<CityStreetSegment>,
    pub raw_lines: Vec<RawStreetLine>,
    pub gate_points: Vec<GatePoint>,
    pub rail_anchor: Option<RailStationAnchor>,
    /// The street network's closure state that `connectKeyLandmarks` continues from (None: the TS
    /// result has no `connectKeyLandmarks`).
    pub(crate) net: Option<Box<super::generate_street_network::StreetNetworkState>>,
}

impl StreetNetworkResult {
    /// `streets.connectKeyLandmarks?.(landmarks)`: connects placed key institutions (transit hubs &
    /// major/monumental landmarks) to the main paved road network. Updates `streets` / `raw_lines`
    /// (the arrays the TS closure shares with the result).
    pub fn connect_key_landmarks(&mut self, ctx: &CitySiteContext, landmarks: &[CityLandmarkFeature]) {
        if self.net.is_none() {
            return;
        }
        super::connect_key_landmarks::street_network_connect_key_landmarks(self, ctx, landmarks);
    }
}

pub fn angular_dist(a: f64, b: f64) -> f64 {
    math::atan2(math::sin(a - b), math::cos(a - b)).abs()
}
