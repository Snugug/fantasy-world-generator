//! Collections with JavaScript iteration order.
//!
//! * [`JsMap`] / [`JsSet`]: JS `Map` / `Set` — iteration in insertion order. Deleting must use
//!   `shift_remove` (never `swap_remove`, which reorders); re-inserting a deleted key appends it at
//!   the end, as in JS. Inserting an existing key keeps its position (as `Map.prototype.set` does).
//! * [`NumKey`]: a JS number as a `Map`/`Set` key (SameValueZero: -0 is +0, NaN equals NaN).
//! * [`JsObject`]: a plain JS object used as a dictionary (`Record<string, T>`, `Record<number, T>`,
//!   `{}` with computed keys). Property order is JS's: array-index keys ("0".."4294967294") first in
//!   ascending numeric order, then the other keys in insertion order.

use indexmap::{IndexMap, IndexSet};
use rustc_hash::FxBuildHasher;
use serde::de::{MapAccess, Visitor};
use serde::ser::SerializeMap;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use std::collections::BTreeMap;
use std::fmt;
use std::hash::{Hash, Hasher};

/// JS `Map<K, V>`: insertion-ordered. Use `shift_remove` for `delete`.
pub type JsMap<K, V> = IndexMap<K, V, FxBuildHasher>;
/// JS `Set<K>`: insertion-ordered. Use `shift_remove` for `delete`.
pub type JsSet<K> = IndexSet<K, FxBuildHasher>;

/// A new empty [`JsMap`].
pub fn js_map<K, V>() -> JsMap<K, V> {
    IndexMap::with_hasher(FxBuildHasher)
}

/// A new empty [`JsSet`].
pub fn js_set<K>() -> JsSet<K> {
    IndexSet::with_hasher(FxBuildHasher)
}

/// A JS number used as a `Map`/`Set` key, compared by SameValueZero.
#[derive(Clone, Copy, Debug)]
pub struct NumKey(pub f64);

impl NumKey {
    #[inline]
    fn canon(self) -> u64 {
        if self.0 == 0.0 {
            0 // +0 and -0 are the same key
        } else if self.0.is_nan() {
            0x7ff8_0000_0000_0000
        } else {
            self.0.to_bits()
        }
    }
}

impl PartialEq for NumKey {
    fn eq(&self, other: &Self) -> bool {
        self.canon() == other.canon()
    }
}
impl Eq for NumKey {}
impl Hash for NumKey {
    fn hash<H: Hasher>(&self, state: &mut H) {
        self.canon().hash(state)
    }
}

/// If `key` is a JS array index ("0", "1", ..., "4294967294" in canonical form), its value.
pub fn array_index_of(key: &str) -> Option<u32> {
    let b = key.as_bytes();
    if b.is_empty() || b.len() > 10 {
        return None;
    }
    if b.len() > 1 && b[0] == b'0' {
        return None;
    }
    let mut v: u64 = 0;
    for &c in b {
        if !c.is_ascii_digit() {
            return None;
        }
        v = v * 10 + (c - b'0') as u64;
    }
    if v < 4294967295 {
        Some(v as u32)
    } else {
        None
    }
}

/// A plain JS object used as a dictionary, with JS property order.
#[derive(Clone, Debug, PartialEq)]
pub struct JsObject<V> {
    indexed: BTreeMap<u32, V>,
    named: IndexMap<String, V, FxBuildHasher>,
}

impl<V> Default for JsObject<V> {
    fn default() -> Self {
        Self { indexed: BTreeMap::new(), named: IndexMap::with_hasher(FxBuildHasher) }
    }
}

impl<V> JsObject<V> {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn len(&self) -> usize {
        self.indexed.len() + self.named.len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// `obj[key] = value` (an existing key keeps its place).
    pub fn insert(&mut self, key: &str, value: V) {
        match array_index_of(key) {
            Some(i) => {
                self.indexed.insert(i, value);
            }
            None => {
                if let Some(slot) = self.named.get_mut(key) {
                    *slot = value;
                } else {
                    self.named.insert(key.to_string(), value);
                }
            }
        }
    }

    /// `obj[n] = value` for a number key (the key is `String(n)`).
    pub fn insert_num(&mut self, key: f64, value: V) {
        if key >= 0.0 && key < 4294967295.0 && key.trunc() == key {
            self.indexed.insert(key as u32, value);
        } else {
            self.insert(&key_str(key), value);
        }
    }

    pub fn get(&self, key: &str) -> Option<&V> {
        match array_index_of(key) {
            Some(i) => self.indexed.get(&i),
            None => self.named.get(key),
        }
    }

