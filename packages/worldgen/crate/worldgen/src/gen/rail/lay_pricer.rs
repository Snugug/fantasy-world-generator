//! What a chord of a stretch costs: read once per pair of points (and kept by key for the world),
//! priced for its grade, height, tunnels, turns and the water it crosses.

use std::cmp::Ordering;
use rustc_hash::FxHashMap;

use crate::core::WorldState;
use crate::gen::rail::lay_cand_key::{Cand, CandKey};
use crate::gen::rail::lay_layers::{GateSteps, GateStepsKey, LaidWorld, LayScratch};
use crate::gen::rail::lay_rules::{Chord, ChordCache, LayRules, RAD30, TURN_COST_30DEG_METERS};
use crate::gen::rail_economics::stage1_grade_penalty;
use crate::gen::terrain_ground::TerrainGround;

/// Cost of the water an open chord crosses or runs over. Crossing water is priced, never a breach,
/// so the search keeps to dry valley sides; running along a river is a breach (`chord_breach`).
#[inline]
fn hydro_cost(ch: &Chord) -> f64 {
    ch.ocean_lake_meters * 4.0 + ch.river_parallel_meters * 2.5 + ch.river_wet_meters * 0.8 + (ch.river_crossings as f64) * 180.0
}

/// Cost of a turn of `t` radians, in metres of level line.
#[inline]
pub(crate) fn turn_cost(t: f64) -> f64 {
    TURN_COST_30DEG_METERS * (t / RAD30) * (t / RAD30)
}

/// What one stretch reads its chords and prices them through.
pub(crate) struct Pricer<'a> {
    pub(crate) state: &'a WorldState,
    pub(crate) tg: &'a TerrainGround,
    pub(crate) rules: &'a LayRules,
    pub(crate) world: &'a LaidWorld,
    /// Chords kept by another (the shared cache a parallel worker reads but does not fill).
    parent_chords: Option<&'a ChordCache>,
    /// Gate steps kept by another (shared read-only cache for parallel workers).
    pub(crate) parent_gates: Option<&'a FxHashMap<GateStepsKey, GateSteps>>,
    chords: &'a mut ChordCache,
    pub(crate) scratch: &'a mut LayScratch,
}

impl<'a> Pricer<'a> {
    pub(crate) fn new(
        state: &'a WorldState,
        tg: &'a TerrainGround,
        rules: &'a LayRules,
        world: &'a LaidWorld,
        parent_chords: Option<&'a ChordCache>,
        chords: &'a mut ChordCache,
        scratch: &'a mut LayScratch,
    ) -> Self {
        scratch.here.clear();
        Pricer { state, tg, rules, world, parent_chords, parent_gates: None, chords, scratch }
    }

    pub(crate) fn with_parent_gates(mut self, parent_gates: Option<&'a FxHashMap<GateStepsKey, GateSteps>>) -> Self {
        self.parent_gates = parent_gates;
        self
    }

    #[inline]
    pub(crate) fn is_dry_cell(&self, c: u32) -> bool {
        self.world.dry[c as usize] == 1
    }

    /// The chord from `a` to `b`, read when first asked for.
    pub(crate) fn chord_of(&mut self, a: &Cand, b: &Cand) -> Chord {
        if let Some(c) = self.scratch.here.get(&(a.id, b.id)) {
            return *c;
        }
        let c = self.chord_of_anew(a, b);
        self.scratch.here.insert((a.id, b.id), c);
        c
    }

    fn chord_of_anew(&mut self, a: &Cand, b: &Cand) -> Chord {
        // Moved points (and stations) are not kept by key.
        let ephemeral = |k: &CandKey| matches!(k.first_char(), b'r' | b's');
        if ephemeral(&a.key) || ephemeral(&b.key) {
            return self.read_chord(a.ll(), b.ll());
        }
        let lt = a.key < b.key;
        let (lo, hi) = if lt { (a, b) } else { (b, a) };
        let key = (lo.key, hi.key);
        let existing = self.chords.get(&key).or_else(|| self.parent_chords.and_then(|p| p.get(&key))).copied();
        let c = existing.unwrap_or_else(|| {
            let c = self.read_chord(lo.ll(), hi.ll());
            self.chords.insert(key, c);
            c
        });
        if lt {
            return c;
        }
        Chord { tunnel_from: 1.0 - c.tunnel_to, tunnel_to: 1.0 - c.tunnel_from, ..c }
    }

