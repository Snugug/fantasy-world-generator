//! The rules a stretch is laid by, and what a chord between two of its points crosses.

use std::cell::RefCell;

use rustc_hash::{FxHashMap, FxHashSet};

use crate::core::WorldState;
use crate::gen::rail::lay_cand_key::CandKey;
use crate::gen::rail::lay_layers::{GateSteps, GateStepsKey};
use crate::gen::rail::step_ground::{elevation_penalty_of, ground_factor, step_static_multiplier};
use crate::gen::rail_economics::{tunnel_cap_meters, tunnel_cost_factor, RAIL_ECONOMICS};

/// The rules a stretch is laid by, from the planner. The fields after `tunnel_grade` are what the
/// cost methods read. `gate_steps` keeps the gate steps worked out under these rules: it lives and
/// dies with them (one per plan), so do not clone a LayRules to share it between plans.
#[derive(Debug)]
pub struct LayRules {
    pub ruling_gradient: f64,
    pub steep_grade_onset: f64,
    pub climb_cost_meters_per_meter: f64,
    pub curve_grade_compensation_factor: f64,
    pub height_cutoff_meters: f64,
    pub bridge_cost_factor: f64,
    pub earthworks_meters: f64,
    /// Grade a tunnel is driven at; None when this railway age builds no tunnels.
    pub tunnel_grade: Option<f64>,
    pub river_threshold: f64,
    pub rail_maturity: f64,
    /// Polities that drive tunnels readily.
    pub tunneller_polities: FxHashSet<u32>,
    /// Start with `Default::default()`.
    pub gate_steps: RefCell<FxHashMap<GateStepsKey, GateSteps>>,
}

impl LayRules {
    /// Multiplier of open line in one cell whose highest ground is `highest_meters`.
    #[inline]
    pub fn static_multiplier(&self, state: &WorldState, c: u32, highest: f64, in_river: bool) -> f64 {
        step_static_multiplier(state, c, c, self.river_threshold, elevation_penalty_of(highest), in_river)
    }

    fn tunneller(&self, state: &WorldState, c: u32) -> bool {
        self.tunneller_polities.contains(&(state.cells.polity_id[c as usize] as u32))
    }

    /// Longest tunnel allowed in a cell (with tolerance), m.
    pub fn tunnel_cap_meters(&self, state: &WorldState, c: u32) -> f64 {
        tunnel_cap_meters(self.rail_maturity, self.tunneller(state, c)) * (1.0 + RAIL_ECONOMICS.tunnel_cap_tolerance)
    }

    /// Cost of a metre of tunnel in a cell, in metres of level line.
    pub fn tunnel_cost_per_meter(&self, state: &WorldState, c: u32) -> f64 {
        tunnel_cost_factor(ground_factor(state, self.river_threshold, c, c), self.tunneller(state, c))
    }
}

/// A laid stretch: its points (lon, lat) from the first station to the second, and its tunnels as index ranges.
#[derive(Clone, Debug, PartialEq)]
pub struct LaidStretch {
    pub coords: fmg_js::jsb::Float32Array,
    pub tunnel_spans: Vec<[u32; 2]>,
    /// False when no line held every rule, and the least bad one was laid.
    pub holds: bool,
    /// The straight out of each station end (first, last) the stretch leaves by its throat, if it does.
    pub stems: [Option<ThroatStem>; 2],
}

/// The straight a stretch leaves a station by, from the station to its throat point: the throat
/// point (f64 bits, the same for every line leaving by that throat) and how many of the stretch's
/// points from that end lie on it (the last is where the line curves away).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct ThroatStem {
    pub throat: [u64; 2],
    pub pts: usize,
}

/// Candidate crossings on each gate.
pub const GATE_POINTS: usize = 7;

/// Gate crossings keep this share of the edge's length clear of its corners.
pub const GATE_MARGIN: f64 = 0.08;

/// The straight track through a station on either side (platforms are straight), m.
pub const THROAT_METERS: f64 = 3000.0;

/// Of that, the platform end that stays straight; a curve off the axis may begin beyond it, m.
pub const PLATFORM_METERS: f64 = 1000.0;

/// The throat where a branch leaves a track at a junction (it curves away from the junction point), m.
pub const JUNCTION_THROAT_METERS: f64 = 400.0;

/// Turning cost: a bend of 30° costs as much as this many metres of level line.
pub const TURN_COST_30DEG_METERS: f64 = 2000.0;

/// Most a gate may raise the ground cost of its two chords to bend the line less (smoothing).
pub const SMOOTH_COST_SHARE: f64 = 0.06;

pub const RAD30: f64 = std::f64::consts::PI / 6.0;

/// No bend of more than this between two pieces of line (a horseshoe is not laid here).
pub const MAX_TURN_RAD: f64 = std::f64::consts::PI / 2.0;

/// Fillet radius bounds for the drawn bends, m.
pub const MIN_RADIUS_METERS: f64 = 300.0;

pub const MAX_RADIUS_METERS: f64 = 12000.0;

/// A drawn bend is split into pieces of at most this many degrees.
pub const ARC_STEP_RAD: f64 = (3.0 * std::f64::consts::PI) / 180.0;

/// What a chord between two points of a stretch crosses.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Chord {
    pub length_meters: f64,
    pub climb_meters: f64,
    pub sustained_grade: f64,
    pub highest_meters: f64,
    /// Underground part when tunnelled (0 if the open line is within the ruling grade), as fractions of the chord.
    pub tunnel_from: f64,
    pub tunnel_to: f64,
    pub tunnel_meters: f64,
    /// Surface hydrographic exposure along this chord (rivers, longitudinal immersion, ocean/lake).
    pub river_wet_meters: f64,
    pub river_parallel_meters: f64,
    pub river_crossings: u16,
    /// Runs through a river that follow it rather than cross it (`follows_river`).
    pub river_follows: u16,
    pub ocean_lake_meters: f64,
}

/// Chords by the keys of their ends, the lesser key first. It is owned with the
/// world (see `LaidGround`).
pub type ChordCache = FxHashMap<(CandKey, CandKey), Chord>;
