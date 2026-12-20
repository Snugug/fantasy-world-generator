//! Lane selection heuristics and service path assembly along assigned tracks.

use super::service_assignment_state::ServiceAssignmentState;
use super::station_layout::{
    StationDir, StationEnd, StationServicePath, StationServicePathEndBands, StationServicePathRole, StationTrackRole, StationTrackService,
};
use crate::gen::city::geom_helpers::Pt;

/// Lateral sign (`+1` for `AToB`, `-1` for `BToA`) for left-hand running along the station axis.
#[inline]
pub(super) fn left(dir: StationDir) -> f64 {
    if dir == StationDir::AToB {
        1.0
    } else {
        -1.0
    }
}

/// Opposite travel direction along the station axis.
#[inline]
pub(super) fn other(dir: StationDir) -> StationDir {
    if dir == StationDir::AToB {
        StationDir::BToA
    } else {
        StationDir::AToB
    }
}

/// Selects the `a` or `b` field of an `AB<T>` pair by station end.
#[inline]
pub(super) fn ab<T: Copy>(v: &super::station_layout::AB<T>, e: StationEnd) -> T {
    if e == StationEnd::A {
        v.a
    } else {
        v.b
    }
}

/// Concatenates polyline parts in order, dropping consecutive near-duplicate points.
fn join(parts: &[&[[f64; 2]]]) -> Vec<[f64; 2]> {
    let mut out: Vec<[f64; 2]> = Vec::new();
    for part in parts {
        for &p in part.iter() {
            let keep = match out.last() {
                None => true,
                Some(q) => (p[0] - q[0]).abs() + (p[1] - q[1]).abs() > 1e-6,
            };
            if keep {
                out.push(p);
            }
        }
    }
    out
}

impl<'t> ServiceAssignmentState<'t> {
    /// Through-connected lanes on the side for travel direction `dir` matching any role in `roles`.
    pub(super) fn of_dir(&self, dir: StationDir, roles: &[StationTrackRole]) -> Vec<usize> {
        let lf = left(dir);
        self.inp
            .lanes
            .iter()
            .enumerate()
            .filter(|(_, ln)| roles.contains(&ln.role) && ln.y * lf > 0.0 && ln.conn_a && ln.conn_b)
            .map(|(i, _)| i)
            .collect()
    }

    /// Bay lanes connected to station end `e`.
    pub(super) fn bays(&self, e: StationEnd) -> Vec<usize> {
        self.inp
            .lanes
            .iter()
            .enumerate()
            .filter(|(_, ln)| ln.role == StationTrackRole::Bay && (if e == StationEnd::A { ln.conn_a } else { ln.conn_b }))
            .map(|(i, _)| i)
            .collect()
    }

    /// Picks the least-loaded candidate lane, breaking ties toward the station building side.
    pub(super) fn pick(&self, cands: &[usize]) -> i64 {
        let mut best: i64 = -1;
        for &i in cands {
            if best < 0 {
                best = i as i64;
                continue;
            }
            let b = best as usize;
            let li = self.load[i];
            let lb = self.load[b];
            if li < lb - 1e-9
                || ((li - lb).abs() <= 1e-9
                    && self.inp.lanes[i].y * self.inp.building_side > self.inp.lanes[b].y * self.inp.building_side + 1e-9)
            {
                best = i as i64;
            }
        }
        best
    }

    /// Picks the candidate lane nearest the goods working side.
    pub(super) fn nearest_goods(&self, cands: &[usize]) -> i64 {
        let mut best: i64 = -1;
        for &i in cands {
            if best < 0 || self.inp.lanes[i].y * self.g_side > self.inp.lanes[best as usize].y * self.g_side + 1e-9 {
                best = i as i64;
            }
        }
        best
    }

    /// Running-line `y` coordinate for trains moving in `dir` at throat end `e`.
    pub(super) fn run_y_for(&self, dir: StationDir, e: StationEnd) -> f64 {
        if ab(&self.inp.double_at, e) {
            (left(dir) * self.d) / 2.0
        } else {
            0.0
        }
    }

    /// Appends a service path with a fresh unique identity.
    pub(super) fn push_path(&mut self, p: StationServicePath) {
        self.paths.push(p);
        self.path_uids.push(self.next_uid);
        self.next_uid += 1;
    }

    /// Notes the service on the lane's track in this direction once; repeats keep their existing entry.
    fn note_service_on_track(&mut self, li: usize, track: usize, service_id: u32, dir: StationDir) {
        let own = (li, dir, service_id);
        if !self.on_track.contains(&own) {
            self.on_track.insert(own);
            self.inp.tracks[track].services.get_or_insert_with(Vec::new).push(StationTrackService { service_id, dir });
        }
    }

