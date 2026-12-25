//! What a line would save the journeys that trade: the line's stops as the hours read them, the
//! tonne-hours it saves each origin, and the answers kept while the plans take the same lines.
//!
//! The hours are the road hours with the lines taken so far worked in, in order. So a plan that has
//! taken the same lines as the plan before it reads the same hours, and what a line would save
//! there is the same number: it is kept by how many lines were taken and by the line.

use rayon::prelude::*;
use rustc_hash::FxHashMap;

use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_hours::PlanHours;
use crate::gen::rail::plan_hours_matrix::LegHours;

/// Inline stop capacity of [`LineStops`] and of the entry scratch (covers virtually every rail
/// line with no heap allocation).
const INLINE_STOPS: usize = 32;

/// Fewest origins a thread takes at once when a line's saving is summed over them.
const ORIGINS_AT_ONCE: usize = 16;

/// A line as the kept savings name it: its two ends and the hours between them, or every stop and
/// the hours of every stretch (as bits).
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum LineKey {
    Ends(u32, u32, u64),
    Calls(Box<[u32]>, Box<[u64]>),
}

impl LineKey {
    /// The key of the line through `stops` with `leg_hours` between them.
    pub fn new(stops: &[u32], leg_hours: &[f64]) -> Self {
        match (stops, leg_hours) {
            (&[a, b], &[h]) => LineKey::Ends(a, b, h.to_bits()),
            _ => LineKey::Calls(stops.into(), leg_hours.iter().map(|h| h.to_bits()).collect()),
        }
    }
}

/// What each line would save, by the lines taken before it was asked: entry `s` holds the savings
/// read off the hours with the first `s` lines of `memo.taken` worked in.
pub type SavedKept = Vec<FxHashMap<LineKey, f64>>;

/// A line's stops (as hour-matrix indices) and the hours along it to each, stored inline up to
/// [`INLINE_STOPS`].
pub(super) struct LineStops {
    len: usize,
    at: [usize; INLINE_STOPS],
    along: [f64; INLINE_STOPS],
    /// The stops and hours of a line with more stops than the inline room holds (empty otherwise).
    long: (Vec<usize>, Vec<f64>),
}

impl LineStops {
    pub(super) fn new(idx: &FxHashMap<u32, usize>, stops: &[u32], leg_hours: &[f64]) -> Self {
        let len = stops.len();
        let mut at = [0usize; INLINE_STOPS];
        let mut along = [0.0f64; INLINE_STOPS];
        if len <= INLINE_STOPS {
            for (i, id) in stops.iter().enumerate() {
                at[i] = idx[id];
            }
            for (i, &lh) in leg_hours.iter().enumerate() {
                along[i + 1] = along[i] + lh;
            }
            return LineStops { len, at, along, long: Default::default() };
        }
        let mut long_along: Vec<f64> = Vec::with_capacity(leg_hours.len() + 1);
        long_along.push(0.0);
        for &lh in leg_hours {
            long_along.push(long_along[long_along.len() - 1] + lh);
        }
        LineStops { len, at, along, long: (stops.iter().map(|id| idx[id]).collect(), long_along) }
    }

    #[inline]
    pub(super) fn slices(&self) -> (&[usize], &[f64]) {
        if self.len <= INLINE_STOPS {
            (&self.at[..self.len], &self.along[..self.len])
        } else {
            (self.long.0.as_slice(), self.long.1.as_slice())
        }
    }

    /// Hours from the settlement whose hours are `row` to stop `j`, boarding the line at its best stop.
    #[inline]
    pub(super) fn to_stop(&self, row: &[f64], j: usize) -> f64 {
        let (at, along) = self.slices();
        let aj = along[j];
        let mut best = f64::INFINITY;
        for i in 0..at.len() {
            let t = row[at[i]] + (aj - along[i]).abs();
            if t < best {
                best = t;
            }
        }
        best
    }

