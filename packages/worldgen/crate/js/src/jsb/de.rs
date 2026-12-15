//! JSB binary deserializer (`from_bytes`, `Reader`).

use super::de_access::{Obj, Pairs, Seq};
use super::{tag, Error, Result, MAGIC};
use serde::de::{self, Deserialize, IntoDeserializer, Visitor};
use std::fmt;

/// Decodes a JSB file (with the magic header) into `T`.
pub fn from_bytes<'de, T: Deserialize<'de>>(b: &'de [u8]) -> Result<T> {
    if b.len() < 4 || &b[..4] != MAGIC {
        return Err(Error("not a JSB file".into()));
    }
    let mut r = Reader { b, pos: 4 };
    let v = T::deserialize(&mut r)?;
    if r.pos != b.len() {
        return Err(Error(format!("trailing bytes at {}", r.pos)));
    }
    Ok(v)
}

pub struct Reader<'de> {
    b: &'de [u8],
    pos: usize,
}

impl<'de> Reader<'de> {
    fn err<T>(&self, m: impl fmt::Display) -> Result<T> {
        Err(Error(format!("JSB at byte {}: {}", self.pos, m)))
    }
    fn byte(&mut self) -> Result<u8> {
        match self.b.get(self.pos) {
            Some(&x) => {
                self.pos += 1;
                Ok(x)
            }
            None => self.err("unexpected end"),
        }
    }
    fn peek(&self) -> Result<u8> {
        match self.b.get(self.pos) {
            Some(&x) => Ok(x),
            None => self.err("unexpected end"),
        }
    }
    fn varint(&mut self) -> Result<u64> {
        let mut n = 0u64;
        let mut shift = 0;
        loop {
            let b = self.byte()?;
            n |= ((b & 0x7f) as u64) << shift;
            if b & 0x80 == 0 {
                return Ok(n);
            }
            shift += 7;
        }
    }
    fn take(&mut self, n: usize) -> Result<&'de [u8]> {
        if self.pos + n > self.b.len() {
            return self.err("unexpected end");
        }
        let s = &self.b[self.pos..self.pos + n];
        self.pos += n;
        Ok(s)
    }
    pub(super) fn raw_str(&mut self) -> Result<&'de str> {
        let n = self.varint()? as usize;
        let s = self.take(n)?;
        std::str::from_utf8(s).map_err(|e| Error(format!("bad utf8: {e}")))
    }
    fn number(&mut self) -> Result<f64> {
        let t = self.byte()?;
        if t != tag::NUMBER {
            return self.err(format!("expected number, found tag {t}"));
        }
        Ok(f64::from_le_bytes(self.take(8)?.try_into().unwrap()))
    }
    fn int<T: TryFrom<i64>>(&mut self, what: &str) -> Result<T> {
        let n = self.number()?;
        if n.trunc() != n || n.abs() > 9007199254740992.0 {
            return self.err(format!("expected integer {what}, found {n}"));
        }
        if n == 0.0 && n.is_sign_negative() {
            return self.err(format!("-0 cannot be held by integer {what}; use f64"));
        }
        T::try_from(n as i64).map_err(|_| Error(format!("{n} out of range for {what}")))
    }
    fn typed_payload(&mut self) -> Result<Vec<u8>> {
        let kind = self.byte()?;
        let size = match kind {
            1..=3 => 1,
            4 | 5 => 2,
            6..=8 => 4,
            9 => 8,
            _ => return self.err(format!("bad typed kind {kind}")),
        };
        let n = self.varint()? as usize;
        let body = self.take(n * size)?;
        let mut v = Vec::with_capacity(1 + body.len());
        v.push(kind);
        v.extend_from_slice(body);
        Ok(v)
    }
}

macro_rules! de_int {
    ($($f:ident: $t:ty => $visit:ident),*) => {$(
        fn $f<V: Visitor<'de>>(self, v: V) -> Result<V::Value> {
            let n: $t = self.int(stringify!($t))?;
            v.$visit(n)
        }
    )*};
}

