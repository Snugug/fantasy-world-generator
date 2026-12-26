//! Exact memo tables for pure geometry predicates of one world.
//!
//! The predicates memoised here (`segmentStaysOcean`, `segmentStaysDryLand`, ...) read only the
//! world's mesh, cells and drawn landmass polygons, which no stage changes while a [`MemoScope`] is
//! open. Each table maps the predicate's full argument list (exact `f64` bits) to the answer it
//! gave, so a hit returns exactly what a fresh call would. The tables exist only while a
//! `MemoScope` is alive (opened by a stage entry point that holds the world immutable in geometry)
//! and are dropped when it closes, so nothing outlives the call that built it.

use rustc_hash::FxHashMap;
use std::cell::RefCell;

/// `(x0, y0, x1, y1)` bits plus the hint cell.
pub type SegKey = ([u64; 4], usize);

/// Lazily filled per-half-edge answers of one pure function of `(world, half-edge)`, valid for
/// one value of an extra `key` argument (e.g. a river threshold's bits).
pub struct HalfEdgeTable {
    key: u64,
    vals: Vec<f64>,
    filled: Vec<bool>,
}

/// Slots of `Memo::half_edge`.
pub const HE_ROAD_EFFECTIVE_KM: usize = 0;
pub const HE_BUILD_COST: usize = 3;
pub const HE_TRAIL_BASE: usize = 6;
pub const HE_SLOTS: usize = 7;

/// A dry step's key: its two cells and the bit patterns of its two end points.
pub type DryStepKey = (usize, usize, [u64; 4]);
/// A dry step's waypoints (each with the cell hint its search starts from), if it has a way.
pub type DryStepWaypoints = Option<Vec<([f64; 2], usize)>>;

#[derive(Default)]
pub struct Memo {
    pub segment_stays_ocean: FxHashMap<SegKey, bool>,
    pub segment_stays_dry_land: FxHashMap<SegKey, bool>,
    /// `(x, y)` bits → whether the drawn landmass holds (x, y) or one of its four `3.5e-5` probes.
    pub drawn_land_near: FxHashMap<(u64, u64), bool>,
    pub half_edge: [Option<HalfEdgeTable>; HE_SLOTS],
    /// `computeDryStepWaypoints(u, v, pU, pV)`: (u, v, pU/pV bits) → waypoints (point, hint).
    pub dry_step_waypoints: FxHashMap<DryStepKey, DryStepWaypoints>,
    /// The searches of the last transport graph dropped in this scope, with that graph's
    /// adjacency (a search's answer depends on nothing else).
    pub transport_paths: Option<(crate::gen::economy_trade::Adjacency, FxHashMap<usize, std::rc::Rc<crate::gen::economy_trade::ShortestPaths>>)>,
}

thread_local! {
    static MEMO: RefCell<Option<Memo>> = const { RefCell::new(None) };
}

/// Opens the memo for the current world; closes (and frees) it when dropped. Nested scopes share
/// the outermost one.
pub struct MemoScope {
    owner: bool,
}

impl MemoScope {
    pub fn enter() -> MemoScope {
        let owner = MEMO.with(|m| {
            let mut m = m.borrow_mut();
            if m.is_none() {
                *m = Some(Memo::default());
                true
            } else {
                false
            }
        });
        MemoScope { owner }
    }
}

impl Drop for MemoScope {
    fn drop(&mut self) {
        if self.owner {
            MEMO.with(|m| *m.borrow_mut() = None);
        }
    }
}

#[inline]
pub fn seg_key(p0: [f64; 2], p1: [f64; 2], hint: usize) -> SegKey {
    ([p0[0].to_bits(), p0[1].to_bits(), p1[0].to_bits(), p1[1].to_bits()], hint)
}

/// [`memo_bool`] for tables keyed by a point's exact bits.
#[inline]
pub fn memo_point_bool(pick: fn(&mut Memo) -> &mut FxHashMap<(u64, u64), bool>, key: (u64, u64), f: impl FnOnce() -> bool) -> bool {
    let hit = MEMO.with(|m| m.borrow_mut().as_mut().map(|m| pick(m).get(&key).copied()));
    match hit {
        None => f(),
        Some(Some(v)) => v,
        Some(None) => {
            let v = f();
            MEMO.with(|m| {
                if let Some(m) = m.borrow_mut().as_mut() {
                    pick(m).insert(key, v);
                }
            });
            v
        }
    }
}

