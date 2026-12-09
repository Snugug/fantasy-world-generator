//! Port of packages/generator/src/rail/lay-rules.ts.
//!
//! The rules a stretch is laid by, and the chord between two of its stations.

use std::cell::RefCell;
use std::fmt::Write as _;
use std::hash::{Hash, Hasher};

use rustc_hash::{FxHashMap, FxHashSet};

use crate::core::WorldState;
use crate::gen::det_geo::haversine_meters;
use crate::gen::det_math::{det_acos, det_cos};
use crate::gen::rail::lay_layers::{GateSteps, GateStepsKey};
use crate::gen::rail::step_ground::{elevation_penalty_of, step_static_multiplier};
use crate::gen::rail_economics::{tunnel_cap_meters, tunnel_cost_factor, RAIL_ECONOMICS};
use crate::gen::terrain_ground::{ground_elevation_at, TerrainGround};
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
    pub fn static_multiplier(&self, state: &WorldState, c: u32, highest: f64) -> f64 {
        step_static_multiplier(state, c, c, self.river_threshold, elevation_penalty_of(highest))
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
}

/// `chordCache.get(state)`: chords by `${lowKey}|${highKey}` (see `CandKey`), the pair ordered as
/// the TS string key orders it. Its hits can be stale (a station key `s${cell}` names whichever point
/// stood for the station first), so it is ported exactly; it is owned with the world (see
/// lay_layers::LaidGround) and cleared by `forget_laid_ground`.
pub type ChordCache = FxHashMap<(CandKey, CandKey), Chord>;

