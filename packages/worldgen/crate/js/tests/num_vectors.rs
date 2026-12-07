use fmg_js::num::*;
use std::fs;

const DIR: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/vectors");

fn bits(h: &str) -> f64 {
    f64::from_bits(u64::from_str_radix(h, 16).unwrap())
}

fn same(a: f64, b: f64) -> bool {
    (a.is_nan() && b.is_nan()) || a.to_bits() == b.to_bits()
}

fn run_tsv(name: &str, f: impl Fn(f64, u32) -> String) {
    let data = fs::read_to_string(format!("{DIR}/{name}.tsv")).unwrap();
    let (mut n, mut bad) = (0, 0);
    for line in data.lines() {
        let parts: Vec<&str> = line.split('\t').collect();
        let x = bits(parts[0]);
        let (arg, exp) = if parts.len() == 2 { (0, parts[1]) } else { (parts[1].parse().unwrap(), parts[2]) };
        let got = f(x, arg);
        n += 1;
        if got != exp {
            bad += 1;
            if bad <= 10 {
                eprintln!("{name}: x={x:e} ({}) arg={arg} expected {exp:?} got {got:?}", parts[0]);
            }
        }
    }
    println!("{name}: {n} cases, {bad} mismatches");
    assert_eq!(bad, 0);
}

fn run_jsonl(name: &str, f: impl Fn(&serde_json::Value) -> (f64, f64, String)) {
    let data = fs::read_to_string(format!("{DIR}/{name}.jsonl")).unwrap();
    let (mut n, mut bad) = (0, 0);
    for line in data.lines() {
        let v: serde_json::Value = serde_json::from_str(line).unwrap();
        let (got, exp, desc) = f(&v);
        n += 1;
        if !same(got, exp) {
            bad += 1;
            if bad <= 10 {
                eprintln!("{name}: {desc} expected {exp:e} got {got:e}");
            }
        }
    }
    println!("{name}: {n} cases, {bad} mismatches");
    assert_eq!(bad, 0);
}

#[test]
#[ignore = "needs vectors: node vectors-gen/gen_*.mjs"]
fn number_to_string_vectors() {
    run_tsv("tostring", |x, _| number_to_string(x));
}
#[test]
#[ignore = "needs vectors: node vectors-gen/gen_*.mjs"]
fn to_fixed_vectors() {
    run_tsv("tofixed", to_fixed);
}
#[test]
#[ignore = "needs vectors: node vectors-gen/gen_*.mjs"]
fn to_precision_vectors() {
    run_tsv("toprecision", to_precision);
}
#[test]
#[ignore = "needs vectors: node vectors-gen/gen_*.mjs"]
fn radix_vectors() {
    run_tsv("radix", number_to_string_radix);
}
#[test]
#[ignore = "needs vectors: node vectors-gen/gen_*.mjs"]
fn parse_int_vectors() {
    run_jsonl("parseint", |v| {
        let s = v[0].as_str().unwrap();
        let r = v[1].as_u64().map(|r| r as u32);
        (parse_int(s, r), bits(v[2].as_str().unwrap()), format!("{s:?} radix {r:?}"))
    });
}
#[test]
#[ignore = "needs vectors: node vectors-gen/gen_*.mjs"]
fn parse_float_vectors() {
    run_jsonl("parsefloat", |v| {
        let s = v[0].as_str().unwrap();
        (parse_float(s), bits(v[1].as_str().unwrap()), format!("{s:?}"))
    });
}
#[test]
#[ignore = "needs vectors: node vectors-gen/gen_*.mjs"]
fn string_to_number_vectors() {
    run_jsonl("tonumber", |v| {
        let s = v[0].as_str().unwrap();
        (string_to_number(s), bits(v[1].as_str().unwrap()), format!("{s:?}"))
    });
}
