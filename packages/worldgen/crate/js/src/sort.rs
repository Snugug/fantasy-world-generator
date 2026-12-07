//! Exact port of V8 14.6 `Array.prototype.sort` (third_party/v8/builtins/array-sort.tq).
//!
//! The algorithm (TimSort: binary insertion sort for short runs, run detection,
//! galloping merges with a persistent `minGallop`) is reproduced step for step, so
//! for any comparator — including inconsistent, non-transitive or NaN-returning
//! ones — both the final order and the exact sequence of comparator calls match V8.
//!
//! The comparator returns a JS number. V8 converts NaN to +0 and then only ever
//! tests `order < 0`; `v < 0.0` is false for NaN and -0, so the raw value can be
//! tested directly.

use std::cmp::Ordering;

const MIN_GALLOP_WINS: usize = 7;

#[inline(always)]
fn lt<E: Copy, C: FnMut(E, E) -> f64>(cmp: &mut C, x: E, y: E) -> bool {
    cmp(x, y) < 0.0
}

struct State<'a, E: Copy, C: FnMut(E, E) -> f64> {
    work: &'a mut [E],
    temp: Vec<E>,
    cmp: C,
    min_gallop: usize,
    runs: Vec<(usize, usize)>, // (base, length)
}

impl<'a, E: Copy, C: FnMut(E, E) -> f64> State<'a, E, C> {
    /// `sortState.Compare(x, y) < 0`
    #[inline(always)]
    fn lt(&mut self, x: E, y: E) -> bool {
        (self.cmp)(x, y) < 0.0
    }

    fn binary_insertion_sort(&mut self, low: usize, start_arg: usize, high: usize) {
        let mut start = if low == start_arg { start_arg + 1 } else { start_arg };
        while start < high {
            let mut left = low;
            let mut right = start;
            let pivot = self.work[right];
            while left < right {
                let mid = left + ((right - left) >> 1);
                let m = self.work[mid];
                if self.lt(pivot, m) {
                    right = mid;
                } else {
                    left = mid + 1;
                }
            }
            self.work.copy_within(left..start, left + 1);
            self.work[left] = pivot;
            start += 1;
        }
    }

    fn count_and_make_run(&mut self, low_arg: usize, high: usize) -> usize {
        let low = low_arg + 1;
        if low == high {
            return 1;
        }
        let mut run_length = 2;
        let element_low = self.work[low];
        let element_low_pred = self.work[low - 1];
        let is_descending = self.lt(element_low, element_low_pred);
        let mut previous = element_low;
        let mut idx = low + 1;
        while idx < high {
            let current = self.work[idx];
            let less = self.lt(current, previous);
            if is_descending {
                if !less {
                    break;
                }
            } else if less {
                break;
            }
            previous = current;
            run_length += 1;
            idx += 1;
        }
        if is_descending {
            self.work[low_arg..low_arg + run_length].reverse();
        }
        run_length
    }

    /// GallopLeft over `array` (true = temp, false = work).
    #[inline(always)]
    fn gallop_left(&mut self, in_temp: bool, key: E, base: usize, length: usize, hint: usize) -> usize {
        let arr: &[E] = if in_temp { &self.temp } else { &*self.work };
        gallop_left_impl(arr, &mut self.cmp, key, base, length, hint)
    }

    #[inline(always)]
    fn gallop_right(&mut self, in_temp: bool, key: E, base: usize, length: usize, hint: usize) -> usize {
        let arr: &[E] = if in_temp { &self.temp } else { &*self.work };
        gallop_right_impl(arr, &mut self.cmp, key, base, length, hint)
    }

    fn merge_at(&mut self, i: usize) {
        let stack_size = self.runs.len();
        let (mut base_a, mut length_a) = self.runs[i];
        let (base_b, mut length_b) = self.runs[i + 1];
        self.runs[i].1 = length_a + length_b;
        if i + 3 == stack_size {
            self.runs[i + 1] = self.runs[i + 2];
        }
        self.runs.pop();

        let key_right = self.work[base_b];
        let k = self.gallop_right(false, key_right, base_a, length_a, 0);
        base_a += k;
        length_a -= k;
        if length_a == 0 {
            return;
        }
        let key_left = self.work[base_a + length_a - 1];
        length_b = self.gallop_left(false, key_left, base_b, length_b, length_b - 1);
        if length_b == 0 {
            return;
        }
        if length_a <= length_b {
            self.merge_low(base_a, length_a, base_b, length_b);
        } else {
            self.merge_high(base_a, length_a, base_b, length_b);
        }
    }

