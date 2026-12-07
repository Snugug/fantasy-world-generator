//! Port of robust-predicates@3.0.3 `orient2d` (esm/util.js + esm/orient2d.js), as bundled in
//! node_modules/d3-delaunay@6.0.6/dist/d3-delaunay.mjs (lines 1-266).
//!
//! The JS keeps its scratch expansions (`B`, `C1`, `C2`, `D`, `u`) in module-level arrays; nothing
//! is read from them before it is written in the same call, so they are locals here.

const EPSILON: f64 = 1.1102230246251565e-16;
const SPLITTER: f64 = 134217729.0;
const RESULTERRBOUND: f64 = (3.0 + 8.0 * EPSILON) * EPSILON;

const CCWERRBOUND_A: f64 = (3.0 + 16.0 * EPSILON) * EPSILON;
const CCWERRBOUND_B: f64 = (2.0 + 12.0 * EPSILON) * EPSILON;
const CCWERRBOUND_C: f64 = (9.0 + 64.0 * EPSILON) * EPSILON * EPSILON;

/// `e[i]` where the JS may read one past the end (`undefined`, never used afterwards).
#[inline]
fn at(e: &[f64], i: usize) -> f64 {
    match e.get(i) {
        Some(&v) => v,
        None => f64::NAN,
    }
}

/// `fast_expansion_sum_zeroelim` (`sum` in util.js).
fn sum(elen: usize, e: &[f64], flen: usize, f: &[f64], h: &mut [f64]) -> usize {
    let mut q: f64;
    let mut qnew: f64;
    let mut hh: f64;
    let mut bvirt: f64;
    let mut enow = e[0];
    let mut fnow = f[0];
    let mut eindex = 0usize;
    let mut findex = 0usize;
    if (fnow > enow) == (fnow > -enow) {
        q = enow;
        eindex += 1;
        enow = at(e, eindex);
    } else {
        q = fnow;
        findex += 1;
        fnow = at(f, findex);
    }
    let mut hindex = 0usize;
    if eindex < elen && findex < flen {
        if (fnow > enow) == (fnow > -enow) {
            qnew = enow + q;
            hh = q - (qnew - enow);
            eindex += 1;
            enow = at(e, eindex);
        } else {
            qnew = fnow + q;
            hh = q - (qnew - fnow);
            findex += 1;
            fnow = at(f, findex);
        }
        q = qnew;
        if hh != 0.0 {
            h[hindex] = hh;
            hindex += 1;
        }
        while eindex < elen && findex < flen {
            if (fnow > enow) == (fnow > -enow) {
                qnew = q + enow;
                bvirt = qnew - q;
                hh = q - (qnew - bvirt) + (enow - bvirt);
                eindex += 1;
                enow = at(e, eindex);
            } else {
                qnew = q + fnow;
                bvirt = qnew - q;
                hh = q - (qnew - bvirt) + (fnow - bvirt);
                findex += 1;
                fnow = at(f, findex);
            }
            q = qnew;
            if hh != 0.0 {
                h[hindex] = hh;
                hindex += 1;
            }
        }
    }
    while eindex < elen {
        qnew = q + enow;
        bvirt = qnew - q;
        hh = q - (qnew - bvirt) + (enow - bvirt);
        eindex += 1;
        enow = at(e, eindex);
        q = qnew;
        if hh != 0.0 {
            h[hindex] = hh;
            hindex += 1;
        }
    }
    while findex < flen {
        qnew = q + fnow;
        bvirt = qnew - q;
        hh = q - (qnew - bvirt) + (fnow - bvirt);
        findex += 1;
        fnow = at(f, findex);
        q = qnew;
        if hh != 0.0 {
            h[hindex] = hh;
            hindex += 1;
        }
    }
    if q != 0.0 || hindex == 0 {
        h[hindex] = q;
        hindex += 1;
    }
    hindex
}

fn estimate(elen: usize, e: &[f64]) -> f64 {
    let mut q = e[0];
    for &v in &e[1..elen] {
        q += v;
    }
    q
}

