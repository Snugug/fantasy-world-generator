//! Chord pricing (including hydrographic penalties for ocean/lake intrusion and longitudinal
//! river immersion) and post-DP gate sliding / smoothing sweeps split from `lay_stretch.rs`.

use std::rc::Rc;

use rustc_hash::FxHashMap;

use crate::core::WorldState;
use crate::gen::det_math::det_sin;
use crate::gen::polities::rendered_dry_land_index::RenderedDryLandIndex;
use crate::gen::rail::lay_layers::{is_dry, LaidGround};
use crate::gen::rail::lay_rules::{
    key_lt, read_chord, turn_at, Cand, CandKey, Chord, LayRules, MAX_TURN_RAD, RAD30, SMOOTH_COST_SHARE,
    TURN_COST_30DEG_METERS,
};
use crate::gen::rail_economics::stage1_grade_penalty;
use crate::gen::road_graph::lake_dry_index::LakePolygonIndex;
use crate::gen::road_graph::river_crossing_index::RiverCrossingIndex;
use crate::gen::terrain_ground::TerrainGround;

/// Hydrographic cost contribution for a non-tunnel surface rail chord.
/// Priced purely into `cost` (never `breach`, which is reserved for grade/curve/height feasibility
/// and triggers world-wide replanning when non-zero) so DP & smoothing steer onto dry valley flanks
/// without forcing replan loops on coastal or river-crossing cells.
#[inline]
fn hydro_cost(ch: &Chord, is_tunnel: bool) -> f64 {
    if is_tunnel {
        return 0.0;
    }
    ch.ocean_lake_meters * 4.0
        + ch.river_parallel_meters * 2.5
        + ch.river_wet_meters * 0.8
        + (ch.river_crossings as f64) * 180.0
}

#[inline]
pub(crate) fn turn_cost(t: f64) -> f64 {
    TURN_COST_30DEG_METERS * (t / RAD30) * (t / RAD30)
}

/// What one `lay_stretch` call reads its chords and prices through.
pub(crate) struct Pricer<'a> {
    pub(crate) state: &'a WorldState,
    pub(crate) tg: &'a TerrainGround,
    pub(crate) rules: &'a LayRules,
    pub(crate) laid: &'a mut LaidGround,
    pub(crate) river_idx: Rc<RiverCrossingIndex>,
    pub(crate) lake_idx: Rc<LakePolygonIndex>,
    pub(crate) dry_idx: Rc<RenderedDryLandIndex>,
    pub(crate) here: FxHashMap<(u32, u32), Chord>,
}

