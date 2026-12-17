use super::{fill_triangles, FillScratch};

/// Fills with a fresh scratch.
fn fill(pts: &[[f64; 2]], starts: &[usize]) -> Vec<[u32; 3]> {
    fill_triangles(pts, starts, &mut FillScratch::default()).to_vec()
}
use std::f64::consts::TAU;

/// Twice the signed area of a ring.
fn ring_area2(ring: &[[f64; 2]]) -> f64 {
    let n = ring.len();
    (0..n).map(|i| {
        let (a, b) = (ring[i], ring[(i + 1) % n]);
        a[0] * b[1] - b[0] * a[1]
    })
    .sum()
}

/// Whether `p` is inside the rings (a ray from it crosses them an odd number of times).
fn inside(rings: &[Vec<[f64; 2]>], p: [f64; 2]) -> bool {
    let mut odd = false;
    for ring in rings {
        let n = ring.len();
        for i in 0..n {
            let (a, b) = (ring[i], ring[(i + n - 1) % n]);
            if (a[1] > p[1]) != (b[1] > p[1]) && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0] {
                odd = !odd;
            }
        }
    }
    odd
}

/// Triangulates outer ring `rings[0]` with holes `rings[1..]` (disjoint, inside it) and checks the
/// triangles cover exactly the polygon: indices in range, all counter-clockwise, every centroid
/// inside, and their areas summing to the outer ring's less the holes'. Returns the triangles.
fn assert_fills(rings: &[Vec<[f64; 2]>]) -> Vec<[u32; 3]> {
    let pts: Vec<[f64; 2]> = rings.concat();
    let mut starts = Vec::new();
    let mut at = 0;
    for r in &rings[..rings.len() - 1] {
        at += r.len();
        starts.push(at);
    }
    let tris = fill(&pts, &starts);
    let expected = ring_area2(&rings[0]).abs() - rings[1..].iter().map(|r| ring_area2(r).abs()).sum::<f64>();
    let mut got = 0.0;
    for t in &tris {
        let [a, b, c] = t.map(|i| pts[i as usize]);
        let area2 = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
        assert!(area2 > 0.0, "triangle {t:?} is counter-clockwise");
        got += area2;
        let centroid = [(a[0] + b[0] + c[0]) / 3.0, (a[1] + b[1] + c[1]) / 3.0];
        assert!(inside(rings, centroid), "triangle {t:?} lies inside the polygon");
    }
    assert!((got - expected).abs() <= expected.abs() * 1e-9, "area: got {got}, expected {expected}");
    tris
}

fn circle(cx: f64, cy: f64, r: f64, n: usize, clockwise: bool) -> Vec<[f64; 2]> {
    let pts = (0..n).map(|i| {
        let a = i as f64 / n as f64 * TAU;
        [cx + r * a.cos(), cy + r * a.sin()]
    });
    if clockwise { pts.rev().collect() } else { pts.collect() }
}

#[test]
fn a_square_with_a_square_hole_gives_n_plus_2h_minus_2_triangles() {
    let outer = vec![[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0]];
    let hole = vec![[3.0, 3.0], [7.0, 3.0], [7.0, 7.0], [3.0, 7.0]];
    assert_eq!(assert_fills(&[outer, hole]).len(), 8 + 2 - 2);
}

#[test]
fn rings_may_run_either_way_round() {
    for (oc, hc) in [(false, false), (false, true), (true, false), (true, true)] {
        let tris = assert_fills(&[circle(0.0, 0.0, 10.0, 40, oc), circle(1.0, 0.5, 3.0, 12, hc)]);
        assert_eq!(tris.len(), 52 + 2 - 2);
    }
}

#[test]
fn a_wavy_star_with_many_holes_fills_exactly() {
    let star: Vec<[f64; 2]> = (0..400)
        .map(|i| {
            let a = i as f64 / 400.0 * TAU;
            let r = 30.0 + 6.0 * (a * 9.0).sin() + 2.0 * (a * 31.0).cos();
            [r * a.cos(), r * a.sin()]
        })
        .collect();
    let mut rings = vec![star];
    for k in 0..12 {
        let a = k as f64 / 12.0 * TAU;
        rings.push(circle(14.0 * a.cos(), 14.0 * a.sin(), 2.5, 9 + k, k % 2 == 0));
    }
    let n: usize = rings.iter().map(Vec::len).sum();
    assert_eq!(assert_fills(&rings).len(), n + 2 * 12 - 2);
}

/// Teeth along both long sides: every tooth tip starts, splits, ends or joins sweep regions.
#[test]
fn a_double_comb_fills_exactly() {
    let teeth = 60;
    let mut ring: Vec<[f64; 2]> = (0..=teeth * 2).map(|i| [i as f64, if i % 2 == 0 { 0.0 } else { 1.5 }]).collect();
    ring.extend((0..=teeth * 2).rev().map(|i| [i as f64 + 0.3, if i % 2 == 0 { 4.0 } else { 2.5 }]));
    let n = ring.len();
    assert_eq!(assert_fills(&[ring.clone()]).len(), n - 2);
    let turned: Vec<[f64; 2]> = ring.iter().map(|p| [p[1], p[0]]).collect();
    assert_eq!(assert_fills(&[turned]).len(), n - 2);
}

