//! Platform face geometry for through stations, bays, goods run-round loops, and termini.
//!
//! Lanes and platform boxes are constructed in station coordinates (`s` along the axis, `y` across it).

use super::station_calls::{Lane, LaneRelease, PlatformBox};
use super::layout_types::{StationEnd, StationPlatformKind, StationTrackRole, AB};
use crate::core::StationPlan;

/// The spacings the faces are laid with, and which side of the axis the town is on.
pub(super) struct FaceGeometry {
    pub d: f64,
    pub half_l: f64,
    pub len_l: f64,
    pub side_edge: f64,
    pub island_sp: f64,
    pub town_side: f64,
    pub far_side: f64,
}

/// One group of platform tracks: whether they pair about island platforms, the span they run over,
/// which ends connect to the running lines, their role, and whether a lone track's side platform is
/// on its outer side.
#[derive(Clone, Copy)]
pub(super) struct PlatformGroup {
    pub(super) island: bool,
    pub(super) s0: f64,
    pub(super) s1: f64,
    pub(super) conn_a: bool,
    pub(super) conn_b: bool,
    pub(super) role: StationTrackRole,
    pub(super) side_platform_outside: bool,
}

/// `layPlatformTracks`: lays one direction's (or a terminus's) platform tracks outwards from `cursor` on side σ.
pub(super) fn lay_platform_tracks_fn(
    lanes: &mut Vec<Lane>,
    boxes: &mut Vec<PlatformBox>,
    geo: (f64, f64, f64, f64, f64),
    count: f64,
    sigma: f64,
    mut cursor: f64,
    group: PlatformGroup,
) -> f64 {
    let PlatformGroup { island, s0, s1, conn_a, conn_b, role, side_platform_outside } = group;
    let (island_sp, island_edge, side_edge, side_w, d) = geo;
    let mut k = 0.0;
    while k < count {
        if count - k >= 2.0 && island {
            lanes.push(Lane { y: sigma * cursor, role, s0, s1, conn_a, conn_b, release: None });
            let i1 = lanes.len() - 1;
            lanes.push(Lane { y: sigma * (cursor + island_sp), role, s0, s1, conn_a, conn_b, release: None });
            let i2 = lanes.len() - 1;
            let ya = sigma * (cursor + island_edge);
            let yb = sigma * (cursor + island_sp - island_edge);
            boxes.push(PlatformBox { s0, s1, y0: f64::min(ya, yb), y1: f64::max(ya, yb), lanes: vec![i1, i2], kind: StationPlatformKind::Island });
            cursor += island_sp;
            k += 2.0;
            if k < count {
                cursor += d;
            }
        } else {
            lanes.push(Lane { y: sigma * cursor, role, s0, s1, conn_a, conn_b, release: None });
            let i = lanes.len() - 1;
            if side_platform_outside {
                let ya = sigma * (cursor + side_edge);
                let yb = sigma * (cursor + side_edge + side_w);
                boxes.push(PlatformBox { s0, s1, y0: f64::min(ya, yb), y1: f64::max(ya, yb), lanes: vec![i], kind: StationPlatformKind::Side });
            }
            k += 1.0;
            if k < count {
                cursor += if side_platform_outside { side_edge * 2.0 + side_w } else { d };
            }
        }
    }
    cursor
}

/// A through station's tracks for each direction (σ = +1 a→b, −1 b→a): its through tracks, then its
/// platform tracks, or only the running line where every train turns back in bays.
pub(super) fn lay_through_faces(lanes: &mut Vec<Lane>, boxes: &mut Vec<PlatformBox>, plan: &StationPlan, geo: (f64, f64, f64, f64, f64), g: &FaceGeometry) {
    let (d, half_l) = (g.d, g.half_l);
    for sigma in [1.0, -1.0] {
        let p = if sigma > 0.0 { plan.platform_tracks.a_to_b } else { plan.platform_tracks.b_to_a };
        let mut cursor = d / 2.0;
        if p == 0.0 {
            // Every train here turns back (in bays): the running line passes the station without a platform.
            lanes.push(Lane {
                y: sigma * cursor,
                role: StationTrackRole::Running,
                s0: -half_l,
                s1: half_l,
                conn_a: true,
                conn_b: true,
                release: None,
            });
            continue;
        }
        if plan.through_tracks > 0.0 {
            let mut t = 0.0;
            while t < plan.through_tracks {
                lanes.push(Lane {
                    y: sigma * cursor,
                    role: StationTrackRole::Through,
                    s0: -half_l,
                    s1: half_l,
                    conn_a: true,
                    conn_b: true,
                    release: None,
                });
                cursor += d;
                t += 1.0;
            }
        }
        lay_platform_tracks_fn(lanes, boxes, geo, p, sigma, cursor, PlatformGroup {
            island: plan.island, s0: -half_l, s1: half_l, conn_a: true, conn_b: true,
            role: StationTrackRole::Platform, side_platform_outside: true,
        });
    }
}

