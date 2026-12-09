//! Port of packages/generator/src/rail/lay-stretch.ts.
//!
//! Lays one stretch of track on the ground between two stations.

use rustc_hash::FxHashMap;

use crate::core::WorldState;
use crate::gen::det_math::{det_acos, det_cos, det_sin};
use crate::gen::rail::lay_draw::draw_laid;
use crate::gen::rail::lay_layers::{build_layers, gate_steps_of, is_dry, is_gate_layer, JunctionEnds, LaidGround};
use crate::gen::rail::lay_rules::{
    key_lt, read_chord, turn_at, unit_local, Cand, CandKey, Chord, LaidStretch, LayRules, MAX_TURN_RAD, RAD30, SMOOTH_COST_SHARE,
    TURN_COST_30DEG_METERS,
};
use crate::gen::rail_economics::stage1_grade_penalty;
use crate::gen::terrain_ground::TerrainGround;
use fmg_js::{max, min};

/// What one layStretch call reads its chords and prices through (the TS closures `chordOf`,
/// `chordOfAnew`, `chordCost`, `chordCostOf`).
struct Pricer<'a> {
    state: &'a WorldState,
    tg: &'a TerrainGround,
    rules: &'a LayRules,
    laid: &'a mut LaidGround,
    /// `chordsHere`, by the two candidates' ids (the TS keys it by the candidate objects). A pure
    /// memo of `chord_of_anew`: the world cache never changes an entry once made.
    here: FxHashMap<(u32, u32), Chord>,
}

