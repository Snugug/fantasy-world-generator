//! What the stretches out of a station ask of it (port of
//! packages/generator/src/city/station-layout/lay-platform-tracks.ts): refuge loops for each
//! direction (rule 11) and single or double track at each throat end (rule 13).

use super::station_calls::{end_of, StationLayoutInput};
use super::station_layout::{StationEnd, AB};
use crate::core::DirCounts;

/// Rule 11's refuge loops, from the stretches out of the station: each for the direction leaving by
/// the end that stretch comes in at.
pub(super) fn refuge_loops_asked(input: &StationLayoutInput<'_>, terminus: bool, axis_rad: f64) -> DirCounts {
    let mut refuge_asked = DirCounts { a_to_b: 0.0, b_to_a: 0.0 };
    if let Some(sc) = input.stretch_capacity {
        let mut seen: Vec<(u32, bool)> = Vec::new();
        for ap in input.approaches {
            let c = match sc(ap.route_id) {
                Some(c) => c,
                None => continue,
            };
            if !(c.refuge_loops_at_ends > 0.0) {
                continue;
            }
            // true: aToB.
            let dir_a_to_b = if terminus { false } else { end_of(ap.bearing_rad, axis_rad) == StationEnd::B };
            let key = (ap.route_id, dir_a_to_b);
            if seen.contains(&key) {
                continue;
            }
            seen.push(key);
            if dir_a_to_b {
                refuge_asked.a_to_b = f64::max(refuge_asked.a_to_b, c.refuge_loops_at_ends);
            } else {
                refuge_asked.b_to_a = f64::max(refuge_asked.b_to_a, c.refuge_loops_at_ends);
            }
        }
    }
    refuge_asked
}

/// Each throat end takes the track of the stretch(es) it meets (rule 13): double unless every
/// stretch meeting it is single track.
pub(super) fn double_track_ends(input: &StationLayoutInput<'_>, terminus: bool, axis_rad: f64) -> AB<bool> {
    let mut double_at = AB { a: true, b: true };
    if let Some(sc) = input.stretch_capacity {
        let mut seen = AB { a: false, b: false };
        let mut any_double = AB { a: false, b: false };
        for ap in input.approaches {
            let c = match sc(ap.route_id) {
                Some(c) => c,
                None => continue,
            };
            let end = if terminus { StationEnd::A } else { end_of(ap.bearing_rad, axis_rad) };
            match end {
                StationEnd::A => {
                    seen.a = true;
                    if !c.single_track {
                        any_double.a = true;
                    }
                }
                StationEnd::B => {
                    seen.b = true;
                    if !c.single_track {
                        any_double.b = true;
                    }
                }
            }
        }
        if seen.a {
            double_at.a = any_double.a;
        }
        if seen.b {
            double_at.b = any_double.b;
        }
        if terminus {
            double_at.b = double_at.a;
        }
    }
    double_at
}