/// The s range of the bays at `end`.
fn bay_range(g: &FaceGeometry, end: StationEnd) -> [f64; 2] {
    let (half_l, len_l) = (g.half_l, g.len_l);
    if end == StationEnd::A {
        [-half_l - 0.6 * len_l, -half_l + 0.4 * len_l]
    } else {
        [half_l - 0.4 * len_l, half_l + 0.6 * len_l]
    }
}

/// Bays on the town side at the end(s) trains turn back at (`bay_ends`, a before b), with one
/// run-round loop at the first; the outer town-side side platform is cut around them. Returns the
/// extent of the platform zone at each end.
pub(super) fn lay_bays(lanes: &mut Vec<Lane>, boxes: &mut Vec<PlatformBox>, plan: &StationPlan, g: &FaceGeometry, bay_ends: &[StationEnd]) -> AB<f64> {
    let mut outer_town = 0.0;
    let mut outer_lane: i64 = -1;
    for (i, ln) in lanes.iter().enumerate() {
        if ln.y * g.town_side > outer_town {
            outer_town = ln.y * g.town_side;
            outer_lane = i as i64;
        }
    }
    // Split the outer town-side side platform around the bay stretches so pieces do not overlap.
    let side_box_idx =
        boxes.iter().position(|b| b.kind == StationPlatformKind::Side && b.lanes.iter().any(|&x| x as i64 == outer_lane));
    let mut plat_end = AB { a: g.half_l, b: g.half_l };
    for &end in bay_ends {
        let [b0, b1] = bay_range(g, end);
        if end == StationEnd::A {
            plat_end.a = f64::max(plat_end.a, -b0);
        } else {
            plat_end.b = f64::max(plat_end.b, b1);
        }
        lay_bays_at(lanes, boxes, plan, g, end, (outer_town, outer_lane));
    }
    if let Some(idx) = side_box_idx {
        trim_side_platform(boxes, plan, g, idx);
    }
    plat_end
}

/// The bays at `end`, each an island face beside the one before (the first beside the outer
/// town-side lane `outer`, as `(y, lane)`), and the run-round loop beside the outermost.
fn lay_bays_at(lanes: &mut Vec<Lane>, boxes: &mut Vec<PlatformBox>, plan: &StationPlan, g: &FaceGeometry, end: StationEnd, outer: (f64, i64)) {
    let (town_side, side_edge) = (g.town_side, g.side_edge);
    let n = if end == StationEnd::A { plan.bays.a } else { plan.bays.b };
    let [b0, b1] = bay_range(g, end);
    // `prevLane` may be −1 (no lane on the town side): the box then lists lane −1, which maps to no track.
    let (mut prev_y, mut prev_lane) = outer;
    let mut k = 0.0;
    while k < n {
        let y = outer.0 + g.island_sp * (k + 1.0);
        lanes.push(Lane {
            y: town_side * y,
            role: StationTrackRole::Bay,
            s0: b0,
            s1: b1,
            conn_a: end == StationEnd::A,
            conn_b: end == StationEnd::B,
            release: None,
        });
        let li = (lanes.len() - 1) as i64;
        let ya = town_side * (prev_y + side_edge);
        let yb = town_side * (y - side_edge);
        boxes.push(PlatformBox {
            s0: b0,
            s1: b1,
            y0: f64::min(ya, yb),
            y1: f64::max(ya, yb),
            lanes: vec![prev_lane as usize, li as usize],
            kind: StationPlatformKind::Island,
        });
        prev_lane = li;
        prev_y = y;
        k += 1.0;
    }
    // One run-round loop, at the first bay end listed (a before b).
    let first_bay_end = end == StationEnd::A || plan.bays.a == 0.0;
    if plan.run_round_for.turnback && first_bay_end {
        // Run-round loop beside the outermost bay, released into it near the buffers.
        let y_loop = prev_y + g.d;
        lanes.push(Lane {
            y: town_side * y_loop,
            role: StationTrackRole::RunRound,
            s0: b0,
            s1: b1,
            conn_a: end == StationEnd::A,
            conn_b: end == StationEnd::B,
            release: Some(LaneRelease { to_y: town_side * prev_y, end: if end == StationEnd::A { StationEnd::B } else { StationEnd::A } }),
        });
    }
}

/// Cuts side platform `idx` back from the bays' stretches, or drops it where too little is left.
fn trim_side_platform(boxes: &mut Vec<PlatformBox>, plan: &StationPlan, g: &FaceGeometry, idx: usize) {
    let sb = &mut boxes[idx];
    let mut s0 = sb.s0;
    let mut s1 = sb.s1;
    if plan.bays.a > 0.0 {
        s0 = f64::max(s0, bay_range(g, StationEnd::A)[1]);
    }
    if plan.bays.b > 0.0 {
        s1 = f64::min(s1, bay_range(g, StationEnd::B)[0]);
    }
    if s1 - s0 > 2.0 {
        sb.s0 = s0;
        sb.s1 = s1;
    } else {
        boxes.remove(idx);
    }
}

