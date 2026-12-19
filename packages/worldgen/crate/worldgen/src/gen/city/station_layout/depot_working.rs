//! The depot's working in `addId` (port of packages/generator/src/city/station-layout/add-id.ts): from the
//! branch's station end to the loading road, set back into the longest siding, and away engine first.

use super::add_id::track_len;
use super::assign_station_services_args::AssignStationServices;
use super::cut_path::{TrainState, TurnAllowed};
use super::route_train::{route_train, TrainStart};
use super::station_layout::StationTrackRole;
use crate::gen::city::geom_helpers::Pt;

/// The distance from a point to a polyline.
fn dist_to_polyline(q: Pt, pts: &[Pt]) -> f64 {
    let mut m = f64::INFINITY;
    let mut i = 0;
    while i + 1 < pts.len() {
        let [ax, ay] = pts[i];
        let [bx, by] = pts[i + 1];
        let dx = bx - ax;
        let dy = by - ay;
        let l2 = dx * dx + dy * dy;
        let t = if l2 > 0.0 { f64::max(0.0, f64::min(1.0, ((q[0] - ax) * dx + (q[1] - ay) * dy) / l2)) } else { 0.0 };
        m = f64::min(m, crate::math::len2(ax + dx * t - q[0], ay + dy * t - q[1]));
        i += 1;
    }
    m
}

impl<'t> AssignStationServices<'t> {
    /// Along the branch and into a loading road, wagons first; the road reached (−1: none).
    fn run_to_bank(&mut self, to_local: &dyn Fn(Pt) -> f64, train_m: f64, service_id: u32, branch_track: usize, bank_sidings: &[usize]) -> i64 {
        let branch_pts: Vec<Pt> = self.inp.tracks[branch_track].pts.clone();
        let branch_len = branch_pts.len();
        self.push_piece(to_local, service_id, branch_track, branch_pts.clone(), true);
        let to_bank = self.route(
            to_local,
            train_m,
            &[TrainStart {
                track: branch_track,
                pts: vec![branch_pts[branch_len - 2], branch_pts[branch_len - 1]],
                engine_ahead: None,
                at_start: false,
            }],
            &|st: &TrainState| bank_sidings.contains(&st.track) && st.at_far_end && !st.engine_ahead,
        );
        let bank_road: i64 = match to_bank.as_ref() {
            Some(r) if !r.is_empty() => r[r.len() - 1].track as i64,
            _ => -1,
        };
        self.push_route(to_local, service_id, to_bank);
        bank_road
    }

    /// The siding the train is made up in and leaves from: the one on the depot's loop, else the longest (−1: none); and the loop's toe.
    fn departure_siding(&self, depot_sidings: &[usize]) -> (Option<Pt>, i64) {
        let loop_track = self.inp.freight_tracks.iter().copied().find(|&ti| self.inp.tracks.get(ti).is_some_and(|t| t.role == StationTrackRole::RunRound));
        let loop_toe: Option<Pt> = loop_track.and_then(|lt| self.inp.tracks[lt].pts.first().copied());
        let on_loop = match loop_toe {
            Some(lt) => depot_sidings.iter().copied().find(|&ti| dist_to_polyline(lt, &self.inp.tracks[ti].pts) <= 0.5),
            None => None,
        };
        let longest: i64 = match on_loop {
            Some(x) => x as i64,
            None => {
                let mut a: i64 = -1;
                for &b in depot_sidings {
                    if a < 0
                        || (self.inp.tracks[b].pts.len() > 1
                            && track_len(&self.inp.tracks[b].pts) > track_len(&self.inp.tracks[a as usize].pts))
                    {
                        a = b as i64;
                    }
                }
                a
            }
        };
        (loop_toe, longest)
    }

    /// Out of the loading road engine first and set back into the longest siding; where the train then stands.
    fn set_back_into(&mut self, to_local: &dyn Fn(Pt) -> f64, train_m: f64, service_id: u32, bank_road: usize, longest: usize, loop_toe: Option<Pt>) -> Option<Pt> {
        let mut stood: Option<Pt> = None;
        let lp = &self.inp.tracks[longest].pts;
        let past: Vec<Pt> = match loop_toe {
            Some(lt) => vec![lt, lp[lp.len() - 1]],
            None => vec![lp[lp.len() - 2], lp[lp.len() - 1]],
        };
        let start = self.from_buffers(bank_road);
        let to_longest = self.route(
            to_local,
            train_m,
            &[start],
            &|st: &TrainState| st.track == longest && st.heading > 0.0 && !st.engine_ahead && (st.on_path)(&past),
        );
        if let Some(last) = to_longest.as_ref().and_then(|r| r.last()) {
            if last.track == longest {
                stood = Some(last.pts[last.pts.len() - 1]);
            }
        }
        self.push_route(to_local, service_id, to_longest);
        stood
    }

    /// Away along the branch engine first, from the longest siding's buffer end (or where the train was set back to).
    fn leave_depot(&mut self, to_local: &dyn Fn(Pt) -> f64, service_id: u32, branch_track: usize, longest: usize, stood: Option<Pt>) {
        // From its buffer end (the last 12 m of it, past the loop's points), heading for the buffers.
        let sp = &self.inp.tracks[longest].pts;
        let e1 = sp[sp.len() - 1];
        let e0 = sp[sp.len() - 2];
        let slh = crate::math::len2(e1[0] - e0[0], e1[1] - e0[1]);
        let sl = if crate::truthy(slh) { slh } else { 1.0 };
        let back: Pt = [e1[0] + ((e0[0] - e1[0]) * f64::min(12.0, sl)) / sl, e1[1] + ((e0[1] - e1[1]) * f64::min(12.0, sl)) / sl];
        // From where it was set back to, where it was (its line runs on from there).
        let from = match stood {
            Some(s) => TrainStart { track: longest, pts: vec![s, e1], engine_ahead: None, at_start: true },
            None => TrainStart { track: longest, pts: vec![back, e1], engine_ahead: None, at_start: false },
        };
        let never = |_: usize, _: bool, _: Pt, _: bool| TurnAllowed { shunt: false, run_round: false };
        let away = route_train(
            self.inp.tracks,
            &[from],
            &|st: &TrainState| st.track == branch_track && st.heading < 0.0 && st.engine_ahead,
            &never,
        );
        self.push_route(to_local, service_id, away);
    }

    /// `workDepot(serviceId)`: the depot's working, from the branch's station end.
    pub(super) fn work_depot(
        &mut self,
        to_local: &dyn Fn(Pt) -> f64,
        train_m: f64,
        service_id: u32,
        branch_track: usize,
        bank_sidings: &[usize],
        depot_sidings: &[usize],
    ) {
        let bank_road = self.run_to_bank(to_local, train_m, service_id, branch_track, bank_sidings);
        // Leaving engine first: the train is made up in the longest siding and leaves by its far end over the depot's loop.
        let (loop_toe, longest) = self.departure_siding(depot_sidings);
        if longest < 0 {
            return;
        }
        let longest = longest as usize;
        // Out of the loading road engine first and set back into the longest siding.
        let mut stood: Option<Pt> = None;
        if bank_road >= 0 && bank_road as usize != longest {
            stood = self.set_back_into(to_local, train_m, service_id, bank_road as usize, longest, loop_toe);
        }
        self.leave_depot(to_local, service_id, branch_track, longest, stood);
    }
}
