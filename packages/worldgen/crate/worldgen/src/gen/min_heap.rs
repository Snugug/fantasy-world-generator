//! Port of packages/generator/src/min-heap.ts.
//!
//! Binary min-heap of `(id, key)` ordered by key, then id; same sift order and tie behaviour as the
//! TS class. The TS keeps ids and keys in two parallel typed arrays; here each slot holds both (one
//! cache line per step of a sift), with the same comparisons in the same order.

#[derive(Clone, Copy, Debug, Default)]
struct Slot {
    key: f64,
    id: u32,
}

#[derive(Clone, Debug, Default)]
pub struct MinHeap {
    slots: Vec<Slot>,
}

impl MinHeap {
    pub fn new() -> Self {
        Self::default()
    }

    /// `size`.
    #[inline]
    pub fn size(&self) -> usize {
        self.slots.len()
    }

    /// `clear()`.
    pub fn clear(&mut self) {
        self.slots.clear();
    }

    /// `push(id, key)`.
    pub fn push(&mut self, id: u32, key: f64) {
        let mut idx = self.slots.len();
        self.slots.push(Slot { key, id });
        while idx > 0 {
            let parent = (idx - 1) >> 1;
            let p = self.slots[parent];
            if key > p.key || (key == p.key && id >= p.id) {
                break;
            }
            self.slots[idx] = p;
            idx = parent;
        }
        self.slots[idx] = Slot { key, id };
    }

    /// `peekKey()` (NaN when empty).
    #[inline]
    pub fn peek_key(&self) -> f64 {
        match self.slots.first() {
            Some(s) => s.key,
            None => f64::NAN,
        }
    }

    /// `popId()` (-1 when empty).
    pub fn pop_id(&mut self) -> i64 {
        let n = self.slots.len();
        if n == 0 {
            return -1;
        }
        let top_id = self.slots[0].id;
        self.remove_top(n);
        top_id as i64
    }

    /// `pop()`: `(id, key)`.
    #[inline]
    pub fn pop(&mut self) -> Option<(u32, f64)> {
        let n = self.slots.len();
        if n == 0 {
            return None;
        }
        let top = self.slots[0];
        self.remove_top(n);
        Some((top.id, top.key))
    }

    fn remove_top(&mut self, n: usize) {
        let last = self.slots.pop().unwrap();
        if n > 1 {
            let len = n - 1;
            let slots = &mut self.slots[..len];
            let mut idx = 0usize;
            loop {
                let left = (idx << 1) + 1;
                if left >= len {
                    break;
                }
                let right = left + 1;
                let mut best = left;
                if right < len {
                    let l = slots[left];
                    let r = slots[right];
                    if r.key < l.key || (r.key == l.key && r.id < l.id) {
                        best = right;
                    }
                }
                let b = slots[best];
                if last.key < b.key || (last.key == b.key && last.id <= b.id) {
                    break;
                }
                slots[idx] = b;
                idx = best;
            }
            slots[idx] = last;
        }
    }
}