    fn merge_low(&mut self, base_a: usize, length_a_arg: usize, base_b: usize, length_b_arg: usize) {
        let mut length_a = length_a_arg;
        let mut length_b = length_b_arg;
        self.temp.clear();
        self.temp.extend_from_slice(&self.work[base_a..base_a + length_a]);

        let mut dest = base_a;
        let mut cursor_temp = 0usize;
        let mut cursor_b = base_b;

        self.work[dest] = self.work[cursor_b];
        dest += 1;
        cursor_b += 1;

        enum Exit {
            Succeed,
            CopyB,
        }
        let exit: Exit = 'outer: {
            length_b -= 1;
            if length_b == 0 {
                break 'outer Exit::Succeed;
            }
            if length_a == 1 {
                break 'outer Exit::CopyB;
            }
            let mut min_gallop = self.min_gallop;
            loop {
                let mut nof_wins_a: usize = 0;
                let mut nof_wins_b: usize = 0;
                loop {
                    let b = self.work[cursor_b];
                    let t = self.temp[cursor_temp];
                    if self.lt(b, t) {
                        self.work[dest] = self.work[cursor_b];
                        dest += 1;
                        cursor_b += 1;
                        nof_wins_b += 1;
                        length_b -= 1;
                        nof_wins_a = 0;
                        if length_b == 0 {
                            break 'outer Exit::Succeed;
                        }
                        if nof_wins_b >= min_gallop {
                            break;
                        }
                    } else {
                        self.work[dest] = self.temp[cursor_temp];
                        dest += 1;
                        cursor_temp += 1;
                        nof_wins_a += 1;
                        length_a -= 1;
                        nof_wins_b = 0;
                        if length_a == 1 {
                            break 'outer Exit::CopyB;
                        }
                        if nof_wins_a >= min_gallop {
                            break;
                        }
                    }
                }

                min_gallop += 1;
                let mut first_iteration = true;
                while nof_wins_a >= MIN_GALLOP_WINS || nof_wins_b >= MIN_GALLOP_WINS || first_iteration {
                    first_iteration = false;
                    min_gallop = if min_gallop > 1 { min_gallop - 1 } else { 1 };
                    self.min_gallop = min_gallop;

                    let key = self.work[cursor_b];
                    nof_wins_a = self.gallop_right(true, key, cursor_temp, length_a, 0);
                    if nof_wins_a > 0 {
                        self.work[dest..dest + nof_wins_a]
                            .copy_from_slice(&self.temp[cursor_temp..cursor_temp + nof_wins_a]);
                        dest += nof_wins_a;
                        cursor_temp += nof_wins_a;
                        length_a -= nof_wins_a;
                        if length_a == 1 {
                            break 'outer Exit::CopyB;
                        }
                        if length_a == 0 {
                            break 'outer Exit::Succeed;
                        }
                    }
                    self.work[dest] = self.work[cursor_b];
                    dest += 1;
                    cursor_b += 1;
                    length_b -= 1;
                    if length_b == 0 {
                        break 'outer Exit::Succeed;
                    }

                    let key = self.temp[cursor_temp];
                    nof_wins_b = self.gallop_left(false, key, cursor_b, length_b, 0);
                    if nof_wins_b > 0 {
                        self.work.copy_within(cursor_b..cursor_b + nof_wins_b, dest);
                        dest += nof_wins_b;
                        cursor_b += nof_wins_b;
                        length_b -= nof_wins_b;
                        if length_b == 0 {
                            break 'outer Exit::Succeed;
                        }
                    }
                    self.work[dest] = self.temp[cursor_temp];
                    dest += 1;
                    cursor_temp += 1;
                    length_a -= 1;
                    if length_a == 1 {
                        break 'outer Exit::CopyB;
                    }
                }
                min_gallop += 1;
                self.min_gallop = min_gallop;
            }
        };
        match exit {
            Exit::Succeed => {
                if length_a > 0 {
                    self.work[dest..dest + length_a]
                        .copy_from_slice(&self.temp[cursor_temp..cursor_temp + length_a]);
                }
            }
            Exit::CopyB => {
                self.work.copy_within(cursor_b..cursor_b + length_b, dest);
                self.work[dest + length_b] = self.temp[cursor_temp];
            }
        }
    }

    fn merge_high(&mut self, base_a: usize, length_a_arg: usize, base_b: usize, length_b_arg: usize) {
        // Signed cursors: they may legitimately step to -1 (one before the range).
        let mut length_a = length_a_arg as isize;
        let mut length_b = length_b_arg as isize;
        self.temp.clear();
        self.temp.extend_from_slice(&self.work[base_b..base_b + length_b_arg]);

        let mut dest: isize = (base_b + length_b_arg) as isize - 1;
        let mut cursor_temp: isize = length_b - 1;
        let mut cursor_a: isize = (base_a + length_a_arg) as isize - 1;

        self.work[dest as usize] = self.work[cursor_a as usize];
        dest -= 1;
        cursor_a -= 1;

        enum Exit {
            Succeed,
            CopyA,
        }
        let exit: Exit = 'outer: {
            length_a -= 1;
            if length_a == 0 {
                break 'outer Exit::Succeed;
            }
            if length_b == 1 {
                break 'outer Exit::CopyA;
            }
            let mut min_gallop = self.min_gallop;
            loop {
                let mut nof_wins_a: isize = 0;
                let mut nof_wins_b: isize = 0;
                loop {
                    let t = self.temp[cursor_temp as usize];
                    let a = self.work[cursor_a as usize];
                    if self.lt(t, a) {
                        self.work[dest as usize] = self.work[cursor_a as usize];
                        dest -= 1;
                        cursor_a -= 1;
                        nof_wins_a += 1;
                        length_a -= 1;
                        nof_wins_b = 0;
                        if length_a == 0 {
                            break 'outer Exit::Succeed;
                        }
                        if nof_wins_a as usize >= min_gallop {
                            break;
                        }
                    } else {
                        self.work[dest as usize] = self.temp[cursor_temp as usize];
                        dest -= 1;
                        cursor_temp -= 1;
                        nof_wins_b += 1;
                        length_b -= 1;
                        nof_wins_a = 0;
                        if length_b == 1 {
                            break 'outer Exit::CopyA;
                        }
                        if nof_wins_b as usize >= min_gallop {
                            break;
                        }
                    }
                }

                min_gallop += 1;
                let mut first_iteration = true;
                let mwins = MIN_GALLOP_WINS as isize;
                while nof_wins_a >= mwins || nof_wins_b >= mwins || first_iteration {
                    first_iteration = false;
                    min_gallop = if min_gallop > 1 { min_gallop - 1 } else { 1 };
                    self.min_gallop = min_gallop;

                    let key = self.temp[cursor_temp as usize];
                    let k = self.gallop_right(false, key, base_a, length_a as usize, length_a as usize - 1) as isize;
                    nof_wins_a = length_a - k;
                    if nof_wins_a > 0 {
                        dest -= nof_wins_a;
                        cursor_a -= nof_wins_a;
                        let src = (cursor_a + 1) as usize;
                        self.work.copy_within(src..src + nof_wins_a as usize, (dest + 1) as usize);
                        length_a -= nof_wins_a;
                        if length_a == 0 {
                            break 'outer Exit::Succeed;
                        }
                    }
                    self.work[dest as usize] = self.temp[cursor_temp as usize];
                    dest -= 1;
                    cursor_temp -= 1;
                    length_b -= 1;
                    if length_b == 1 {
                        break 'outer Exit::CopyA;
                    }

                    let key = self.work[cursor_a as usize];
                    let k = self.gallop_left(true, key, 0, length_b as usize, length_b as usize - 1) as isize;
                    nof_wins_b = length_b - k;
                    if nof_wins_b > 0 {
                        dest -= nof_wins_b;
                        cursor_temp -= nof_wins_b;
                        let src = (cursor_temp + 1) as usize;
                        let d = (dest + 1) as usize;
                        let n = nof_wins_b as usize;
                        self.work[d..d + n].copy_from_slice(&self.temp[src..src + n]);
                        length_b -= nof_wins_b;
                        if length_b == 1 {
                            break 'outer Exit::CopyA;
                        }
                        if length_b == 0 {
                            break 'outer Exit::Succeed;
                        }
                    }
                    self.work[dest as usize] = self.work[cursor_a as usize];
                    dest -= 1;
                    cursor_a -= 1;
                    length_a -= 1;
                    if length_a == 0 {
                        break 'outer Exit::Succeed;
                    }
                }
                min_gallop += 1;
                self.min_gallop = min_gallop;
            }
        };
        match exit {
            Exit::Succeed => {
                if length_b > 0 {
                    let n = length_b as usize;
                    let d = (dest - (length_b - 1)) as usize;
                    self.work[d..d + n].copy_from_slice(&self.temp[0..n]);
                }
            }
            Exit::CopyA => {
                dest -= length_a;
                cursor_a -= length_a;
                let src = (cursor_a + 1) as usize;
                self.work.copy_within(src..src + length_a as usize, (dest + 1) as usize);
                self.work[dest as usize] = self.temp[cursor_temp as usize];
            }
        }
    }

    fn run_invariant_established(&self, n: isize) -> bool {
        if n < 2 {
            return true;
        }
        let n = n as usize;
        self.runs[n - 2].1 > self.runs[n - 1].1 + self.runs[n].1
    }

    fn merge_collapse(&mut self) {
        while self.runs.len() > 1 {
            let mut n = self.runs.len() as isize - 2;
            if !self.run_invariant_established(n + 1) || !self.run_invariant_established(n) {
                // When n == 0 the invariant checks above are both true, so n >= 1 here.
                if self.runs[(n - 1) as usize].1 < self.runs[(n + 1) as usize].1 {
                    n -= 1;
                }
                self.merge_at(n as usize);
            } else if self.runs[n as usize].1 <= self.runs[(n + 1) as usize].1 {
                self.merge_at(n as usize);
            } else {
                break;
            }
        }
    }

    fn merge_force_collapse(&mut self) {
        while self.runs.len() > 1 {
            let mut n = self.runs.len() - 2;
            if n > 0 && self.runs[n - 1].1 < self.runs[n + 1].1 {
                n -= 1;
            }
            self.merge_at(n);
        }
    }

    fn tim_sort(&mut self, length: usize) {
        if length < 2 {
            return;
        }
        let mut remaining = length;
        let mut low = 0;
        let min_run = compute_min_run_length(remaining);
        while remaining != 0 {
            let mut current = self.count_and_make_run(low, low + remaining);
            if current < min_run {
                let forced = min_run.min(remaining);
                self.binary_insertion_sort(low, low + current, low + forced);
                current = forced;
            }
            self.runs.push((low, current));
            self.merge_collapse();
            low += current;
            remaining -= current;
        }
        self.merge_force_collapse();
    }
}

