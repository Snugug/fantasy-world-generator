//! Not a port of a TS file: exact memo tables for pure geometry predicates of one world.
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

#[derive(Default)]
pub struct Memo {
    pub segment_stays_ocean: FxHashMap<SegKey, bool>,
    pub segment_stays_dry_land: FxHashMap<SegKey, bool>,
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
