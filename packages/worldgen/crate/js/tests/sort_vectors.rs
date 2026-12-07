use fmg_js::sort::*;
use std::fs;

const DIR: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/vectors");

struct Mulberry(u32);
impl Mulberry {
    fn next(&mut self) -> u32 {
        self.0 = self.0.wrapping_add(0x6D2B79F5);
        let mut t = self.0;
        t = (t ^ (t >> 15)).wrapping_mul(t | 1);
        t ^= t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61));
        t ^ (t >> 14)
    }
    fn ri(&mut self, n: u32) -> u32 {
        self.next() % n
    }
}

const FLOATS: [f64; 13] = [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, 0.0, -0.0, 1.5, -2.0, 3.0, 0.25, -0.5, 7.0, 1e300, -1e-300];
const RANDVALS: [f64; 9] = [-1.0, 1.0, 0.0, f64::NAN, -0.0, 0.5, -1e-300, 2.0, f64::NEG_INFINITY];

fn hstep(h: &mut [u32; 2], x: u32) {
    let h1 = (h[0] ^ x).wrapping_mul(16777619);
    let mut h2 = (h[1] ^ x.wrapping_add(0x9e3779b9)).wrapping_mul(0x85ebca6b);
    h2 ^= h2 >> 13;
    *h = [h1, h2];
}

struct Case {
    cmp_kind: u32,
    keys: Vec<f64>,
    cseed: u32,
}

fn make_case(case_seed: u32, forced_n: Option<u32>) -> Case {
    let mut r = Mulberry(case_seed);
    let n = match forced_n {
        Some(n) => n,
        None => {
            let b = r.ri(10);
            if b < 3 { r.ri(10) } else if b < 7 { 10 + r.ri(290) } else { 300 + r.ri(1701) }
        }
    };
    let key_mode = r.ri(5);
    let ms = [1, 2, 5, 20, 1000, n + 1];
    let m = ms[r.ri(6) as usize];
    let cmp_kind = r.ri(8);
    let mut keys = Vec::with_capacity(n as usize);
    let nf = n as f64;
    let mf = m as f64;
    for i in 0..n {
        let fi = i as f64;
        let k = match key_mode {
            0 => r.ri(m) as f64,
            1 => {
                if r.ri(16) == 0 { r.ri(m) as f64 } else { (fi * mf / (nf + 1.0)).floor() }
            }
            2 => {
                if r.ri(16) == 0 { r.ri(m) as f64 } else { ((nf - fi) * mf / (nf + 1.0)).floor() }
            }
            3 => ((i % (1 + (case_seed % 97))) + r.ri(2)) as f64,
            _ => {
                if r.ri(3) == 0 { FLOATS[r.ri(13) as usize] } else { r.ri(m) as f64 }
            }
        };
        keys.push(k);
    }
    let cseed = r.next();
    Case { cmp_kind, keys, cseed }
}

#[derive(Clone)]
struct El {
    i: u32,
    k: f64,
}

fn js_cmp(kind: u32, cr: &mut Mulberry, a: &El, b: &El) -> f64 {
    match kind {
        0 => a.k - b.k,
        1 => b.k - a.k,
        2 => RANDVALS[(cr.next() % 9) as usize],
        3 => {
            let d = ((a.k - b.k) % 3.0 + 3.0) % 3.0;
            if d == 0.0 { 0.0 } else if d == 1.0 { 1.0 } else { -1.0 }
        }
        4 => {
            if (a.k + b.k) % 5.0 == 0.0 { f64::NAN } else { a.k - b.k }
        }
        5 => (a.k > b.k) as u32 as f64,
        6 => {
            if cr.next() % 8 == 0 { b.k - a.k } else { a.k - b.k }
        }
        _ => (a.k * 7.0 + b.k * 3.0) % 11.0 - 5.0,
    }
}

/// Returns (ncalls, call hash, order hash) via `sort_by` (non-Copy path).
fn run_sort_by(c: &Case) -> (u32, [u32; 2], [u32; 2]) {
    let mut v: Vec<El> = c.keys.iter().enumerate().map(|(i, &k)| El { i: i as u32, k }).collect();
    let mut cr = Mulberry(c.cseed);
    let mut calls = [0u32, 0x12345678];
    let mut n = 0u32;
    sort_by(&mut v, |a, b| {
        n += 1;
        hstep(&mut calls, a.i);
        hstep(&mut calls, b.i);
        js_cmp(c.cmp_kind, &mut cr, a, b)
    });
    let mut oh = [0u32, 0x12345678];
    for e in &v {
        hstep(&mut oh, e.i);
    }
    (n, calls, oh)
}

