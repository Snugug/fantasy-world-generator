//! Flat-arena Rust port of Mapbox Earcut (2D polygon triangulation with holes) accelerated by a
//! 512×512 virtual hashed grid of active reflex vertices (O(1) insert/remove on ear clip).

mod ear;
mod grid;
mod holes;
#[cfg(test)]
mod tests;

use ear::{cure_local_intersections, is_ear_grid, is_ear_plain, point_in_triangle};
use grid::{Grid, GRID_DIM};
use holes::{eliminate_holes, index_grid, split_earcut};

pub(in crate::earcut) const NONE: usize = usize::MAX;

#[derive(Clone, Copy)]
pub(in crate::earcut) struct Node {
    pub i: u32,
    pub x: f64,
    pub y: f64,
    pub prev: usize,
    pub next: usize,
    pub bucket: u32,
    pub prev_g: usize,
    pub next_g: usize,
    pub steiner: bool,
}

pub(in crate::earcut) struct Arena {
    pub nodes: Vec<Node>,
    pub grid: Option<Grid>,
}

impl Arena {
    pub fn with_capacity(cap: usize) -> Self {
        Self { nodes: Vec::with_capacity(cap), grid: None }
    }

    #[inline]
    pub fn alloc(&mut self, i: u32, x: f64, y: f64) -> usize {
        let idx = self.nodes.len();
        self.nodes.push(Node {
            i,
            x,
            y,
            prev: NONE,
            next: NONE,
            bucket: u32::MAX,
            prev_g: NONE,
            next_g: NONE,
            steiner: false,
        });
        idx
    }

    #[inline]
    pub fn insert_node(&mut self, i: u32, x: f64, y: f64, last: usize) -> usize {
        let p = self.alloc(i, x, y);
        if last == NONE {
            self.nodes[p].prev = p;
            self.nodes[p].next = p;
        } else {
            let next = self.nodes[last].next;
            self.nodes[p].next = next;
            self.nodes[p].prev = last;
            self.nodes[next].prev = p;
            self.nodes[last].next = p;
        }
        p
    }

    #[inline]
    pub fn remove_node(&mut self, p: usize) {
        let prev = self.nodes[p].prev;
        let next = self.nodes[p].next;
        self.nodes[next].prev = prev;
        self.nodes[prev].next = next;
        if let Some(grid) = &mut self.grid {
            grid.remove(&mut self.nodes, p);
        }
    }

    #[inline]
    pub fn update_reflex(&mut self, p: usize) {
        if self.grid.is_none() {
            return;
        }
        let is_reflex = self.area(self.nodes[p].prev, p, self.nodes[p].next) >= 0.0;
        let in_grid = self.nodes[p].bucket != u32::MAX;
        if is_reflex && !in_grid {
            if let Some(grid) = &mut self.grid {
                grid.insert(&mut self.nodes, p);
            }
        } else if !is_reflex && in_grid {
            if let Some(grid) = &mut self.grid {
                grid.remove(&mut self.nodes, p);
            }
        }
    }

    #[inline]
    pub fn equals(&self, a: usize, b: usize) -> bool {
        self.nodes[a].x == self.nodes[b].x && self.nodes[a].y == self.nodes[b].y
    }

    #[inline]
    pub fn area(&self, p: usize, q: usize, r: usize) -> f64 {
        let (pn, qn, rn) = (&self.nodes[p], &self.nodes[q], &self.nodes[r]);
        (qn.y - pn.y) * (rn.x - qn.x) - (qn.x - pn.x) * (rn.y - qn.y)
    }

    pub fn linked_list(&mut self, coords: &[f64], start: usize, end: usize, clockwise: bool) -> usize {
        let mut last = NONE;
        if clockwise == (signed_area(coords, start, end) > 0.0) {
            let mut i = start;
            while i < end {
                last = self.insert_node((i >> 1) as u32, coords[i], coords[i + 1], last);
                i += 2;
            }
        } else {
            let mut i = end;
            while i > start {
                i -= 2;
                last = self.insert_node((i >> 1) as u32, coords[i], coords[i + 1], last);
            }
        }
        if last != NONE && self.equals(last, self.nodes[last].next) {
            self.remove_node(last);
            last = self.nodes[last].next;
        }
        last
    }

    pub fn filter_points(&mut self, start: usize, mut end: usize) -> usize {
        if start == NONE {
            return NONE;
        }
        if end == NONE {
            end = start;
        }
        let mut p = start;
        let mut again;
        loop {
            again = false;
            let next = self.nodes[p].next;
            let prev = self.nodes[p].prev;
            if !self.nodes[p].steiner && (self.equals(p, next) || self.area(prev, p, next) == 0.0) {
                self.remove_node(p);
                self.update_reflex(prev);
                self.update_reflex(next);
                p = prev;
                end = prev;
                if p == self.nodes[p].next {
                    break;
                }
                again = true;
            } else {
                p = next;
            }
            if !again && p == end {
                break;
            }
        }
        end
    }

