//! Track node neighbor lists (`NbSet`, `NodeNbs`), `RailSegmentMerc`, `BucketSeg`, and `RingCache`.

use super::dry_land::rail_deep_dry;
use crate::core::WorldState;
use rustc_hash::FxHashMap;
use std::cell::{OnceCell, RefCell};
use std::rc::Rc;

/// `RailSegmentMerc`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RailSegmentMerc {
    pub u: u32,
    pub v: u32,
    pub ax: f64,
    pub ay: f64,
    pub bx: f64,
    pub by: f64,
}

/// Inline bucket entry avoiding double-indirection into `segments` inside `would_cross_existing`.
#[derive(Clone, Copy, Debug)]
pub(crate) struct BucketSeg {
    pub seg_idx: u32,
    pub u: u32,
    pub v: u32,
    pub ax: f64,
    pub ay: f64,
    pub bx: f64,
    pub by: f64,
}

/// The neighbours of one track node, in the order they were first added (the TS `Set<number>`).
/// Up to `NB_INLINE` are held inline, more spill to a `Vec`; insertion order is kept either way.
#[derive(Clone, Debug, Default)]
pub struct NbSet {
    len: u32,
    inline: [u32; NB_INLINE],
    more: Vec<u32>,
}

const NB_INLINE: usize = 6;

impl NbSet {
    #[inline]
    pub fn len(&self) -> usize {
        self.len as usize
    }
    #[inline]
    pub fn is_empty(&self) -> bool {
        self.len == 0
    }
    #[inline]
    fn as_parts(&self) -> (&[u32], &[u32]) {
        let n = (self.len as usize).min(NB_INLINE);
        (&self.inline[..n], &self.more[..])
    }
    /// The neighbours in insertion order.
    #[inline]
    pub fn iter(&self) -> std::iter::Chain<std::slice::Iter<'_, u32>, std::slice::Iter<'_, u32>> {
        let (a, b) = self.as_parts();
        a.iter().chain(b.iter())
    }
    /// The first neighbour added.
    #[inline]
    pub fn first(&self) -> Option<&u32> {
        self.iter().next()
    }
    #[inline]
    pub fn contains(&self, x: &u32) -> bool {
        let (a, b) = self.as_parts();
        a.contains(x) || b.contains(x)
    }
    /// `set.add(x)`: appended when absent.
    #[inline]
    pub fn insert(&mut self, x: u32) -> bool {
        if self.contains(&x) {
            return false;
        }
        if (self.len as usize) < NB_INLINE {
            self.inline[self.len as usize] = x;
        } else {
            self.more.push(x);
        }
        self.len += 1;
        true
    }
}

impl<'s> IntoIterator for &'s NbSet {
    type Item = &'s u32;
    type IntoIter = std::iter::Chain<std::slice::Iter<'s, u32>, std::slice::Iter<'s, u32>>;
    fn into_iter(self) -> Self::IntoIter {
        self.iter()
    }
}

/// `nodeNeighbors: Map<number, Set<number>>`: node -> neighbours, nodes in first-insertion order.
/// Lookups go through a per-cell slot (no hashing, no per-node allocation).
#[derive(Clone, Debug, Default)]
pub struct NodeNbs {
    slot: Vec<u32>,
    keys: Vec<u32>,
    sets: Vec<NbSet>,
    /// Set once `replace` has been used: lookups stay exact, the Map's node order is lost.
    order_lost: bool,
}

const NO_SLOT: u32 = u32::MAX;

impl NodeNbs {
    pub fn with_cells(n: usize) -> Self {
        NodeNbs { slot: vec![NO_SLOT; n], keys: Vec::new(), sets: Vec::new(), order_lost: false }
    }
    /// Clears all entries while preserving heap allocations for reuse across replan rounds.
    pub fn clear(&mut self) {
        self.slot.fill(NO_SLOT);
        self.keys.clear();
        self.sets.clear();
        self.order_lost = false;
    }
    #[inline]
    pub fn get(&self, c: &u32) -> Option<&NbSet> {
        match self.slot.get(*c as usize) {
            Some(&s) if s != NO_SLOT => Some(&self.sets[s as usize]),
            _ => None,
        }
    }
    #[inline]
    pub fn contains_key(&self, c: &u32) -> bool {
        self.get(c).is_some()
    }
    #[inline]
    pub fn len(&self) -> usize {
        assert!(!self.order_lost, "node order of a rolled graph");
        self.keys.len()
    }
    #[inline]
    pub fn is_empty(&self) -> bool {
        assert!(!self.order_lost, "node order of a rolled graph");
        self.keys.is_empty()
    }
    /// `(node, neighbours)` in the Map's order.
    pub fn iter(&self) -> impl Iterator<Item = (&u32, &NbSet)> + '_ {
        assert!(!self.order_lost, "node order of a rolled graph");
        self.keys.iter().zip(self.sets.iter())
    }
    pub fn keys(&self) -> impl Iterator<Item = &u32> + '_ {
        assert!(!self.order_lost, "node order of a rolled graph");
        self.keys.iter()
    }
    /// Sets node `c`'s neighbours to `list` (in that order; none: `c` leaves the Map). Lookups
    /// stay exact; the order of the Map's nodes is no longer kept (`iter`/`keys`/`len` panic).
    pub fn replace(&mut self, c: u32, list: &[u32]) {
        self.order_lost = true;
        let s = self.slot[c as usize];
        if list.is_empty() {
            self.slot[c as usize] = NO_SLOT;
            return;
        }
        let mut set = NbSet::default();
        for &x in list {
            set.insert(x);
        }
        if s == NO_SLOT {
            self.slot[c as usize] = self.sets.len() as u32;
            self.keys.push(c);
            self.sets.push(set);
        } else {
            self.sets[s as usize] = set;
        }
    }
    /// `(map.get(u) ?? map.set(u, new Set()).get(u)).add(v)`.
    #[inline]
    pub fn add(&mut self, u: u32, v: u32) {
        let s = self.slot[u as usize];
        let i = if s == NO_SLOT {
            let i = self.keys.len();
            self.slot[u as usize] = i as u32;
            self.keys.push(u);
            self.sets.push(NbSet::default());
            i
        } else {
            s as usize
        };
        self.sets[i].insert(v);
    }
}

impl std::ops::Index<&u32> for NodeNbs {
    type Output = NbSet;
    fn index(&self, c: &u32) -> &NbSet {
        self.get(c).expect("node on track")
    }
}

/// What the graphs of one planning share: the TS `ringCache` constructor argument (memo.rings,
/// `ringOf` by cell; the lists are only read) and the TS `railDryCacheMap` WeakMap entry of the
/// world (`getRailDeepDry`, read by graph-axis). Both pure caches.
#[derive(Debug, Default)]
pub struct RingCache {
    pub(crate) rings: RefCell<FxHashMap<u32, Rc<[u32]>>>,
    deep_dry: OnceCell<Vec<u8>>,
}

impl RingCache {
    /// `getRailDeepDry(state)`.
    pub fn deep_dry(&self, state: &WorldState) -> &[u8] {
        self.deep_dry.get_or_init(|| rail_deep_dry(state))
    }
}
