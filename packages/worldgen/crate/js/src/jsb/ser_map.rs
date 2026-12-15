//! Map/struct writers, `as_js_map`, and `field` helpers for JSB serialization.

use super::ser::{begin_counted, put_str, SeqWriter, Writer};
use super::{tag, Error, Result};
use serde::de::{Deserialize, Deserializer, MapAccess, Visitor};
use serde::ser::{self, Serialize, Serializer};
use std::fmt;

pub struct MapWriter<'a, 'b> {
    pub(super) s: SeqWriter<'a, 'b>,
}

/// Serializes an object key: strings as-is, numbers as `String(n)` (JS property keys are strings).
struct KeyWriter<'c>(&'c mut Vec<u8>);

macro_rules! key_num {
    ($($f:ident: $t:ty),*) => {$(
        fn $f(self, v: $t) -> Result<()> { put_str(self.0, &crate::num::number_to_string(v as f64)); Ok(()) }
    )*};
}

impl ser::Serializer for KeyWriter<'_> {
    type Ok = ();
    type Error = Error;
    type SerializeSeq = ser::Impossible<(), Error>;
    type SerializeTuple = ser::Impossible<(), Error>;
    type SerializeTupleStruct = ser::Impossible<(), Error>;
    type SerializeTupleVariant = ser::Impossible<(), Error>;
    type SerializeMap = ser::Impossible<(), Error>;
    type SerializeStruct = ser::Impossible<(), Error>;
    type SerializeStructVariant = ser::Impossible<(), Error>;
    key_num!(serialize_i8: i8, serialize_i16: i16, serialize_i32: i32, serialize_i64: i64,
             serialize_u8: u8, serialize_u16: u16, serialize_u32: u32, serialize_u64: u64,
             serialize_f32: f32, serialize_f64: f64);
    fn serialize_bool(self, v: bool) -> Result<()> {
        put_str(self.0, if v { "true" } else { "false" });
        Ok(())
    }
    fn serialize_char(self, v: char) -> Result<()> {
        put_str(self.0, v.encode_utf8(&mut [0u8; 4]));
        Ok(())
    }
    fn serialize_str(self, v: &str) -> Result<()> {
        put_str(self.0, v);
        Ok(())
    }
    fn serialize_unit_variant(self, _: &'static str, _: u32, v: &'static str) -> Result<()> {
        put_str(self.0, v);
        Ok(())
    }
    fn serialize_newtype_struct<T: ?Sized + Serialize>(self, _: &'static str, v: &T) -> Result<()> {
        v.serialize(self)
    }
    fn serialize_bytes(self, _: &[u8]) -> Result<()> {
        Err(Error("object key cannot be a typed array".into()))
    }
    fn serialize_none(self) -> Result<()> {
        put_str(self.0, "null");
        Ok(())
    }
    fn serialize_some<T: ?Sized + Serialize>(self, v: &T) -> Result<()> {
        v.serialize(self)
    }
    fn serialize_unit(self) -> Result<()> {
        put_str(self.0, "undefined");
        Ok(())
    }
    fn serialize_unit_struct(self, _: &'static str) -> Result<()> {
        self.serialize_unit()
    }
    fn serialize_newtype_variant<T: ?Sized + Serialize>(self, _: &'static str, _: u32, _: &'static str, _: &T) -> Result<()> {
        Err(Error("bad object key".into()))
    }
    fn serialize_seq(self, _: Option<usize>) -> Result<Self::SerializeSeq> {
        Err(Error("bad object key".into()))
    }
    fn serialize_tuple(self, _: usize) -> Result<Self::SerializeTuple> {
        Err(Error("bad object key".into()))
    }
    fn serialize_tuple_struct(self, _: &'static str, _: usize) -> Result<Self::SerializeTupleStruct> {
        Err(Error("bad object key".into()))
    }
    fn serialize_tuple_variant(self, _: &'static str, _: u32, _: &'static str, _: usize) -> Result<Self::SerializeTupleVariant> {
        Err(Error("bad object key".into()))
    }
    fn serialize_map(self, _: Option<usize>) -> Result<Self::SerializeMap> {
        Err(Error("bad object key".into()))
    }
    fn serialize_struct(self, _: &'static str, _: usize) -> Result<Self::SerializeStruct> {
        Err(Error("bad object key".into()))
    }
    fn serialize_struct_variant(self, _: &'static str, _: u32, _: &'static str, _: usize) -> Result<Self::SerializeStructVariant> {
        Err(Error("bad object key".into()))
    }
}

impl ser::SerializeMap for MapWriter<'_, '_> {
    type Ok = ();
    type Error = Error;
    fn serialize_key<T: ?Sized + Serialize>(&mut self, k: &T) -> Result<()> {
        self.s.count += 1;
        k.serialize(KeyWriter(self.s.w.out))
    }
    fn serialize_value<T: ?Sized + Serialize>(&mut self, v: &T) -> Result<()> {
        v.serialize(&mut *self.s.w)
    }
    fn end(self) -> Result<()> {
        self.s.finish();
        Ok(())
    }
}
impl ser::SerializeStruct for MapWriter<'_, '_> {
    type Ok = ();
    type Error = Error;
    fn serialize_field<T: ?Sized + Serialize>(&mut self, key: &'static str, v: &T) -> Result<()> {
        self.s.count += 1;
        put_str(self.s.w.out, key);
        v.serialize(&mut *self.s.w)
    }
    fn skip_field(&mut self, _: &'static str) -> Result<()> {
        Ok(())
    }
    fn end(self) -> Result<()> {
        self.s.finish();
        Ok(())
    }
}