    pub fn split_polygon(&mut self, a: usize, b: usize) -> usize {
        let a2 = self.alloc(self.nodes[a].i, self.nodes[a].x, self.nodes[a].y);
        let b2 = self.alloc(self.nodes[b].i, self.nodes[b].x, self.nodes[b].y);
        let an = self.nodes[a].next;
        let bp = self.nodes[b].prev;
        self.nodes[a].next = b;
        self.nodes[b].prev = a;
        self.nodes[a2].next = an;
        self.nodes[an].prev = a2;
        self.nodes[b2].next = a2;
        self.nodes[a2].prev = b2;
        self.nodes[bp].next = b2;
        self.nodes[b2].prev = bp;
        b2
    }
}

/// Triangulates a 2D polygon (with optional hole vertex indices) into flat triangle vertex indices.
pub fn earcut_2d(coords: &[f64], hole_indices: &[u32]) -> Vec<u32> {
    let has_holes = !hole_indices.is_empty();
    let outer_len = if has_holes { (hole_indices[0] as usize) * 2 } else { coords.len() };
    if outer_len < 6 || coords.len() < outer_len {
        return Vec::new();
    }
    let n_verts = coords.len() >> 1;
    let mut arena = Arena::with_capacity(n_verts + 16);
    let mut outer_node = arena.linked_list(coords, 0, outer_len, true);
    let mut triangles = Vec::with_capacity(coords.len());
    if outer_node == NONE || arena.nodes[outer_node].next == arena.nodes[outer_node].prev {
        return triangles;
    }
    if has_holes {
        outer_node = eliminate_holes(&mut arena, coords, hole_indices, outer_node);
    }

    if coords.len() > 160 {
        let mut min_x = coords[0];
        let mut min_y = coords[1];
        let mut max_x = min_x;
        let mut max_y = min_y;
        let mut i = 2;
        while i < outer_len {
            let x = coords[i];
            let y = coords[i + 1];
            if x < min_x { min_x = x; }
            if y < min_y { min_y = y; }
            if x > max_x { max_x = x; }
            if y > max_y { max_y = y; }
            i += 2;
        }
        let dx = max_x - min_x;
        let dy = max_y - min_y;
        if dx > 0.0 || dy > 0.0 {
            let inv_x = if dx > 0.0 { (GRID_DIM as f64 - 1e-6) / dx } else { 0.0 };
            let inv_y = if dy > 0.0 { (GRID_DIM as f64 - 1e-6) / dy } else { 0.0 };
            arena.grid = Some(Grid::new(min_x, min_y, inv_x, inv_y, n_verts));
        }
    }

    earcut_linked(&mut arena, outer_node, &mut triangles, 0);
    triangles
}

pub(in crate::earcut) fn earcut_linked(arena: &mut Arena, mut ear: usize, triangles: &mut Vec<u32>, pass: u8) {
    if ear == NONE {
        return;
    }
    if pass == 0 && arena.grid.is_some() {
        index_grid(arena, ear);
    }
    let mut stop = ear;
    while arena.nodes[ear].prev != arena.nodes[ear].next {
        let prev = arena.nodes[ear].prev;
        let next = arena.nodes[ear].next;
        let is_ear = if arena.grid.is_some() {
            is_ear_grid(arena, ear)
        } else {
            is_ear_plain(arena, ear)
        };
        if is_ear {
            triangles.push(arena.nodes[prev].i);
            triangles.push(arena.nodes[ear].i);
            triangles.push(arena.nodes[next].i);
            arena.remove_node(ear);
            arena.update_reflex(prev);
            arena.update_reflex(next);
            ear = next;
            stop = next;
            continue;
        }
        ear = next;
        if ear == stop {
            if pass == 0 {
                let filtered = arena.filter_points(ear, NONE);
                earcut_linked(arena, filtered, triangles, 1);
            } else if pass == 1 {
                let filtered = arena.filter_points(ear, NONE);
                ear = cure_local_intersections(arena, filtered, triangles);
                earcut_linked(arena, ear, triangles, 2);
            } else if pass == 2 {
                split_earcut(arena, ear, triangles);
            }
            break;
        }
    }
}

#[inline]
fn signed_area(coords: &[f64], start: usize, end: usize) -> f64 {
    let mut sum = 0.0;
    let mut j = end - 2;
    let mut i = start;
    while i < end {
        sum += (coords[j] - coords[i]) * (coords[i + 1] + coords[j + 1]);
        j = i;
        i += 2;
    }
    sum
}