    /// Tonne-hours the line saves the trade out of settlement `a` (`entry`: scratch, one per stop).
    fn origin_saving(&self, h: &[f64], n: usize, entry: &mut [f64], a: usize, list: &[(usize, f64)]) -> f64 {
        let (at, _) = self.slices();
        let row_a = &h[a * n..a * n + n];
        let mut min_entry = f64::INFINITY;
        for (j, e) in entry.iter_mut().enumerate() {
            *e = self.to_stop(row_a, j);
            if *e < min_entry {
                min_entry = *e;
            }
        }
        if !min_entry.is_finite() {
            return 0.0;
        }
        let mut local = 0.0;
        for &(b, tonnes) in list {
            let now = row_a[b];
            if min_entry >= now {
                continue;
            }
            let mut best = now;
            for (j, &e) in entry.iter().enumerate() {
                let t = e + h[at[j] * n + b];
                if t < best {
                    best = t;
                }
            }
            if best < now {
                local += tonnes * (if now.is_finite() { now - best } else { 24.0 * 30.0 });
            }
        }
        local
    }

    /// Tonne-hours the line saves the trade out of origin `a`, with scratch of its own.
    fn origin_saving_alone(&self, h: &[f64], n: usize, a: usize, list: &[(usize, f64)]) -> f64 {
        let stops = self.slices().0.len();
        if stops <= INLINE_STOPS {
            let mut entry = [0.0f64; INLINE_STOPS];
            return self.origin_saving(h, n, &mut entry[..stops], a, list);
        }
        self.origin_saving(h, n, &mut vec![0.0f64; stops], a, list)
    }
}

impl PlanHours {
    /// Tonne-hours a year a line through `stops` (with `leg_hours` between them) would save, read
    /// off the hours as they stand. `spread`: the origins are shared out over the thread pool;
    /// either way each origin's saving is worked out alone and they are summed in their order.
    fn saved_by(&self, stops: &[u32], leg_hours: &[f64], spread: bool) -> f64 {
        let line = LineStops::new(&self.idx, stops, leg_hours);
        let (h, n) = (self.h.as_slice(), self.n);
        if !spread {
            return self.demand_by.iter().fold(0.0, |saved, (a, list)| saved + line.origin_saving_alone(h, n, *a, list));
        }
        let each: Vec<f64> =
            self.demand_by.par_iter().with_min_len(ORIGINS_AT_ONCE).map(|(a, list)| line.origin_saving_alone(h, n, *a, list)).collect();
        each.into_iter().fold(0.0, |saved, x| saved + x)
    }
}

impl Plan<'_> {
    /// Whether the lines this plan has taken so far are the first of `memo.taken`, so that what a
    /// line would save now may be kept for (and read back by) a plan that takes the same lines.
    fn savings_kept_here(&self) -> bool {
        let hp = &self.hours;
        hp.taken_follows || self.args.memo.taken.as_ref().map_or(0, Vec::len) == hp.taken_at
    }

    /// Tonne-hours a year each of `lines` would save, read back where a plan that had taken the
    /// same lines asked the same, else worked out (several at once over the thread pool) and kept.
    pub fn hours_saved_each(&mut self, lines: &[LegHours]) -> Vec<f64> {
        let kept_here = self.savings_kept_here();
        let hp = &mut self.hours;
        let step = hp.taken_at;
        if kept_here && hp.saved.len() <= step {
            hp.saved.resize_with(step + 1, FxHashMap::default);
        }
        let keys: Vec<LineKey> = if kept_here { lines.iter().map(|l| LineKey::new(&l.stops, &l.hours)).collect() } else { Vec::new() };
        let mut out: Vec<Option<f64>> = keys.iter().map(|k| hp.saved[step].get(k).copied()).collect();
        out.resize(lines.len(), None);
        let asked: Vec<usize> = (0..lines.len()).filter(|&i| out[i].is_none()).collect();
        if !asked.is_empty() {
            hp.settle(self.args.memo.taken.as_deref().unwrap_or(&[]), step);
        }
        let hours: &PlanHours = hp;
        let found: Vec<f64> = match asked.as_slice() {
            [] => Vec::new(),
            &[i] => vec![hours.saved_by(&lines[i].stops, &lines[i].hours, true)],
            many => many.par_iter().map(|&i| hours.saved_by(&lines[i].stops, &lines[i].hours, false)).collect(),
        };
        for (&i, saved) in asked.iter().zip(found) {
            out[i] = Some(saved);
        }
        if kept_here {
            let kept = &mut hp.saved[step];
            for (key, saved) in keys.into_iter().zip(&out) {
                kept.entry(key).or_insert(saved.expect("every line answered"));
            }
        }
        out.into_iter().map(|saved| saved.expect("every line answered")).collect()
    }
}