    /// Whether the point is in a river, a lake or the sea.
    #[inline]
    pub(crate) fn point_is_wet(&self, lon: f64, lat: f64) -> bool {
        let p = [lon, lat];
        let w = self.world;
        (w.river_idx.bbox_has_hydro(p, p, 0.0) && w.river_idx.query_river_water(lon, lat, 0.0, 10.0).is_some())
            || (w.lake_idx.bbox_hits_any_lake(p, p) && w.lake_idx.point_in_any_lake(lon, lat))
            || (w.dry_idx.bbox_may_have_water(p, p) && !w.dry_idx.is_dry_land(lon, lat))
    }

    /// Whether chord `ch` in `cell` runs in tunnel.
    pub(crate) fn tunnels(&self, ch: &Chord, cell: u32) -> bool {
        let rules = self.rules;
        rules.tunnel_grade.is_some() && ch.tunnel_meters > 0.0 && ch.sustained_grade > rules.ruling_gradient && self.is_dry_cell(cell)
    }

    /// Cost and breaches of the chord from `a` to `b` in `cell`, entered with a turn of `turn`.
    pub(crate) fn chord_cost(&mut self, a: &Cand, b: &Cand, cell: u32, turn: f64) -> (f64, f64) {
        let ch = self.chord_of(a, b);
        self.chord_cost_of(&ch, cell, turn)
    }

    /// Cost of open line along `ch` at `grade` (its cell's multiplier `mult`), and of the water it crosses.
    fn open_cost(&self, ch: &Chord, mult: f64, grade: f64) -> f64 {
        let rules = self.rules;
        ch.length_meters * mult * stage1_grade_penalty(grade, rules.steep_grade_onset)
            + ch.climb_meters * rules.climb_cost_meters_per_meter
            + hydro_cost(ch)
    }

    /// The breaches of a chord whatever its grade: one where its ground stands above the height
    /// cutoff, and one for each run that follows a river rather than crossing it (rivers are
    /// crossed, never run along).
    fn chord_breach(&self, ch: &Chord) -> f64 {
        let height = if ch.highest_meters > self.rules.height_cutoff_meters { 1.0 } else { 0.0 };
        height + ch.river_follows as f64
    }

    fn multiplier(&self, ch: &Chord, cell: u32) -> f64 {
        self.rules.static_multiplier(self.state, cell, ch.highest_meters, ch.river_wet_meters > 0.0)
    }

    /// `chord_cost_of` when no turn into the chord could change it (it keeps within the ruling grade
    /// however sharp the turn), else None.
    pub(crate) fn chord_cost_turnless(&self, ch: &Chord, cell: u32) -> Option<(f64, f64)> {
        let rules = self.rules;
        if !self.is_dry_cell(cell) {
            return Some((ch.length_meters * rules.bridge_cost_factor, 0.0));
        }
        let comp_most = ch.sustained_grade * (1.0 + rules.curve_grade_compensation_factor);
        if !(ch.sustained_grade >= 0.0 && rules.curve_grade_compensation_factor >= 0.0 && comp_most <= rules.ruling_gradient) {
            return None;
        }
        let breach = self.chord_breach(ch);
        Some((self.open_cost(ch, self.multiplier(ch, cell), ch.sustained_grade), breach))
    }

    /// Cost and breaches of chord `ch` in `cell`, entered with a turn of `turn`.
    pub(crate) fn chord_cost_of(&self, ch: &Chord, cell: u32, turn: f64) -> (f64, f64) {
        let (rules, state) = (self.rules, self.state);
        if !self.is_dry_cell(cell) {
            return (ch.length_meters * rules.bridge_cost_factor, 0.0);
        }
        let mut breach = self.chord_breach(ch);
        let comp = ch.sustained_grade * (1.0 + rules.curve_grade_compensation_factor * f64::sin(turn * 0.5));
        let mult = self.multiplier(ch, cell);
        if comp.partial_cmp(&rules.ruling_gradient) != Some(Ordering::Greater) {
            return (self.open_cost(ch, mult, ch.sustained_grade), breach);
        }
        let Some(tunnel_grade) = rules.tunnel_grade.filter(|_| ch.tunnel_meters > 0.0) else {
            breach += 1.0 + (comp - rules.ruling_gradient) * 100.0;
            return (self.open_cost(ch, mult, comp), breach);
        };
        let cap = rules.tunnel_cap_meters(state, cell);
        if ch.tunnel_meters > cap {
            breach += 1.0 + (ch.tunnel_meters - cap) / 1000.0;
        }
        let (d, under) = (ch.length_meters, ch.tunnel_meters);
        let cost = (d - under) * mult * stage1_grade_penalty(tunnel_grade, rules.steep_grade_onset)
            + under * rules.tunnel_cost_per_meter(state, cell)
            + tunnel_grade * d * rules.climb_cost_meters_per_meter;
        (cost, breach)
    }
}
