//! JSB: a lossless binary encoding of JavaScript values, shared with `harness/jsb.ts`.
//!
//! It carries everything that matters for byte-identity and that JSON loses: typed arrays (by
//! kind), `undefined` vs absent keys vs `null`, `-0`, `NaN`/`Infinity`, object key order, `Map`s
//! and `Set`s. Rust values reach it through serde: structs become objects with fields in
//! declaration order, `Vec`s/tuples become arrays, unit enum variants become strings, `Option::None`
//! becomes `null` (or an absent key with `#[serde(skip_serializing_if = "Option::is_none")]`).
//!
//! Wire format (all little-endian):
//! ```text
//! file   := "JSB1" value
//! value  := 0x00                          undefined
//!         | 0x01                          null
//!         | 0x02 | 0x03                   false | true
//!         | 0x04 f64                      number
//!         | 0x05 varint utf8-bytes        string
//!         | 0x06 varint value*            array
//!         | 0x07 varint (string value)*   object   (string = varint utf8-bytes, no tag)
//!         | 0x08 kind varint bytes        typed array (varint = element count; raw LE elements)
//!         | 0x09 varint (value value)*    Map
//!         | 0x0A varint value*            Set
//! kind   := 1 Int8 | 2 Uint8 | 3 Uint8Clamped | 4 Int16 | 5 Uint16 | 6 Int32 | 7 Uint32
//!         | 8 Float32 | 9 Float64
//! varint := unsigned LEB128
//! ```

use serde::de::{self, DeserializeSeed, IntoDeserializer, MapAccess, SeqAccess, Visitor};
use serde::ser::{self, Serialize};
use serde::{Deserialize, Deserializer, Serializer};
use std::fmt;
use std::ops::{Deref, DerefMut};

pub const MAGIC: &[u8; 4] = b"JSB1";

pub mod tag {
    pub const UNDEFINED: u8 = 0;
    pub const NULL: u8 = 1;
    pub const FALSE: u8 = 2;
    pub const TRUE: u8 = 3;
    pub const NUMBER: u8 = 4;
    pub const STRING: u8 = 5;
    pub const ARRAY: u8 = 6;
    pub const OBJECT: u8 = 7;
    pub const TYPED: u8 = 8;
    pub const MAP: u8 = 9;
    pub const SET: u8 = 10;
}

// -------------------------------------------------------------------------------------------------
// Errors

#[derive(Debug)]
pub struct Error(pub String);

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        f.write_str(&self.0)
    }
}
impl std::error::Error for Error {}
impl ser::Error for Error {
    fn custom<T: fmt::Display>(msg: T) -> Self {
        Error(msg.to_string())
    }
}
impl de::Error for Error {
    fn custom<T: fmt::Display>(msg: T) -> Self {
        Error(msg.to_string())
    }
}

pub type Result<T> = std::result::Result<T, Error>;

// -------------------------------------------------------------------------------------------------
// Typed arrays

/// Element types of JS typed arrays.
pub trait Elem: Copy + Default + 'static {
    const KIND: u8;
    const SIZE: usize;
    const NAME: &'static str;
    fn write_le(self, out: &mut Vec<u8>);
    fn read_le(b: &[u8]) -> Self;
}

macro_rules! elem {
    ($t:ty, $kind:expr, $name:expr) => {
        impl Elem for $t {
            const KIND: u8 = $kind;
            const SIZE: usize = std::mem::size_of::<$t>();
            const NAME: &'static str = $name;
            #[inline]
            fn write_le(self, out: &mut Vec<u8>) {
                out.extend_from_slice(&self.to_le_bytes());
            }
            #[inline]
            fn read_le(b: &[u8]) -> Self {
                <$t>::from_le_bytes(b.try_into().unwrap())
            }
        }
    };
}
elem!(i8, 1, "\0jsb:Int8Array");
elem!(u8, 2, "\0jsb:Uint8Array");
elem!(i16, 4, "\0jsb:Int16Array");
elem!(u16, 5, "\0jsb:Uint16Array");
elem!(i32, 6, "\0jsb:Int32Array");
elem!(u32, 7, "\0jsb:Uint32Array");
elem!(f32, 8, "\0jsb:Float32Array");
elem!(f64, 9, "\0jsb:Float64Array");