    /// Assembles a path over lane `li` in station coordinates, together with its entry/exit throat ends.
    fn path_local(
        &mut self,
        dir: StationDir,
        role: StationServicePathRole,
        li: usize,
        e: Option<StationEnd>,
        cut: bool,
    ) -> (Vec<[f64; 2]>, Option<StationEnd>, Option<StationEnd>) {
        let local: Vec<[f64; 2]>;
        let from: Option<StationEnd>;
        let to: Option<StationEnd>;
        if role == StationServicePathRole::Through {
            let f = if dir == StationDir::AToB { StationEnd::A } else { StationEnd::B };
            let t = if dir == StationDir::AToB { StationEnd::B } else { StationEnd::A };
            from = Some(f);
            to = Some(t);
            let inner = self.lane_from(f, li, false);
            let a_in = self.approach(f, dir, li);
            let mut a_out = self.approach(t, dir, li);
            a_out.reverse();
            local = join(&[&a_in, &inner, &a_out]);
        } else {
            // In by end e (arriving direction) or out by it (the path laid inwards, then turned round).
            let ee = e.unwrap();
            let a_in = self.approach(ee, dir, li);
            let lf = self.lane_from(ee, li, cut);
            let inwards = join(&[&a_in, &lf]);
            local = if role == StationServicePathRole::In {
                inwards
            } else {
                let mut r = inwards;
                r.reverse();
                r
            };
            from = if role == StationServicePathRole::In { e } else { None };
            to = if role == StationServicePathRole::Out { e } else { None };
        }
        (local, from, to)
    }

    /// Inserts interpolated points wherever the path crosses a throat blend boundary.
    fn dense_at_blend_breaks(&self, local: &[[f64; 2]]) -> Vec<[f64; 2]> {
        let breaks = [-self.inp.zone_m.a, -self.inp.platform_ends_m.a, self.inp.platform_ends_m.b, self.inp.zone_m.b];
        let mut dense: Vec<[f64; 2]> = Vec::with_capacity(local.len() + 4);
        for i in 0..local.len() {
            let q = local[i];
            if i > 0 {
                let o = local[i - 1];
                let mut cuts: Vec<f64> = breaks.iter().copied().filter(|&b| (b - o[0]) * (b - q[0]) < 0.0).collect();
                let up = q[0] > o[0];
                cuts.sort_by(|x, y2| if up { x.total_cmp(y2) } else { y2.total_cmp(x) });
                for b in cuts {
                    let t = (b - o[0]) / (q[0] - o[0]);
                    dense.push([b, o[1] + (q[1] - o[1]) * t]);
                }
            }
            dense.push(q);
        }
        dense
    }

    /// Records `service_id` on lane `li` and builds its world-space drawing path with throat blend weights.
    pub(super) fn assign_path(
        &mut self,
        service_id: u32,
        dir: StationDir,
        role: StationServicePathRole,
        li: usize,
        e: Option<StationEnd>,
        cut: bool,
    ) {
        let track = self.inp.lanes[li].track;
        if track < 0 {
            return;
        }
        let track = track as usize;
        self.note_service_on_track(li, track, service_id, dir);
        let (local, from, to) = self.path_local(dir, role, li, e, cut);
        // Points where the blend into each end begins and ends.
        let dense = self.dense_at_blend_breaks(&local);
        let mut pts: Vec<Pt> = Vec::with_capacity(dense.len());
        let mut end_weights: Vec<f64> = Vec::with_capacity(dense.len());
        for &[s, y] in &dense {
            let side_end = if s < 0.0 { StationEnd::A } else { StationEnd::B };
            let w = self.blend(side_end, s, li);
            let q = if from == Some(side_end) {
                -w
            } else if to == Some(side_end) {
                w
            } else {
                0.0
            };
            // At a single-track end the open line's stripes sit beside a double line's ground.
            let shift = if !ab(&self.inp.double_at, side_end) && q != 0.0 { (left(dir) * self.d * q.abs()) / 2.0 } else { 0.0 };
            pts.push((self.inp.to_world)(s, y + shift));
            end_weights.push(q);
        }
        if pts.len() >= 2 {
            self.push_path(StationServicePath {
                service_id,
                dir,
                role,
                track,
                from,
                to,
                pts,
                end_weights,
                bands: Vec::new(),
                track_band: [0.0, 1.0],
                engine_leads: None,
                end_bands: StationServicePathEndBands { from: None, to: None },
            });
        }
    }
}
