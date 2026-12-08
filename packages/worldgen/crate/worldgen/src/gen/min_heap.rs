//! Port of packages/generator/src/min-heap.ts.
//!
//! Binary min-heap of `(id, key)` ordered by key, then id; same sift order and tie behaviour as the
//! TS class. (The TS keeps ids and keys in two parallel typed arrays; here each slot holds both, so a
//! sift touches one cache line per level. The comparisons and moves are the TS ones.)

#[derive(Clone, Copy, Debug)]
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
    #[inline]
    pub fn push(&mut self, id: u32, key: f64) {
        let mut idx = self.slots.len();
        self.slots.push(Slot { key, id });
        let s = &mut self.slots[..];
        while idx > 0 {
            let parent = (idx - 1) >> 1;
            let p = s[parent];
            if key > p.key || (key == p.key && id >= p.id) {
                break;
            }
            s[idx] = p;
            idx = parent;
        }
        s[idx] = Slot { key, id };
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
    #[inline]
    pub fn pop_id(&mut self) -> i64 {
        if self.slots.is_empty() {
            return -1;
        }
        let top_id = self.slots[0].id;
        self.remove_top();
        top_id as i64
    }

    /// `pop()`: `(id, key)`.
    #[inline]
    pub fn pop(&mut self) -> Option<(u32, f64)> {
        let top = *self.slots.first()?;
        self.remove_top();
        Some((top.id, top.key))
    }

    #[inline]
    fn remove_top(&mut self) {
        let last = self.slots.pop().unwrap();
        let len = self.slots.len();
        if len == 0 {
            return;
        }
        let s = &mut self.slots[..];
        let mut idx = 0usize;
        loop {
            let left = (idx << 1) + 1;
            if left >= len {
                break;
            }
            let right = left + 1;
            let mut best = left;
            let mut b = s[left];
            if right < len {
                let r = s[right];
                if r.key < b.key || (r.key == b.key && r.id < b.id) {
                    best = right;
                    b = r;
                }
            }
            if last.key < b.key || (last.key == b.key && last.id <= b.id) {
                break;
            }
            s[idx] = b;
            idx = best;
        }
        s[idx] = last;
    }
}
