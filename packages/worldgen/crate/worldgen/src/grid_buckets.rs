//! Items bucketed by grid cell in two flat arrays (the cells' starts and their items), built in
//! one count pass and one fill pass, instead of one growing `Vec` per cell.

/// The items of grid cell `ci` are `items[starts[ci]..starts[ci + 1]]`, in the order they were given.
pub(crate) struct GridBuckets<T> {
    starts: Vec<u32>,
    items: Vec<T>,
}

impl<T: Copy> GridBuckets<T> {
    /// Buckets the `(cell, item)` pairs that `pairs()` yields over `cells` cells; `pairs` is called
    /// twice (to count, then to fill) and must yield the same pairs both times.
    pub fn build<I: Iterator<Item = (usize, T)>>(cells: usize, pairs: impl Fn() -> I) -> Self {
        // Counted at `ci + 2`, so after the running sum `starts[ci + 1]` is where cell `ci` starts;
        // filling then advances it to where the cell ends, which is where cell `ci + 1` starts.
        let mut starts = vec![0u32; cells + 2];
        let mut first = None;
        for (ci, item) in pairs() {
            starts[ci + 2] += 1;
            first.get_or_insert(item);
        }
        for i in 2..cells + 2 {
            starts[i] += starts[i - 1];
        }
        let Some(first) = first else {
            starts.truncate(cells + 1);
            return Self { starts, items: Vec::new() };
        };
        let mut items = vec![first; starts[cells + 1] as usize];
        for (ci, item) in pairs() {
            let at = &mut starts[ci + 1];
            items[*at as usize] = item;
            *at += 1;
        }
        starts.truncate(cells + 1);
        Self { starts, items }
    }

    /// The items of cell `ci`.
    #[inline]
    pub fn of(&self, ci: usize) -> &[T] {
        &self.items[self.starts[ci] as usize..self.starts[ci + 1] as usize]
    }
}
