//! Lays one stretch of track on the ground between two stations: the best chain of gate crossings
//! (fewest breaches, then least cost), slid and smoothed, then drawn.

use rustc_hash::FxHashMap;

use crate::core::WorldState;
use crate::gen::rail::lay_cand_key::{unit_local, Cand, Layers};
use crate::gen::rail::lay_draw::{draw_laid, LaidLine};
use crate::gen::rail::lay_gates::Gates;
use crate::gen::rail::lay_layers::{
    build_layers, gate_steps_of, is_gate_layer, DpScratch, GateSteps, GateStepsKey, JunctionEnds, LaidGround,
};
use crate::gen::rail::lay_pricer::{turn_cost, Pricer};
use crate::gen::rail::lay_rules::{Chord, LaidStretch, LayRules, MAX_TURN_RAD};
use crate::gen::terrain_ground::TerrainGround;
use crate::math::{clamp_acos, dot};

/// What one stretch is laid through and between.
pub struct StretchSpec<'c> {
    /// Stage 1's cells, in order.
    pub cells: &'c [u32],
    /// The stations (lon, lat).
    pub start: [f64; 2],
    pub end: [f64; 2],
    /// The directions (lon·cos lat, lat) the track leaves each station by along its axis, or None
    /// for a station with no axis.
    pub start_out: Option<[f64; 2]>,
    pub end_out: Option<[f64; 2]>,
    pub junction_ends: JunctionEnds,
    /// Whether gate crossings are smoothed to bend the line less.
    pub smooth: bool,
}

/// Lays the stretch `spec` with the world's one ground cache `laid`. Never fails: when no line holds
/// every rule, the least bad one is laid and `holds` is false.
pub fn lay_stretch(state: &WorldState, tg: &TerrainGround, laid: &mut LaidGround, rules: &LayRules, spec: &StretchSpec<'_>) -> LaidStretch {
    laid.ensure_world(state);
    let (world, chords, scratch) = laid.parts();
    lay_stretch_core(Pricer::new(state, tg, rules, world, None, chords, scratch), spec)
}

/// Lays the stretch `spec`, pricing through `pr` (so `emit_routes_par` can lay stretches in parallel).
pub(crate) fn lay_stretch_core(mut pr: Pricer<'_>, spec: &StretchSpec<'_>) -> LaidStretch {
    let mut next_id: u32 = 0;
    let layers = build_layers(pr.state, spec, &mut next_id);
    let (pick, holds) = {
        let rules = pr.rules;
        let mut gate_steps = rules.gate_steps.borrow_mut();
        let mut dp = Dp::new(&mut pr, &layers);
        for i in 1..layers.cands.len() {
            dp.layer(i, &mut gate_steps);
        }
        dp.finish()
    };
    let mut pts: Vec<Cand> = pick.iter().enumerate().map(|(i, &k)| layers.cands[i][k]).collect();
    let gates = Gates { cands: &layers.cands, cell_of: &layers.cell_of, pick: &pick };
    gates.slide(&mut pr, &mut pts, &mut next_id);
    if spec.smooth {
        gates.smooth(&mut pr, &mut pts, &mut next_id);
    }
    let chords: Vec<Chord> = pts.windows(2).map(|w| pr.chord_of(&w[0], &w[1])).collect();
    let tunnel_on: Vec<bool> = chords.iter().zip(&layers.cell_of).map(|(ch, &cell)| pr.tunnels(ch, cell)).collect();
    let line = LaidLine { pts: &pts, chords: &chords, tunnel_on: &tunnel_on, layers: &layers, junction_ends: spec.junction_ends, holds };
    draw_laid(pr.state, pr.tg, pr.rules, &line)
}