/// Only goods trains turn here: a loop behind the far platform, joined at both throats.
pub(super) fn lay_goods_run_round(lanes: &mut Vec<Lane>, boxes: &[PlatformBox], g: &FaceGeometry) {
    let far_side = g.far_side;
    let mut outer_far = 0.0;
    for b in boxes {
        outer_far = [outer_far, b.y0 * far_side, b.y1 * far_side].iter().copied().fold(f64::NEG_INFINITY, f64::max);
    }
    for ln in lanes.iter() {
        outer_far = f64::max(outer_far, ln.y * far_side);
    }
    lanes.push(Lane {
        y: far_side * (outer_far + g.side_edge),
        role: StationTrackRole::RunRound,
        s0: -g.half_l,
        s1: g.half_l,
        conn_a: true,
        conn_b: true,
        release: None,
    });
}

/// Terminus: every face a dead end at the b side, the throat at a, with a run-round beside the
/// far-most face and a concourse across the buffer end. Returns the buffer stops' s.
pub(super) fn lay_terminus_faces(
    lanes: &mut Vec<Lane>,
    boxes: &mut Vec<PlatformBox>,
    plan: &StationPlan,
    geo: (f64, f64, f64, f64, f64),
    g: &FaceGeometry,
    double_at_a: bool,
) -> f64 {
    let (d, half_l) = (g.d, g.half_l);
    let faces = f64::max(1.0, plan.bays.a + plan.bays.b + f64::max(plan.platform_tracks.a_to_b, plan.platform_tracks.b_to_a));
    let island = plan.island || faces >= 2.0;
    // Lay faces from the far side towards the town (σ = +1 here, mirrored after).
    lay_platform_tracks_fn(lanes, boxes, geo, faces, 1.0, 0.0, PlatformGroup {
        island, s0: -half_l, s1: half_l, conn_a: true, conn_b: false, role: StationTrackRole::Bay,
        side_platform_outside: true,
    });
    // Run-round beside the far-most face (its far side is free of platform).
    if plan.run_round_for.turnback {
        lanes.push(Lane {
            y: -d,
            role: StationTrackRole::RunRound,
            s0: -half_l,
            s1: half_l,
            conn_a: true,
            conn_b: false,
            release: Some(LaneRelease { to_y: 0.0, end: StationEnd::B }),
        });
    }
    // Shift so a middle face sits on a running line, then mirror to the town side.
    let mut face_lanes: Vec<f64> = lanes.iter().filter(|ln| ln.role == StationTrackRole::Bay).map(|ln| ln.y).collect();
    face_lanes.sort_by(f64::total_cmp);
    let mid_idx = ((face_lanes.len() as f64 - 1.0) / 2.0).floor();
    let mid = if mid_idx >= 0.0 { face_lanes.get(mid_idx as usize).copied().unwrap_or(0.0) } else { 0.0 };
    let shift = (if double_at_a { d / 2.0 } else { 0.0 }) - mid;
    shift_to_town_side(lanes, boxes, shift, g.town_side);
    for ln in lanes.iter_mut() {
        ln.s1 = half_l + 3.0;
    }
    push_concourse(lanes, boxes, half_l);
    half_l + 3.0
}

/// Moves every lane and box `shift` across the axis, then onto the town side.
fn shift_to_town_side(lanes: &mut [Lane], boxes: &mut [PlatformBox], shift: f64, town_side: f64) {
    for ln in lanes.iter_mut() {
        ln.y = town_side * (ln.y + shift);
        if let Some(r) = ln.release.as_mut() {
            r.to_y = town_side * (r.to_y + shift);
        }
    }
    for b in boxes.iter_mut() {
        let y0 = town_side * (b.y0 + shift);
        let y1 = town_side * (b.y1 + shift);
        b.y0 = f64::min(y0, y1);
        b.y1 = f64::max(y0, y1);
    }
}

/// Concourse across the buffer end, as wide as the lanes and boxes.
fn push_concourse(lanes: &[Lane], boxes: &mut Vec<PlatformBox>, half_l: f64) {
    let mut y_min = f64::INFINITY;
    let mut y_max = f64::NEG_INFINITY;
    for ln in lanes {
        y_min = f64::min(y_min, ln.y - 1.5);
        y_max = f64::max(y_max, ln.y + 1.5);
    }
    for b in boxes.iter() {
        y_min = f64::min(y_min, b.y0);
        y_max = f64::max(y_max, b.y1);
    }
    boxes.push(PlatformBox {
        s0: half_l + 4.0,
        s1: half_l + 14.0,
        y0: y_min,
        y1: y_max,
        lanes: Vec::new(),
        kind: StationPlatformKind::Concourse,
    });
}
