//! After the search: each gate crossing slid along its gate where that lays the line better, then
//! (when smoothing) slid again to bend the line less. Both price the water a moved point would
//! cross, so neither drags track into a river, lake or cove.

use crate::gen::rail::lay_cand_key::{turn_at, Cand, CandKey};
use crate::gen::rail::lay_pricer::{turn_cost, Pricer};
use crate::gen::rail::lay_rules::{MAX_TURN_RAD, SMOOTH_COST_SHARE};
use crate::gen::rail::rail_water::lerp;

/// The points of a laid stretch and the gates they were picked from.
pub(crate) struct Gates<'g> {
    pub(crate) cands: &'g [Vec<Cand>],
    pub(crate) cell_of: &'g [u32],
    /// The candidate picked on each layer.
    pub(crate) pick: &'g [usize],
}

/// The turn at point `k` of `pts` (0 at the ends).
fn bend_of(pts: &[Cand], k: usize) -> f64 {
    if k > 0 && k + 1 < pts.len() {
        turn_at(&pts[k - 1], &pts[k], &pts[k + 1])
    } else {
        0.0
    }
}

/// Bending about point `i`: the squared turns at it and either side.
fn bending(pts: &[Cand], i: usize) -> f64 {
    ((i - 1)..=(i + 1)).fold(0.0, |e, k| e + bend_of(pts, k) * bend_of(pts, k))
}

/// A point moved to (lon, lat), for layer `i`.
fn moved(tag: u8, i: usize, [lon, lat]: [f64; 2], next_id: &mut u32) -> Cand {
    let id = *next_id;
    *next_id += 1;
    Cand { lon, lat, key: CandKey::point(tag, i as u32, lon, lat), id }
}

impl Gates<'_> {
    /// Breaches and cost of the chords from point `lo` to point `hi` + 1 (no further than the last).
    /// With `turns`, the turns into them are priced and breached too.
    fn chords_cost(&self, pr: &mut Pricer<'_>, pts: &[Cand], lo: usize, hi: usize, turns: bool) -> (f64, f64) {
        let (mut br, mut c) = (0.0, 0.0);
        for k in lo..=(pts.len() - 2).min(hi) {
            let turn = bend_of(pts, k);
            if turns && turn > MAX_TURN_RAD {
                br += 1.0 + (turn - MAX_TURN_RAD);
            }
            let (cc, cb) = pr.chord_cost(&pts[k], &pts[k + 1], self.cell_of[k], turn);
            br += cb;
            c += if turns { cc + turn_cost(turn) } else { cc };
        }
        (br, c)
    }

    /// Slides each gate crossing towards its neighbours on the gate while that lays the line with
    /// fewer breaches, or at less cost (two sweeps at most).
    pub(crate) fn slide(&self, pr: &mut Pricer<'_>, pts: &mut [Cand], next_id: &mut u32) {
        for _sweep in 0..2 {
            let mut any_moved = false;
            for i in 1..pts.len() - 1 {
                let (layer, j) = (&self.cands[i], self.pick[i]);
                if layer.len() < 3 || layer[j].key.first_char() != b'g' {
                    continue;
                }
                let toward = [layer[j.saturating_sub(1)], layer[(layer.len() - 1).min(j + 1)]];
                let (mut best_br, mut best_c) = self.chords_cost(pr, pts, i - 1, i + 1, true);
                let mut best = pts[i];
                for step in [0.5, 0.25, 0.125] {
                    for to in toward {
                        let p = lerp(best.ll(), to.ll(), step);
                        if pr.point_is_wet(p[0], p[1]) {
                            continue;
                        }
                        pts[i] = moved(b'r', i, p, next_id);
                        let (br, c) = self.chords_cost(pr, pts, i - 1, i + 1, true);
                        if br < best_br - 1e-9 || ((br - best_br).abs() <= 1e-9 && c < best_c - 1e-6) {
                            (best_br, best_c, best) = (br, c, pts[i]);
                            any_moved = true;
                        }
                        pts[i] = best;
                    }
                }
            }
            if !any_moved {
                break;
            }
        }
    }

    /// Slides inner gate crossings along their gates to bend the line less, where that breaches
    /// no more and costs at most `SMOOTH_COST_SHARE` more on the ground (two sweeps at most).
    pub(crate) fn smooth(&self, pr: &mut Pricer<'_>, pts: &mut [Cand], next_id: &mut u32) {
        for _sweep in 0..2 {
            let mut any_moved = false;
            for i in 3..pts.len().saturating_sub(3) {
                let (layer, j) = (&self.cands[i], self.pick[i]);
                if layer.len() < 3 || (layer[j].key.first_char() != b'g' && pts[i].key.first_char() != b'r') {
                    continue;
                }
                let toward = [layer[0], layer[layer.len() - 1]];
                let (br0, c0) = self.chords_cost(pr, pts, i - 1, i, false);
                let mut best_e = bending(pts, i);
                let mut best = pts[i];
                for step in [0.25, 0.125, 0.0625] {
                    for to in toward {
                        let p = lerp(best.ll(), to.ll(), step);
                        pts[i] = moved(b's', i, p, next_id);
                        let e = bending(pts, i);
                        if e < best_e - 1e-9 && !pr.point_is_wet(p[0], p[1]) {
                            let (br, c) = self.chords_cost(pr, pts, i - 1, i, false);
                            if br <= br0 + 1e-9 && c <= c0 * (1.0 + SMOOTH_COST_SHARE) {
                                (best_e, best) = (e, pts[i]);
                                any_moved = true;
                            }
                        }
                        pts[i] = best;
                    }
                }
            }
            if !any_moved {
                break;
            }
        }
    }
}