/// Lays both the smoothed (`smooth=true`) and unsmoothed (`smooth=false`) variants of `spec` in a
/// single DP + `gates.slide` pass (halving work when a branch's smoothed curve crosses another line).
pub(crate) fn lay_stretch_both(mut pr: Pricer<'_>, spec: &StretchSpec<'_>) -> (LaidStretch, LaidStretch) {
    let mut next_id: u32 = 0;
    let layers = build_layers(pr.state, spec, &mut next_id);
    let (pick, holds) = {
        let rules = pr.rules;
        let mut gate_steps = rules.gate_steps.borrow_mut();
        let mut dp = Dp::new(&mut pr, &layers);
        for i in 1..layers.cands.len() {
            dp.layer(i, &mut gate_steps);
        }
        dp.finish()
    };
    let mut pts: Vec<Cand> = pick.iter().enumerate().map(|(i, &k)| layers.cands[i][k]).collect();
    let gates = Gates { cands: &layers.cands, cell_of: &layers.cell_of, pick: &pick };
    gates.slide(&mut pr, &mut pts, &mut next_id);
    let uns_chords: Vec<Chord> = pts.windows(2).map(|w| pr.chord_of(&w[0], &w[1])).collect();
    let uns_tun: Vec<bool> = uns_chords.iter().zip(&layers.cell_of).map(|(ch, &cell)| pr.tunnels(ch, cell)).collect();
    let uns_line = LaidLine { pts: &pts, chords: &uns_chords, tunnel_on: &uns_tun, layers: &layers, junction_ends: spec.junction_ends, holds };
    let unsmoothed = draw_laid(pr.state, pr.tg, pr.rules, &uns_line);
    gates.smooth(&mut pr, &mut pts, &mut next_id);
    let sm_chords: Vec<Chord> = pts.windows(2).map(|w| pr.chord_of(&w[0], &w[1])).collect();
    let sm_tun: Vec<bool> = sm_chords.iter().zip(&layers.cell_of).map(|(ch, &cell)| pr.tunnels(ch, cell)).collect();
    let sm_line = LaidLine { pts: &pts, chords: &sm_chords, tunnel_on: &sm_tun, layers: &layers, junction_ends: spec.junction_ends, holds };
    let smoothed = draw_laid(pr.state, pr.tg, pr.rules, &sm_line);
    (smoothed, unsmoothed)
}

/// No way yet.
const BIG: f64 = 1e12;

/// The step from candidate a (of layer i - 1) to b (of layer i), coming from p (of layer i - 2):
/// the turn at a, the chord's cost and breaches, and whether it is tunnelled.
type Step = (f64, f64, f64, u8);

/// The layer being laid: its candidates and those before it.
struct LayerAt<'l> {
    a_layer: &'l [Cand],
    b_layer: &'l [Cand],
    p_layer: Option<&'l [Cand]>,
    /// The cell the chords into this layer lie in.
    cell: u32,
    /// Where the layer before's entries start in `Dp::tun`.
    prev_tun_off: usize,
}

/// What one pair (a, b) reads once, whichever way the line came in to a.
#[derive(Default)]
struct PairChord {
    ch: Option<Chord>,
    /// `chord_cost_turnless` of the chord.
    turnless: Option<Option<(f64, f64)>>,
}

impl PairChord {
    fn chord(&mut self, pr: &mut Pricer<'_>, a: &Cand, b: &Cand) -> Chord {
        *self.ch.get_or_insert_with(|| pr.chord_of(a, b))
    }
}

/// Borrowed gate-step cache slot for the current DP layer: read-only shared parent entry,
/// mutable local entry, or none (when any of the three layers is not a gate layer).
enum StepsSlot<'g> {
    None,
    Shared(&'g GateSteps),
    Mut(&'g mut GateSteps),
}

impl StepsSlot<'_> {
    #[inline]
    fn read(&self, e: usize, pair_at: usize) -> Option<Step> {
        let s = match self {
            StepsSlot::None => return None,
            StepsSlot::Shared(s) => *s,
            StepsSlot::Mut(s) => &**s,
        };
        let [t, cc, cb] = s.steps[e];
        (!t.is_nan()).then(|| (t, cc, cb, ((s.tunnel_mask >> pair_at) & 1) as u8))
    }

    #[inline]
    fn write(&mut self, e: usize, pair_at: usize, (turn, cc, cb, is_tun): Step) {
        if let StepsSlot::Mut(s) = self {
            s.steps[e] = [turn, cc, cb];
            if is_tun != 0 {
                s.tunnel_mask |= 1u64 << pair_at;
            } else {
                s.tunnel_mask &= !(1u64 << pair_at);
            }
        }
    }
}

