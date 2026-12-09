//! Port of packages/generator/src/city/station-layout/assign.ts.

use super::assign_station_services_args::AssignStationServices;
use super::route_train::AssignInput;
use super::station_layout::{
    diverge_length, diverge_pts, StationDir, StationEnd, StationServicePath, StationServicePathEndBands, StationServicePathRole,
    StationTrack, StationTrackRole, StationTrackService,
};
use crate::core::{RailServiceKind, StationCall};
use crate::gen::city::geom_helpers::Pt;
use fmg_js::{max, min, JsMap};

/// `left(dir)`.
#[inline]
pub fn left(dir: StationDir) -> f64 {
    if dir == StationDir::AToB {
        1.0
    } else {
        -1.0
    }
}

/// `other(dir)`.
#[inline]
fn other(dir: StationDir) -> StationDir {
    if dir == StationDir::AToB {
        StationDir::BToA
    } else {
        StationDir::AToB
    }
}

#[inline]
fn ab<T: Copy>(v: &super::station_layout::AB<T>, e: StationEnd) -> T {
    if e == StationEnd::A {
        v.a
    } else {
        v.b
    }
}

/// `join(parts)`: the parts' points in order, dropping repeats.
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

impl<'t> AssignStationServices<'t> {
    /// `ofDir(dir, roles)`.
    fn of_dir(&self, dir: StationDir, roles: &[StationTrackRole]) -> Vec<usize> {
        let lf = left(dir);
        self.inp
            .lanes
            .iter()
            .enumerate()
            .filter(|(_, ln)| roles.contains(&ln.role) && ln.y * lf > 0.0 && ln.conn_a && ln.conn_b)
            .map(|(i, _)| i)
            .collect()
    }

    /// `bays(e)`.
    fn bays(&self, e: StationEnd) -> Vec<usize> {
        self.inp
            .lanes
            .iter()
            .enumerate()
            .filter(|(_, ln)| ln.role == StationTrackRole::Bay && (if e == StationEnd::A { ln.conn_a } else { ln.conn_b }))
            .map(|(i, _)| i)
            .collect()
    }