/// Serializer adaptor that turns a flat sequence `[k0, v0, k1, v1, ...]` into a JSB Map.
pub(super) struct MapProbe<'c, 'a> {
    pub(super) w: &'c mut Writer<'a>,
}
/// Serializer adaptor that turns a sequence into a JSB Set.
pub(super) struct SetProbe<'c, 'a> {
    pub(super) w: &'c mut Writer<'a>,
}

macro_rules! only_seq {
    ($probe:ident, $tag:expr, $pairs:expr) => {
        impl<'c, 'a> ser::Serializer for &'c mut $probe<'c, 'a> {
            type Ok = ();
            type Error = Error;
            type SerializeSeq = SeqWriter<'a, 'c>;
            type SerializeTuple = ser::Impossible<(), Error>;
            type SerializeTupleStruct = ser::Impossible<(), Error>;
            type SerializeTupleVariant = ser::Impossible<(), Error>;
            type SerializeMap = ser::Impossible<(), Error>;
            type SerializeStruct = ser::Impossible<(), Error>;
            type SerializeStructVariant = ser::Impossible<(), Error>;
            fn serialize_seq(self, n: Option<usize>) -> Result<SeqWriter<'a, 'c>> {
                Ok(begin_counted(self.w, $tag, $pairs, n))
            }
            fn serialize_bool(self, _: bool) -> Result<()> { Err(Error("expected seq".into())) }
            fn serialize_i8(self, _: i8) -> Result<()> { Err(Error("expected seq".into())) }
            fn serialize_i16(self, _: i16) -> Result<()> { Err(Error("expected seq".into())) }
            fn serialize_i32(self, _: i32) -> Result<()> { Err(Error("expected seq".into())) }
            fn serialize_i64(self, _: i64) -> Result<()> { Err(Error("expected seq".into())) }
            fn serialize_u8(self, _: u8) -> Result<()> { Err(Error("expected seq".into())) }
            fn serialize_u16(self, _: u16) -> Result<()> { Err(Error("expected seq".into())) }
            fn serialize_u32(self, _: u32) -> Result<()> { Err(Error("expected seq".into())) }
            fn serialize_u64(self, _: u64) -> Result<()> { Err(Error("expected seq".into())) }
            fn serialize_f32(self, _: f32) -> Result<()> { Err(Error("expected seq".into())) }
            fn serialize_f64(self, _: f64) -> Result<()> { Err(Error("expected seq".into())) }
            fn serialize_char(self, _: char) -> Result<()> { Err(Error("expected seq".into())) }
            fn serialize_str(self, _: &str) -> Result<()> { Err(Error("expected seq".into())) }
            fn serialize_bytes(self, _: &[u8]) -> Result<()> { Err(Error("expected seq".into())) }
            fn serialize_none(self) -> Result<()> { Err(Error("expected seq".into())) }
            fn serialize_some<T: ?Sized + Serialize>(self, _: &T) -> Result<()> { Err(Error("expected seq".into())) }
            fn serialize_unit(self) -> Result<()> { Err(Error("expected seq".into())) }
            fn serialize_unit_struct(self, _: &'static str) -> Result<()> { Err(Error("expected seq".into())) }
            fn serialize_unit_variant(self, _: &'static str, _: u32, _: &'static str) -> Result<()> { Err(Error("expected seq".into())) }
            fn serialize_newtype_struct<T: ?Sized + Serialize>(self, _: &'static str, v: &T) -> Result<()> { v.serialize(self) }
            fn serialize_newtype_variant<T: ?Sized + Serialize>(self, _: &'static str, _: u32, _: &'static str, _: &T) -> Result<()> { Err(Error("expected seq".into())) }
            fn serialize_tuple(self, _: usize) -> Result<Self::SerializeTuple> { Err(Error("expected seq".into())) }
            fn serialize_tuple_struct(self, _: &'static str, _: usize) -> Result<Self::SerializeTupleStruct> { Err(Error("expected seq".into())) }
            fn serialize_tuple_variant(self, _: &'static str, _: u32, _: &'static str, _: usize) -> Result<Self::SerializeTupleVariant> { Err(Error("expected seq".into())) }
            fn serialize_map(self, _: Option<usize>) -> Result<Self::SerializeMap> { Err(Error("expected seq".into())) }
            fn serialize_struct(self, _: &'static str, _: usize) -> Result<Self::SerializeStruct> { Err(Error("expected seq".into())) }
            fn serialize_struct_variant(self, _: &'static str, _: u32, _: &'static str, _: usize) -> Result<Self::SerializeStructVariant> { Err(Error("expected seq".into())) }
        }
    };
}
only_seq!(MapProbe, tag::MAP, true);
only_seq!(SetProbe, tag::SET, false);

/// Serializes a JS `Map` (insertion-ordered pairs) — wrap a `JsMap` field with
/// `#[serde(with = "fmg_js::jsb::as_js_map")]`.
pub mod as_js_map {
    use super::*;
    use crate::collections::JsMap;
    use std::hash::Hash;

    struct Flat<'a, K, V>(&'a JsMap<K, V>);
    impl<K: Serialize, V: Serialize> Serialize for Flat<'_, K, V> {
        fn serialize<S: Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
            use ser::SerializeSeq;
            let mut q = s.serialize_seq(Some(self.0.len() * 2))?;
            for (k, v) in self.0 {
                q.serialize_element(k)?;
                q.serialize_element(v)?;
            }
            q.end()
        }
    }

    pub fn serialize<K: Serialize, V: Serialize, S: Serializer>(m: &JsMap<K, V>, s: S) -> std::result::Result<S::Ok, S::Error> {
        s.serialize_newtype_struct("\0jsb:Map", &Flat(m))
    }

    pub fn deserialize<'de, K, V, D>(d: D) -> std::result::Result<JsMap<K, V>, D::Error>
    where
        K: Deserialize<'de> + Hash + Eq,
        V: Deserialize<'de>,
        D: Deserializer<'de>,
    {
        struct Vis<K, V>(std::marker::PhantomData<(K, V)>);
        impl<'de, K: Deserialize<'de> + Hash + Eq, V: Deserialize<'de>> Visitor<'de> for Vis<K, V> {
            type Value = JsMap<K, V>;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("a JS Map")
            }
            fn visit_map<A: MapAccess<'de>>(self, mut a: A) -> std::result::Result<Self::Value, A::Error> {
                let mut m = crate::collections::js_map();
                while let Some((k, v)) = a.next_entry()? {
                    m.insert(k, v);
                }
                Ok(m)
            }
        }
        d.deserialize_map(Vis(std::marker::PhantomData))
    }
}