fn gallop_left_impl<E: Copy, C: FnMut(E, E) -> f64>(arr: &[E], cmp: &mut C, key: E, base: usize, length: usize, hint: usize) -> usize {
    let base = base as isize;
    let length = length as isize;
    let hint = hint as isize;
    let mut last_ofs: isize = 0;
    let mut offset: isize = 1;
    let base_hint = arr[(base + hint) as usize];
    if lt(cmp, base_hint, key) {
        let max_ofs = length - hint;
        while offset < max_ofs {
            let e = arr[(base + hint + offset) as usize];
            if !lt(cmp, e, key) {
                break;
            }
            last_ofs = offset;
            offset = (offset << 1) + 1;
            if offset <= 0 {
                offset = max_ofs;
            }
        }
        if offset > max_ofs {
            offset = max_ofs;
        }
        last_ofs += hint;
        offset += hint;
    } else {
        let max_ofs = hint + 1;
        while offset < max_ofs {
            let e = arr[(base + hint - offset) as usize];
            if lt(cmp, e, key) {
                break;
            }
            last_ofs = offset;
            offset = (offset << 1) + 1;
            if offset <= 0 {
                offset = max_ofs;
            }
        }
        if offset > max_ofs {
            offset = max_ofs;
        }
        let tmp = last_ofs;
        last_ofs = hint - offset;
        offset = hint - tmp;
    }
    last_ofs += 1;
    while last_ofs < offset {
        let m = last_ofs + ((offset - last_ofs) >> 1);
        let e = arr[(base + m) as usize];
        if lt(cmp, e, key) {
            last_ofs = m + 1;
        } else {
            offset = m;
        }
    }
    offset as usize
}