/// The search over (layer, candidate, previous candidate): breaches are minimised first, then cost.
struct Dp<'p, 'a> {
    pr: &'p mut Pricer<'a>,
    cands: &'p [Vec<Cand>],
    cell_of: &'p [u32],
    buf: DpScratch,
    /// Candidates of the layer before the one being laid (one virtual predecessor for layer 0).
    prev_k: usize,
}

impl<'p, 'a> Dp<'p, 'a> {
    fn new(pr: &'p mut Pricer<'a>, layers: &'p Layers) -> Self {
        let mut buf = std::mem::take(&mut pr.scratch.dp);
        buf.prev_breach.clear();
        buf.prev_breach.push(0.0);
        buf.prev_cost.clear();
        buf.prev_cost.push(0.0);
        buf.layer_off.clear();
        buf.layer_off.push(0);
        buf.layer_off.push(1);
        buf.back.clear();
        buf.back.push(-1);
        buf.tun.clear();
        buf.tun.push(0);
        Dp { pr, cands: &layers.cands, cell_of: &layers.cell_of, buf, prev_k: 1 }
    }

    /// Lays layer `i`. Between three gates the turn and the chord's cost are the same every time
    /// these cells are laid: they are kept in `gate_steps`.
    fn layer(&mut self, i: usize, gate_steps: &mut FxHashMap<GateStepsKey, GateSteps>) {
        let cands = self.cands;
        let at = LayerAt {
            a_layer: &cands[i - 1],
            b_layer: &cands[i],
            p_layer: (i >= 2).then(|| cands[i - 2].as_slice()),
            cell: self.cell_of[i - 1],
            prev_tun_off: self.buf.layer_off[i - 1],
        };
        let (ka, kb) = (at.a_layer.len(), at.b_layer.len());
        self.buf.cur_breach.clear();
        self.buf.cur_breach.resize(ka * kb, BIG);
        self.buf.cur_cost.clear();
        self.buf.cur_cost.resize(ka * kb, BIG);
        let cur_off = self.buf.back.len();
        self.buf.back.resize(cur_off + ka * kb, -1);
        self.buf.tun.resize(cur_off + ka * kb, 0);
        let mut steps = match at.p_layer {
            Some(p) if is_gate_layer(p) && is_gate_layer(at.a_layer) && is_gate_layer(at.b_layer) => {
                let key = (p[0].key, at.a_layer[0].key, at.b_layer[0].key, at.cell);
                if let Some(shared) = self.pr.parent_gates.and_then(|pg| pg.get(&key)) {
                    StepsSlot::Shared(shared)
                } else {
                    StepsSlot::Mut(gate_steps_of(gate_steps, key, ka * kb, self.prev_k))
                }
            }
            _ => StepsSlot::None,
        };
        for a in 0..ka {
            let cos_lat_a = f64::cos((at.a_layer[a].lat * std::f64::consts::PI) / 180.0);
            if let Some(pl) = at.p_layer {
                let x = &at.a_layer[a];
                self.buf.in_u.clear();
                self.buf.in_u.extend(pl[..self.prev_k].iter().map(|q| unit_local(q.lon, q.lat, x.lon, x.lat, cos_lat_a)));
            }
            for b in 0..kb {
                let (br, c, p, tun) = self.best_into(&at, a, b, cos_lat_a, &mut steps);
                let e = b * ka + a;
                self.buf.cur_breach[e] = br;
                self.buf.cur_cost[e] = c;
                self.buf.back[cur_off + e] = p;
                self.buf.tun[cur_off + e] = tun;
            }
        }
        std::mem::swap(&mut self.buf.prev_breach, &mut self.buf.cur_breach);
        std::mem::swap(&mut self.buf.prev_cost, &mut self.buf.cur_cost);
        self.buf.layer_off.push(self.buf.back.len());
        self.prev_k = ka;
    }

