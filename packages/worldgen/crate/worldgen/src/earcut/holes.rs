//! Hole elimination, 2D spatial grid indexing, and polygon-splitting fallback for `earcut`.

use super::{earcut_linked, point_in_triangle, Arena, NONE};

pub(super) fn eliminate_holes(arena: &mut Arena, coords: &[f64], hole_indices: &[u32], mut outer_node: usize) -> usize {
    let mut queue: Vec<usize> = Vec::with_capacity(hole_indices.len());
    for i in 0..hole_indices.len() {
        let start = (hole_indices[i] as usize) * 2;
        let end = if i + 1 < hole_indices.len() { (hole_indices[i + 1] as usize) * 2 } else { coords.len() };
        if end <= start {
            continue;
        }
        let list = arena.linked_list(coords, start, end, false);
        if list != NONE {
            if list == arena.nodes[list].next {
                arena.nodes[list].steiner = true;
            }
            queue.push(get_leftmost(arena, list));
        }
    }
    queue.sort_by(|&a, &b| {
        let (na, nb) = (&arena.nodes[a], &arena.nodes[b]);
        let dx = na.x.total_cmp(&nb.x);
        if dx != std::cmp::Ordering::Equal {
            return dx;
        }
        let dy = na.y.total_cmp(&nb.y);
        if dy != std::cmp::Ordering::Equal {
            return dy;
        }
        let sa = (arena.nodes[na.next].y - na.y) / (arena.nodes[na.next].x - na.x);
        let sb = (arena.nodes[nb.next].y - nb.y) / (arena.nodes[nb.next].x - nb.x);
        sa.total_cmp(&sb)
    });
    for hole in queue {
        outer_node = eliminate_hole(arena, hole, outer_node);
    }
    outer_node
}

fn eliminate_hole(arena: &mut Arena, hole: usize, outer_node: usize) -> usize {
    let bridge = find_hole_bridge(arena, hole, outer_node);
    if bridge == NONE {
        return outer_node;
    }
    let bridge_reverse = arena.split_polygon(bridge, hole);
    arena.filter_points(bridge_reverse, arena.nodes[bridge_reverse].next);
    arena.filter_points(bridge, arena.nodes[bridge].next)
}

fn find_hole_bridge(arena: &Arena, hole: usize, outer_node: usize) -> usize {
    let mut p = outer_node;
    let hx = arena.nodes[hole].x;
    let hy = arena.nodes[hole].y;
    let mut qx = f64::NEG_INFINITY;
    let mut m = NONE;
    loop {
        let pn = &arena.nodes[p];
        let nn = &arena.nodes[pn.next];
        if hy <= pn.y && hy >= nn.y && nn.y != pn.y {
            let x = pn.x + ((hy - pn.y) * (nn.x - pn.x)) / (nn.y - pn.y);
            if x <= hx && x > qx {
                qx = x;
                m = if pn.x < nn.x { p } else { pn.next };
                if x == hx {
                    return m;
                }
            }
        }
        p = pn.next;
        if p == outer_node {
            break;
        }
    }
    if m == NONE {
        return NONE;
    }
    let stop = m;
    let mx = arena.nodes[m].x;
    let my = arena.nodes[m].y;
    let mut tan_min = f64::INFINITY;
    p = m;
    loop {
        let pn = &arena.nodes[p];
        let in_x = hx >= pn.x && pn.x >= mx && hx != pn.x;
        let (ax, cx) = if hy < my { (hx, qx) } else { (qx, hx) };
        let tri_ok = point_in_triangle(ax, hy, mx, my, cx, hy, pn.x, pn.y);
        if in_x && tri_ok {
            let tan = (hy - pn.y).abs() / (hx - pn.x);
            if locally_inside(arena, p, hole)
                && (tan < tan_min || (tan == tan_min && (pn.x > arena.nodes[m].x || (pn.x == arena.nodes[m].x && sector_contains_sector(arena, m, p)))))
            {
                m = p;
                tan_min = tan;
            }
        }
        p = pn.next;
        if p == stop {
            break;
        }
    }
    m
}

fn sector_contains_sector(arena: &Arena, m: usize, p: usize) -> bool {
    arena.area(arena.nodes[m].prev, m, arena.nodes[p].prev) < 0.0
        && arena.area(arena.nodes[p].next, m, arena.nodes[m].next) < 0.0
}

fn get_leftmost(arena: &Arena, start: usize) -> usize {
    let mut p = start;
    let mut leftmost = start;
    loop {
        let pn = &arena.nodes[p];
        let ln = &arena.nodes[leftmost];
        if pn.x < ln.x || (pn.x == ln.x && pn.y < ln.y) {
            leftmost = p;
        }
        p = pn.next;
        if p == start {
            break;
        }
    }
    leftmost
}