/// A JS typed array (`Float32Array`, `Uint16Array`, ...) of element type `T`.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Typed<T: Elem>(pub Vec<T>);

pub type Int8Array = Typed<i8>;
pub type Uint8Array = Typed<u8>;
pub type Int16Array = Typed<i16>;
pub type Uint16Array = Typed<u16>;
pub type Int32Array = Typed<i32>;
pub type Uint32Array = Typed<u32>;
pub type Float32Array = Typed<f32>;
pub type Float64Array = Typed<f64>;

impl<T: Elem> Typed<T> {
    /// `new XArray(n)`: `n` zeros.
    pub fn zeros(n: usize) -> Self {
        Typed(vec![T::default(); n])
    }
}

impl<T: Elem> Deref for Typed<T> {
    type Target = Vec<T>;
    fn deref(&self) -> &Vec<T> {
        &self.0
    }
}
impl<T: Elem> DerefMut for Typed<T> {
    fn deref_mut(&mut self) -> &mut Vec<T> {
        &mut self.0
    }
}
impl<T: Elem> From<Vec<T>> for Typed<T> {
    fn from(v: Vec<T>) -> Self {
        Typed(v)
    }
}

/// Raw payload of a typed array as it crosses serde: kind byte, then LE elements.
struct TypedBytes(Vec<u8>);

impl Serialize for TypedBytes {
    fn serialize<S: Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        s.serialize_bytes(&self.0)
    }
}

impl<T: Elem> Serialize for Typed<T> {
    fn serialize<S: Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        let mut b = Vec::with_capacity(1 + self.0.len() * T::SIZE);
        b.push(T::KIND);
        for &x in &self.0 {
            x.write_le(&mut b);
        }
        s.serialize_newtype_struct(T::NAME, &TypedBytes(b))
    }
}

impl<'de, T: Elem> Deserialize<'de> for Typed<T> {
    fn deserialize<D: Deserializer<'de>>(d: D) -> std::result::Result<Self, D::Error> {
        struct V<T>(std::marker::PhantomData<T>);
        impl<'de, T: Elem> Visitor<'de> for V<T> {
            type Value = Typed<T>;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                write!(f, "a {}", &T::NAME[5..])
            }
            fn visit_newtype_struct<D: Deserializer<'de>>(self, d: D) -> std::result::Result<Self::Value, D::Error> {
                d.deserialize_bytes(self)
            }
            fn visit_bytes<E: de::Error>(self, b: &[u8]) -> std::result::Result<Self::Value, E> {
                if b.first() != Some(&T::KIND) {
                    return Err(E::custom(format!("expected {}, got typed kind {:?}", &T::NAME[5..], b.first())));
                }
                let body = &b[1..];
                Ok(Typed(body.chunks_exact(T::SIZE).map(T::read_le).collect()))
            }
            fn visit_byte_buf<E: de::Error>(self, b: Vec<u8>) -> std::result::Result<Self::Value, E> {
                self.visit_bytes(&b)
            }
        }
        d.deserialize_newtype_struct(T::NAME, V(std::marker::PhantomData))
    }
}

/// An explicit JS `undefined` value (for the rare field that holds `undefined` under a present key).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Undefined;

impl Serialize for Undefined {
    fn serialize<S: Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        s.serialize_unit()
    }
}
impl<'de> Deserialize<'de> for Undefined {
    fn deserialize<D: Deserializer<'de>>(d: D) -> std::result::Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = Undefined;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("undefined")
            }
            fn visit_unit<E>(self) -> std::result::Result<Undefined, E> {
                Ok(Undefined)
            }
        }
        d.deserialize_unit(V)
    }
}

// -------------------------------------------------------------------------------------------------
// Dynamic values

/// Any JS value, for data whose shape is not (yet) typed. Object keys keep their order.
#[derive(Clone, Debug, PartialEq)]
pub enum Value {
    Undefined,
    Null,
    Bool(bool),
    Number(f64),
    String(String),
    Array(Vec<Value>),
    Object(Vec<(String, Value)>),
    /// Typed array: kind byte and raw LE element bytes.
    Typed(u8, Vec<u8>),
    Map(Vec<(Value, Value)>),
    Set(Vec<Value>),
}

