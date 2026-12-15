//! Ear predicates (`is_ear_plain`, `is_ear_grid`) and local intersection curing.

use super::{holes, Arena, NONE};

#[inline]
pub(super) fn point_in_triangle(ax: f64, ay: f64, bx: f64, by: f64, cx: f64, cy: f64, px: f64, py: f64) -> bool {
    (cx - px) * (ay - py) >= (ax - px) * (cy - py)
        && (ax - px) * (by - py) >= (bx - px) * (ay - py)
        && (bx - px) * (cy - py) >= (cx - px) * (by - py)
}

pub(super) fn is_ear_plain(arena: &Arena, ear: usize) -> bool {
    let a = arena.nodes[ear].prev;
    let b = ear;
    let c = arena.nodes[ear].next;
    if arena.area(a, b, c) >= 0.0 {
        return false;
    }
    let (ax, ay) = (arena.nodes[a].x, arena.nodes[a].y);
    let (bx, by) = (arena.nodes[b].x, arena.nodes[b].y);
    let (cx, cy) = (arena.nodes[c].x, arena.nodes[c].y);
    let x0 = ax.min(bx).min(cx);
    let y0 = ay.min(by).min(cy);
    let x1 = ax.max(bx).max(cx);
    let y1 = ay.max(by).max(cy);
    let mut p = arena.nodes[c].next;
    while p != a {
        let pn = &arena.nodes[p];
        if pn.x >= x0 && pn.x <= x1 && pn.y >= y0 && pn.y <= y1
            && point_in_triangle(ax, ay, bx, by, cx, cy, pn.x, pn.y)
            && arena.area(pn.prev, p, pn.next) >= 0.0
        {
            return false;
        }
        p = pn.next;
    }
    true
}

pub(super) fn is_ear_grid(arena: &Arena, ear: usize) -> bool {
    let nodes = &arena.nodes;
    let a = nodes[ear].prev;
    let b = ear;
    let c = nodes[ear].next;
    let (ax, ay) = (nodes[a].x, nodes[a].y);
    let (bx, by) = (nodes[b].x, nodes[b].y);
    let (cx, cy) = (nodes[c].x, nodes[c].y);
    if (by - ay) * (cx - bx) - (bx - ax) * (cy - by) >= 0.0 {
        return false;
    }
    let grid = arena.grid.as_ref().unwrap();
    let x0 = ax.min(bx).min(cx);
    let y0 = ay.min(by).min(cy);
    let x1 = ax.max(bx).max(cx);
    let y1 = ay.max(by).max(cy);
    let (gx0, gy0) = grid.cell_xy(x0, y0);
    let (gx1, gy1) = grid.cell_xy(x1, y1);
    if (gx1 - gx0 + 1) * (gy1 - gy0 + 1) > 512 {
        return is_ear_plain(arena, ear);
    }
    for gy in gy0..=gy1 {
        let hy = gy.wrapping_mul(19_349_663);
        for gx in gx0..=gx1 {
            let bucket = (gx.wrapping_mul(73_856_093) ^ hy) & grid.mask;
            let mut p = grid.heads[bucket];
            while p != NONE {
                let pn = &nodes[p];
                if pn.x >= x0
                    && pn.x <= x1
                    && pn.y >= y0
                    && pn.y <= y1
                    && p != a
                    && p != b
                    && p != c
                    && point_in_triangle(ax, ay, bx, by, cx, cy, pn.x, pn.y)
                {
                    return false;
                }
                p = pn.next_g;
            }
        }
    }
    true
}

pub(super) fn cure_local_intersections(arena: &mut Arena, mut start: usize, triangles: &mut Vec<u32>) -> usize {
    if start == NONE {
        return NONE;
    }
    let mut p = start;
    loop {
        let a = arena.nodes[p].prev;
        let b = arena.nodes[arena.nodes[p].next].next;
        if !arena.equals(a, b)
            && holes::intersects(arena, a, p, arena.nodes[p].next, b)
            && holes::locally_inside(arena, a, b)
            && holes::locally_inside(arena, b, a)
        {
            triangles.push(arena.nodes[a].i);
            triangles.push(arena.nodes[p].i);
            triangles.push(arena.nodes[b].i);
            let pn = arena.nodes[p].next;
            arena.remove_node(p);
            arena.remove_node(pn);
            arena.update_reflex(a);
            arena.update_reflex(b);
            p = b;
            start = b;
        }
        p = arena.nodes[p].next;
        if p == start {
            break;
        }
    }
    arena.filter_points(p, NONE)
}
