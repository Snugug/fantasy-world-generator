//! The points a stretch is laid through (candidates), their keys, and the local direction and turn
//! geometry between them.

use std::fmt::Write as _;

use crate::core::WorldState;
use crate::math::{clamp_acos, dot};

/// What names a candidate point, so the chords between points can be kept and shared. Keys order as
/// their printed form (`write_to`) does.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum CandKey {
    /// A station, by cell (`s<cell>`).
    Station(u32),
    /// A throat end (`t`/`u`, n = cell), a slid gate (`r`, n = layer) or a smoothed gate (`s`, n =
    /// layer), at a point (`<tag><n>:<lon>:<lat>`). The coordinates are kept as canonical bits
    /// (one zero, one NaN), so equal printed keys are equal keys.
    Point { tag: u8, n: u32, lon: u64, lat: u64 },
    /// Point `j` of the gate between cells `lo` and `hi` (`g<lo>_<hi>_<j>`).
    Gate { lo: u32, hi: u32, j: u32 },
    /// The midpoint where two cells share no edge (`m<lo>_<hi>`).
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

impl CandKey {
    /// The key of a point candidate.
    pub fn point(tag: u8, n: u32, lon: f64, lat: f64) -> Self {
        CandKey::Point { tag, n, lon: canon(lon), lat: canon(lat) }
    }

    /// The printed key's first character.
    pub fn first_char(&self) -> u8 {
        match *self {
            CandKey::Station(_) => b's',
            CandKey::Point { tag, .. } => tag,
            CandKey::Gate { .. } => b'g',
            CandKey::Mid { .. } => b'm',
        }
    }

    /// Prints the key into `buf` (cleared first).
    pub fn write_to(&self, buf: &mut String) {
        buf.clear();
        let _ = match *self {
            CandKey::Station(c) => write!(buf, "s{c}"),
            CandKey::Point { tag, n, lon, lat } => {
                let (lon, lat) = (f64::from_bits(lon), f64::from_bits(lat));
                write!(buf, "{}{n}:{}:{}", tag as char, crate::num_str(lon), crate::num_str(lat))
            }
            CandKey::Gate { lo, hi, j } => write!(buf, "g{lo}_{hi}_{j}"),
            CandKey::Mid { lo, hi } => write!(buf, "m{lo}_{hi}"),
        };
    }
}

/// Whether key `a` orders before key `b` (by their printed forms, byte by byte). `bufs` are scratch.
pub fn key_lt(a: &CandKey, b: &CandKey, bufs: &mut (String, String)) -> bool {
    let (fa, fb) = (a.first_char(), b.first_char());
    if fa != fb {
        return fa < fb;
    }
    a.write_to(&mut bufs.0);
    b.write_to(&mut bufs.1);
    bufs.0 < bufs.1
}

/// A candidate point of the line: where it may cross a gate (or a fixed point: a station, a throat end).
#[derive(Clone, Copy, Debug)]
pub struct Cand {
    pub lon: f64,
    pub lat: f64,
    pub key: CandKey,
    pub id: u32,
}

impl Cand {
    /// The point as (lon, lat).
    #[inline]
    pub fn ll(&self) -> [f64; 2] {
        [self.lon, self.lat]
    }
}

/// The chain's points: fixed ends, throats, and the candidates on every gate.
#[derive(Clone, Debug)]
pub struct Layers {
    pub cands: Vec<Vec<Cand>>,
    /// Cell the chords from layer i to layer i+1 lie in.
    pub cell_of: Vec<u32>,
    /// Whether the first / last chord is a station throat (straight along the station's axis).
    pub throat_start: bool,
    pub throat_end: bool,
}

/// The unit direction from (lon0, lat0) to (lon1, lat1) in local (lon·cos lat, lat) space, or
/// [0, 0] for no length.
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

/// The turn at b between a→b and b→c, radians.
pub fn turn_at(a: &Cand, b: &Cand, c: &Cand) -> f64 {
    let cos_lat = f64::cos((b.lat * std::f64::consts::PI) / 180.0);
    let u = unit_local(a.lon, a.lat, b.lon, b.lat, cos_lat);
    let v = unit_local(b.lon, b.lat, c.lon, c.lat, cos_lat);
    clamp_acos(dot(u, v))
}

/// A point `meters` from (lon, lat) along a (lon, lat)-space direction scaled to local metres.
pub fn offset_point(state: &WorldState, lon: f64, lat: f64, dir: [f64; 2], meters: f64) -> [f64; 2] {
    let deg_per_meter = 180.0 / (std::f64::consts::PI * state.meta.planet_radius_meters);
    let cos_lat = f64::cos((lat * std::f64::consts::PI) / 180.0);
    [lon + (dir[0] * meters * deg_per_meter) / f64::max(1e-6, cos_lat), lat + dir[1] * meters * deg_per_meter]
}
