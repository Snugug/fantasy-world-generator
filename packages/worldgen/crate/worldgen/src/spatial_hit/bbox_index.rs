//! Packed Sort-Tile-Recursive (STR) static R-tree mirroring `StaticBBoxIndex` in
//! `packages/tiles/src/spatial-index/bbox-index.ts`.

const NODE_SIZE: usize = 16;

#[derive(Clone, Debug)]
pub struct IndexedItem<T> {
    pub min_x: f64,
    pub min_y: f64,
    pub max_x: f64,
    pub max_y: f64,
    pub value: T,
}

#[derive(Clone, Copy)]
struct StrNodeRange {
    min_x: f64,
    min_y: f64,
    max_x: f64,
    max_y: f64,
    start: u32,
    end: u32,
}

fn sort_items_str<T>(mut items: Vec<IndexedItem<T>>) -> Vec<IndexedItem<T>> {
    if items.len() <= NODE_SIZE {
        return items;
    }
    items.sort_by(|a, b| (a.min_x + a.max_x).total_cmp(&(b.min_x + b.max_x)));
    let leaf_count = items.len().div_ceil(NODE_SIZE);
    let slice_count = (leaf_count as f64).sqrt().ceil() as usize;
    let slice_size = (slice_count.max(1)) * NODE_SIZE;
    let mut start = 0;
    while start < items.len() {
        let end = (start + slice_size).min(items.len());
        items[start..end].sort_by(|a, b| (a.min_y + a.max_y).total_cmp(&(b.min_y + b.max_y)));
        start = end;
    }
    items
}

fn pack_leaf_ranges<T>(items: &[IndexedItem<T>]) -> Vec<StrNodeRange> {
    let mut leaves = Vec::with_capacity(items.len().div_ceil(NODE_SIZE));
    let mut start = 0;
    while start < items.len() {
        let end = (start + NODE_SIZE).min(items.len());
        let (mut min_x, mut min_y, mut max_x, mut max_y) =
            (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
        for item in &items[start..end] {
            if item.min_x < min_x { min_x = item.min_x; }
            if item.min_y < min_y { min_y = item.min_y; }
            if item.max_x > max_x { max_x = item.max_x; }
            if item.max_y > max_y { max_y = item.max_y; }
        }
        leaves.push(StrNodeRange { min_x, min_y, max_x, max_y, start: start as u32, end: end as u32 });
        start = end;
    }
    leaves
}

fn pack_parent_level(prev: &[StrNodeRange], prev_offset: usize) -> Vec<StrNodeRange> {
    let mut parents = Vec::with_capacity(prev.len().div_ceil(NODE_SIZE));
    let mut start = 0;
    while start < prev.len() {
        let end = (start + NODE_SIZE).min(prev.len());
        let (mut min_x, mut min_y, mut max_x, mut max_y) =
            (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
        for c in &prev[start..end] {
            if c.min_x < min_x { min_x = c.min_x; }
            if c.min_y < min_y { min_y = c.min_y; }
            if c.max_x > max_x { max_x = c.max_x; }
            if c.max_y > max_y { max_y = c.max_y; }
        }
        parents.push(StrNodeRange {
            min_x,
            min_y,
            max_x,
            max_y,
            start: (prev_offset + start) as u32,
            end: (prev_offset + end) as u32,
        });
        start = end;
    }
    parents
}

/// Bulk-loaded, read-only flat STR R-tree for fast axis-aligned bbox queries.
pub struct StaticBBoxIndex<T> {
    items: Vec<IndexedItem<T>>,
    boxes: Vec<[f64; 4]>,
    child_start: Vec<u32>,
    child_end: Vec<u32>,
    leaf_count: usize,
    root_idx: Option<usize>,
}

impl<T> StaticBBoxIndex<T> {
    pub fn empty() -> Self {
        Self {
            items: Vec::new(),
            boxes: Vec::new(),
            child_start: Vec::new(),
            child_end: Vec::new(),
            leaf_count: 0,
            root_idx: None,
        }
    }

    pub fn build(items: Vec<IndexedItem<T>>) -> Self {
        if items.is_empty() {
            return Self::empty();
        }
        let sorted = sort_items_str(items);
        let leaves = pack_leaf_ranges(&sorted);
        let leaf_count = leaves.len();
        let mut all_nodes = leaves.clone();
        let mut level = leaves;
        let mut level_offset = 0usize;
        while level.len() > 1 {
            let next = pack_parent_level(&level, level_offset);
            level_offset = all_nodes.len();
            all_nodes.extend_from_slice(&next);
            level = next;
        }
        let n = all_nodes.len();
        let mut boxes = Vec::with_capacity(n);
        let mut child_start = Vec::with_capacity(n);
        let mut child_end = Vec::with_capacity(n);
        for node in &all_nodes {
            boxes.push([node.min_x, node.min_y, node.max_x, node.max_y]);
            child_start.push(node.start);
            child_end.push(node.end);
        }
        Self {
            items: sorted,
            boxes,
            child_start,
            child_end,
            leaf_count,
            root_idx: Some(n - 1),
        }
    }

    pub fn search_each(&self, min_x: f64, min_y: f64, max_x: f64, max_y: f64, mut f: impl FnMut(&T)) {
        let Some(root) = self.root_idx else { return };
        let rb = self.boxes[root];
        if max_x < rb[0] || min_x > rb[2] || max_y < rb[1] || min_y > rb[3] {
            return;
        }
        let mut stack = Vec::with_capacity(32);
        stack.push(root);
        while let Some(idx) = stack.pop() {
            let start = self.child_start[idx] as usize;
            let end = self.child_end[idx] as usize;
            if idx < self.leaf_count {
                for item in &self.items[start..end] {
                    if max_x >= item.min_x && min_x <= item.max_x && max_y >= item.min_y && min_y <= item.max_y {
                        f(&item.value);
                    }
                }
            } else {
                for (c, cb) in self.boxes.iter().enumerate().take(end).skip(start) {
                    if max_x >= cb[0] && min_x <= cb[2] && max_y >= cb[1] && min_y <= cb[3] {
                        stack.push(c);
                    }
                }
            }
        }
    }

    pub fn search_any(&self, min_x: f64, min_y: f64, max_x: f64, max_y: f64, mut pred: impl FnMut(&T) -> bool) -> bool {
        let Some(root) = self.root_idx else { return false };
        let rb = self.boxes[root];
        if max_x < rb[0] || min_x > rb[2] || max_y < rb[1] || min_y > rb[3] {
            return false;
        }
        let mut stack = Vec::with_capacity(32);
        stack.push(root);
        while let Some(idx) = stack.pop() {
            let start = self.child_start[idx] as usize;
            let end = self.child_end[idx] as usize;
            if idx < self.leaf_count {
                for item in &self.items[start..end] {
                    if max_x >= item.min_x
                        && min_x <= item.max_x
                        && max_y >= item.min_y
                        && min_y <= item.max_y
                        && pred(&item.value)
                    {
                        return true;
                    }
                }
            } else {
                for (c, cb) in self.boxes.iter().enumerate().take(end).skip(start) {
                    if max_x >= cb[0] && min_x <= cb[2] && max_y >= cb[1] && min_y <= cb[3] {
                        stack.push(c);
                    }
                }
            }
        }
        false
    }
}