fn gallop_right_impl<E: Copy, C: FnMut(E, E) -> f64>(arr: &[E], cmp: &mut C, key: E, base: usize, length: usize, hint: usize) -> usize {
    let base = base as isize;
    let length = length as isize;
    let hint = hint as isize;
    let mut last_ofs: isize = 0;
    let mut offset: isize = 1;
    let base_hint = arr[(base + hint) as usize];
    if lt(cmp, key, base_hint) {
        let max_ofs = hint + 1;
        while offset < max_ofs {
            let e = arr[(base + hint - offset) as usize];
            if !lt(cmp, key, e) {
                break;
            }
            last_ofs = offset;
            offset = (offset << 1) + 1;
            if offset <= 0 {
                offset = max_ofs;
            }
        }
        if offset > max_ofs {
            offset = max_ofs;
        }
        let tmp = last_ofs;
        last_ofs = hint - offset;
        offset = hint - tmp;
    } else {
        let max_ofs = length - hint;
        while offset < max_ofs {
            let e = arr[(base + hint + offset) as usize];
            if lt(cmp, key, e) {
                break;
            }
            last_ofs = offset;
            offset = (offset << 1) + 1;
            if offset <= 0 {
                offset = max_ofs;
            }
        }
        if offset > max_ofs {
            offset = max_ofs;
        }
        last_ofs += hint;
        offset += hint;
    }
    last_ofs += 1;
    while last_ofs < offset {
        let m = last_ofs + ((offset - last_ofs) >> 1);
        let e = arr[(base + m) as usize];
        if lt(cmp, key, e) {
            offset = m;
        } else {
            last_ofs = m + 1;
        }
    }
    offset as usize
}