    pub fn get_mut(&mut self, key: &str) -> Option<&mut V> {
        match array_index_of(key) {
            Some(i) => self.indexed.get_mut(&i),
            None => self.named.get_mut(key),
        }
    }

    pub fn get_num(&self, key: f64) -> Option<&V> {
        if key >= 0.0 && key < 4294967295.0 && key.trunc() == key {
            self.indexed.get(&(key as u32))
        } else {
            self.get(&key_str(key))
        }
    }

    pub fn get_num_mut(&mut self, key: f64) -> Option<&mut V> {
        if key >= 0.0 && key < 4294967295.0 && key.trunc() == key {
            self.indexed.get_mut(&(key as u32))
        } else {
            let k = key_str(key);
            self.get_mut(&k)
        }
    }

    pub fn contains_key(&self, key: &str) -> bool {
        self.get(key).is_some()
    }

    /// `delete obj[key]`.
    pub fn remove(&mut self, key: &str) -> Option<V> {
        match array_index_of(key) {
            Some(i) => self.indexed.remove(&i),
            None => self.named.shift_remove(key),
        }
    }

    /// `Object.keys(obj)` order: `(key, value)` pairs in JS property order.
    pub fn iter(&self) -> impl Iterator<Item = (std::borrow::Cow<'_, str>, &V)> {
        self.indexed
            .iter()
            .map(|(k, v)| (std::borrow::Cow::Owned(k.to_string()), v))
            .chain(self.named.iter().map(|(k, v)| (std::borrow::Cow::Borrowed(k.as_str()), v)))
    }

    /// Values in JS property order (`Object.values`).
    pub fn values(&self) -> impl Iterator<Item = &V> {
        self.indexed.values().chain(self.named.values())
    }

    pub fn values_mut(&mut self) -> impl Iterator<Item = &mut V> {
        self.indexed.values_mut().chain(self.named.values_mut())
    }

    /// Array-index keys only, ascending (handy for `Record<number, T>` with integer keys).
    pub fn indexed(&self) -> &BTreeMap<u32, V> {
        &self.indexed
    }

    /// Non-index keys only, in insertion order.
    pub fn named(&self) -> &IndexMap<String, V, FxBuildHasher> {
        &self.named
    }
}

impl<V: Serialize> Serialize for JsObject<V> {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        let mut m = s.serialize_map(Some(self.len()))?;
        for (k, v) in &self.indexed {
            m.serialize_entry(&k.to_string(), v)?;
        }
        for (k, v) in &self.named {
            m.serialize_entry(k, v)?;
        }
        m.end()
    }
}

impl<'de, V: Deserialize<'de>> Deserialize<'de> for JsObject<V> {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V2<V>(std::marker::PhantomData<V>);
        impl<'de, V: Deserialize<'de>> Visitor<'de> for V2<V> {
            type Value = JsObject<V>;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("a JS object")
            }
            fn visit_map<A: MapAccess<'de>>(self, mut a: A) -> Result<Self::Value, A::Error> {
                let mut o = JsObject::new();
                while let Some((k, v)) = a.next_entry::<String, V>()? {
                    o.insert(&k, v);
                }
                Ok(o)
            }
        }
        d.deserialize_map(V2(std::marker::PhantomData))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn js_property_order() {
        let mut o = JsObject::new();
        o.insert("b", 1);
        o.insert("10", 2);
        o.insert("a", 3);
        o.insert("2", 4);
        o.insert("-1", 5);
        o.insert("01", 6);
        let keys: Vec<String> = o.iter().map(|(k, _)| k.into_owned()).collect();
        assert_eq!(keys, ["2", "10", "b", "a", "-1", "01"]);
        o.remove("b");
        o.insert("b", 7);
        let keys: Vec<String> = o.iter().map(|(k, _)| k.into_owned()).collect();
        assert_eq!(keys, ["2", "10", "a", "-1", "01", "b"]);
    }

    #[test]
    fn numkey_same_value_zero() {
        let mut m: JsMap<NumKey, i32> = js_map();
        m.insert(NumKey(-0.0), 1);
        m.insert(NumKey(0.0), 2);
        m.insert(NumKey(f64::NAN), 3);
        m.insert(NumKey(f64::NAN), 4);
        assert_eq!(m.len(), 2);
        assert_eq!(m[&NumKey(0.0)], 2);
    }
}

/// A numeric object key as JS spells it for integers (`String(n)`); other values in shortest form.
pub fn key_str(x: f64) -> String {
    if x == 0.0 { "0".to_string() } else { format!("{x}") }
}
