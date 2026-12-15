//! 512×512 virtual spatial hash grid storing active reflex vertices with O(1) insert/remove.

use super::{Node, NONE};

pub(super) const GRID_DIM: usize = 128;

pub(super) struct Grid {
    pub min_x: f64,
    pub min_y: f64,
    pub inv_x: f64,
    pub inv_y: f64,
    pub mask: usize,
    pub heads: Vec<usize>,
    pub used_buckets: Vec<u32>,
}

impl Grid {
    pub fn new(min_x: f64, min_y: f64, inv_x: f64, inv_y: f64, n_verts: usize) -> Self {
        let cap = (n_verts * 2).next_power_of_two().clamp(1024, 32768);
        Self {
            min_x,
            min_y,
            inv_x,
            inv_y,
            mask: cap - 1,
            heads: vec![NONE; cap],
            used_buckets: Vec::with_capacity(n_verts.min(cap)),
        }
    }

    #[inline]
    pub fn cell_xy(&self, x: f64, y: f64) -> (usize, usize) {
        let cx = (((x - self.min_x) * self.inv_x) as isize).clamp(0, (GRID_DIM - 1) as isize) as usize;
        let cy = (((y - self.min_y) * self.inv_y) as isize).clamp(0, (GRID_DIM - 1) as isize) as usize;
        (cx, cy)
    }

    #[inline]
    pub fn bucket_of(&self, cx: usize, cy: usize) -> usize {
        (cx.wrapping_mul(73_856_093) ^ cy.wrapping_mul(19_349_663)) & self.mask
    }

    pub fn clear(&mut self, nodes: &mut [Node]) {
        for &b in &self.used_buckets {
            let mut p = self.heads[b as usize];
            while p != NONE {
                let nxt = nodes[p].next_g;
                nodes[p].bucket = u32::MAX;
                nodes[p].prev_g = NONE;
                nodes[p].next_g = NONE;
                p = nxt;
            }
            self.heads[b as usize] = NONE;
        }
        self.used_buckets.clear();
    }

    #[inline]
    pub fn insert(&mut self, nodes: &mut [Node], p: usize) {
        if nodes[p].bucket != u32::MAX {
            return;
        }
        let (cx, cy) = self.cell_xy(nodes[p].x, nodes[p].y);
        let b = self.bucket_of(cx, cy);
        let old_head = self.heads[b];
        if old_head == NONE {
            self.used_buckets.push(b as u32);
        } else {
            nodes[old_head].prev_g = p;
        }
        nodes[p].bucket = b as u32;
        nodes[p].prev_g = NONE;
        nodes[p].next_g = old_head;
        self.heads[b] = p;
    }

    #[inline]
    pub fn remove(&mut self, nodes: &mut [Node], p: usize) {
        let b = nodes[p].bucket;
        if b == u32::MAX {
            return;
        }
        let prev_g = nodes[p].prev_g;
        let next_g = nodes[p].next_g;
        if prev_g != NONE {
            nodes[prev_g].next_g = next_g;
        } else {
            self.heads[b as usize] = next_g;
        }
        if next_g != NONE {
            nodes[next_g].prev_g = prev_g;
        }
        nodes[p].bucket = u32::MAX;
        nodes[p].prev_g = NONE;
        nodes[p].next_g = NONE;
    }
}