/// `readChord`.
pub fn read_chord(state: &WorldState, tg: &TerrainGround, rules: &LayRules, h: &mut Vec<f64>, lon0: f64, lat0: f64, lon1: f64, lat1: f64) -> Chord {
    let length_meters = haversine_meters(lon0, lat0, lon1, lat1, state.meta.planet_radius_meters);
    let nf = max(1.0, (length_meters / SAMPLE_METERS).ceil());
    let n = nf as usize;
    let spacing = length_meters / nf;
    h.clear();
    h.resize(n + 1, 0.0);
    for i in 0..=n {
        let t = i as f64 / nf;
        h[i] = max(0.0, ground_elevation_at(tg, state, lon0 + (lon1 - lon0) * t, lat0 + (lat1 - lat0) * t));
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
    Chord { length_meters, climb_meters, sustained_grade, highest_meters, tunnel_from, tunnel_to, tunnel_meters }
}

/// A candidate's `key` string, kept structured: each variant prints as the TS template did.
/// Equality/hash are those of the printed string (numbers compare as JS prints them: -0 = 0,
/// NaN = NaN); ordering (`key_lt`) prints both keys and compares the strings, as JS `<` does.
#[derive(Clone, Copy, Debug)]
pub enum CandKey {
    /// `s${cell}`: a station.
    Station(u32),
    /// `${tag}${n}:${lon}:${lat}`: a throat end (`t`/`u`, n = cell), a slid gate (`r`, n = layer) or a smoothed gate (`s`, n = layer).
    Point { tag: u8, n: u32, lon: f64, lat: f64 },
    /// `g${lo}_${hi}_${j}`: a gate point.
    Gate { lo: u32, hi: u32, j: u32 },
    /// `m${lo}_${hi}`: the midpoint where two cells share no edge.
    Mid { lo: u32, hi: u32 },
}

fn canon(x: f64) -> u64 {
    if x == 0.0 {
        0
    } else if x.is_nan() {
        f64::NAN.to_bits()
    } else {
        x.to_bits()
    }
}

impl PartialEq for CandKey {
    fn eq(&self, other: &Self) -> bool {
        use CandKey::*;
        match (*self, *other) {
            (Station(a), Station(b)) => a == b,
            (Point { tag: t0, n: n0, lon: x0, lat: y0 }, Point { tag: t1, n: n1, lon: x1, lat: y1 }) => {
                t0 == t1 && n0 == n1 && canon(x0) == canon(x1) && canon(y0) == canon(y1)
            }
            (Gate { lo: a, hi: b, j: c }, Gate { lo: d, hi: e, j: f }) => a == d && b == e && c == f,
            (Mid { lo: a, hi: b }, Mid { lo: c, hi: d }) => a == c && b == d,
            _ => false,
        }
    }
}
impl Eq for CandKey {}

impl Hash for CandKey {
    fn hash<H: Hasher>(&self, state: &mut H) {
        match *self {
            CandKey::Station(c) => {
                0u8.hash(state);
                c.hash(state);
            }
            CandKey::Point { tag, n, lon, lat } => {
                1u8.hash(state);
                tag.hash(state);
                n.hash(state);
                canon(lon).hash(state);
                canon(lat).hash(state);
            }
            CandKey::Gate { lo, hi, j } => {
                2u8.hash(state);
                lo.hash(state);
                hi.hash(state);
                j.hash(state);
            }
            CandKey::Mid { lo, hi } => {
                3u8.hash(state);
                lo.hash(state);
                hi.hash(state);
            }
        }
    }
}

impl CandKey {
    /// The key's first character (`key.charCodeAt(0)`, `key.startsWith(..)`).
    pub fn first_char(&self) -> u8 {
        match *self {
            CandKey::Station(_) => b's',
            CandKey::Point { tag, .. } => tag,
            CandKey::Gate { .. } => b'g',
            CandKey::Mid { .. } => b'm',
        }
    }

    /// Writes the TS key string into `buf` (cleared first).
    pub fn write_to(&self, buf: &mut String) {
        buf.clear();
        match *self {
            CandKey::Station(c) => {
                let _ = write!(buf, "s{c}");
            }
            CandKey::Point { tag, n, lon, lat } => {
                buf.push(tag as char);
                let _ = write!(buf, "{n}:{}:{}", fmg_js::num::number_to_string(lon), fmg_js::num::number_to_string(lat));
            }
            CandKey::Gate { lo, hi, j } => {
                let _ = write!(buf, "g{lo}_{hi}_{j}");
            }
            CandKey::Mid { lo, hi } => {
                let _ = write!(buf, "m{lo}_{hi}");
            }
        }
    }
}

/// A key without a number to print as JS prints a float (`s`, `g`, `m` keys), written into `buf`
/// as its TS string; its length, or None for a point key.
fn int_key_bytes(k: &CandKey, buf: &mut [u8; 40]) -> Option<usize> {
    fn put(buf: &mut [u8; 40], at: &mut usize, mut x: u32) {
        let mut tmp = [0u8; 10];
        let mut n = 0;
        loop {
            tmp[n] = b'0' + (x % 10) as u8;
            n += 1;
            x /= 10;
            if x == 0 {
                break;
            }
        }
        while n > 0 {
            n -= 1;
            buf[*at] = tmp[n];
            *at += 1;
        }
    }
    let mut at = 1;
    match *k {
        CandKey::Station(c) => {
            buf[0] = b's';
            put(buf, &mut at, c);
        }
        CandKey::Gate { lo, hi, j } => {
            buf[0] = b'g';
            put(buf, &mut at, lo);
            buf[at] = b'_';
            at += 1;
            put(buf, &mut at, hi);
            buf[at] = b'_';
            at += 1;
            put(buf, &mut at, j);
        }
        CandKey::Mid { lo, hi } => {
            buf[0] = b'm';
            put(buf, &mut at, lo);
            buf[at] = b'_';
            at += 1;
            put(buf, &mut at, hi);
        }
        CandKey::Point { .. } => return None,
    }
    Some(at)
}

/// JS `a.key < b.key` (keys are ASCII: byte order is UTF-16 code-unit order). `bufs` are scratch.
pub fn key_lt(a: &CandKey, b: &CandKey, bufs: &mut (String, String)) -> bool {
    let (fa, fb) = (a.first_char(), b.first_char());
    if fa != fb {
        return fa < fb;
    }
    // Keys of whole numbers only: the same bytes, written without a formatter.
    let mut ba = [0u8; 40];
    let mut bb = [0u8; 40];
    if let (Some(la), Some(lb)) = (int_key_bytes(a, &mut ba), int_key_bytes(b, &mut bb)) {
        return ba[..la] < bb[..lb];
    }
    a.write_to(&mut bufs.0);
    b.write_to(&mut bufs.1);
    bufs.0.as_bytes() < bufs.1.as_bytes()
}

/// `Cand`: a candidate point of the line: where it may cross a gate (or a fixed point: a station, a throat end).
/// `id` numbers the candidate objects of one layStretch call (the TS keys its per-stretch chord memo by object).
#[derive(Clone, Copy, Debug)]
pub struct Cand {
    pub lon: f64,
    pub lat: f64,
    pub key: CandKey,
    pub id: u32,
}

/// `Layers`: the chain's points: fixed ends, throats, and the candidates on every gate.
#[derive(Clone, Debug)]
pub struct Layers {
    pub cands: Vec<Vec<Cand>>,
    /// Cell the chords from layer i to layer i+1 lie in.
    pub cell_of: Vec<u32>,
    /// Whether the first / last chord is a station throat (straight along the station's axis).
    pub throat_start: bool,
    pub throat_end: bool,
}

/// `unitLocal`.
pub fn unit_local(lon0: f64, lat0: f64, lon1: f64, lat1: f64, cos_lat: f64) -> [f64; 2] {
    let dx = (lon1 - lon0) * cos_lat;
    let dy = lat1 - lat0;
    let len = (dx * dx + dy * dy).sqrt();
    if len > 0.0 {
        [dx / len, dy / len]
    } else {
        [0.0, 0.0]
    }
}

/// `turnAt`: turn at b between a→b and b→c, radians.
pub fn turn_at(a: &Cand, b: &Cand, c: &Cand) -> f64 {
    let cos_lat = det_cos((b.lat * std::f64::consts::PI) / 180.0);
    let u = unit_local(a.lon, a.lat, b.lon, b.lat, cos_lat);
    let v = unit_local(b.lon, b.lat, c.lon, c.lat, cos_lat);
    let d = u[0] * v[0] + u[1] * v[1];
    det_acos(max(-1.0, min(1.0, d)))
}

/// `offsetPoint`: a point `meters` from (lon, lat) along a (lon, lat)-space direction scaled to local metres.
pub fn offset_point(state: &WorldState, lon: f64, lat: f64, dir: [f64; 2], meters: f64) -> [f64; 2] {
    let deg_per_meter = 180.0 / (std::f64::consts::PI * state.meta.planet_radius_meters);
    let cos_lat = det_cos((lat * std::f64::consts::PI) / 180.0);
    [lon + (dir[0] * meters * deg_per_meter) / max(1e-6, cos_lat), lat + dir[1] * meters * deg_per_meter]
}