impl Value {
    pub fn get(&self, key: &str) -> Option<&Value> {
        match self {
            Value::Object(kv) => kv.iter().find(|(k, _)| k == key).map(|(_, v)| v),
            _ => None,
        }
    }
}

impl Serialize for Value {
    fn serialize<S: Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        use ser::{SerializeMap, SerializeSeq};
        match self {
            Value::Undefined => s.serialize_unit(),
            Value::Null => s.serialize_none(),
            Value::Bool(b) => s.serialize_bool(*b),
            Value::Number(n) => s.serialize_f64(*n),
            Value::String(t) => s.serialize_str(t),
            Value::Array(a) => {
                let mut q = s.serialize_seq(Some(a.len()))?;
                for v in a {
                    q.serialize_element(v)?;
                }
                q.end()
            }
            Value::Object(kv) => {
                let mut m = s.serialize_map(Some(kv.len()))?;
                for (k, v) in kv {
                    m.serialize_entry(k, v)?;
                }
                m.end()
            }
            Value::Typed(kind, bytes) => {
                let mut b = Vec::with_capacity(bytes.len() + 1);
                b.push(*kind);
                b.extend_from_slice(bytes);
                s.serialize_newtype_struct("\0jsb:TypedAny", &TypedBytes(b))
            }
            Value::Map(kv) => s.serialize_newtype_struct("\0jsb:Map", &MapPairs(kv)),
            Value::Set(items) => s.serialize_newtype_struct("\0jsb:Set", items),
        }
    }
}

struct MapPairs<'a>(&'a Vec<(Value, Value)>);
impl Serialize for MapPairs<'_> {
    fn serialize<S: Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        use ser::SerializeSeq;
        let mut q = s.serialize_seq(Some(self.0.len()))?;
        for (k, v) in self.0 {
            q.serialize_element(k)?;
            q.serialize_element(v)?;
        }
        q.end()
    }
}

impl<'de> Deserialize<'de> for Value {
    fn deserialize<D: Deserializer<'de>>(d: D) -> std::result::Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = Value;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("any JS value")
            }
            fn visit_unit<E>(self) -> std::result::Result<Value, E> {
                Ok(Value::Undefined)
            }
            fn visit_none<E>(self) -> std::result::Result<Value, E> {
                Ok(Value::Null)
            }
            fn visit_bool<E>(self, b: bool) -> std::result::Result<Value, E> {
                Ok(Value::Bool(b))
            }
            fn visit_f64<E>(self, n: f64) -> std::result::Result<Value, E> {
                Ok(Value::Number(n))
            }
            fn visit_i64<E>(self, n: i64) -> std::result::Result<Value, E> {
                Ok(Value::Number(n as f64))
            }
            fn visit_u64<E>(self, n: u64) -> std::result::Result<Value, E> {
                Ok(Value::Number(n as f64))
            }
            fn visit_str<E>(self, s: &str) -> std::result::Result<Value, E> {
                Ok(Value::String(s.to_string()))
            }
            fn visit_string<E>(self, s: String) -> std::result::Result<Value, E> {
                Ok(Value::String(s))
            }
            fn visit_bytes<E>(self, b: &[u8]) -> std::result::Result<Value, E> {
                Ok(Value::Typed(b[0], b[1..].to_vec()))
            }
            fn visit_byte_buf<E>(self, b: Vec<u8>) -> std::result::Result<Value, E> {
                Ok(Value::Typed(b[0], b[1..].to_vec()))
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut a: A) -> std::result::Result<Value, A::Error> {
                let mut v = Vec::new();
                while let Some(x) = a.next_element()? {
                    v.push(x);
                }
                Ok(Value::Array(v))
            }
            fn visit_map<A: MapAccess<'de>>(self, mut a: A) -> std::result::Result<Value, A::Error> {
                let mut v = Vec::new();
                while let Some(k) = a.next_key::<Value>()? {
                    let val = a.next_value()?;
                    match k {
                        Value::String(s) => v.push((s, val)),
                        other => return Err(de::Error::custom(format!("non-string object key {:?}", other))),
                    }
                }
                Ok(Value::Object(v))
            }
            fn visit_newtype_struct<D: Deserializer<'de>>(self, d: D) -> std::result::Result<Value, D::Error> {
                // Map / Set arrive as a newtype around a sequence (see the deserializer).
                d.deserialize_any(self)
            }
        }
        d.deserialize_any(V)
    }
}