    /// `pick(cands)`: the least loaded, ties to the track nearest the station building.
    fn pick(&self, cands: &[usize]) -> i64 {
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

    /// `nearestGoods(cands)`.
    fn nearest_goods(&self, cands: &[usize]) -> i64 {
        let mut best: i64 = -1;
        for &i in cands {
            if best < 0 || self.inp.lanes[i].y * self.g_side > self.inp.lanes[best as usize].y * self.g_side + 1e-9 {
                best = i as i64;
            }
        }
        best
    }

    /// `runYFor(dir, e)`.
    fn run_y_for(&self, dir: StationDir, e: StationEnd) -> f64 {
        if ab(&self.inp.double_at, e) {
            (left(dir) * self.d) / 2.0
        } else {
            0.0
        }
    }

    /// From throat end `e` inwards to the start of lane `li`'s own points there (lays the facing crossover where needed).
    fn approach(&mut self, e: StationEnd, dir: StationDir, li: usize) -> Vec<[f64; 2]> {
        let sgn = if e == StationEnd::A { -1.0 } else { 1.0 };
        let y_run = self.run_y_for(dir, e);
        let lane_run = ab(&self.inp.lanes[li].run_y, e);
        let mut out: Vec<[f64; 2]> = vec![[sgn * ab(&self.inp.throat_ends_m, e), y_run]];
        let delta = lane_run - y_run;
        if delta.abs() > 0.05 {
            let c0 = ab(&self.inp.crossover_m, e);
            let xl = diverge_length(delta, self.n_turn);
            let xover = diverge_pts(sgn * (c0 + xl), y_run, -sgn, delta, self.n_turn);
            out.extend_from_slice(&xover);
            // A train crossing −y out to +y in needs the facing crossover beside the trailing one (a scissors).
            if y_run < 0.0 && !self.facing_laid.contains(&e) {
                self.facing_laid.push(e);
                let pts: Vec<Pt> = xover.iter().map(|&[s, y]| (self.inp.to_world)(s, y)).collect();
                self.inp.tracks.push(StationTrack { role: StationTrackRole::Crossover, pts, bridges: None, services: None });
            }
        }
        out
    }

    /// Lane `li`'s points inwards from end `e`, cut at the far platform end when `cut`.
    fn lane_from(&self, e: StationEnd, li: usize, cut: bool) -> Vec<[f64; 2]> {
        let mut pts = self.inp.lanes[li].pts.clone();
        if e != StationEnd::A {
            pts.reverse();
        }
        if !cut {
            return pts;
        }
        let stop_s = if e == StationEnd::A { self.inp.platform_half_m } else { -self.inp.platform_half_m };
        let past = |s: f64| -> bool {
            if e == StationEnd::A {
                s > stop_s
            } else {
                s < stop_s
            }
        };
        let mut out: Vec<[f64; 2]> = Vec::new();
        for &p in &pts {
            if !past(p[0]) {
                out.push(p);
                continue;
            }
            if let Some(&q) = out.last() {
                let den = p[0] - q[0];
                let t = (stop_s - q[0]) / (if fmg_js::truthy(den) { den } else { 1e-9 });
                out.push([stop_s, q[1] + (p[1] - q[1]) * t]);
            }
            break;
        }
        out
    }

    /// How far a point at s is into end e's blend.
    fn blend(&self, e: StationEnd, s: f64, li: usize) -> f64 {
        let sgn = if e == StationEnd::A { -1.0 } else { 1.0 };
        let along = s * sgn;
        if along <= 0.0 {
            return 0.0;
        }
        let ln = &self.inp.lanes[li];
        let first = if e == StationEnd::A { ln.pts.first() } else { ln.pts.last() };
        let inner = ab(&self.inp.platform_ends_m, e);
        let toe_at = match first {
            Some(f) if (f[1] - ln.y).abs() > 0.05 => f[0].abs(),
            _ => ab(&self.inp.zone_m, e),
        };
        let outer = max(inner + 1.0, toe_at);
        max(0.0, min(1.0, (along - inner) / (outer - inner)))
    }

    /// `paths.push(p)` with a fresh identity.
    pub fn push_path(&mut self, p: StationServicePath) {
        self.paths.push(p);
        self.path_uids.push(self.next_uid);
        self.next_uid += 1;
    }

    /// `assign(serviceId, dir, role, li, e, cut)`.
    fn assign_path(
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
        // A service already on this track this way keeps its one place there.
        let own = (li, dir, service_id);
        if !self.on_track.contains(&own) {
            self.on_track.insert(own);
            self.inp.tracks[track].services.get_or_insert_with(Vec::new).push(StationTrackService { service_id, dir });
        }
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
        // Points where the blend into each end begins and ends.
        let breaks = [-self.inp.zone_m.a, -self.inp.platform_ends_m.a, self.inp.platform_ends_m.b, self.inp.zone_m.b];
        let mut dense: Vec<[f64; 2]> = Vec::with_capacity(local.len() + 4);
        for i in 0..local.len() {
            let q = local[i];
            if i > 0 {
                let o = local[i - 1];
                let mut cuts: Vec<f64> = breaks.iter().copied().filter(|&b| (b - o[0]) * (b - q[0]) < 0.0).collect();
                let up = q[0] > o[0];
                fmg_js::sort::v8_sort_copy(&mut cuts, |x, y2| if up { x - y2 } else { y2 - x });
                for b in cuts {
                    let t = (b - o[0]) / (q[0] - o[0]);
                    dense.push([b, o[1] + (q[1] - o[1]) * t]);
                }
            }
            dense.push(q);
        }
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

    /// Part of `assignStationServices`: `calls`, `lanes`, `tracks`, `params`, `d`, `left` and what goes
    /// with them. The constructor of the state.
    pub fn assign(inp: AssignInput<'t>) -> Self {
        let d = inp.track_spacing_m;
        let n_turn = inp.turnout_n;
        // The goods side: the yard's, else the side the goods branch leaves the station by, else the building's.
        let mut goods_side = inp.goods_side;
        let branch_track =
            inp.freight_tracks.iter().copied().find(|&t| inp.tracks.get(t).is_some_and(|tr| tr.role == StationTrackRole::GoodsBranch));
        if goods_side.is_none() {
            if let Some(bt) = branch_track {
                let p = inp.tracks[bt].pts[0];
                let o = (inp.to_world)(0.0, 0.0);
                let l1 = (inp.to_world)(0.0, 1.0);
                goods_side = Some(if (p[0] - o[0]) * (l1[0] - o[0]) + (p[1] - o[1]) * (l1[1] - o[1]) >= 0.0 { 1.0 } else { -1.0 });
            }
        }
        let g_side = goods_side.unwrap_or(inp.building_side);
        let n_lanes = inp.lanes.len();
        let mut st = AssignStationServices {
            inp,
            d,
            n_turn,
            load: vec![0.0; n_lanes],
            branch_track,
            g_side,
            facing_laid: Vec::new(),
            paths: Vec::new(),
            path_uids: Vec::new(),
            next_uid: 0,
            on_track: Default::default(),
            goods_calling: Vec::new(),
            exchange: Vec::new(),
        };
        // A service's calls that use the station alike are its one line here: one track, its trains a day together.
        let mut merged: JsMap<(u32, RailServiceKind, bool, Vec<StationEnd>), StationCall> = JsMap::default();
        for c in st.inp.calls {
            let mut ends = c.ends.clone();
            ends.sort_by_key(|e| *e == StationEnd::B);
            let key = (c.service_id, c.kind, c.stops, ends);
            match merged.get_mut(&key) {
                Some(m) => m.trains_per_day += c.trains_per_day,
                None => {
                    merged.insert(key, c.clone());
                }
            }
        }
        let mut order: Vec<StationCall> = merged.into_values().collect();
        fmg_js::sort::sort_by(&mut order, |p, q| {
            let a = q.trains_per_day - p.trains_per_day;
            if fmg_js::truthy(a) {
                a
            } else {
                p.service_id as f64 - q.service_id as f64
            }
        });
        let goods_path_weight = st.inp.params.goods_path_weight;
        for call in &order {
            if !(call.trains_per_day > 0.0) || call.ends.is_empty() {
                continue;
            }
            let goods = call.kind == RailServiceKind::Goods;
            let weight = call.trains_per_day * (if goods { goods_path_weight } else { 1.0 });
            if goods && call.stops && !st.goods_calling.contains(&call.service_id) {
                st.goods_calling.push(call.service_id);
            }
            if call.ends.len() == 2 && !st.inp.terminus {
                for dir in [StationDir::AToB, StationDir::BToA] {
                    let platform = st.of_dir(dir, &[StationTrackRole::Platform, StationTrackRole::Running]);
                    let through = st.of_dir(dir, &[StationTrackRole::Through]);
                    let li = if goods && call.stops {
                        let mut c = platform.clone();
                        c.extend_from_slice(&through);
                        st.nearest_goods(&c)
                    } else if !call.stops && !through.is_empty() {
                        st.pick(&through)
                    } else {
                        st.pick(if !platform.is_empty() { &platform } else { &through })
                    };
                    if li < 0 {
                        continue;
                    }
                    st.assign_path(call.service_id, dir, StationServicePathRole::Through, li as usize, None, false);
                    st.load[li as usize] += weight;
                }
                continue;
            }
            // Turning back at its one end (a terminus: always its a end).
            let e = if st.inp.terminus { StationEnd::A } else { call.ends[0] };
            let in_dir = if e == StationEnd::A { StationDir::AToB } else { StationDir::BToA };
            let bay_here = st.bays(e);
            if !bay_here.is_empty() {
                let li = if goods { st.nearest_goods(&bay_here) } else { st.pick(&bay_here) } as usize;
                st.assign_path(call.service_id, in_dir, StationServicePathRole::In, li, Some(e), false);
                st.assign_path(call.service_id, other(in_dir), StationServicePathRole::Out, li, Some(e), false);
                st.load[li] += weight;
                continue;
            }
            // No bay: it stands at its arriving direction's track to the far platform end and leaves back along it.
            let mut cands = st.of_dir(in_dir, &[StationTrackRole::Platform, StationTrackRole::Running]);
            cands.extend(st.of_dir(in_dir, &[StationTrackRole::Through]));
            let li = if goods { st.nearest_goods(&cands) } else { st.pick(&cands) };
            if li < 0 {
                continue;
            }
            st.assign_path(call.service_id, in_dir, StationServicePathRole::In, li as usize, Some(e), true);
            st.assign_path(call.service_id, other(in_dir), StationServicePathRole::Out, li as usize, Some(e), true);
            st.load[li as usize] += weight;
        }
        // Goods at a station whose goods go to a depot (rule 3; rule 9c of the plan): see `add_id.rs`.
        st.exchange = st.inp.exchange_sidings.clone().unwrap_or_default();
        st
    }
}