// -------------------------------------------------------------------------------------------------
// Field helpers: keys that may hold `undefined` or `null`

/// Serde `with` modules for object keys whose value may be JS `undefined` or `null` besides a value.
///
/// | TS shape in the data | Rust field | attribute |
/// | --- | --- | --- |
/// | key always present, value or `undefined` | `Option<T>` | `#[serde(with = "fmg_js::jsb::field::undef")]` |
/// | key absent, or present with value or `undefined` | `Option<Option<T>>` (`None` absent, `Some(None)` undefined) | `#[serde(default, skip_serializing_if = "Option::is_none", with = "fmg_js::jsb::field::absent_or_undef")]` |
/// | key absent, or present with value or `null` | `Option<Option<T>>` (`None` absent, `Some(None)` null) | `#[serde(default, skip_serializing_if = "Option::is_none", with = "fmg_js::jsb::field::absent_or_null")]` |
///
/// (`T | null` always present is a plain `Option<T>`; `foo?: T` never `undefined`/`null` is
/// `Option<T>` with `#[serde(default, skip_serializing_if = "Option::is_none")]`.) Decoding maps
/// both `null` and `undefined` to `None`; encoding writes the one the field stands for.
pub mod field {
    use serde::{Deserialize, Deserializer, Serialize, Serializer};

    /// A present key holding a value or `undefined`.
    pub mod undef {
        use super::*;
        pub fn serialize<T: Serialize, S: Serializer>(v: &Option<T>, s: S) -> std::result::Result<S::Ok, S::Error> {
            match v {
                Some(x) => x.serialize(s),
                None => s.serialize_unit(),
            }
        }
        pub fn deserialize<'de, T: Deserialize<'de>, D: Deserializer<'de>>(d: D) -> std::result::Result<Option<T>, D::Error> {
            Option::<T>::deserialize(d)
        }
    }

    /// An optional key that, when present, holds a value or `undefined`.
    pub mod absent_or_undef {
        use super::*;
        pub fn serialize<T: Serialize, S: Serializer>(v: &Option<Option<T>>, s: S) -> std::result::Result<S::Ok, S::Error> {
            match v {
                Some(Some(x)) => x.serialize(s),
                _ => s.serialize_unit(),
            }
        }
        pub fn deserialize<'de, T: Deserialize<'de>, D: Deserializer<'de>>(d: D) -> std::result::Result<Option<Option<T>>, D::Error> {
            Option::<T>::deserialize(d).map(Some)
        }
    }

    /// An optional key that, when present, holds a value or `null`.
    pub mod absent_or_null {
        use super::*;
        pub fn serialize<T: Serialize, S: Serializer>(v: &Option<Option<T>>, s: S) -> std::result::Result<S::Ok, S::Error> {
            match v {
                Some(Some(x)) => x.serialize(s),
                _ => s.serialize_none(),
            }
        }
        pub fn deserialize<'de, T: Deserialize<'de>, D: Deserializer<'de>>(d: D) -> std::result::Result<Option<Option<T>>, D::Error> {
            Option::<T>::deserialize(d).map(Some)
        }
    }
}

// -------------------------------------------------------------------------------------------------
// Reader

