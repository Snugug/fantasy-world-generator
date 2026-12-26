//! Claims about the Delaunay triangulation and Voronoi cells, on random, mesh-like, lattice
//! (cocircular), duplicate and collinear point sets.

use fmg_worldgen::gen::triangulation::{next, orient, Triangulation, NONE};
use fmg_worldgen::gen::voronoi_cells::VoronoiCells;

fn rng(seed: u64) -> impl FnMut() -> f64 {
    let mut s = seed;
    move || {
        s = s.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        (s >> 11) as f64 / (1u64 << 53) as f64
    }
}

fn random(n: usize, seed: u64) -> Vec<[f64; 2]> {
    let mut r = rng(seed);
    (0..n).map(|_| [r() * 100.0, r() * 60.0]).collect()
}

/// One point per grid square, jittered, as the world mesh seeds its cells.
fn jittered_grid(w: usize, h: usize, seed: u64) -> Vec<[f64; 2]> {
    let mut r = rng(seed);
    (0..w * h).map(|k| [(k % w) as f64 + 0.12 + r() * 0.76, (k / w) as f64 + 0.12 + r() * 0.76]).collect()
}

fn lattice(w: usize, h: usize) -> Vec<[f64; 2]> {
    (0..w * h).map(|k| [(k % w) as f64, (k / w) as f64]).collect()
}

fn distinct(pts: &[[f64; 2]]) -> usize {
    let mut v: Vec<_> = pts.iter().map(|p| (p[0].to_bits(), p[1].to_bits())).collect();
    v.sort();
    v.dedup();
    v.len()
}

/// Topology, winding, empty circumcircles, coverage and Euler count.
fn assert_delaunay(pts: &[[f64; 2]]) {
    let t = Triangulation::new(pts);
    let p = |i: u32| pts[i as usize];
    assert_eq!(t.triangles.len() % 3, 0);
    for e in 0..t.triangles.len() {
        let tw = t.halfedges[e];
        if tw != NONE {
            assert_eq!(t.halfedges[tw as usize], e as u32, "twins are mutual");
            assert_eq!(t.triangles[tw as usize], t.triangles[next(e)], "twins run opposite ways");
            // The far vertex of the neighbouring triangle is not inside this triangle's circumcircle.
            let (a, b, c) = (p(t.triangles[e]), p(t.triangles[next(e)]), p(t.triangles[next(next(e))]));
            let d = p(t.triangles[next(next(tw as usize))]);
            assert!(incircle_rel(a, b, c, d) <= 1e-9, "edge {e} is not Delaunay");
        }
    }
    for tri in t.triangles.as_chunks::<3>().0 {
        assert!(orient(p(tri[0]), p(tri[1]), p(tri[2])) > 0.0, "triangles are counter-clockwise");
    }
    let h = t.hull.len();
    for k in 0..h {
        let (a, b, c) = (p(t.hull[k]), p(t.hull[(k + 1) % h]), p(t.hull[(k + 2) % h]));
        assert!(orient(a, b, c) >= 0.0, "hull is convex and counter-clockwise");
    }
    let mut used = vec![false; pts.len()];
    t.triangles.iter().for_each(|&i| used[i as usize] = true);
    let n = distinct(pts);
    assert_eq!(used.iter().filter(|&&u| u).count(), n, "every distinct point is triangulated once");
    assert_eq!(t.triangles.len() / 3, 2 * n - 2 - h, "triangle count matches Euler's formula");
}

/// The circumcircle determinant relative to the size of its terms.
fn incircle_rel(a: [f64; 2], b: [f64; 2], c: [f64; 2], d: [f64; 2]) -> f64 {
    let (ax, ay, bx, by, cx, cy) = (a[0] - d[0], a[1] - d[1], b[0] - d[0], b[1] - d[1], c[0] - d[0], c[1] - d[1]);
    let (ad, bd, cd) = (ax * ax + ay * ay, bx * bx + by * by, cx * cx + cy * cy);
    let det = ax * (by * cd - bd * cy) - ay * (bx * cd - bd * cx) + ad * (bx * cy - by * cx);
    det / (ad * bd + bd * cd + cd * ad).max(f64::MIN_POSITIVE)
}

#[test]
fn triangulations_are_delaunay() {
    assert_delaunay(&random(3000, 1));
    assert_delaunay(&jittered_grid(80, 50, 2));
    assert_delaunay(&lattice(25, 17));
    let mut dup = random(500, 3);
    dup.extend(dup.clone().into_iter().step_by(7));
    assert_delaunay(&dup);
    assert_delaunay(&[[0.0, 0.0], [1.0, 0.0], [0.0, 1.0]]);
}

#[test]
fn collinear_points_have_an_ordered_hull_and_no_triangles() {
    let pts = vec![[3.0, 3.0], [1.0, 1.0], [2.0, 2.0], [1.0, 1.0], [0.0, 0.0]];
    let t = Triangulation::new(&pts);
    assert!(t.triangles.is_empty());
    assert_eq!(t.hull, vec![4, 1, 2, 0]);
}

#[test]
fn nearest_point_matches_brute_force() {
    let pts = random(2000, 4);
    let nb = Triangulation::new(&pts).neighbors(pts.len());
    let mut r = rng(5);
    let mut start = 0;
    for _ in 0..500 {
        let q = [r() * 120.0 - 10.0, r() * 80.0 - 10.0];
        let d = |i: usize| (pts[i][0] - q[0]).powi(2) + (pts[i][1] - q[1]).powi(2);
        let best = (0..pts.len()).min_by(|&a, &b| d(a).total_cmp(&d(b))).unwrap();
        start = nb.nearest(&pts, q, start);
        assert_eq!(d(start), d(best));
    }
}

#[test]
fn voronoi_cells_tile_the_rectangle() {
    let bounds = [0.0, 0.0, 100.0, 60.0];
    for pts in [random(1500, 6), jittered_grid(40, 24, 7).iter().map(|p| [p[0] * 2.5, p[1] * 2.5]).collect()] {
        let cells = VoronoiCells::new(&pts, bounds);
        let mut area = 0.0;
        for (i, &site) in pts.iter().enumerate() {
            let c = cells.cell(i).expect("every point inside the bounds has a cell");
            let a: f64 = (0..c.len()).map(|k| { let (p, q) = (c[k], c[(k + 1) % c.len()]); p[0] * q[1] - q[0] * p[1] }).sum::<f64>() / 2.0;
            assert!(a > 0.0, "cells are counter-clockwise");
            for k in 0..c.len() {
                let (p, q) = (c[k], c[(k + 1) % c.len()]);
                assert!(orient(p, q, site) >= -1e-9, "cells are convex around their site");
                assert!(p[0] >= 0.0 && p[0] <= 100.0 && p[1] >= 0.0 && p[1] <= 60.0, "cells stay in bounds");
            }
            area += a;
        }
        assert!((area - 6000.0).abs() < 1e-6, "cells cover the rectangle exactly once ({area})");
        let nb = cells.neighbors();
        for i in 0..pts.len() {
            for &j in nb.of(i) {
                assert!(nb.of(j as usize).contains(&(i as u32)), "neighbours are mutual");
            }
        }
    }
}
