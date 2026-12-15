//! Port of packages/generator/src/rail/lay-rules.ts.
//!
//! The rules a stretch is laid by, and the chord between two of its stations.

use std::cell::RefCell;

use rustc_hash::{FxHashMap, FxHashSet};

use crate::core::WorldState;
use crate::gen::det_geo::haversine_meters;
use crate::gen::det_math::det_cos;
use crate::gen::polities::rendered_dry_land_index::RenderedDryLandIndex;
pub use crate::gen::rail::lay_cand_key::{key_lt, offset_point, turn_at, unit_local, Cand, CandKey, Layers};
use crate::gen::rail::lay_layers::{GateSteps, GateStepsKey};
use crate::gen::rail::step_ground::{elevation_penalty_of, step_static_multiplier};
use crate::gen::rail_economics::{tunnel_cap_meters, tunnel_cost_factor, RAIL_ECONOMICS};
use crate::gen::road_graph::lake_dry_index::LakePolygonIndex;
use crate::gen::road_graph::river_crossing_index::RiverCrossingIndex;
use crate::gen::terrain_ground::{ground_sampler, TerrainGround};
use fmg_js::{max, min};

/// `LayRules`: rules the layer needs from the planner.
///
/// The TS closures `staticMultiplier`, `tunnelCapMeters`, `tunnelCostPerMeter` (built in
/// plan-world.ts `layRules`) are methods here; the data they captured are the fields after
/// `tunnel_grade`. `gate_steps` is lay-layers.ts's `gateSteps` WeakMap entry for this rules object
/// (`WeakMap<LayRules, Map<string, GateSteps>>`): it lives and dies with the rules (one per plan).
/// Do not clone a LayRules to share it between plans.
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
    /// plan-world `riverThreshold` (captured by staticMultiplier and groundFactor).
    pub river_threshold: f64,
    /// plan-world `tech.railMaturity` (captured by tunnelCapMeters).
    pub rail_maturity: f64,
    /// plan-world `tunnellerPolities` (polity ids).
    pub tunneller_polities: FxHashSet<u32>,
    /// `gateSteps.get(rules)` (see lay-layers.ts `gateStepsOf`). Start with `Default::default()`.
    pub gate_steps: RefCell<FxHashMap<GateStepsKey, GateSteps>>,
}

impl LayRules {
    /// `staticMultiplier(cell, highestMeters)`: multiplier of open line in one cell whose highest ground is `highest_meters`.
    #[inline]
    pub fn static_multiplier(&self, state: &WorldState, c: u32, highest: f64, in_river: bool) -> f64 {
        step_static_multiplier(state, c, c, self.river_threshold, elevation_penalty_of(highest), in_river)
    }

    fn tunneller(&self, state: &WorldState, c: u32) -> bool {
        self.tunneller_polities.contains(&(state.cells.polity_id[c as usize] as u32))
    }

    /// `tunnelCapMeters(cell)`: longest tunnel allowed in a cell (with tolerance), m.
    pub fn tunnel_cap_meters(&self, state: &WorldState, c: u32) -> f64 {
        tunnel_cap_meters(self.rail_maturity, self.tunneller(state, c)) * (1.0 + RAIL_ECONOMICS.tunnel_cap_tolerance)
    }

    /// `tunnelCostPerMeter(cell)`: cost of a metre of tunnel in a cell, in metres of level line.
    pub fn tunnel_cost_per_meter(&self, state: &WorldState, c: u32) -> f64 {
        tunnel_cost_factor(self.ground_factor(state, c, c), self.tunneller(state, c))
    }

    /// plan-world `groundFactor(u, v)`: 1 sound rock, 2 wet (heavy rain), 3 water-bearing (a river over it).
    pub fn ground_factor(&self, state: &WorldState, u: u32, v: u32) -> f64 {
        let cells = &state.cells;
        let (u, v) = (u as usize, v as usize);
        if cells.runoff_flux[u] as f64 > self.river_threshold || cells.runoff_flux[v] as f64 > self.river_threshold {
            return 3.0;
        }
        if cells.precip_mm[u] as f64 > RAIL_ECONOMICS.wet_ground_precip_mm || cells.precip_mm[v] as f64 > RAIL_ECONOMICS.wet_ground_precip_mm {
            2.0
        } else {
            1.0
        }
    }
}