// -------------------------------------------------------------------------------------------------
// Writer

fn put_varint(out: &mut Vec<u8>, mut n: u64) {
    loop {
        let b = (n & 0x7f) as u8;
        n >>= 7;
        if n == 0 {
            out.push(b);
            return;
        }
        out.push(b | 0x80);
    }
}

fn put_str(out: &mut Vec<u8>, s: &str) {
    put_varint(out, s.len() as u64);
    out.extend_from_slice(s.as_bytes());
}

/// Encodes `value` as a JSB file (with the magic header).
pub fn to_bytes<T: Serialize + ?Sized>(value: &T) -> Result<Vec<u8>> {
    let mut out = Vec::with_capacity(1 << 16);
    out.extend_from_slice(MAGIC);
    value.serialize(&mut Writer { out: &mut out })?;
    Ok(out)
}

pub struct Writer<'a> {
    out: &'a mut Vec<u8>,
}

impl Writer<'_> {
    fn num(&mut self, n: f64) {
        self.out.push(tag::NUMBER);
        self.out.extend_from_slice(&n.to_le_bytes());
    }
}

/// Collects a sequence whose length is not known up front (patched afterwards).
pub struct SeqWriter<'a, 'b> {
    w: &'b mut Writer<'a>,
    count: u64,
    count_at: usize,
    /// Bytes reserved for the count at `count_at`.
    count_len: usize,
    /// Map entries are written as key/value pairs; this counts entries, not items.
    pairs: bool,
}

fn varint_len(mut n: u64) -> usize {
    let mut len = 1;
    while n >= 0x80 {
        n >>= 7;
        len += 1;
    }
    len
}

/// Starts a counted container. The count is written as a minimal varint, as `harness/jsb.ts` does:
/// room is reserved for the expected count (`hint`, in items), and `finish` patches the real count
/// in, moving the body when its varint is longer or shorter than the room reserved.
fn begin_counted<'a, 'b>(w: &'b mut Writer<'a>, t: u8, pairs: bool, hint: Option<usize>) -> SeqWriter<'a, 'b> {
    w.out.push(t);
    let count_at = w.out.len();
    let expected = hint.map_or(0, |h| if pairs { h / 2 } else { h }) as u64;
    let count_len = varint_len(expected);
    w.out.resize(count_at + count_len, 0);
    SeqWriter { w, count: 0, count_at, count_len, pairs }
}

impl SeqWriter<'_, '_> {
    fn finish(self) {
        let n = if self.pairs { self.count / 2 } else { self.count };
        let mut buf = Vec::with_capacity(10);
        put_varint(&mut buf, n);
        let at = self.count_at;
        if buf.len() != self.count_len {
            self.w.out.splice(at..at + self.count_len, buf.iter().copied());
        } else {
            self.w.out[at..at + buf.len()].copy_from_slice(&buf);
        }
    }
}

impl<'a, 'b> ser::Serializer for &'b mut Writer<'a> {
    type Ok = ();
    type Error = Error;
    type SerializeSeq = SeqWriter<'a, 'b>;
    type SerializeTuple = SeqWriter<'a, 'b>;
    type SerializeTupleStruct = SeqWriter<'a, 'b>;
    type SerializeTupleVariant = ser::Impossible<(), Error>;
    type SerializeMap = MapWriter<'a, 'b>;
    type SerializeStruct = MapWriter<'a, 'b>;
    type SerializeStructVariant = ser::Impossible<(), Error>;

