//! PLACEHOLDER — replaced by the exact V8 14.6 TimSort port (array-sort.tq).
//! Signatures are final; this body is a plain stable sort and does not reproduce V8 for
//! inconsistent comparators.

use std::cmp::Ordering;

pub fn sort_by<T, F: FnMut(&T, &T) -> f64>(v: &mut [T], mut cmp: F) {
    v.sort_by(|a, b| {
        let r = cmp(a, b);
        if r < 0.0 { Ordering::Less } else if r > 0.0 { Ordering::Greater } else { Ordering::Equal }
    });
}

pub fn sort_default_f64(v: &mut [f64]) {
    v.sort_by(|a, b| cmp_str_js(&crate::num::number_to_string(*a), &crate::num::number_to_string(*b)));
}

pub fn sort_default_str<S: AsRef<str>>(v: &mut [S]) {
    v.sort_by(|a, b| cmp_str_js(a.as_ref(), b.as_ref()));
}

pub fn cmp_str_js(a: &str, b: &str) -> Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}