pub(super) fn index_grid(arena: &mut Arena, start: usize) {
    let Some(mut grid) = arena.grid.take() else { return };
    grid.clear(&mut arena.nodes);
    let mut p = start;
    loop {
        let prev = arena.nodes[p].prev;
        let next = arena.nodes[p].next;
        if arena.area(prev, p, next) >= 0.0 {
            grid.insert(&mut arena.nodes, p);
        }
        p = next;
        if p == start {
            break;
        }
    }
    arena.grid = Some(grid);
}

pub(super) fn split_earcut(arena: &mut Arena, start: usize, triangles: &mut Vec<u32>) {
    let mut a = start;
    loop {
        let mut b = arena.nodes[arena.nodes[a].next].next;
        while b != arena.nodes[a].prev {
            if arena.nodes[a].i != arena.nodes[b].i && is_valid_diagonal(arena, a, b) {
                let mut c = arena.split_polygon(a, b);
                let a2 = arena.filter_points(a, arena.nodes[a].next);
                c = arena.filter_points(c, arena.nodes[c].next);
                earcut_linked(arena, a2, triangles, 0);
                earcut_linked(arena, c, triangles, 0);
                return;
            }
            b = arena.nodes[b].next;
        }
        a = arena.nodes[a].next;
        if a == start {
            break;
        }
    }
}

fn is_valid_diagonal(arena: &Arena, a: usize, b: usize) -> bool {
    arena.nodes[arena.nodes[a].next].i != arena.nodes[b].i
        && arena.nodes[arena.nodes[a].prev].i != arena.nodes[b].i
        && !intersects_polygon(arena, a, b)
        && ((locally_inside(arena, a, b) && locally_inside(arena, b, a) && middle_inside(arena, a, b)
            && (arena.area(arena.nodes[a].prev, a, arena.nodes[b].prev) != 0.0 || arena.area(a, arena.nodes[b].prev, b) != 0.0))
            || (arena.equals(a, b) && arena.area(arena.nodes[a].prev, a, arena.nodes[a].next) > 0.0
                && arena.area(arena.nodes[b].prev, b, arena.nodes[b].next) > 0.0))
}

#[inline]
fn sign(num: f64) -> i32 {
    if num > 0.0 { 1 } else if num < 0.0 { -1 } else { 0 }
}

fn on_segment(arena: &Arena, p: usize, q: usize, r: usize) -> bool {
    let (pn, qn, rn) = (&arena.nodes[p], &arena.nodes[q], &arena.nodes[r]);
    qn.x <= pn.x.max(rn.x) && qn.x >= pn.x.min(rn.x) && qn.y <= pn.y.max(rn.y) && qn.y >= pn.y.min(rn.y)
}

pub(super) fn intersects(arena: &Arena, p1: usize, q1: usize, p2: usize, q2: usize) -> bool {
    let o1 = sign(arena.area(p1, q1, p2));
    let o2 = sign(arena.area(p1, q1, q2));
    let o3 = sign(arena.area(p2, q2, p1));
    let o4 = sign(arena.area(p2, q2, q1));
    if o1 != o2 && o3 != o4 {
        return true;
    }
    (o1 == 0 && on_segment(arena, p1, p2, q1))
        || (o2 == 0 && on_segment(arena, p1, q2, q1))
        || (o3 == 0 && on_segment(arena, p2, p1, q2))
        || (o4 == 0 && on_segment(arena, p2, q1, q2))
}

fn intersects_polygon(arena: &Arena, a: usize, b: usize) -> bool {
    let mut p = a;
    loop {
        let next = arena.nodes[p].next;
        if arena.nodes[p].i != arena.nodes[a].i
            && arena.nodes[next].i != arena.nodes[a].i
            && arena.nodes[p].i != arena.nodes[b].i
            && arena.nodes[next].i != arena.nodes[b].i
            && intersects(arena, p, next, a, b)
        {
            return true;
        }
        p = next;
        if p == a {
            break;
        }
    }
    false
}

pub(super) fn locally_inside(arena: &Arena, a: usize, b: usize) -> bool {
    if arena.area(arena.nodes[a].prev, a, arena.nodes[a].next) < 0.0 {
        arena.area(a, b, arena.nodes[a].next) >= 0.0 && arena.area(a, arena.nodes[a].prev, b) >= 0.0
    } else {
        arena.area(a, b, arena.nodes[a].prev) < 0.0 || arena.area(a, arena.nodes[a].next, b) < 0.0
    }
}

fn middle_inside(arena: &Arena, a: usize, b: usize) -> bool {
    let mut p = a;
    let mut inside = false;
    let px = (arena.nodes[a].x + arena.nodes[b].x) * 0.5;
    let py = (arena.nodes[a].y + arena.nodes[b].y) * 0.5;
    loop {
        let pn = &arena.nodes[p];
        let nn = &arena.nodes[pn.next];
        if ((pn.y > py) != (nn.y > py)) && nn.y != pn.y && (px < ((nn.x - pn.x) * (py - pn.y)) / (nn.y - pn.y) + pn.x) {
            inside = !inside;
        }
        p = pn.next;
        if p == a {
            break;
        }
    }
    inside
}
