use fmg_js::sort::*;
use std::cmp::Ordering;

#[test]
fn no_calls_for_len_le_1() {
    let mut calls = 0;
    let mut v: Vec<i32> = vec![];
    sort_by(&mut v, |_, _| {
        calls += 1;
        0.0
    });
    let mut v = vec![5];
    sort_by(&mut v, |_, _| {
        calls += 1;
        0.0
    });
    assert_eq!(calls, 0);
}

#[test]
fn non_copy_elements_move_correctly() {
    // Owned Strings (with Drop) are permuted, not duplicated or lost.
    let mut v: Vec<String> = (0..5000).map(|i| format!("{:05}", (i * 7919) % 5000)).collect();
    let mut expected = v.clone();
    expected.sort();
    sort_by(&mut v, |a, b| match a.cmp(b) {
        Ordering::Less => -1.0,
        Ordering::Equal => 0.0,
        Ordering::Greater => 1.0,
    });
    assert_eq!(v, expected);
}

#[test]
fn zero_sized_elements() {
    let mut v = vec![(); 100];
    let mut calls = 0;
    sort_by(&mut v, |_, _| {
        calls += 1;
        -1.0
    });
    assert!(calls > 0);
}

#[test]
fn utf16_code_unit_order() {
    // U+FFFF is above every astral character in UTF-16 order (surrogates are D800..DFFF).
    assert_eq!(cmp_str_js("\u{FFFF}", "\u{1F600}"), Ordering::Greater);
    assert_eq!(cmp_str_js("\u{E000}", "\u{10000}"), Ordering::Greater);
    assert_eq!(cmp_str_js("\u{D7FF}", "\u{10000}"), Ordering::Less);
    assert_eq!(cmp_str_js("a\u{1F600}", "a\u{1F601}"), Ordering::Less);
    assert_eq!(cmp_str_js("ab", "a"), Ordering::Greater);
    assert_eq!(cmp_str_js("", ""), Ordering::Equal);
}