/// `LaidStretch`: a laid stretch: its points (lon, lat) from the first station to the second, and its tunnels as index ranges.
#[derive(Clone, Debug, PartialEq)]
pub struct LaidStretch {
    pub coords: fmg_js::jsb::Float32Array,
    pub tunnel_spans: Vec<[u32; 2]>,
    /// False when no line held every rule, and the least bad one was laid.
    pub holds: bool,
}

/// Candidate crossings on each gate.
pub const GATE_POINTS: usize = 7;

/// Gate crossings keep this share of the edge's length clear of its corners.
pub const GATE_MARGIN: f64 = 0.08;

/// Ground is read along a chord about this often, m.
const SAMPLE_METERS: f64 = 1500.0;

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

/// `Chord`.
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
    pub ocean_lake_meters: f64,
}

/// `chordCache.get(state)`: chords by `${lowKey}|${highKey}` (see `CandKey`), the pair ordered as
/// the TS string key orders it. Its hits can be stale (a station key `s${cell}` names whichever point
/// stood for the station first), so it is ported exactly; it is owned with the world (see
/// lay_layers::LaidGround) and cleared by `forget_laid_ground`.
pub type ChordCache = FxHashMap<(CandKey, CandKey), Chord>;

/// Read-only parameters `read_chord` needs from `LayRules` (`Copy + Send + Sync`).
#[derive(Clone, Copy, Debug)]
pub struct ReadChordParams {
    pub earthworks_meters: f64,
    pub ruling_gradient: f64,
    pub tunnel_grade: Option<f64>,
}

impl ReadChordParams {
    #[inline]
    pub fn from_rules(rules: &LayRules) -> Self {
        Self {
            earthworks_meters: rules.earthworks_meters,
            ruling_gradient: rules.ruling_gradient,
            tunnel_grade: rules.tunnel_grade,
        }
    }
}

/// `readChord`.
#[allow(clippy::too_many_arguments)]
pub fn read_chord(
    state: &WorldState,
    tg: &TerrainGround,
    rules: &LayRules,
    river_idx: &RiverCrossingIndex,
    lake_idx: &LakePolygonIndex,
    dry_idx: &RenderedDryLandIndex,
    check_hydro: bool,
    h: &mut Vec<f64>,
    lon0: f64,
    lat0: f64,
    lon1: f64,
    lat1: f64,
) -> Chord {
    read_chord_with(
        state,
        tg,
        ReadChordParams::from_rules(rules),
        river_idx,
        lake_idx,
        dry_idx,
        check_hydro,
        h,
        lon0,
        lat0,
        lon1,
        lat1,
    )
}