impl Pricer<'_> {
    fn chord_of(&mut self, a: &Cand, b: &Cand) -> Chord {
        if let Some(c) = self.here.get(&(a.id, b.id)) {
            return *c;
        }
        let c = self.chord_of_anew(a, b);
        self.here.insert((a.id, b.id), c);
        c
    }

    fn chord_of_anew(&mut self, a: &Cand, b: &Cand) -> Chord {
        let lt = key_lt(&a.key, &b.key, &mut self.laid.key_bufs);
        let key: (CandKey, CandKey) = if lt { (a.key, b.key) } else { (b.key, a.key) };
        let c = match self.laid.chords.get(&key) {
            Some(c) => *c,
            None => {
                let c = if lt {
                    read_chord(self.state, self.tg, self.rules, &mut self.laid.samples, a.lon, a.lat, b.lon, b.lat)
                } else {
                    read_chord(self.state, self.tg, self.rules, &mut self.laid.samples, b.lon, b.lat, a.lon, a.lat)
                };
                self.laid.chords.insert(key, c);
                c
            }
        };
        if lt {
            return c;
        }
        // Seen from the other end, the tunnel's fractions are mirrored.
        Chord { tunnel_from: 1.0 - c.tunnel_to, tunnel_to: 1.0 - c.tunnel_from, ..c }
    }

    /// `chordCost`: cost of the chord a→b in `cell` after a turn of `turn` at a; (cost, breach).
    fn chord_cost(&mut self, a: &Cand, b: &Cand, cell: u32, turn: f64) -> (f64, f64) {
        let ch = self.chord_of(a, b);
        self.chord_cost_of(&ch, cell, turn)
    }

    /// `chordCostOf` for a chord whatever the turn into it, where that is so: over water, or where
    /// even the sharpest turn (`sin(turn / 2)` at most 1, the grade compensation growing with it,
    /// rounding being monotone) keeps the compensated grade within the ruling gradient, so that
    /// `chordCostOf` takes its last branch, which reads no turn. None: the turn matters.
    fn chord_cost_turnless(&self, ch: &Chord, cell: u32) -> Option<(f64, f64)> {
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
        let mult = rules.static_multiplier(self.state, cell, ch.highest_meters);
        Some((d * mult * stage1_grade_penalty(ch.sustained_grade, rules.steep_grade_onset) + ch.climb_meters * rules.climb_cost_meters_per_meter, breach))
    }

    /// `chordCostOf`: chordCost for a chord already read.
    fn chord_cost_of(&self, ch: &Chord, cell: u32, turn: f64) -> (f64, f64) {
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
        let mult = rules.static_multiplier(state, cell, ch.highest_meters);
        if comp > rules.ruling_gradient {
            let tunnel_grade = match rules.tunnel_grade {
                Some(g) if ch.tunnel_meters > 0.0 => g,
                _ => {
                    // Too steep to climb in the open and no tunnel: the least bad line pays for the excess.
                    breach += 1.0 + (comp - rules.ruling_gradient) * 100.0;
                    return (d * mult * stage1_grade_penalty(comp, rules.steep_grade_onset) + ch.climb_meters * rules.climb_cost_meters_per_meter, breach);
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
        (d * mult * stage1_grade_penalty(ch.sustained_grade, rules.steep_grade_onset) + ch.climb_meters * rules.climb_cost_meters_per_meter, breach)
    }
}

#[inline]
fn turn_cost(t: f64) -> f64 {
    TURN_COST_30DEG_METERS * (t / RAD30) * (t / RAD30)
}

/// `layStretch`: lays the stretch through `cells` (stage 1's cells, in order) from `start` to `end`
/// (lon, lat). `start_out` / `end_out` are the directions (lon·cos lat, lat) the track leaves each
/// station by along its axis, or None for a station with no axis. Never fails: when no line holds
/// every rule, the least bad one is laid and `holds` is false.
///
/// `tg`: the world's one TerrainGround; `laid`: the world's one LaidGround (chordCache + DRY_CACHE).
/// `junction_ends`: TS default `{}` = `JunctionEnds::default()`; `smooth`: TS default `true`.
#[allow(clippy::too_many_arguments)]
pub fn lay_stretch(
    state: &WorldState,
    tg: &TerrainGround,
    laid: &mut LaidGround,
    rules: &LayRules,
    cells: &[u32],
    start: [f64; 2],
    end: [f64; 2],
    start_out: Option<[f64; 2]>,
    end_out: Option<[f64; 2]>,
    junction_ends: &JunctionEnds,
    smooth: bool,
) -> LaidStretch {
    laid.ensure_dry(state);
    let mut next_id: u32 = 0;
    let layers = build_layers(state, cells, start, end, start_out, end_out, junction_ends, &mut next_id);
    let cands = &layers.cands;
    let cell_of = &layers.cell_of;
    let (throat_start, throat_end) = (layers.throat_start, layers.throat_end);
    let l = cands.len();
    let mut pr = Pricer { state, tg, rules, laid, here: FxHashMap::default() };

    // DP over (layer, candidate, previous candidate). Breaches are minimised first, then cost.
    const BIG: f64 = 1e12;
    let mut prev_breach: Vec<f64> = vec![0.0];
    let mut prev_cost: Vec<f64> = vec![0.0];
    let mut back: Vec<Vec<i32>> = Vec::with_capacity(l);
    back.push(vec![-1]);
    let mut tunnelled: Vec<Vec<u8>> = Vec::with_capacity(l);
    tunnelled.push(vec![0]);
    let mut prev_k = 1usize; // candidates of layer i-1 (for layer 0: one virtual predecessor)
    let mut in_u: Vec<[f64; 2]> = Vec::new();
    {
        let mut gate_steps = rules.gate_steps.borrow_mut();
        for i in 1..l {
            let a_layer = &cands[i - 1];
            let b_layer = &cands[i];
            let ka = a_layer.len();
            let kb = b_layer.len();
            let mut cur_breach = vec![BIG; kb * ka];
            let mut cur_cost = vec![BIG; kb * ka];
            let mut bk = vec![-1i32; kb * ka];
            let mut tun = vec![0u8; kb * ka];
            let cell = cell_of[i - 1];
            let p_layer: Option<&Vec<Cand>> = if i >= 2 { Some(&cands[i - 2]) } else { None };
            // Between three gates the turn and the chord's cost are the same every time these cells are laid: kept.
            let mut steps = match p_layer {
                Some(p) if is_gate_layer(p) && is_gate_layer(a_layer) && is_gate_layer(b_layer) => {
                    Some(gate_steps_of(&mut gate_steps, (p[0].key, a_layer[0].key, b_layer[0].key, cell), ka * kb, prev_k))
                }
                _ => None,
            };
            for a in 0..ka {
                let mut cos_lat_a = 0.0;
                let mut have_in_u = false;
                for b in 0..kb {
                    let mut best_br = BIG;
                    let mut best_c = BIG;
                    let mut best_p: i32 = -1;
                    let mut best_tun: u8 = 0;
                    // The chord A[a]→B[b] is the same whichever way the line came in: read when first wanted.
                    let mut ch_ab: Option<Chord> = None;
                    // `chordCostOf` of that chord when the turn into it does not matter (see `chord_cost_turnless`).
                    let mut turnless: Option<Option<(f64, f64)>> = None;
                    let mut out_v: Option<[f64; 2]> = None;
                    let pair = a * kb + b;
                    for p in 0..prev_k {
                        let sb = prev_breach[a * prev_k + p];
                        if sb >= BIG {
                            continue;
                        }
                        let mut turn = 0.0;
                        let cc: f64;
                        let cb: f64;
                        let is_tun: u8;
                        let at = pair * prev_k + p;
                        let cached = match steps.as_deref() {
                            Some(s) if !s.turn[at].is_nan() => Some((s.turn[at], s.cost[at], s.breach[at], s.tunnel[pair])),
                            _ => None,
                        };
                        if let Some((t, c0, b0, tn)) = cached {
                            turn = t;
                            cc = c0;
                            cb = b0;
                            is_tun = tn;
                        } else {
                            if let Some(pl) = p_layer {
                                if !have_in_u {
                                    cos_lat_a = det_cos((a_layer[a].lat * std::f64::consts::PI) / 180.0);
                                    in_u.clear();
                                    for q in 0..prev_k {
                                        in_u.push(unit_local(pl[q].lon, pl[q].lat, a_layer[a].lon, a_layer[a].lat, cos_lat_a));
                                    }
                                    have_in_u = true;
                                }
                                let ov = *out_v.get_or_insert_with(|| unit_local(a_layer[a].lon, a_layer[a].lat, b_layer[b].lon, b_layer[b].lat, cos_lat_a));
                                turn = det_acos(max(-1.0, min(1.0, in_u[p][0] * ov[0] + in_u[p][1] * ov[1])));
                            }
                            let ch = match ch_ab {
                                Some(c) => c,
                                None => {
                                    let c = pr.chord_of(&a_layer[a], &b_layer[b]);
                                    ch_ab = Some(c);
                                    c
                                }
                            };
                            let flat = *turnless.get_or_insert_with(|| pr.chord_cost_turnless(&ch, cell));
                            let priced = match flat {
                                Some(x) => x,
                                None => pr.chord_cost_of(&ch, cell, turn),
                            };
                            cc = priced.0;
                            cb = priced.1;
                            is_tun = u8::from(ch.tunnel_meters > 0.0 && rules.tunnel_grade.is_some() && ch.sustained_grade > rules.ruling_gradient && is_dry(pr.laid, cell));
                            if let Some(s) = steps.as_deref_mut() {
                                s.turn[at] = turn;
                                s.cost[at] = cc;
                                s.breach[at] = cb;
                                s.tunnel[pair] = is_tun;
                            }
                        }
                        let mut br = sb;
                        if turn > MAX_TURN_RAD {
                            br += 1.0 + (turn - MAX_TURN_RAD);
                        }
                        br += cb;
                        // Two tunnels back to back are one tunnel: together they keep to the cap.
                        if is_tun != 0 && tunnelled[i - 1][a * prev_k + p] == 1 {
                            if let Some(pl) = p_layer {
                                let ch = match ch_ab {
                                    Some(c) => c,
                                    None => {
                                        let c = pr.chord_of(&a_layer[a], &b_layer[b]);
                                        ch_ab = Some(c);
                                        c
                                    }
                                };
                                let before = pr.chord_of(&pl[p], &a_layer[a]);
                                if before.tunnel_to >= 0.999 && ch.tunnel_from <= 0.001 && before.tunnel_meters + ch.tunnel_meters > rules.tunnel_cap_meters(state, cell) {
                                    br += 1.0;
                                }
                            }
                        }
                        let c = prev_cost[a * prev_k + p] + cc + turn_cost(turn);
                        if br < best_br - 1e-9 || ((br - best_br).abs() <= 1e-9 && c < best_c) {
                            best_br = br;
                            best_c = c;
                            best_p = p as i32;
                            best_tun = is_tun;
                        }
                    }
                    cur_breach[b * ka + a] = best_br;
                    cur_cost[b * ka + a] = best_c;
                    bk[b * ka + a] = best_p;
                    tun[b * ka + a] = best_tun;
                }
            }
            prev_breach = cur_breach;
            prev_cost = cur_cost;
            back.push(bk);
            tunnelled.push(tun);
            prev_k = ka;
        }
    }
    // The last layer has one candidate (the end station).
    let mut best_a = 0usize;
    for a in 1..prev_k {
        let br = prev_breach[a];
        let bb = prev_breach[best_a];
        if br < bb - 1e-9 || ((br - bb).abs() <= 1e-9 && prev_cost[a] < prev_cost[best_a]) {
            best_a = a;
        }
    }
    let holds = prev_breach[best_a] < 1e-9;
    // Walk back.
    let mut pick = vec![0usize; l];
    pick[l - 1] = 0;
    pick[l - 2] = best_a;
    let mut i = l - 1;
    while i >= 2 {
        let b = pick[i];
        let a = pick[i - 1];
        let ka = cands[i - 1].len();
        pick[i - 2] = back[i][b * ka + a] as usize;
        i -= 1;
    }
    let mut pts: Vec<Cand> = pick.iter().enumerate().map(|(i, &k)| cands[i][k]).collect();
    // Each chosen gate slides along its edge, between its neighbours, wherever that makes its part of the line cheaper.
    {
        // Breach and cost of chords lo..hi (each after its turn), with the turns at their starts.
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
                let (mut best_br, mut best_c) = part_cost(&mut pr, &pts, i - 1, i + 1);
                let mut best = pts[i];
                for step in [0.5, 0.25, 0.125, 0.0625] {
                    for dir in [-1, 1] {
                        let from = best;
                        let to = if dir < 0 { lo } else { hi };
                        let lon = from.lon + (to.lon - from.lon) * step;
                        let lat = from.lat + (to.lat - from.lat) * step;
                        let cand = Cand { lon, lat, key: CandKey::Point { tag: b'r', n: i as u32, lon, lat }, id: next_id };
                        next_id += 1;
                        pts[i] = cand;
                        let (br, c) = part_cost(&mut pr, &pts, i - 1, i + 1);
                        if br < best_br - 1e-9 || ((br - best_br).abs() <= 1e-9 && c < best_c - 1e-6) {
                            best_br = br;
                            best_c = c;
                            best = cand;
                        }
                        pts[i] = best;
                    }
                }
                i += 1;
            }
        }
    }
    // Smoothing: each gate slides along its edge to bend the line less, where that costs at most
    // SMOOTH_COST_SHARE more on the ground nearby and breaks no rule.
    {
        let bend_of = |pts: &[Cand], k: usize| -> f64 { if k > 0 && k + 1 < l { turn_at(&pts[k - 1], &pts[k], &pts[k + 1]) } else { 0.0 } };
        // Bending around gate i: the squared bends at it and its neighbours.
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
        for _sweep in 0..(if smooth { 5 } else { 0 }) {
            // Not beside a station or junction, where other tracks run in alongside.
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
                let (br0, c0) = ground_around(&mut pr, &pts, i);
                let mut best_e = bending(&pts, i);
                let mut best = pts[i];
                for step in [0.25, 0.125, 0.0625, 0.03125] {
                    for dir in [-1, 1] {
                        let from = best;
                        let to = if dir < 0 { lo } else { hi };
                        let lon = from.lon + (to.lon - from.lon) * step;
                        let lat = from.lat + (to.lat - from.lat) * step;
                        let cand = Cand { lon, lat, key: CandKey::Point { tag: b's', n: i as u32, lon, lat }, id: next_id };
                        next_id += 1;
                        pts[i] = cand;
                        let e = bending(&pts, i);
                        if e < best_e - 1e-9 {
                            let (br, c) = ground_around(&mut pr, &pts, i);
                            if br <= br0 + 1e-9 && c <= c0 * (1.0 + SMOOTH_COST_SHARE) {
                                best_e = e;
                                best = cand;
                            }
                        }
                        pts[i] = best;
                    }
                }
                i += 1;
            }
        }
    }
    let mut chords: Vec<Chord> = Vec::with_capacity(l - 1);
    for i in 0..l - 1 {
        chords.push(pr.chord_of(&pts[i], &pts[i + 1]));
    }
    let tunnel_on: Vec<bool> = chords
        .iter()
        .enumerate()
        .map(|(i, ch)| rules.tunnel_grade.is_some() && ch.tunnel_meters > 0.0 && ch.sustained_grade > rules.ruling_gradient && is_dry(pr.laid, cell_of[i]))
        .collect();
    draw_laid(state, tg, rules, &pts, &chords, &tunnel_on, cell_of, holds, throat_start, throat_end, junction_ends)
}
