//! Port of robust-predicates' `orient2d` as bundled in d3-delaunay 6.0.6
//! (node_modules/d3-delaunay/dist/d3-delaunay.mjs, lines 1-258).

const EPSILON: f64 = 1.1102230246251565e-16;
const SPLITTER: f64 = 134217729.0;
const RESULTERRBOUND: f64 = (3.0 + 8.0 * EPSILON) * EPSILON;
const CCWERRBOUND_A: f64 = (3.0 + 16.0 * EPSILON) * EPSILON;
const CCWERRBOUND_B: f64 = (2.0 + 12.0 * EPSILON) * EPSILON;
const CCWERRBOUND_C: f64 = (9.0 + 64.0 * EPSILON) * EPSILON * EPSILON;

#[inline]
fn at(a: &[f64], i: usize) -> f64 {
    a.get(i).copied().unwrap_or(f64::NAN)
}

/// fast_expansion_sum_zeroelim.
fn sum(elen: usize, e: &[f64], flen: usize, f: &[f64], h: &mut [f64]) -> usize {
    let mut q;
    let mut qnew;
    let mut hh;
    let mut bvirt;
    let mut enow = at(e, 0);
    let mut fnow = at(f, 0);
    let mut eindex = 0;
    let mut findex = 0;
    if (fnow > enow) == (fnow > -enow) {
        q = enow;
        eindex += 1;
        enow = at(e, eindex);
    } else {
        q = fnow;
        findex += 1;
        fnow = at(f, findex);
    }
    let mut hindex = 0;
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

/// Two-product of `a * b` as `(hi, lo)` (Dekker split), as the JS inlines it.
#[inline]
fn two_product_diff(a: f64, b: f64, c2: f64, d2: f64) -> [f64; 4] {
    // s1 = a * b, t1 = c2 * d2; returns the 4-term expansion of a*b - c2*d2 (u[0..4]).
    let s1 = a * b;
    let mut c = SPLITTER * a;
    let mut ahi = c - (c - a);
    let mut alo = a - ahi;
    c = SPLITTER * b;
    let mut bhi = c - (c - b);
    let mut blo = b - bhi;
    let s0 = alo * blo - (s1 - ahi * bhi - alo * bhi - ahi * blo);
    let t1 = c2 * d2;
    c = SPLITTER * c2;
    ahi = c - (c - c2);
    alo = c2 - ahi;
    c = SPLITTER * d2;
    bhi = c - (c - d2);
    blo = d2 - bhi;
    let t0 = alo * blo - (t1 - ahi * bhi - alo * bhi - ahi * blo);
    let mut i = s0 - t0;
    let mut bvirt = s0 - i;
    let u0 = s0 - (i + bvirt) + (bvirt - t0);
    let j = s1 + i;
    bvirt = j - s1;
    let z = s1 - (j - bvirt) + (i - bvirt);
    i = z - t1;
    bvirt = z - i;
    let u1 = z - (i + bvirt) + (bvirt - t1);
    let u3 = j + i;
    bvirt = u3 - j;
    let u2 = j - (u3 - bvirt) + (i - bvirt);
    [u0, u1, u2, u3]
}

fn orient2dadapt(ax: f64, ay: f64, bx: f64, by: f64, cx: f64, cy: f64, detsum: f64) -> f64 {
    let acx = ax - cx;
    let bcx = bx - cx;
    let acy = ay - cy;
    let bcy = by - cy;

    let b = two_product_diff(acx, bcy, acy, bcx);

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

    let mut c1 = [0.0f64; 8];
    let mut c2 = [0.0f64; 12];
    let mut d = [0.0f64; 16];
    let u = two_product_diff(acxtail, bcy, acytail, bcx);
    let c1len = sum(4, &b, 4, &u, &mut c1);
    let u = two_product_diff(acx, bcytail, acy, bcxtail);
    let c2len = sum(c1len, &c1, 4, &u, &mut c2);
    let u = two_product_diff(acxtail, bcytail, acytail, bcxtail);
    let dlen = sum(c2len, &c2, 4, &u, &mut d);
    d[dlen - 1]
}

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