/// The two-product of `a * b - c * d` as a 4-term expansion (the repeated block of orient2dadapt).
#[inline]
fn two_two_diff(a: f64, b: f64, c: f64, d: f64, out: &mut [f64; 4]) {
    let s1 = a * b;
    let mut cc = SPLITTER * a;
    let mut ahi = cc - (cc - a);
    let mut alo = a - ahi;
    cc = SPLITTER * b;
    let mut bhi = cc - (cc - b);
    let mut blo = b - bhi;
    let s0 = alo * blo - (s1 - ahi * bhi - alo * bhi - ahi * blo);
    let t1 = c * d;
    cc = SPLITTER * c;
    ahi = cc - (cc - c);
    alo = c - ahi;
    cc = SPLITTER * d;
    bhi = cc - (cc - d);
    blo = d - bhi;
    let t0 = alo * blo - (t1 - ahi * bhi - alo * bhi - ahi * blo);
    let mut i = s0 - t0;
    let mut bvirt = s0 - i;
    out[0] = s0 - (i + bvirt) + (bvirt - t0);
    let j = s1 + i;
    bvirt = j - s1;
    let z = s1 - (j - bvirt) + (i - bvirt);
    i = z - t1;
    bvirt = z - i;
    out[1] = z - (i + bvirt) + (bvirt - t1);
    let u3 = j + i;
    bvirt = u3 - j;
    out[2] = j - (u3 - bvirt) + (i - bvirt);
    out[3] = u3;
}

fn orient2dadapt(ax: f64, ay: f64, bx: f64, by: f64, cx: f64, cy: f64, detsum: f64) -> f64 {
    let acx = ax - cx;
    let bcx = bx - cx;
    let acy = ay - cy;
    let bcy = by - cy;

    let mut b = [0.0f64; 4];
    two_two_diff(acx, bcy, acy, bcx, &mut b);

    let mut det = estimate(4, &b);
    let mut errbound = CCWERRBOUND_B * detsum;
    if det >= errbound || -det >= errbound {
        return det;
    }

    let mut bvirt = ax - acx;
    let acxtail = ax - (acx + bvirt) + (bvirt - cx);
    bvirt = bx - bcx;
    let bcxtail = bx - (bcx + bvirt) + (bvirt - cx);
    bvirt = ay - acy;
    let acytail = ay - (acy + bvirt) + (bvirt - cy);
    bvirt = by - bcy;
    let bcytail = by - (bcy + bvirt) + (bvirt - cy);

    if acxtail == 0.0 && acytail == 0.0 && bcxtail == 0.0 && bcytail == 0.0 {
        return det;
    }

    errbound = CCWERRBOUND_C * detsum + RESULTERRBOUND * det.abs();
    det += (acx * bcytail + bcy * acxtail) - (acy * bcxtail + bcx * acytail);
    if det >= errbound || -det >= errbound {
        return det;
    }

    let mut u = [0.0f64; 4];
    let mut c1 = [0.0f64; 8];
    let mut c2 = [0.0f64; 12];
    let mut d = [0.0f64; 16];

    two_two_diff(acxtail, bcy, acytail, bcx, &mut u);
    let c1len = sum(4, &b, 4, &u, &mut c1);

    two_two_diff(acx, bcytail, acy, bcxtail, &mut u);
    let c2len = sum(c1len, &c1, 4, &u, &mut c2);

    two_two_diff(acxtail, bcytail, acytail, bcxtail, &mut u);
    let dlen = sum(c2len, &c2, 4, &u, &mut d);

    d[dlen - 1]
}

/// `orient2d(ax, ay, bx, by, cx, cy)`.
pub fn orient2d(ax: f64, ay: f64, bx: f64, by: f64, cx: f64, cy: f64) -> f64 {
    let detleft = (ay - cy) * (bx - cx);
    let detright = (ax - cx) * (by - cy);
    let det = detleft - detright;

    let detsum = (detleft + detright).abs();
    if det.abs() >= CCWERRBOUND_A * detsum {
        return det;
    }

    -orient2dadapt(ax, ay, bx, by, cx, cy, detsum)
}