    fn serialize_bool(self, v: bool) -> Result<()> {
        self.out.push(if v { tag::TRUE } else { tag::FALSE });
        Ok(())
    }
    fn serialize_i8(self, v: i8) -> Result<()> {
        self.num(v as f64);
        Ok(())
    }
    fn serialize_i16(self, v: i16) -> Result<()> {
        self.num(v as f64);
        Ok(())
    }
    fn serialize_i32(self, v: i32) -> Result<()> {
        self.num(v as f64);
        Ok(())
    }
    fn serialize_i64(self, v: i64) -> Result<()> {
        self.num(v as f64);
        Ok(())
    }
    fn serialize_u8(self, v: u8) -> Result<()> {
        self.num(v as f64);
        Ok(())
    }
    fn serialize_u16(self, v: u16) -> Result<()> {
        self.num(v as f64);
        Ok(())
    }
    fn serialize_u32(self, v: u32) -> Result<()> {
        self.num(v as f64);
        Ok(())
    }
    fn serialize_u64(self, v: u64) -> Result<()> {
        self.num(v as f64);
        Ok(())
    }
    fn serialize_f32(self, v: f32) -> Result<()> {
        self.num(v as f64);
        Ok(())
    }
    fn serialize_f64(self, v: f64) -> Result<()> {
        self.num(v);
        Ok(())
    }
    fn serialize_char(self, v: char) -> Result<()> {
        self.serialize_str(v.encode_utf8(&mut [0u8; 4]))
    }
    fn serialize_str(self, v: &str) -> Result<()> {
        self.out.push(tag::STRING);
        put_str(self.out, v);
        Ok(())
    }
    fn serialize_bytes(self, v: &[u8]) -> Result<()> {
        // Only typed arrays reach here (kind byte + LE payload).
        let kind = v[0];
        let size = match kind {
            1..=3 => 1,
            4 | 5 => 2,
            6..=8 => 4,
            9 => 8,
            _ => return Err(Error(format!("bad typed-array kind {kind}"))),
        };
        self.out.push(tag::TYPED);
        self.out.push(kind);
        put_varint(self.out, ((v.len() - 1) / size) as u64);
        self.out.extend_from_slice(&v[1..]);
        Ok(())
    }
    fn serialize_none(self) -> Result<()> {
        self.out.push(tag::NULL);
        Ok(())
    }
    fn serialize_some<T: ?Sized + Serialize>(self, v: &T) -> Result<()> {
        v.serialize(self)
    }
    fn serialize_unit(self) -> Result<()> {
        self.out.push(tag::UNDEFINED);
        Ok(())
    }
    fn serialize_unit_struct(self, _: &'static str) -> Result<()> {
        self.serialize_unit()
    }
    fn serialize_unit_variant(self, _: &'static str, _: u32, variant: &'static str) -> Result<()> {
        self.serialize_str(variant)
    }
    fn serialize_newtype_struct<T: ?Sized + Serialize>(self, name: &'static str, v: &T) -> Result<()> {
        match name {
            "\0jsb:Map" => {
                let mut sub = Writer { out: self.out };
                let mut probe = MapProbe { w: &mut sub };
                v.serialize(&mut probe)
            }
            "\0jsb:Set" => {
                let mut sub = Writer { out: self.out };
                let mut probe = SetProbe { w: &mut sub };
                v.serialize(&mut probe)
            }
            _ => v.serialize(self),
        }
    }
    fn serialize_newtype_variant<T: ?Sized + Serialize>(
        self,
        _: &'static str,
        _: u32,
        variant: &'static str,
        _: &T,
    ) -> Result<()> {
        Err(Error(format!("JSB cannot encode newtype variant {variant}; use an untagged/internally tagged enum")))
    }
    fn serialize_seq(self, n: Option<usize>) -> Result<SeqWriter<'a, 'b>> {
        Ok(begin_counted(self, tag::ARRAY, false, n))
    }
    fn serialize_tuple(self, n: usize) -> Result<SeqWriter<'a, 'b>> {
        self.serialize_seq(Some(n))
    }
    fn serialize_tuple_struct(self, _: &'static str, n: usize) -> Result<SeqWriter<'a, 'b>> {
        self.serialize_seq(Some(n))
    }
    fn serialize_tuple_variant(
        self,
        _: &'static str,
        _: u32,
        variant: &'static str,
        _: usize,
    ) -> Result<Self::SerializeTupleVariant> {
        Err(Error(format!("JSB cannot encode tuple variant {variant}")))
    }
    fn serialize_map(self, n: Option<usize>) -> Result<MapWriter<'a, 'b>> {
        Ok(MapWriter { s: begin_counted(self, tag::OBJECT, false, n) })
    }
    fn serialize_struct(self, _: &'static str, n: usize) -> Result<MapWriter<'a, 'b>> {
        Ok(MapWriter { s: begin_counted(self, tag::OBJECT, false, Some(n)) })
    }
    fn serialize_struct_variant(
        self,
        _: &'static str,
        _: u32,
        variant: &'static str,
        _: usize,
    ) -> Result<Self::SerializeStructVariant> {
        Err(Error(format!("JSB cannot encode struct variant {variant}; use #[serde(tag = ...)]")))
    }
}

