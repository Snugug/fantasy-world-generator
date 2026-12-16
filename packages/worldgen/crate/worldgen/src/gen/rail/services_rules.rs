//! The rules train services are read off the track by (reports/Train service planning rules.md;
//! owner rulings 2026-11-19).

/// R7/R15: a service calls at no more than this many stations.
pub const MAX_STATIONS: usize = 20;

/// R15: a service runs over at most this share of its piece of network's span.
pub const MAX_SHARE_OF_SPAN: f64 = 0.4;

/// Owner, 2026-11-19: no one- or two-stop services; at least this many stations.
pub const MIN_STATIONS: usize = 4;

/// A line carries on from one track into another turning at most this far, degrees.
pub const THROUGH_RUNNING_MAX_TURN_DEG: f64 = 60.0;

/// How far out a line's heading is read to rank the ways on at a station, km.
pub const HEADING_SIGHT_KM: f64 = 15.0;

/// How far out the way a track faces is read for whether trains can run on at a junction, km.
pub const FACING_SIGHT_KM: f64 = 3.0;

/// More than this far back from the way a track faces needs a reversal or a triangle.
pub const JUNCTION_RUN_ON_MAX_TURN_DEG: f64 = 90.0;

/// A chord's pairing counts this many degrees worse than the direct track's (it is the secondary way).
pub const CHORD_RANK_DEG: f64 = 15.0;

/// A branch joining a line turns at most this far at the junction (a right angle).
pub const BRANCH_JOIN_MAX_TURN_DEG: f64 = 90.0;