/// Thread-safe (`Sync`) core of `read_chord` for parallel batch chord evaluation.
#[allow(clippy::too_many_arguments)]
pub fn read_chord_with(
    state: &WorldState,
    tg: &TerrainGround,
    rules: ReadChordParams,
    river_idx: &RiverCrossingIndex,
    lake_idx: &LakePolygonIndex,
    dry_idx: &RenderedDryLandIndex,
    check_hydro: bool,
    h: &mut Vec<f64>,
    lon0: f64,
    lat0: f64,
    lon1: f64,
    lat1: f64,
) -> Chord {
    let length_meters = haversine_meters(lon0, lat0, lon1, lat1, state.meta.planet_radius_meters);
    let nf = max(1.0, (length_meters / SAMPLE_METERS).ceil());
    let n = nf as usize;
    let spacing = length_meters / nf;
    h.clear();
    h.resize(n + 1, 0.0);
    let mut sampler = ground_sampler(tg, state);
    let d_lon = lon1 - lon0;
    let d_lat = lat1 - lat0;
    for i in 0..=n {
        let t = i as f64 / nf;
        h[i] = max(0.0, sampler.sample(lon0 + d_lon * t, lat0 + d_lat * t));
    }
    let mut climb_meters = 0.0;
    let mut highest_meters = h[0];
    let mut lowest_meters = h[0];
    for i in 1..=n {
        climb_meters += (h[i] - h[i - 1]).abs();
        if h[i] > highest_meters {
            highest_meters = h[i];
        }
        if h[i] < lowest_meters {
            lowest_meters = h[i];
        }
    }
    // Steepest sustained grade over windows of 2–30 km, earthworks allowed at both ends. Where no
    // two samples differ by more than the earthworks take up, no window has a grade above 0 (every
    // `|h[j] - h[i]|` is at most `highest - lowest`, rounding being monotone): none is read.
    let mut sustained_grade = 0.0;
    if length_meters >= 2000.0 && highest_meters - lowest_meters > 2.0 * rules.earthworks_meters {
        let min_steps = max(1.0, (2000.0 / spacing).ceil());
        let max_steps = max(min_steps, (30000.0 / spacing).floor());
        let (min_steps, max_steps) = (min_steps as usize, max_steps as usize);
        let mut i = 0usize;
        while i + min_steps <= n {
            let top = n.min(i + max_steps);
            for j in (i + min_steps)..=top {
                let g = ((h[j] - h[i]).abs() - 2.0 * rules.earthworks_meters) / ((j - i) as f64 * spacing);
                if g > sustained_grade {
                    sustained_grade = g;
                }
            }
            i += 1;
        }
    }
    let mut tunnel_from = 0.0;
    let mut tunnel_to = 0.0;
    let mut tunnel_meters = 0.0;
    if let Some(tunnel_grade) = rules.tunnel_grade {
        if sustained_grade > rules.ruling_gradient {
            // The track climbs at the tunnel grade from each end and is as high as the lower of the two reaches.
            let mut first: i64 = -1;
            let mut last: i64 = -1;
            for i in 0..=n {
                let track = min(h[0] + tunnel_grade * i as f64 * spacing, h[n] + tunnel_grade * (n - i) as f64 * spacing);
                if h[i] > track {
                    if first < 0 {
                        first = i as i64;
                    }
                    last = i as i64;
                }
            }
            if first >= 0 {
                tunnel_from = max(0.0, (first as f64 - 0.5) / nf);
                tunnel_to = min(1.0, (last as f64 + 0.5) / nf);
                tunnel_meters = (tunnel_to - tunnel_from) * length_meters;
            }
        }
    }
    let mut river_wet_meters = 0.0;
    let mut river_parallel_meters = 0.0;
    let mut river_crossings = 0u16;
    let mut ocean_lake_meters = 0.0;
    if check_hydro {
        let p0 = [lon0, lat0];
        let p1 = [lon1, lat1];
        let has_hydro = river_idx.seg_bbox_hits_hydro(p0, p1, 0.0, 10.0);
        let has_lake = lake_idx.bbox_hits_any_lake(p0, p1);
        let check_ocean = lowest_meters <= 15.0 && dry_idx.bbox_may_have_water(p0, p1);
        if has_hydro || has_lake || check_ocean {
            let cos_lat = det_cos(((lat0 + lat1) * 0.5) * std::f64::consts::PI / 180.0).max(0.15);
            let u_dir = unit_local(lon0, lat0, lon1, lat1, cos_lat);
            let r_steps = 2usize;
            let step_m = length_meters * 0.5;
            let mut in_river = false;
            for s in 1..r_steps {
                let t = s as f64 / r_steps as f64;
                let lon = lon0 + (lon1 - lon0) * t;
                let lat = lat0 + (lat1 - lat0) * t;
                let rv_hit = if has_hydro { river_idx.query_river_water(lon, lat, 0.0, 10.0) } else { None };
                if let Some(hit) = rv_hit {
                    river_wet_meters += step_m;
                    let par = (u_dir[0] * hit.tangent[0] + u_dir[1] * hit.tangent[1]).abs();
                    if par > 0.65 {
                        river_parallel_meters += step_m;
                    }
                    if !in_river {
                        in_river = true;
                        river_crossings = river_crossings.saturating_add(1);
                    }
                } else {
                    in_river = false;
                    if (has_lake && lake_idx.point_in_any_lake(lon, lat))
                        || (check_ocean && !dry_idx.is_dry_land(lon, lat))
                    {
                        ocean_lake_meters += step_m;
                    }
                }
            }
        }
    }
    Chord {
        length_meters,
        climb_meters,
        sustained_grade,
        highest_meters,
        tunnel_from,
        tunnel_to,
        tunnel_meters,
        river_wet_meters,
        river_parallel_meters,
        river_crossings,
        ocean_lake_meters,
    }
}