impl Pricer<'_> {
    pub(crate) fn chord_of(&mut self, a: &Cand, b: &Cand) -> Chord {
        if let Some(c) = self.here.get(&(a.id, b.id)) {
            return *c;
        }
        let c = self.chord_of_anew(a, b);
        self.here.insert((a.id, b.id), c);
        c
    }

    fn chord_of_anew(&mut self, a: &Cand, b: &Cand) -> Chord {
        let ephemeral = matches!(a.key.first_char(), b'r' | b's') || matches!(b.key.first_char(), b'r' | b's');
        if ephemeral {
            return read_chord(
                self.state,
                self.tg,
                self.rules,
                &self.river_idx,
                &self.lake_idx,
                &self.dry_idx,
                false,
                &mut self.laid.samples,
                a.lon,
                a.lat,
                b.lon,
                b.lat,
            );
        }
        let lt = key_lt(&a.key, &b.key, &mut self.laid.key_bufs);
        let key: (CandKey, CandKey) = if lt { (a.key, b.key) } else { (b.key, a.key) };
        let c = match self.laid.chords.get(&key) {
            Some(c) => *c,
            None => {
                let c = if lt {
                    read_chord(
                        self.state,
                        self.tg,
                        self.rules,
                        &self.river_idx,
                        &self.lake_idx,
                        &self.dry_idx,
                        true,
                        &mut self.laid.samples,
                        a.lon,
                        a.lat,
                        b.lon,
                        b.lat,
                    )
                } else {
                    read_chord(
                        self.state,
                        self.tg,
                        self.rules,
                        &self.river_idx,
                        &self.lake_idx,
                        &self.dry_idx,
                        true,
                        &mut self.laid.samples,
                        b.lon,
                        b.lat,
                        a.lon,
                        a.lat,
                    )
                };
                self.laid.chords.insert(key, c);
                c
            }
        };
        if lt {
            return c;
        }
        Chord { tunnel_from: 1.0 - c.tunnel_to, tunnel_to: 1.0 - c.tunnel_from, ..c }
    }

    #[inline]
    pub(crate) fn point_is_wet(&self, lon: f64, lat: f64) -> bool {
        let p = [lon, lat];
        (self.river_idx.bbox_has_hydro(p, p, 0.0) && self.river_idx.query_river_water(lon, lat, 0.0, 10.0).is_some())
            || (self.lake_idx.bbox_hits_any_lake(p, p) && self.lake_idx.point_in_any_lake(lon, lat))
            || (self.dry_idx.bbox_may_have_water(p, p) && !self.dry_idx.is_dry_land(lon, lat))
    }

    pub(crate) fn chord_cost(&mut self, a: &Cand, b: &Cand, cell: u32, turn: f64) -> (f64, f64) {
        let ch = self.chord_of(a, b);
        self.chord_cost_of(&ch, cell, turn)
    }

    pub(crate) fn chord_cost_turnless(&self, ch: &Chord, cell: u32) -> Option<(f64, f64)> {
        let rules = self.rules;
        let d = ch.length_meters;
        if !is_dry(self.laid, cell) {
            return Some((d * rules.bridge_cost_factor, 0.0));
        }
        let comp_most = ch.sustained_grade * (1.0 + rules.curve_grade_compensation_factor * 1.0);
        if !(ch.sustained_grade >= 0.0 && rules.curve_grade_compensation_factor >= 0.0 && comp_most <= rules.ruling_gradient) {
            return None;
        }
        let mut breach = 0.0;
        if ch.highest_meters > rules.height_cutoff_meters {
            breach += 1.0;
        }
        let hc = hydro_cost(ch, false);
        let mult = rules.static_multiplier(self.state, cell, ch.highest_meters, ch.river_wet_meters > 0.0);
        Some((
            d * mult * stage1_grade_penalty(ch.sustained_grade, rules.steep_grade_onset)
                + ch.climb_meters * rules.climb_cost_meters_per_meter
                + hc,
            breach,
        ))
    }

    pub(crate) fn chord_cost_of(&self, ch: &Chord, cell: u32, turn: f64) -> (f64, f64) {
        let rules = self.rules;
        let state = self.state;
        let d = ch.length_meters;
        if !is_dry(self.laid, cell) {
            return (d * rules.bridge_cost_factor, 0.0);
        }
        let mut breach = 0.0;
        if ch.highest_meters > rules.height_cutoff_meters {
            breach += 1.0;
        }
        let comp = ch.sustained_grade * (1.0 + rules.curve_grade_compensation_factor * det_sin(turn * 0.5));
        let mult = rules.static_multiplier(state, cell, ch.highest_meters, ch.river_wet_meters > 0.0);
        if comp > rules.ruling_gradient {
            let tunnel_grade = match rules.tunnel_grade {
                Some(g) if ch.tunnel_meters > 0.0 => g,
                _ => {
                    let hc = hydro_cost(ch, false);
                    breach += 1.0 + (comp - rules.ruling_gradient) * 100.0;
                    return (
                        d * mult * stage1_grade_penalty(comp, rules.steep_grade_onset)
                            + ch.climb_meters * rules.climb_cost_meters_per_meter
                            + hc,
                        breach,
                    );
                }
            };
            if ch.tunnel_meters > rules.tunnel_cap_meters(state, cell) {
                breach += 1.0 + (ch.tunnel_meters - rules.tunnel_cap_meters(state, cell)) / 1000.0;
            }
            let under = ch.tunnel_meters;
            let cost = (d - under) * mult * stage1_grade_penalty(tunnel_grade, rules.steep_grade_onset)
                + under * rules.tunnel_cost_per_meter(state, cell)
                + tunnel_grade * d * rules.climb_cost_meters_per_meter;
            return (cost, breach);
        }
        let hc = hydro_cost(ch, false);
        (
            d * mult * stage1_grade_penalty(ch.sustained_grade, rules.steep_grade_onset)
                + ch.climb_meters * rules.climb_cost_meters_per_meter
                + hc,
            breach,
        )
    }
}

