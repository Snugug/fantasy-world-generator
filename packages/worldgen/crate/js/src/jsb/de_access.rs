//! Serde `SeqAccess`, `MapAccess`, and `KeyDe` adapters for `jsb::Reader`.

use super::de::Reader;
use super::{Error, Result};
use serde::de::{self, DeserializeSeed, IntoDeserializer, MapAccess, SeqAccess, Visitor};

pub(super) struct Seq<'a, 'de> {
    pub(super) r: &'a mut Reader<'de>,
    pub(super) left: usize,
}
impl<'de> SeqAccess<'de> for Seq<'_, 'de> {
    type Error = Error;
    fn next_element_seed<T: DeserializeSeed<'de>>(&mut self, s: T) -> Result<Option<T::Value>> {
        if self.left == 0 {
            return Ok(None);
        }
        self.left -= 1;
        s.deserialize(&mut *self.r).map(Some)
    }
    fn size_hint(&self) -> Option<usize> {
        Some(self.left)
    }
}

pub(super) struct Obj<'a, 'de> {
    pub(super) r: &'a mut Reader<'de>,
    pub(super) left: usize,
}
impl<'de> MapAccess<'de> for Obj<'_, 'de> {
    type Error = Error;
    fn next_key_seed<K: DeserializeSeed<'de>>(&mut self, s: K) -> Result<Option<K::Value>> {
        if self.left == 0 {
            return Ok(None);
        }
        self.left -= 1;
        let k = self.r.raw_str()?;
        s.deserialize(KeyDe(k)).map(Some)
    }
    fn next_value_seed<V: DeserializeSeed<'de>>(&mut self, s: V) -> Result<V::Value> {
        s.deserialize(&mut *self.r)
    }
    fn size_hint(&self) -> Option<usize> {
        Some(self.left)
    }
}

pub(super) struct Pairs<'a, 'de> {
    pub(super) r: &'a mut Reader<'de>,
    pub(super) left: usize,
}
impl<'de> MapAccess<'de> for Pairs<'_, 'de> {
    type Error = Error;
    fn next_key_seed<K: DeserializeSeed<'de>>(&mut self, s: K) -> Result<Option<K::Value>> {
        if self.left == 0 {
            return Ok(None);
        }
        self.left -= 1;
        s.deserialize(&mut *self.r).map(Some)
    }
    fn next_value_seed<V: DeserializeSeed<'de>>(&mut self, s: V) -> Result<V::Value> {
        s.deserialize(&mut *self.r)
    }
}

/// Deserializer for an object key (always a string on the wire); numeric targets parse it.
struct KeyDe<'de>(&'de str);

macro_rules! key_parse {
    ($($f:ident: $t:ty => $visit:ident),*) => {$(
        fn $f<V: Visitor<'de>>(self, v: V) -> Result<V::Value> {
            let n: $t = self.0.parse().map_err(|_| Error(format!("object key {:?} is not a {}", self.0, stringify!($t))))?;
            v.$visit(n)
        }
    )*};
}

impl<'de> de::Deserializer<'de> for KeyDe<'de> {
    type Error = Error;
    fn deserialize_any<V: Visitor<'de>>(self, v: V) -> Result<V::Value> {
        v.visit_borrowed_str(self.0)
    }
    key_parse!(deserialize_i8: i8 => visit_i8, deserialize_i16: i16 => visit_i16, deserialize_i32: i32 => visit_i32,
               deserialize_i64: i64 => visit_i64, deserialize_u8: u8 => visit_u8, deserialize_u16: u16 => visit_u16,
               deserialize_u32: u32 => visit_u32, deserialize_u64: u64 => visit_u64);
    fn deserialize_f64<V: Visitor<'de>>(self, v: V) -> Result<V::Value> {
        v.visit_f64(crate::num::string_to_number(self.0))
    }
    fn deserialize_enum<V: Visitor<'de>>(self, _: &'static str, _: &'static [&'static str], v: V) -> Result<V::Value> {
        v.visit_enum(self.0.into_deserializer())
    }
    fn deserialize_newtype_struct<V: Visitor<'de>>(self, _: &'static str, v: V) -> Result<V::Value> {
        v.visit_newtype_struct(self)
    }
    serde::forward_to_deserialize_any! {
        bool f32 char str string bytes byte_buf option unit unit_struct seq tuple
        tuple_struct map struct identifier ignored_any
    }
}

