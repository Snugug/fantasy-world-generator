//! Candidate keys, layers, and local direction/turn geometry helpers split from `lay_rules.rs`.

use std::fmt::Write as _;
use std::hash::{Hash, Hasher};

use crate::core::WorldState;
use crate::gen::det_math::{det_acos, det_cos};
use fmg_js::{max, min};

/// A candidate's `key` string, kept structured: each variant prints as the TS template did.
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