/// Post-DP gate sliding (2 sweeps) and curvature-reducing smoothing (5 sweeps when `smooth` is true).
/// Because `pr.chord_cost` prices hydrographic breaches, smoothing refuses to drag tracks into rivers,
/// lakes, or ocean coves!
pub(crate) fn slide_and_smooth_gates(
    pr: &mut Pricer<'_>,
    cands: &[Vec<Cand>],
    cell_of: &[u32],
    pick: &[usize],
    pts: &mut [Cand],
    next_id: &mut u32,
    smooth: bool,
) {
    let l = cands.len();
    let part_cost = |pr: &mut Pricer, pts: &[Cand], lo: usize, hi: usize| -> (f64, f64) {
        let mut br = 0.0;
        let mut c = 0.0;
        let top = (l - 2).min(hi);
        let mut k = lo;
        while k <= top {
            let turn = if k > 0 { turn_at(&pts[k - 1], &pts[k], &pts[k + 1]) } else { 0.0 };
            if turn > MAX_TURN_RAD {
                br += 1.0 + (turn - MAX_TURN_RAD);
            }
            let (cc, cb) = pr.chord_cost(&pts[k], &pts[k + 1], cell_of[k], turn);
            br += cb;
            c += cc + turn_cost(turn);
            k += 1;
        }
        (br, c)
    };
    for _sweep in 0..2 {
        let mut any_moved = false;
        let mut i = 1;
        while i + 1 < l {
            let layer = &cands[i];
            let j = pick[i];
            if layer.len() < 3 || layer[j].key.first_char() != b'g' {
                i += 1;
                continue;
            }
            let lo = layer[j.saturating_sub(1)];
            let hi = layer[(layer.len() - 1).min(j + 1)];
            let (mut best_br, mut best_c) = part_cost(pr, pts, i - 1, i + 1);
            let mut best = pts[i];
            for step in [0.5, 0.25, 0.125] {
                for dir in [-1, 1] {
                    let from = best;
                    let to = if dir < 0 { lo } else { hi };
                    let lon = from.lon + (to.lon - from.lon) * step;
                    let lat = from.lat + (to.lat - from.lat) * step;
                    if pr.point_is_wet(lon, lat) {
                        continue;
                    }
                    let cand = Cand { lon, lat, key: CandKey::Point { tag: b'r', n: i as u32, lon, lat }, id: *next_id };
                    *next_id += 1;
                    pts[i] = cand;
                    let (br, c) = part_cost(pr, pts, i - 1, i + 1);
                    if br < best_br - 1e-9 || ((br - best_br).abs() <= 1e-9 && c < best_c - 1e-6) {
                        best_br = br;
                        best_c = c;
                        best = cand;
                        any_moved = true;
                    }
                    pts[i] = best;
                }
            }
            i += 1;
        }
        if !any_moved {
            break;
        }
    }
    if !smooth {
        return;
    }
    let bend_of = |pts: &[Cand], k: usize| -> f64 { if k > 0 && k + 1 < l { turn_at(&pts[k - 1], &pts[k], &pts[k + 1]) } else { 0.0 } };
    let bending = |pts: &[Cand], i: usize| -> f64 {
        let mut e = 0.0;
        for k in (i - 1)..=(i + 1) {
            e += bend_of(pts, k) * bend_of(pts, k);
        }
        e
    };
    let ground_around = |pr: &mut Pricer, pts: &[Cand], i: usize| -> (f64, f64) {
        let mut br = 0.0;
        let mut c = 0.0;
        let top = (l - 2).min(i);
        let mut k = i - 1;
        while k <= top {
            let (cc, cb) = pr.chord_cost(&pts[k], &pts[k + 1], cell_of[k], bend_of(pts, k));
            br += cb;
            c += cc;
            k += 1;
        }
        (br, c)
    };
    for _sweep in 0..2 {
        let mut any_moved = false;
        let mut i = 3;
        while i + 3 < l {
            let layer = &cands[i];
            let j = pick[i];
            if layer.len() < 3 || (layer[j].key.first_char() != b'g' && pts[i].key.first_char() != b'r') {
                i += 1;
                continue;
            }
            let lo = layer[0];
            let hi = layer[layer.len() - 1];
            let (br0, c0) = ground_around(pr, pts, i);
            let mut best_e = bending(pts, i);
            let mut best = pts[i];
            for step in [0.25, 0.125, 0.0625] {
                for dir in [-1, 1] {
                    let from = best;
                    let to = if dir < 0 { lo } else { hi };
                    let lon = from.lon + (to.lon - from.lon) * step;
                    let lat = from.lat + (to.lat - from.lat) * step;
                    let cand = Cand { lon, lat, key: CandKey::Point { tag: b's', n: i as u32, lon, lat }, id: *next_id };
                    *next_id += 1;
                    pts[i] = cand;
                    let e = bending(pts, i);
                    if e < best_e - 1e-9 && !pr.point_is_wet(lon, lat) {
                        let (br, c) = ground_around(pr, pts, i);
                        if br <= br0 + 1e-9 && c <= c0 * (1.0 + SMOOTH_COST_SHARE) {
                            best_e = e;
                            best = cand;
                            any_moved = true;
                        }
                    }
                    pts[i] = best;
                }
            }
            i += 1;
        }
        if !any_moved {
            break;
        }
    }
}