/// Looks `key` up in the table `pick` selects; on a miss computes it with `f` and stores it. With
/// no scope open, just calls `f`.
#[inline]
pub fn memo_bool(pick: fn(&mut Memo) -> &mut FxHashMap<SegKey, bool>, key: SegKey, f: impl FnOnce() -> bool) -> bool {
    let hit = MEMO.with(|m| m.borrow_mut().as_mut().map(|m| pick(m).get(&key).copied()));
    match hit {
        None => f(),
        Some(Some(v)) => v,
        Some(None) => {
            let v = f();
            MEMO.with(|m| {
                if let Some(m) = m.borrow_mut().as_mut() {
                    pick(m).insert(key, v);
                }
            });
            v
        }
    }
}

/// `f()`'s answer for half-edge `i` (of `n`) in table `slot`, computed once per scope. A table
/// serves one `key`; a call with another key just computes (no table is overwritten).
#[inline]
pub fn memo_half_edge(slot: usize, key: u64, i: usize, n: usize, f: impl FnOnce() -> f64) -> f64 {
    let hit = MEMO.with(|m| {
        let mut m = m.borrow_mut();
        let m = m.as_mut()?;
        let t = m.half_edge[slot].get_or_insert_with(|| HalfEdgeTable { key, vals: vec![0.0; n], filled: vec![false; n] });
        if t.key != key || i >= t.vals.len() {
            return Some(None);
        }
        Some(if t.filled[i] { Some(t.vals[i]) } else { None })
    });
    match hit {
        Some(Some(v)) => v,
        None => f(),
        Some(None) => {
            let v = f();
            MEMO.with(|m| {
                if let Some(m) = m.borrow_mut().as_mut() {
                    if let Some(t) = m.half_edge[slot].as_mut() {
                        if t.key == key && i < t.vals.len() {
                            t.vals[i] = v;
                            t.filled[i] = true;
                        }
                    }
                }
            });
            v
        }
    }
}

/// Memoised `computeDryStepWaypoints` answers (see `Memo::dry_step_waypoints`).
pub fn memo_dry_step(key: DryStepKey, f: impl FnOnce() -> DryStepWaypoints) -> DryStepWaypoints {
    let hit = MEMO.with(|m| m.borrow().as_ref().map(|m| m.dry_step_waypoints.get(&key).cloned()));
    match hit {
        None => f(),
        Some(Some(v)) => v,
        Some(None) => {
            let v = f();
            MEMO.with(|m| {
                if let Some(m) = m.borrow_mut().as_mut() {
                    m.dry_step_waypoints.insert(key, v.clone());
                }
            });
            v
        }
    }
}

/// Takes the searches kept for a transport graph whose adjacency equals `adj` (exact bits).
pub fn take_transport_paths(
    adj: &crate::gen::economy_trade::Adjacency,
) -> Option<FxHashMap<usize, std::rc::Rc<crate::gen::economy_trade::ShortestPaths>>> {
    MEMO.with(|m| {
        let mut m = m.borrow_mut();
        let m = m.as_mut()?;
        let (kept, cache) = m.transport_paths.take()?;
        let same = kept.start == adj.start
            && kept.edge == adj.edge
            && kept.other == adj.other
            && kept.cls == adj.cls
            && kept.cost.len() == adj.cost.len()
            && kept.cost.iter().zip(adj.cost.iter()).all(|(a, b)| a.to_bits() == b.to_bits());
        if same {
            Some(cache)
        } else {
            None
        }
    })
}

/// Keeps a transport graph's searches for a later graph with the same adjacency.
pub fn keep_transport_paths(
    adj: crate::gen::economy_trade::Adjacency,
    cache: FxHashMap<usize, std::rc::Rc<crate::gen::economy_trade::ShortestPaths>>,
) {
    MEMO.with(|m| {
        if let Some(m) = m.borrow_mut().as_mut() {
            m.transport_paths = Some((adj, cache));
        }
    });
}