impl ser::SerializeSeq for SeqWriter<'_, '_> {
    type Ok = ();
    type Error = Error;
    fn serialize_element<T: ?Sized + Serialize>(&mut self, v: &T) -> Result<()> {
        self.count += 1;
        v.serialize(&mut *self.w)
    }
    fn end(self) -> Result<()> {
        self.finish();
        Ok(())
    }
}
impl ser::SerializeTuple for SeqWriter<'_, '_> {
    type Ok = ();
    type Error = Error;
    fn serialize_element<T: ?Sized + Serialize>(&mut self, v: &T) -> Result<()> {
        ser::SerializeSeq::serialize_element(self, v)
    }
    fn end(self) -> Result<()> {
        self.finish();
        Ok(())
    }
}
impl ser::SerializeTupleStruct for SeqWriter<'_, '_> {
    type Ok = ();
    type Error = Error;
    fn serialize_field<T: ?Sized + Serialize>(&mut self, v: &T) -> Result<()> {
        ser::SerializeSeq::serialize_element(self, v)
    }
    fn end(self) -> Result<()> {
        self.finish();
        Ok(())
    }
}

pub struct MapWriter<'a, 'b> {
    s: SeqWriter<'a, 'b>,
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
struct MapProbe<'c, 'a> {
    w: &'c mut Writer<'a>,
}
/// Serializer adaptor that turns a sequence into a JSB Set.
struct SetProbe<'c, 'a> {
    w: &'c mut Writer<'a>,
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
    fn raw_str(&mut self) -> Result<&'de str> {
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

struct Seq<'a, 'de> {
    r: &'a mut Reader<'de>,
    left: usize,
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

struct Obj<'a, 'de> {
    r: &'a mut Reader<'de>,
    left: usize,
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

struct Pairs<'a, 'de> {
    r: &'a mut Reader<'de>,
    left: usize,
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::collections::JsObject;
    use serde::{Deserialize, Serialize};

    #[derive(Serialize, Deserialize, Debug, PartialEq)]
    #[serde(rename_all = "camelCase")]
    struct Demo {
        id: u32,
        name: String,
        lon: f64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        province_id: Option<u32>,
        realized: Option<f64>,
        coords: Float32Array,
        ids: Uint16Array,
        kind: Kind,
        pair: (f64, f64),
        shares: JsObject<f64>,
    }

    #[derive(Serialize, Deserialize, Debug, PartialEq)]
    #[serde(rename_all = "kebab-case")]
    enum Kind {
        FreshwaterLake,
        Ocean,
    }

    #[test]
    fn round_trip_struct() {
        let mut shares = JsObject::new();
        shares.insert_num(3.0, 0.5);
        shares.insert_num(1.0, 0.25);
        let d = Demo {
            id: 7,
            name: "Ærø".into(),
            lon: -0.0,
            province_id: None,
            realized: None,
            coords: Typed(vec![1.5, -2.25]),
            ids: Typed(vec![1, 65535]),
            kind: Kind::FreshwaterLake,
            pair: (1.0, f64::NAN),
            shares,
        };
        let b = to_bytes(&d).unwrap();
        let back: Demo = from_bytes(&b).unwrap();
        assert_eq!(back.id, 7);
        assert!(back.lon.is_sign_negative());
        assert!(back.pair.1.is_nan());
        assert_eq!(back.coords, d.coords);
        assert_eq!(back.kind, Kind::FreshwaterLake);
        // Through the dynamic Value, the key order is the JS order and province_id is absent.
        let v: Value = from_bytes(&b).unwrap();
        let keys: Vec<&str> = match &v {
            Value::Object(kv) => kv.iter().map(|(k, _)| k.as_str()).collect(),
            _ => panic!(),
        };
        assert_eq!(keys, ["id", "name", "lon", "realized", "coords", "ids", "kind", "pair", "shares"]);
        assert_eq!(v.get("realized"), Some(&Value::Null));
        let b2 = to_bytes(&v).unwrap();
        assert_eq!(b, b2);
    }
}