/// Same through the direct Copy-element path.
fn run_sort_copy(c: &Case) -> (u32, [u32; 2], [u32; 2]) {
    #[derive(Clone, Copy)]
    struct E {
        i: u32,
        k: f64,
    }
    let mut v: Vec<E> = c.keys.iter().enumerate().map(|(i, &k)| E { i: i as u32, k }).collect();
    let mut cr = Mulberry(c.cseed);
    let mut calls = [0u32, 0x12345678];
    let mut n = 0u32;
    v8_sort_copy(&mut v, |a: E, b: E| {
        n += 1;
        hstep(&mut calls, a.i);
        hstep(&mut calls, b.i);
        js_cmp(c.cmp_kind, &mut cr, &El { i: a.i, k: a.k }, &El { i: b.i, k: b.k })
    });
    let mut oh = [0u32, 0x12345678];
    for e in &v {
        hstep(&mut oh, e.i);
    }
    (n, calls, oh)
}

#[test]
#[ignore = "needs vectors: node vectors-gen/gen_*.mjs"]
fn sort_by_vectors() {
    let data = fs::read_to_string(format!("{DIR}/sort_by.txt")).unwrap();
    let (mut total, mut bad_calls, mut bad_order, mut bad_copy) = (0, 0, 0, 0);
    let mut kinds = [0u32; 8];
    let mut total_calls: u64 = 0;
    for line in data.lines() {
        let f: Vec<i64> = line.split(' ').map(|x| x.parse().unwrap()).collect();
        let seed = f[0] as u32;
        let forced = if f[1] < 0 { None } else { Some(f[1] as u32) };
        let exp = (f[2] as u32, [f[3] as u32, f[4] as u32], [f[5] as u32, f[6] as u32]);
        let c = make_case(seed, forced);
        kinds[c.cmp_kind as usize] += 1;
        total_calls += exp.0 as u64;
        let got = run_sort_by(&c);
        total += 1;
        if got.0 != exp.0 || got.1 != exp.1 {
            bad_calls += 1;
            if bad_calls <= 5 {
                eprintln!("calls mismatch seed {seed} n {} kind {}: exp {:?} got {:?}", c.keys.len(), c.cmp_kind, exp, got);
            }
        }
        if got.2 != exp.2 {
            bad_order += 1;
        }
        if run_sort_copy(&c) != exp {
            bad_copy += 1;
        }
    }
    println!(
        "sort_by: {total} cases ({total_calls} comparator calls; per comparator kind {kinds:?}): \
         call-sequence mismatches {bad_calls}, order mismatches {bad_order}, v8_sort_copy mismatches {bad_copy}"
    );
    assert_eq!((bad_calls, bad_order, bad_copy), (0, 0, 0));
}

fn bits(h: &str) -> f64 {
    f64::from_bits(u64::from_str_radix(h, 16).unwrap())
}

#[test]
#[ignore = "needs vectors: node vectors-gen/gen_*.mjs"]
fn sort_default_f64_vectors() {
    let data = fs::read_to_string(format!("{DIR}/sort_default_f64.txt")).unwrap();
    let (mut n, mut bad) = (0, 0);
    for line in data.lines() {
        let (a, s) = line.split_once(' ').unwrap();
        let parse = |t: &str| -> Vec<f64> { if t.is_empty() { vec![] } else { t.split(',').map(bits).collect() } };
        let mut v = parse(a);
        let exp = parse(s);
        sort_default_f64(&mut v);
        n += 1;
        let ok = v.len() == exp.len() && v.iter().zip(&exp).all(|(x, y)| x.to_bits() == y.to_bits() || (x.is_nan() && y.is_nan()));
        if !ok {
            bad += 1;
        }
    }
    println!("sort_default_f64: {n} cases, {bad} mismatches");
    assert_eq!(bad, 0);
}

#[test]
#[ignore = "needs vectors: node vectors-gen/gen_*.mjs"]
fn sort_default_str_vectors() {
    let data = fs::read_to_string(format!("{DIR}/sort_default_str.jsonl")).unwrap();
    let (mut n, mut bad) = (0, 0);
    for line in data.lines() {
        let v: (Vec<String>, Vec<String>) = serde_json::from_str(line).unwrap();
        let (mut a, exp) = v;
        sort_default_str(&mut a);
        n += 1;
        if a != exp {
            bad += 1;
        }
    }
    println!("sort_default_str: {n} cases, {bad} mismatches");
    assert_eq!(bad, 0);
}
