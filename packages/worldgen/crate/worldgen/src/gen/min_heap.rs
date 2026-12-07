//! Port of packages/generator/src/min-heap.ts.
//!
//! Binary min-heap of `(id, key)` ordered by key, then id; same sift order and tie behaviour as the
//! TS class.

#[derive(Clone, Debug, Default)]
pub struct MinHeap {
    ids: Vec<u32>,
    keys: Vec<f64>,
}

impl MinHeap {
    pub fn new() -> Self {
        Self::default()
    }

    /// `size`.
    #[inline]
    pub fn size(&self) -> usize {
        self.ids.len()
    }

    /// `clear()`.
    pub fn clear(&mut self) {
        self.ids.clear();
        self.keys.clear();
    }

    /// `push(id, key)`.
    pub fn push(&mut self, id: u32, key: f64) {
        let mut idx = self.ids.len();
        self.ids.push(id);
        self.keys.push(key);
        while idx > 0 {
            let parent = (idx - 1) >> 1;
            let p_key = self.keys[parent];
            let p_id = self.ids[parent];
            if key > p_key || (key == p_key && id >= p_id) {
                break;
            }
            self.ids[idx] = p_id;
            self.keys[idx] = p_key;
            idx = parent;
        }
        self.ids[idx] = id;
        self.keys[idx] = key;
    }

    /// `peekKey()` (NaN when empty).
    #[inline]
    pub fn peek_key(&self) -> f64 {
        if !self.keys.is_empty() {
            self.keys[0]
        } else {
            f64::NAN
        }
    }

    /// `popId()` (-1 when empty).
    pub fn pop_id(&mut self) -> i64 {
        let n = self.ids.len();
        if n == 0 {
            return -1;
        }
        let top_id = self.ids[0];
        self.remove_top(n);
        top_id as i64
    }

    /// `pop()`: `(id, key)`.
    pub fn pop(&mut self) -> Option<(u32, f64)> {
        let n = self.ids.len();
        if n == 0 {
            return None;
        }
        let top_id = self.ids[0];
        let top_key = self.keys[0];
        self.remove_top(n);
        Some((top_id, top_key))
    }

    fn remove_top(&mut self, n: usize) {
        let last_id = self.ids.pop().unwrap();
        let last_key = self.keys.pop().unwrap();
        if n > 1 {
            let len = n - 1;
            let mut idx = 0usize;
            loop {
                let left = (idx << 1) + 1;
                if left >= len {
                    break;
                }
                let right = left + 1;
                let mut best = left;
                if right < len {
                    let l_key = self.keys[left];
                    let r_key = self.keys[right];
                    if r_key < l_key || (r_key == l_key && self.ids[right] < self.ids[left]) {
                        best = right;
                    }
                }
                let b_key = self.keys[best];
                let b_id = self.ids[best];
                if last_key < b_key || (last_key == b_key && last_id <= b_id) {
                    break;
                }
                self.ids[idx] = b_id;
                self.keys[idx] = b_key;
                idx = best;
            }
            self.ids[idx] = last_id;
            self.keys[idx] = last_key;
        }
    }
}
