//! Not a port of a TS file: an indexed 4-ary min-heap of `(key, id)` with decrease-key, ordered
//! exactly like `MinHeap` (key, then id). Used in place of a lazy-deletion `MinHeap` in Dijkstra
//! searches whose step costs are checked non-negative (and not NaN) first: there every state's
//! non-stale pop comes in (dist, id) order and no settled state is ever improved, so popping each
//! state once at its final key visits the states in the same order with the same relaxations.

#[derive(Clone, Debug)]
pub struct IndexedHeap {
    keys: Vec<f64>,
    ids: Vec<u32>,
    /// Position of each id in the heap, or u32::MAX when absent.
    pos: Vec<u32>,
}

#[inline]
fn less(ka: f64, ia: u32, kb: f64, ib: u32) -> bool {
    ka < kb || (ka == kb && ia < ib)
}

impl IndexedHeap {
    pub fn new() -> Self {
        IndexedHeap { keys: Vec::new(), ids: Vec::new(), pos: Vec::new() }
    }

    /// Empties the heap and sizes it for ids `0..n`.
    pub fn reset(&mut self, n: usize) {
        for &id in &self.ids {
            self.pos[id as usize] = u32::MAX;
        }
        self.keys.clear();
        self.ids.clear();
        if self.pos.len() < n {
            self.pos.resize(n, u32::MAX);
        }
    }

    #[inline]
    pub fn is_empty(&self) -> bool {
        self.ids.is_empty()
    }

    /// Inserts `id` with `key`, or lowers its key when it is already in the heap.
    pub fn push_or_decrease(&mut self, id: u32, key: f64) {
        let p = self.pos[id as usize];
        let idx = if p == u32::MAX {
            self.keys.push(key);
            self.ids.push(id);
            self.keys.len() - 1
        } else {
            p as usize
        };
        self.sift_up(idx, id, key);
    }

    /// Inserts `id` with `key` if absent, or lowers its key only when `key` is strictly smaller
    /// than its current queued key (matches lazy `MinHeap` pop order even when non-decreasing keys
    /// can be pushed for an already-queued id).
    #[inline]
    pub fn push_min(&mut self, id: u32, key: f64) {
        let p = self.pos[id as usize];
        let idx = if p == u32::MAX {
            self.keys.push(key);
            self.ids.push(id);
            self.keys.len() - 1
        } else {
            let idx = p as usize;
            if key >= self.keys[idx] {
                return;
            }
            idx
        };
        self.sift_up(idx, id, key);
    }

    fn sift_up(&mut self, mut idx: usize, id: u32, key: f64) {
        while idx > 0 {
            let parent = (idx - 1) >> 2;
            let pk = self.keys[parent];
            let pi = self.ids[parent];
            if !less(key, id, pk, pi) {
                break;
            }
            self.keys[idx] = pk;
            self.ids[idx] = pi;
            self.pos[pi as usize] = idx as u32;
            idx = parent;
        }
        self.keys[idx] = key;
        self.ids[idx] = id;
        self.pos[id as usize] = idx as u32;
    }

    pub fn pop(&mut self) -> Option<(u32, f64)> {
        if self.ids.is_empty() {
            return None;
        }
        let top_id = self.ids[0];
        let top_key = self.keys[0];
        self.pos[top_id as usize] = u32::MAX;
        let last_id = self.ids.pop().unwrap();
        let last_key = self.keys.pop().unwrap();
        let len = self.ids.len();
        if len > 0 {
            let mut idx = 0usize;
            loop {
                let first = (idx << 2) + 1;
                if first >= len {
                    break;
                }
                let end = (first + 4).min(len);
                let mut best = first;
                let mut bk = self.keys[first];
                let mut bi = self.ids[first];
                for c in first + 1..end {
                    let ck = self.keys[c];
                    let ci = self.ids[c];
                    if less(ck, ci, bk, bi) {
                        best = c;
                        bk = ck;
                        bi = ci;
                    }
                }
                if !less(bk, bi, last_key, last_id) {
                    break;
                }
                self.keys[idx] = bk;
                self.ids[idx] = bi;
                self.pos[bi as usize] = idx as u32;
                idx = best;
            }
            self.keys[idx] = last_key;
            self.ids[idx] = last_id;
            self.pos[last_id as usize] = idx as u32;
        }
        Some((top_id, top_key))
    }
}

impl Default for IndexedHeap {
    fn default() -> Self {
        Self::new()
    }
}

/// The open set of an A*/Dijkstra search ported with a lazy-deletion `MinHeap`: either that heap,
/// or an [`IndexedHeap`] when the search's pushes only ever lower a queued id's key. Then the
/// lazy heap's live pops (the first pop of each id; later ones are stale and skipped by the search)
/// come in (key, id) order of the ids' current keys, which is the indexed heap's pop order, so the
/// search visits and relaxes the same states in the same order.
pub enum OpenSet<'h> {
    Lazy(crate::gen::min_heap::MinHeap),
    Indexed(&'h mut IndexedHeap),
}

impl OpenSet<'_> {
    #[inline]
    pub fn push(&mut self, id: u32, key: f64) {
        match self {
            OpenSet::Lazy(h) => h.push(id, key),
            OpenSet::Indexed(h) => h.push_or_decrease(id, key),
        }
    }

    #[inline]
    pub fn pop(&mut self) -> Option<(u32, f64)> {
        match self {
            OpenSet::Lazy(h) => h.pop(),
            OpenSet::Indexed(h) => h.pop(),
        }
    }
}