fn compute_min_run_length(n_arg: usize) -> usize {
    let mut n = n_arg;
    let mut r = 0;
    while n >= 64 {
        r |= n & 1;
        n >>= 1;
    }
    n + r
}

/// Sorts `work` (Copy elements, e.g. indices or plain numbers) exactly as V8 sorts
/// a JS array holding those elements with comparator `cmp`.
pub fn v8_sort_copy<E: Copy, C: FnMut(E, E) -> f64>(work: &mut [E], cmp: C) {
    let n = work.len();
    if n < 2 {
        return; // ArrayPrototypeSort: `if (len < 2) return obj;`
    }
    let mut st = State { work, temp: Vec::new(), cmp, min_gallop: MIN_GALLOP_WINS, runs: Vec::new() };
    if n < 8 {
        st.binary_insertion_sort(0, 0, n);
    } else {
        st.tim_sort(n);
    }
}

trait Idx: Copy {
    fn get(self) -> usize;
    fn put(i: usize) -> Self;
}
impl Idx for u32 {
    #[inline(always)]
    fn get(self) -> usize {
        self as usize
    }
    #[inline(always)]
    fn put(i: usize) -> Self {
        i as u32
    }
}
impl Idx for usize {
    #[inline(always)]
    fn get(self) -> usize {
        self
    }
    #[inline(always)]
    fn put(i: usize) -> Self {
        i
    }
}

/// Applies `perm` (new[k] = old[perm[k]]) to `v` in place by cycle-following swaps;
/// consumes `perm`.
fn apply_permutation<T, I: Idx>(v: &mut [T], perm: &mut [I]) {
    for start in 0..perm.len() {
        let mut j = start;
        let mut next = perm[j].get();
        if next == start {
            continue;
        }
        loop {
            perm[j] = I::put(j); // mark done
            if next == start {
                break;
            }
            v.swap(j, next);
            j = next;
            next = perm[j].get();
        }
    }
}

/// Applies `perm` (new[k] = old[perm[k]]) by gathering into a fresh buffer:
/// random reads, sequential writes. `perm` is verified to be a permutation first,
/// so every element is moved exactly once; no user code runs in between, so no
/// panic can observe the partially moved state.
fn gather_permutation<T>(v: &mut [T], perm: &[u32]) {
    let n = v.len();
    assert_eq!(perm.len(), n);
    let mut seen = vec![0u64; n.div_ceil(64)];
    for &p in perm {
        let p = p as usize;
        assert!(p < n);
        let (w, b) = (p >> 6, 1u64 << (p & 63));
        assert!(seen[w] & b == 0, "not a permutation");
        seen[w] |= b;
    }
    let mut out: Vec<T> = Vec::with_capacity(n);
    let src = v.as_ptr();
    let dst = out.as_mut_ptr();
    // SAFETY: perm is a verified permutation of 0..n, so each source slot is
    // read exactly once into a distinct destination slot; `out` has capacity n.
    // Afterwards the bytes are moved back into `v` and `out` is dropped with
    // length 0, so nothing is dropped twice.
    unsafe {
        for (k, &p) in perm.iter().enumerate() {
            std::ptr::copy_nonoverlapping(src.add(p as usize), dst.add(k), 1);
        }
        std::ptr::copy_nonoverlapping(dst, v.as_mut_ptr(), n);
    }
}