    /// The best way into b of this layer from a: (breaches, cost, previous candidate, tunnelled).
    fn best_into(&mut self, at: &LayerAt<'_>, a: usize, b: usize, cos_lat_a: f64, steps: &mut StepsSlot<'_>) -> (f64, f64, i32, u8) {
        let (mut best_br, mut best_c, mut best_p, mut best_tun) = (BIG, BIG, -1, 0);
        let mut pair = PairChord::default();
        let (xa, xb) = (&at.a_layer[a], &at.b_layer[b]);
        let out_v = unit_local(xa.lon, xa.lat, xb.lon, xb.lat, cos_lat_a);
        let pair_at = a * at.b_layer.len() + b;
        for p in 0..self.prev_k {
            let sb = self.buf.prev_breach[a * self.prev_k + p];
            if sb >= BIG {
                continue;
            }
            let e = pair_at * self.prev_k + p;
            let (turn, cc, cb, is_tun) = steps.read(e, pair_at).unwrap_or_else(|| {
                let step = self.step(at, a, b, p, out_v, &mut pair);
                steps.write(e, pair_at, step);
                step
            });
            let mut br = sb;
            if turn > MAX_TURN_RAD {
                br += 1.0 + (turn - MAX_TURN_RAD);
            }
            br += cb;
            if is_tun != 0 && self.buf.tun[at.prev_tun_off + a * self.prev_k + p] == 1 && self.over_cap_back_to_back(at, a, b, p, &mut pair) {
                br += 1.0;
            }
            let c = self.buf.prev_cost[a * self.prev_k + p] + cc + turn_cost(turn);
            if br < best_br - 1e-9 || ((br - best_br).abs() <= 1e-9 && c < best_c) {
                (best_br, best_c, best_p, best_tun) = (br, c, p as i32, is_tun);
            }
        }
        (best_br, best_c, best_p, best_tun)
    }

    /// Works out the step from a to b coming from p (see `Step`).
    fn step(&mut self, at: &LayerAt<'_>, a: usize, b: usize, p: usize, out_v: [f64; 2], pair: &mut PairChord) -> Step {
        let turn = if at.p_layer.is_some() { clamp_acos(dot(self.buf.in_u[p], out_v)) } else { 0.0 };
        let ch = pair.chord(self.pr, &at.a_layer[a], &at.b_layer[b]);
        let flat = *pair.turnless.get_or_insert_with(|| self.pr.chord_cost_turnless(&ch, at.cell));
        let (cc, cb) = flat.unwrap_or_else(|| self.pr.chord_cost_of(&ch, at.cell, turn));
        (turn, cc, cb, u8::from(self.pr.tunnels(&ch, at.cell)))
    }

    /// Two tunnels back to back are one tunnel: whether together they run over the cap.
    fn over_cap_back_to_back(&mut self, at: &LayerAt<'_>, a: usize, b: usize, p: usize, pair: &mut PairChord) -> bool {
        let Some(pl) = at.p_layer else { return false };
        let ch = pair.chord(self.pr, &at.a_layer[a], &at.b_layer[b]);
        let before = self.pr.chord_of(&pl[p], &at.a_layer[a]);
        before.tunnel_to >= 0.999
            && ch.tunnel_from <= 0.001
            && before.tunnel_meters + ch.tunnel_meters > self.pr.rules.tunnel_cap_meters(self.pr.state, at.cell)
    }

    /// The candidate picked on each layer, walked back from the best way into the end station;
    /// and whether that way breaches nothing. Restores `DpScratch` into `self.pr.scratch.dp`.
    fn finish(self) -> (Vec<usize>, bool) {
        let l = self.cands.len();
        let mut best_a = 0usize;
        for a in 1..self.prev_k {
            let (br, bb) = (self.buf.prev_breach[a], self.buf.prev_breach[best_a]);
            if br < bb - 1e-9 || ((br - bb).abs() <= 1e-9 && self.buf.prev_cost[a] < self.buf.prev_cost[best_a]) {
                best_a = a;
            }
        }
        let mut pick = vec![0usize; l];
        pick[l - 2] = best_a;
        for i in (2..l).rev() {
            let ka = self.cands[i - 1].len();
            pick[i - 2] = self.buf.back[self.buf.layer_off[i] + pick[i] * ka + pick[i - 1]] as usize;
        }
        let holds = self.buf.prev_breach[best_a] < 1e-9;
        self.pr.scratch.dp = self.buf;
        (pick, holds)
    }
}