impl<'de> de::Deserializer<'de> for &mut Reader<'de> {
    type Error = Error;

    fn deserialize_any<V: Visitor<'de>>(self, v: V) -> Result<V::Value> {
        match self.byte()? {
            tag::UNDEFINED => v.visit_unit(),
            tag::NULL => v.visit_none(),
            tag::FALSE => v.visit_bool(false),
            tag::TRUE => v.visit_bool(true),
            tag::NUMBER => v.visit_f64(f64::from_le_bytes(self.take(8)?.try_into().unwrap())),
            tag::STRING => v.visit_borrowed_str(self.raw_str()?),
            tag::ARRAY | tag::SET => {
                let n = self.varint()? as usize;
                v.visit_seq(Seq { r: self, left: n })
            }
            tag::OBJECT => {
                let n = self.varint()? as usize;
                v.visit_map(Obj { r: self, left: n })
            }
            tag::MAP => {
                let n = self.varint()? as usize;
                v.visit_map(Pairs { r: self, left: n })
            }
            tag::TYPED => {
                let p = self.typed_payload()?;
                v.visit_byte_buf(p)
            }
            t => self.err(format!("bad tag {t}")),
        }
    }

    fn deserialize_bool<V: Visitor<'de>>(self, v: V) -> Result<V::Value> {
        match self.byte()? {
            tag::FALSE => v.visit_bool(false),
            tag::TRUE => v.visit_bool(true),
            t => self.err(format!("expected boolean, found tag {t}")),
        }
    }

    de_int!(deserialize_i8: i8 => visit_i8, deserialize_i16: i16 => visit_i16, deserialize_i32: i32 => visit_i32,
            deserialize_i64: i64 => visit_i64, deserialize_u8: u8 => visit_u8, deserialize_u16: u16 => visit_u16,
            deserialize_u32: u32 => visit_u32, deserialize_u64: u64 => visit_u64);

    fn deserialize_f32<V: Visitor<'de>>(self, v: V) -> Result<V::Value> {
        let n = self.number()?;
        if (n as f32) as f64 != n && !n.is_nan() {
            return self.err(format!("{n} is not a float32 value"));
        }
        v.visit_f32(n as f32)
    }
    fn deserialize_f64<V: Visitor<'de>>(self, v: V) -> Result<V::Value> {
        let n = self.number()?;
        v.visit_f64(n)
    }
    fn deserialize_char<V: Visitor<'de>>(self, v: V) -> Result<V::Value> {
        self.deserialize_str(v)
    }
    fn deserialize_str<V: Visitor<'de>>(self, v: V) -> Result<V::Value> {
        match self.byte()? {
            tag::STRING => v.visit_borrowed_str(self.raw_str()?),
            t => self.err(format!("expected string, found tag {t}")),
        }
    }
    fn deserialize_string<V: Visitor<'de>>(self, v: V) -> Result<V::Value> {
        self.deserialize_str(v)
    }
    fn deserialize_bytes<V: Visitor<'de>>(self, v: V) -> Result<V::Value> {
        match self.byte()? {
            tag::TYPED => {
                let p = self.typed_payload()?;
                v.visit_byte_buf(p)
            }
            t => self.err(format!("expected typed array, found tag {t}")),
        }
    }
    fn deserialize_byte_buf<V: Visitor<'de>>(self, v: V) -> Result<V::Value> {
        self.deserialize_bytes(v)
    }
    fn deserialize_option<V: Visitor<'de>>(self, v: V) -> Result<V::Value> {
        match self.peek()? {
            tag::NULL | tag::UNDEFINED => {
                self.pos += 1;
                v.visit_none()
            }
            _ => v.visit_some(self),
        }
    }
    fn deserialize_unit<V: Visitor<'de>>(self, v: V) -> Result<V::Value> {
        match self.byte()? {
            tag::UNDEFINED => v.visit_unit(),
            t => self.err(format!("expected undefined, found tag {t}")),
        }
    }
    fn deserialize_unit_struct<V: Visitor<'de>>(self, _: &'static str, v: V) -> Result<V::Value> {
        self.deserialize_unit(v)
    }
    fn deserialize_newtype_struct<V: Visitor<'de>>(self, name: &'static str, v: V) -> Result<V::Value> {
        if name.starts_with("\0jsb:") {
            // Typed arrays, Map and Set: hand the visitor this reader to pull the payload from.
            v.visit_newtype_struct(self)
        } else {
            v.visit_newtype_struct(self)
        }
    }
    fn deserialize_seq<V: Visitor<'de>>(self, v: V) -> Result<V::Value> {
        match self.byte()? {
            tag::ARRAY | tag::SET => {
                let n = self.varint()? as usize;
                v.visit_seq(Seq { r: self, left: n })
            }
            t => self.err(format!("expected array, found tag {t}")),
        }
    }
    fn deserialize_tuple<V: Visitor<'de>>(self, _: usize, v: V) -> Result<V::Value> {
        self.deserialize_seq(v)
    }
    fn deserialize_tuple_struct<V: Visitor<'de>>(self, _: &'static str, _: usize, v: V) -> Result<V::Value> {
        self.deserialize_seq(v)
    }
    fn deserialize_map<V: Visitor<'de>>(self, v: V) -> Result<V::Value> {
        match self.byte()? {
            tag::OBJECT => {
                let n = self.varint()? as usize;
                v.visit_map(Obj { r: self, left: n })
            }
            tag::MAP => {
                let n = self.varint()? as usize;
                v.visit_map(Pairs { r: self, left: n })
            }
            t => self.err(format!("expected object, found tag {t}")),
        }
    }
    fn deserialize_struct<V: Visitor<'de>>(self, _: &'static str, _: &'static [&'static str], v: V) -> Result<V::Value> {
        self.deserialize_map(v)
    }
    fn deserialize_enum<V: Visitor<'de>>(self, _: &'static str, _: &'static [&'static str], v: V) -> Result<V::Value> {
        match self.byte()? {
            tag::STRING => {
                let s = self.raw_str()?;
                v.visit_enum(s.into_deserializer())
            }
            t => self.err(format!("expected string enum, found tag {t}")),
        }
    }
    fn deserialize_identifier<V: Visitor<'de>>(self, v: V) -> Result<V::Value> {
        self.deserialize_str(v)
    }
    fn deserialize_ignored_any<V: Visitor<'de>>(self, v: V) -> Result<V::Value> {
        self.deserialize_any(v)
    }
}