/// `arr.sort(cmp)` with exact V8 element order and comparator call sequence.
/// `cmp(a, b)` returns the JS comparator result (NaN is treated as +0).
pub fn sort_by<T, F: FnMut(&T, &T) -> f64>(v: &mut [T], mut cmp: F) {
    let n = v.len();
    if n < 2 {
        return;
    }
    let size = std::mem::size_of::<T>();
    if size != 0 && n <= u32::MAX as usize {
        // Sort references directly (no index indirection in the hot loop), then
        // recover each element's original index from its address.
        let perm: Vec<u32> = {
            let mut refs: Vec<&T> = v.iter().collect();
            v8_sort_copy(&mut refs, |a: &T, b: &T| cmp(a, b));
            let base = v.as_ptr() as usize;
            refs.iter().map(|r| ((*r as *const T as usize - base) / size) as u32).collect()
        };
        gather_permutation(v, &perm);
    } else {
        let mut idx: Vec<usize> = (0..n).collect();
        {
            let vr: &[T] = v;
            v8_sort_copy(&mut idx, |a: usize, b: usize| cmp(&vr[a], &vr[b]));
        }
        apply_permutation(v, &mut idx);
    }
}

/// `[...numbers].sort()` — default comparator (compare `String(x)`).
pub fn sort_default_f64(v: &mut [f64]) {
    if v.len() < 2 {
        return;
    }
    let keys: Vec<String> = v.iter().map(|&x| crate::num::number_to_string(x)).collect();
    // Number strings are ASCII, so byte order == UTF-16 code-unit order.
    let mut idx: Vec<u32> = (0..v.len() as u32).collect();
    v8_sort_copy(&mut idx, |a: u32, b: u32| match keys[a as usize].as_bytes().cmp(keys[b as usize].as_bytes()) {
        Ordering::Less => -1.0,
        Ordering::Equal => 0.0,
        Ordering::Greater => 1.0,
    });
    let orig: Vec<f64> = v.to_vec();
    for (k, &i) in idx.iter().enumerate() {
        v[k] = orig[i as usize];
    }
}

/// `[...strings].sort()` — default comparator (UTF-16 code-unit order).
pub fn sort_default_str<S: AsRef<str>>(v: &mut [S]) {
    sort_by(v, |a, b| match cmp_str_js(a.as_ref(), b.as_ref()) {
        Ordering::Less => -1.0,
        Ordering::Equal => 0.0,
        Ordering::Greater => 1.0,
    });
}

#[inline]
fn utf16_units(c: char) -> (u32, u32) {
    let c = c as u32;
    if c >= 0x10000 {
        let c = c - 0x10000;
        (0xD800 + (c >> 10), 0xDC00 + (c & 0x3FF))
    } else {
        (c, 0)
    }
}

/// JS string comparison (`a < b`): lexicographic over UTF-16 code units.
pub fn cmp_str_js(a: &str, b: &str) -> Ordering {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    let common = ab.iter().zip(bb.iter()).take_while(|(x, y)| x == y).count();
    if common == ab.len() || common == bb.len() {
        return ab.len().cmp(&bb.len());
    }
    // Back up to the start of the differing character (same in both, since the
    // prefixes are byte-identical).
    let mut p = common;
    while p > 0 && (ab[p] & 0xC0) == 0x80 {
        p -= 1;
    }
    let ca = a[p..].chars().next().unwrap();
    let cb = b[p..].chars().next().unwrap();
    // UTF-8 byte order equals code-point order; code-unit order differs only
    // when an astral char is compared with U+E000..U+FFFF.
    utf16_units(ca).cmp(&utf16_units(cb))
}