/// A river ribbon: two long banks that wind, with islands in the channel.
#[test]
fn a_meandering_ribbon_with_islands_fills_exactly() {
    let stations = 500;
    let centre = |x: f64| (x * 0.12).sin() * 12.0;
    let mut ring: Vec<[f64; 2]> = (0..stations).map(|i| i as f64 * 0.5).map(|x| [x, centre(x) + 2.0]).collect();
    ring.extend((0..stations).rev().map(|i| i as f64 * 0.5).map(|x| [x, centre(x) - 2.0]));
    let mut rings = vec![ring];
    for k in 0..8 {
        let x = 20.0 + k as f64 * 28.0;
        rings.push(circle(x, centre(x), 0.4, 16, false));
    }
    assert_fills(&rings);
}

#[test]
fn repeated_and_closing_points_are_ignored() {
    let ring = vec![[0.0, 0.0], [0.0, 0.0], [4.0, 0.0], [4.0, 3.0], [4.0, 3.0], [0.0, 3.0], [0.0, 0.0]];
    let tris = fill(&ring, &[]);
    let area2: f64 = tris
        .iter()
        .map(|t| {
            let [a, b, c] = t.map(|i| ring[i as usize]);
            (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
        })
        .sum();
    assert_eq!(tris.len(), 2);
    assert_eq!(area2, 24.0);
}

#[test]
fn a_hole_touching_the_outer_ring_at_a_corner_fills_exactly() {
    let outer = vec![[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0]];
    let hole = vec![[0.0, 0.0], [4.0, 2.0], [2.0, 4.0]];
    assert_fills(&[outer, hole]);
}

#[test]
fn degenerate_input_gives_no_triangles() {
    assert!(fill(&[], &[]).is_empty());
    assert!(fill(&[[0.0, 0.0], [1.0, 1.0]], &[]).is_empty());
    assert!(fill(&[[0.0, 0.0], [1.0, 1.0], [2.0, 2.0]], &[]).is_empty());
}

/// Across every inner edge, the far corner of the neighbouring triangle is not inside the
/// triangle's circumcircle (up to rounding): no flip would make the triangles rounder.
#[test]
fn inner_edges_are_delaunay() {
    let mut rings = vec![circle(0.0, 0.0, 30.0, 300, false)];
    for k in 0..6 {
        let a = k as f64 / 6.0 * TAU;
        rings.push(circle(15.0 * a.cos(), 15.0 * a.sin(), 3.0, 11, true));
    }
    let pts: Vec<[f64; 2]> = rings.concat();
    let starts: Vec<usize> = (1..rings.len()).map(|k| rings[..k].iter().map(Vec::len).sum()).collect();
    let tris = fill(&pts, &starts);
    let mut corner_across = std::collections::HashMap::new();
    for t in &tris {
        for k in 0..3 {
            corner_across.insert((t[(k + 1) % 3], t[k]), t[(k + 2) % 3]);
        }
    }
    for t in &tris {
        for k in 0..3 {
            let Some(&d) = corner_across.get(&(t[k], t[(k + 1) % 3])) else { continue };
            let [a, b, c] = [t[k], t[(k + 1) % 3], t[(k + 2) % 3]].map(|i| pts[i as usize]);
            let d = pts[d as usize];
            let rows = [a, b, c].map(|p| [p[0] - d[0], p[1] - d[1], (p[0] - d[0]).powi(2) + (p[1] - d[1]).powi(2)]);
            let det = rows[0][0] * (rows[1][1] * rows[2][2] - rows[1][2] * rows[2][1])
                - rows[0][1] * (rows[1][0] * rows[2][2] - rows[1][2] * rows[2][0])
                + rows[0][2] * (rows[1][0] * rows[2][1] - rows[1][1] * rows[2][0]);
            assert!(det <= 1e-6, "edge {:?} is not Delaunay (det {det})", (t[k], t[(k + 1) % 3]));
        }
    }
}

/// One scratch reused across polygons of different sizes, in any order, fills each exactly as a
/// fresh one does: nothing of one fill carries into the next.
#[test]
fn a_reused_scratch_fills_like_a_fresh_one() {
    let big: Vec<Vec<[f64; 2]>> = vec![circle(0.0, 0.0, 30.0, 200, false), circle(5.0, 0.0, 4.0, 17, true)];
    let small = vec![circle(0.0, 0.0, 2.0, 7, true)];
    let comb: Vec<[f64; 2]> = (0..40).map(|i| [i as f64, if i % 2 == 0 { 0.0 } else { 9.0 }]).chain([[39.0, -5.0], [0.0, -5.0]]).collect();
    let polygons = [big.clone(), small, vec![comb], big];
    let mut scratch = FillScratch::default();
    for rings in &polygons {
        let pts = rings.concat();
        let starts: Vec<usize> = (1..rings.len()).map(|k| rings[..k].iter().map(Vec::len).sum()).collect();
        assert_eq!(fill_triangles(&pts, &starts, &mut scratch), fill(&pts, &starts).as_slice());
    }
}
