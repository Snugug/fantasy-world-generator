use super::earcut_2d;

fn tri_area_sum(coords: &[f64], tris: &[u32]) -> f64 {
    let mut sum = 0.0;
    for t in tris.chunks_exact(3) {
        let (a, b, c) = (t[0] as usize * 2, t[1] as usize * 2, t[2] as usize * 2);
        let ax = coords[a];
        let ay = coords[a + 1];
        let bx = coords[b];
        let by = coords[b + 1];
        let cx = coords[c];
        let cy = coords[c + 1];
        sum += ((bx - ax) * (cy - ay) - (by - ay) * (cx - ax)).abs() * 0.5;
    }
    sum
}

#[test]
fn triangulates_concave_polygon_with_hole_and_large_z_hashed_ring() {
    // Square 0..10 with hole 3..7 => area = 100 - 16 = 84
    let coords = [
        0.0, 0.0, 10.0, 0.0, 10.0, 10.0, 0.0, 10.0,
        3.0, 3.0, 7.0, 3.0, 7.0, 7.0, 3.0, 7.0,
    ];
    let tris = earcut_2d(&coords, &[4]);
    assert_eq!(tris.len(), 8 * 3);
    assert!((tri_area_sum(&coords, &tris) - 84.0).abs() < 1e-9);

    // Large 200-vertex wavy star (triggers Z-order hash path > 80 vertices) with interior hole
    let mut big = Vec::with_capacity(440);
    let n = 200usize;
    let mut expected_outer = 0.0;
    for i in 0..n {
        let ang = (i as f64 / n as f64) * std::f64::consts::TAU;
        let r = 10.0 + 2.5 * (ang * 7.0).sin();
        big.push(r * ang.cos());
        big.push(r * ang.sin());
    }
    for i in 0..n {
        let j = (i + 1) % n;
        expected_outer += big[i * 2] * big[j * 2 + 1] - big[j * 2] * big[i * 2 + 1];
    }
    expected_outer = expected_outer.abs() * 0.5;
    let hole_start = (big.len() / 2) as u32;
    let hn = 16usize;
    let mut expected_hole = 0.0;
    for i in 0..hn {
        let ang = (i as f64 / hn as f64) * std::f64::consts::TAU;
        big.push(2.0 * ang.cos());
        big.push(2.0 * ang.sin());
    }
    for i in 0..hn {
        let j = (i + 1) % hn;
        let bi = (hole_start as usize + i) * 2;
        let bj = (hole_start as usize + j) * 2;
        expected_hole += big[bi] * big[bj + 1] - big[bj] * big[bi + 1];
    }
    expected_hole = expected_hole.abs() * 0.5;

    let big_tris = earcut_2d(&big, &[hole_start]);
    assert!(!big_tris.is_empty());
    let got = tri_area_sum(&big, &big_tris);
    assert!(
        (got - (expected_outer - expected_hole)).abs() < 1e-6,
        "area mismatch: got={got}, expected={}",
        expected_outer - expected_hole
    );
}

#[test]
fn triangulates_meandering_river_ribbon_with_multiple_islands_fast_and_exact() {
    // 800-vertex meandering river ribbon (length 200, width ~4) with 6 elliptical island holes.
    let stations = 400usize;
    let mut coords = Vec::with_capacity((stations * 2 + 6 * 16) * 2);
    let mut left = Vec::with_capacity(stations);
    let mut right = Vec::with_capacity(stations);
    for i in 0..stations {
        let x = i as f64 * 0.5;
        let cy = (x * 0.12).sin() * 12.0;
        let hw = 2.0 + 0.4 * (x * 0.07).cos();
        left.push((x, cy + hw));
        right.push((x, cy - hw));
    }
    for &(x, y) in &left {
        coords.push(x);
        coords.push(y);
    }
    for &(x, y) in right.iter().rev() {
        coords.push(x);
        coords.push(y);
    }
    let outer_verts = stations * 2;
    let mut expected_outer = 0.0;
    for i in 0..outer_verts {
        let j = (i + 1) % outer_verts;
        expected_outer += coords[i * 2] * coords[j * 2 + 1] - coords[j * 2] * coords[i * 2 + 1];
    }
    expected_outer = expected_outer.abs() * 0.5;

    let mut hole_indices = Vec::new();
    let mut expected_holes = 0.0;
    for isl in 0..6 {
        let s = 40 + isl * 55;
        let cx = s as f64 * 0.5;
        let cy = (cx * 0.12).sin() * 12.0;
        let start = (coords.len() / 2) as u32;
        hole_indices.push(start);
        let hn = 16usize;
        for k in 0..hn {
            let ang = (k as f64 / hn as f64) * std::f64::consts::TAU;
            coords.push(cx + 0.45 * ang.cos());
            coords.push(cy + 0.35 * ang.sin());
        }
        let mut h_area = 0.0;
        for k in 0..hn {
            let kn = (k + 1) % hn;
            let a = (start as usize + k) * 2;
            let b = (start as usize + kn) * 2;
            h_area += coords[a] * coords[b + 1] - coords[b] * coords[a + 1];
        }
        expected_holes += h_area.abs() * 0.5;
    }

    let tris = earcut_2d(&coords, &hole_indices);
    assert!(!tris.is_empty());
    let got = tri_area_sum(&coords, &tris);
    assert!(
        (got - (expected_outer - expected_holes)).abs() < 1e-4,
        "river ribbon area mismatch: got={got}, expected={}",
        expected_outer - expected_holes
    );
}
